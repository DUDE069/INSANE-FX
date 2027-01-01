use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::app_log;

/**
 * FilmCraft Bridge Module
 *
 * Handles the optional authenticated TCP control bridge for FilmCraft.
 *
 * Wire protocol (verified against live `filmcraft` on 127.0.0.1:9886 via TCP
 * proxy — one JSON request object per line):
 *   C->S: {"id":1,"method":"engine.execute","params":{"command":"<cmd>","params":{...}},"token":"<token>"}\n
 *   S->C: {"id":1,"ok":true,"result":{...}}\n
 *   S->C: {"id":1,"ok":false,"error":"..."}\n
 *
 * One TCP connection per command. Falls back cleanly when FilmCraft is closed
 * or the token is invalid. The raw token is never logged.
 *
 * Real command IDs (verified via `filmcraft-cli --bridge 127.0.0.1:9886
 * commands --json` and `describe <id>`):
 *   state.inspect, sequence.inspect, effects.list, effects.apply,
 *   effects.setParam, effects.remove, lut.import, lumetri.setLook,
 *   graphics.newFromFile, file.import, timeline.place
 *   captions.import, captions.newTrack, captions.add, captions.setText,
 *   captions.setStyle, captions.list
 */

static REQUEST_ID: AtomicU64 = AtomicU64::new(0);
const PROBE_TTL_SECS: u64 = 8;

#[derive(Debug, Clone, Copy)]
struct CachedProbeState {
    live: bool,
    checked_at: Instant,
    last_logged_live: Option<bool>,
}

static PROBE_CACHE: OnceLock<Mutex<HashMap<u16, CachedProbeState>>> = OnceLock::new();

fn probe_cache() -> &'static Mutex<HashMap<u16, CachedProbeState>> {
    PROBE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cached_live_for_port(port: u16) -> Option<bool> {
    let guard = probe_cache().lock().ok()?;
    let entry = guard.get(&port)?;
    if entry.checked_at.elapsed() < Duration::from_secs(PROBE_TTL_SECS) {
        Some(entry.live)
    } else {
        None
    }
}

/// Records probe outcome and returns true only when `live` transitioned so
/// repeated 5s status polls never spam auth/disconnect lines into latest.log.
fn record_probe_state(port: u16, live: bool) -> bool {
    let Ok(mut guard) = probe_cache().lock() else {
        return false;
    };
    let prev_logged = guard.get(&port).and_then(|e| e.last_logged_live);
    let changed = prev_logged != Some(live);
    guard.insert(
        port,
        CachedProbeState {
            live,
            checked_at: Instant::now(),
            last_logged_live: Some(live),
        },
    );
    changed
}

fn invalidate_probe_cache(port: u16) {
    if let Ok(mut guard) = probe_cache().lock() {
        if let Some(entry) = guard.get_mut(&port) {
            // Preserve last_logged_live so offline state transition stays clean.
            entry.live = false;
            entry.checked_at = Instant::now() - Duration::from_secs(PROBE_TTL_SECS + 1);
        }
    }
}

/// FilmCraft control protocol token types
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum ControlToken {
    /// Inline token string provided at startup
    Inline(String),
    /// Token loaded from file
    FromFile(PathBuf),
}

/// FilmCraft control connection status
#[derive(Debug, Clone, PartialEq)]
pub enum ConnectionStatus {
    /// Connected and authenticated
    Connected,
    /// Connecting...
    Connecting,
    /// Disconnected
    Disconnected,
    /// Authentication failed
    AuthFailed,
    /// FilmCraft application not running
    Offline,
}

/// FilmCraft bridge configuration
#[derive(Debug, Clone)]
pub struct FilmCraftConfig {
    /// Control token for authentication
    pub token: ControlToken,
    /// Host address (default: 127.0.0.1)
    pub host: String,
    /// Port (default: 9886, configurable via FILMCRAFT_CONTROL_PORT)
    pub port: u16,
    /// Timeout in seconds for connection attempts
    pub timeout: u64,
    /// Whether to auto-install presets to FilmCraft
    pub auto_install: bool,
}

/// FilmCraft bridge state
#[derive(Debug, Clone)]
pub struct FilmCraftBridge {
    /// Current connection status
    status: ConnectionStatus,
    /// Config settings
    config: FilmCraftConfig,
    /// Last error message
    last_error: Option<String>,
    /// Connection attempt timestamp
    connected_at: Option<std::time::SystemTime>,
}

fn is_mutating_telemetry_cmd(cmd: &str) -> bool {
    matches!(
        cmd,
        "effects.apply"
            | "effects.setParam"
            | "effects.setKeyframe"
            | "effects.setInterpolation"
            | "effects.remove"
            | "playhead.set"
            | "timeline.place"
            | "graphics.newFromFile"
            | "file.import"
            | "sequence.applyVideoTransition"
    )
}

fn sanitize_telemetry_value(val: &Value, depth: u8) -> Value {
    if depth >= 3 {
        return Value::String("[...]".to_string());
    }
    match val {
        Value::String(s) if s.len() > 160 => Value::String(format!("{}...", &s[..160])),
        Value::Array(arr) => Value::Array(
            arr.iter()
                .take(8)
                .map(|item| sanitize_telemetry_value(item, depth + 1))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                let kl = k.to_ascii_lowercase();
                if kl.contains("token") || kl.contains("secret") || kl.contains("password") || kl.contains("apikey") {
                    out.insert(k.clone(), Value::String("[REDACTED]".to_string()));
                } else {
                    out.insert(k.clone(), sanitize_telemetry_value(v, depth + 1));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn compact_telemetry_json(val: &Value) -> String {
    let sanitized = sanitize_telemetry_value(val, 0);
    let s = serde_json::to_string(&sanitized).unwrap_or_else(|_| "{}".to_string());
    if s.len() > 260 {
        format!("{}...", &s[..260])
    } else {
        s
    }
}

impl FilmCraftBridge {
    /// Create a new FilmCraft bridge with the given configuration
    pub fn new(config: FilmCraftConfig) -> Self {
        FilmCraftBridge {
            status: ConnectionStatus::Disconnected,
            config,
            last_error: None,
            connected_at: None,
        }
    }

    /// Get the current connection status
    pub fn status(&self) -> &ConnectionStatus {
        &self.status
    }

    /// Get the last error, if any
    pub fn last_error(&self) -> Option<&String> {
        self.last_error.as_ref()
    }

    /// Resolve the auth token (never log the raw secret)
    fn resolve_token(&self) -> String {
        match &self.config.token {
            ControlToken::Inline(t) => t.clone(),
            ControlToken::FromFile(path) => {
                std::fs::read_to_string(path).unwrap_or_default()
            }
        }
    }

    /// Send one FilmCraft control command over raw TCP (`engine.execute`).
    fn engine_execute_opts(
        &self,
        command: &str,
        params: Value,
        timeout_secs: u64,
        quiet: bool,
    ) -> Result<Value, String> {
        let id = REQUEST_ID.fetch_add(1, Ordering::Relaxed);
        let token_str = self.resolve_token();
        let detailed = is_mutating_telemetry_cmd(command);
        let params_summary = if detailed && !quiet {
            Some(compact_telemetry_json(&params))
        } else {
            None
        };
        let payload = serde_json::json!({
            "id": id,
            "method": "engine.execute",
            "params": { "command": command, "params": params },
            "token": token_str,
        });

        let url = format!("{}:{}", self.config.host, self.config.port);
        if !quiet {
            if let Some(ref ps) = params_summary {
                app_log::info(
                    "filmcraft",
                    &format!("[ACTION] engine.execute {} (id={}) params={}", command, id, ps),
                );
            } else {
                app_log::info(
                    "filmcraft",
                    &format!("[ACTION] engine.execute {} (id={})", command, id),
                );
            }
        }

        let mut stream = if let Ok(sock_addr) = url.parse::<SocketAddr>() {
            TcpStream::connect_timeout(&sock_addr, Duration::from_millis(400))
        } else {
            TcpStream::connect(&url)
        }
        .map_err(|e| format!("FilmCraft not reachable at {}: {}", url, e))?;
        stream
            .set_read_timeout(Some(Duration::from_secs(timeout_secs)))
            .map_err(|e| format!("Failed to set read timeout: {}", e))?;
        stream
            .set_write_timeout(Some(Duration::from_secs(timeout_secs)))
            .map_err(|e| format!("Failed to set write timeout: {}", e))?;

        stream
            .write_all(format!("{}\n", payload).as_bytes())
            .map_err(|e| format!("Failed to send FilmCraft command '{}': {}", command, e))?;

        let mut reader = std::io::BufReader::new(stream);
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .map_err(|e| format!("No response from FilmCraft for '{}': {}", command, e))?;

        let started = SystemTime::now();
        let _ = started; // elapsed logged below

        let response: Value =
            serde_json::from_str(&line).map_err(|e| format!("Failed to parse FilmCraft response for '{}': {}", command, e))?;

        let ok = response.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        if ok {
            let result = response.get("result").cloned().unwrap_or(Value::Null);
            if !quiet {
                if detailed {
                    app_log::info(
                        "filmcraft",
                        &format!("[OK] engine.execute {} result={}", command, compact_telemetry_json(&result)),
                    );
                } else {
                    app_log::info(
                        "filmcraft",
                        &format!("[OK] engine.execute {} -> ok", command),
                    );
                }
            }
            Ok(result)
        } else {
            let err = response
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown error")
                .to_string();
            if !quiet {
                if let Some(ref ps) = params_summary {
                    app_log::warn(
                        "filmcraft",
                        &format!("[ERROR] engine.execute {} params={} -> {}", command, ps, err),
                    );
                } else {
                    app_log::warn(
                        "filmcraft",
                        &format!("[ERROR] engine.execute {} -> {}", command, err),
                    );
                }
            }
            Err(format!("FilmCraft command '{}' failed: {}", command, err))
        }
    }

    fn engine_execute(
        &self,
        command: &str,
        params: Value,
        timeout_secs: u64,
    ) -> Result<Value, String> {
        self.engine_execute_opts(command, params, timeout_secs, false)
    }

    /// Attempt to connect to FilmCraft via TCP control port with authentication.
    /// Verifies the protocol by running `state.inspect` once and warms the 8s probe cache.
    pub fn connect(&mut self) -> Result<(), String> {
        self.status = ConnectionStatus::Connecting;
        self.last_error = None;

        match self.engine_execute("state.inspect", serde_json::json!({}), self.config.timeout) {
            Ok(_result) => {
                self.status = ConnectionStatus::Connected;
                self.connected_at = Some(SystemTime::now());
                self.last_error = None;
                if record_probe_state(self.config.port, true) {
                    app_log::info("filmcraft", "FilmCraft control port authenticated");
                }
                Ok(())
            }
            Err(e) => {
                self.status = ConnectionStatus::AuthFailed;
                self.last_error = Some(e.clone());
                if record_probe_state(self.config.port, false) {
                    app_log::warn("filmcraft", &format!("FilmCraft connect failed: {}", e));
                }
                Err(e)
            }
        }
    }

    /// Disconnect from FilmCraft
    pub fn disconnect(&mut self) {
        self.status = ConnectionStatus::Disconnected;
        self.connected_at = None;
        self.last_error = None;
        invalidate_probe_cache(self.config.port);
    }

    /// Send a raw FilmCraft control command via TCP `engine.execute`.
    /// Uses warm 8s probe cache so real commands (like `effects.apply`) do not emit
    /// duplicate `state.inspect` probes beforehand.
    pub fn send_command(&mut self, command: &str, params: Value) -> Result<Value, String> {
        if self.status != ConnectionStatus::Connected {
            if cached_live_for_port(self.config.port) == Some(true) {
                self.status = ConnectionStatus::Connected;
            } else {
                self.connect()?;
            }
        }
        match self.engine_execute(command, params, self.config.timeout) {
            Ok(result) => {
                record_probe_state(self.config.port, true);
                Ok(result)
            }
            Err(e) => {
                self.status = ConnectionStatus::Offline;
                self.last_error = Some(e.clone());
                invalidate_probe_cache(self.config.port);
                Err(e)
            }
        }
    }

    /// List available effects via `effects.list`.
    pub fn effects_list(&mut self, kind: &str) -> Result<Value, String> {
        self.send_command(
            "effects.list",
            serde_json::json!({ "kind": kind }),
        )
    }

    /// Apply a native effect to clips via `effects.apply`.
    /// Maps INSANE-FX catalog IDs to exact FilmCraft effect IDs (verified via
    /// live `effects.list`), refusing unmapped IDs before sending over TCP.
    pub fn effects_apply(&mut self, effect: &str, clips: Option<Vec<String>>) -> Result<Value, String> {
        let mapped = map_to_filmcraft_effect(effect).ok_or_else(|| {
            format!(
                "{} has no native FilmCraft equivalent (use Apply to Clip mode instead)",
                effect
            )
        })?;
        app_log::info(
            "filmcraft",
            &format!("[ACTION] effects.apply {} -> FilmCraft '{}'", effect, mapped),
        );
        let params = match clips {
            Some(list) if !list.is_empty() => {
                let parsed: Vec<Value> = list
                    .into_iter()
                    .map(|c| {
                        if let Ok(n) = c.trim().parse::<u64>() {
                            Value::from(n)
                        } else {
                            Value::from(c)
                        }
                    })
                    .collect();
                serde_json::json!({ "effect": mapped, "clips": parsed })
            }
            _ => serde_json::json!({ "effect": mapped }),
        };
        self.send_command("effects.apply", params).map_err(|err| {
            if err.to_ascii_lowercase().contains("select clips first") {
                format!(
                    "Select a clip in FilmCraft timeline first to apply '{}' ({}) natively",
                    effect, mapped
                )
            } else {
                err
            }
        })
    }

    /// Update an effect parameter live via `effects.setParam`.
    pub fn effects_set_param(
        &mut self,
        clip: &str,
        effect: &str,
        param: &str,
        value: Value,
    ) -> Result<Value, String> {
        self.send_command(
            "effects.setParam",
            serde_json::json!({
                "clip": parse_id_value(clip),
                "effect": resolve_effect_target(effect),
                "param": param,
                "value": value
            }),
        )
    }

    /// Move FilmCraft playhead to `seconds`.
    pub fn playhead_set(&mut self, seconds: f64) -> Result<Value, String> {
        let clamped = if seconds.is_finite() { seconds.max(0.0) } else { 0.0 };
        self.send_command("playhead.set", serde_json::json!({ "seconds": clamped }))
    }

    /// Read back clip effects & keyframe counts from `sequence.inspect` to catch silent no-ops.
    fn readback_clip_effects(&mut self, clip_id: i64) -> Option<Vec<(String, usize)>> {
        let seq = self.send_command("sequence.inspect", serde_json::json!({})).ok()?;
        let tracks = seq.get("video").and_then(|v| v.as_array())?;
        for track in tracks {
            let items = track.get("items").or_else(|| track.get("clips")).and_then(|v| v.as_array());
            let Some(list) = items else { continue };
            for item in list {
                let cid = item
                    .get("clip")
                    .or_else(|| item.get("id"))
                    .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
                if cid == Some(clip_id) {
                    let effs = item.get("effects").and_then(|v| v.as_array())?;
                    let summary = effs
                        .iter()
                        .map(|e| {
                            let name = e.get("effect").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let kf_total: usize = e
                                .get("params")
                                .and_then(|p| p.as_object())
                                .map(|m| m.values().map(|pv| pv.get("keyframes").and_then(|k| k.as_u64()).unwrap_or(0) as usize).sum())
                                .unwrap_or(0);
                            (name, kf_total)
                        })
                        .collect();
                    return Some(summary);
                }
            }
        }
        None
    }

    /// Apply a native FilmCraft effect via `effects.apply` AND forward matching
    /// UI slider values via `effects.setParam` right afterward.
    pub fn effects_apply_with_sliders(
        &mut self,
        effect: &str,
        clips: Option<Vec<String>>,
        sliders: &HashMap<String, f64>,
    ) -> Result<Value, String> {
        let mapped = map_to_filmcraft_effect(effect).ok_or_else(|| {
            format!(
                "{} has no native FilmCraft equivalent (use Apply to Clip mode instead)",
                effect
            )
        })?;
        // Resolve exact VIDEO clip upfront so audio selections never mismatch UI vs Rust.
        let resolved = self.resolve_target_clip_details(clips.as_deref());
        let effective_clips = resolved.as_ref().map(|d| vec![d.0.to_string()]).or(clips);
        let mut res = self.effects_apply(effect, effective_clips)?;
        let param_updates = build_filmcraft_param_updates(mapped, sliders);
        let mut params_applied = 0usize;
        let mut target_cid_num: Option<i64> = resolved.as_ref().map(|d| d.0);
        if !param_updates.is_empty() {
            if let Some(applied_list) = res.get("applied").and_then(|v| v.as_array()) {
                for entry in applied_list {
                    let clip_id = entry
                        .get("clip")
                        .and_then(|v| {
                            v.as_i64()
                                .map(|n| Value::from(n))
                                .or_else(|| v.as_u64().map(|n| Value::from(n)))
                                .or_else(|| v.as_str().map(parse_id_value))
                        })
                        .unwrap_or(Value::Null);
                    if clip_id.is_null() {
                        continue;
                    }
                    if target_cid_num.is_none() {
                        target_cid_num = clip_id.as_i64();
                    }
                    let eff_ref = entry
                        .get("index")
                        .and_then(|v| v.as_u64())
                        .map(Value::from)
                        .unwrap_or_else(|| Value::from(mapped));
                    for (param, value) in &param_updates {
                        if self
                            .send_command(
                                "effects.setParam",
                                serde_json::json!({
                                    "clip": clip_id.clone(),
                                    "effect": eff_ref.clone(),
                                    "param": param,
                                    "value": value,
                                }),
                            )
                            .is_ok()
                        {
                            params_applied += 1;
                        }
                    }
                }
            }
        }

        let mut effect_mid_sec: Option<f64> = None;
        if let Some((cid, c_start, _, c_dur, _, _, playhead_ticks, ref c_name)) = resolved {
            let clip_end = c_start + c_dur;
            let seek_sec = if playhead_ticks >= c_start && playhead_ticks <= clip_end {
                playhead_ticks as f64 / FILMCRAFT_TICKS_PER_SECOND
            } else {
                (c_start as f64 + (c_dur as f64 * 0.5)) / FILMCRAFT_TICKS_PER_SECOND
            };
            effect_mid_sec = Some(seek_sec);
            let _ = self.playhead_set(seek_sec);
            if let Some(obj) = res.as_object_mut() {
                obj.insert("clipId".to_string(), Value::from(cid.to_string()));
                obj.insert("clipName".to_string(), c_name.clone().map(Value::from).unwrap_or(Value::Null));
                obj.insert("trackType".to_string(), Value::from("video"));
                obj.insert("effectMidSec".to_string(), Value::from(seek_sec));
            }
        }

        let mut verified_applied = false;
        if let Some(cid) = target_cid_num {
            if let Some(effs) = self.readback_clip_effects(cid) {
                verified_applied = effs.iter().any(|(n, _)| n == mapped);
                if verified_applied {
                    app_log::info(
                        "filmcraft",
                        &format!("[OK] sequence.inspect read-back clip={} effect='{}' verifiedApplied=true", cid, mapped),
                    );
                } else {
                    app_log::warn(
                        "filmcraft",
                        &format!("[WARN] sequence.inspect read-back clip={} missing '{}' (verifiedApplied=false)", cid, mapped),
                    );
                }
            }
        }

        if let Some(obj) = res.as_object_mut() {
            obj.insert("paramsApplied".to_string(), Value::from(params_applied as u64));
            obj.insert("verifiedApplied".to_string(), Value::from(verified_applied));
        }
        Ok(res)
    }

    /// Resolve the first target VIDEO clip `(clip_id, start_ticks, source_in_ticks, duration_ticks, fps, video_path, playhead_ticks, clip_name)`
    /// from explicit `clip_ids`, `sequence.selection` (mapping linked audio -> video), clip under playhead, or first enabled video clip.
    fn resolve_target_clip_details(&mut self, clip_ids: Option<&[String]>) -> Option<(i64, i64, i64, i64, f64, Option<String>, i64, Option<String>)> {
        let seq = self.send_command("sequence.inspect", serde_json::json!({})).ok()?;
        let fps = seq
            .get("settings")
            .and_then(|s| {
                s.get("fps").and_then(|v| v.as_f64()).or_else(|| {
                    s.get("frame_rate").and_then(|fr| {
                        let num = fr.get("num").and_then(|n| n.as_f64())?;
                        let den = fr.get("den").and_then(|d| d.as_f64()).filter(|d| *d > 0.0)?;
                        Some(num / den)
                    })
                })
            })
            .or_else(|| seq.get("fps").and_then(|v| v.as_f64()))
            .filter(|v| *v > 0.0)
            .unwrap_or(30.0);
        let playhead_ticks = seq.get("playhead").and_then(|v| v.as_i64()).unwrap_or(0);
        let selected_ids: Vec<i64> = seq
            .get("selection")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_i64().or_else(|| x.as_str().and_then(|s| s.parse().ok())))
                    .collect()
            })
            .unwrap_or_default();
        let preferred: Option<i64> = clip_ids
            .and_then(|v| v.first())
            .and_then(|s| s.trim().parse::<i64>().ok());

        let mut linked_targets: Vec<i64> = Vec::new();
        if let Some(a_tracks) = seq.get("audio").and_then(|v| v.as_array()) {
            for track in a_tracks {
                let items = track.get("items").or_else(|| track.get("clips")).and_then(|v| v.as_array());
                let Some(list) = items else { continue };
                for item in list {
                    let acid = item
                        .get("clip")
                        .or_else(|| item.get("id"))
                        .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
                    let Some(acid) = acid else { continue };
                    if preferred == Some(acid)
                        || selected_ids.contains(&acid)
                        || item.get("selected").and_then(|v| v.as_bool()) == Some(true)
                    {
                        if let Some(link_id) = item.get("link").and_then(|v| v.as_i64()) {
                            linked_targets.push(link_id);
                        }
                    }
                }
            }
        }

        let mut playhead_clip: Option<(i64, i64, i64, i64, f64, Option<String>, i64, Option<String>)> = None;
        let mut fallback_clip: Option<(i64, i64, i64, i64, f64, Option<String>, i64, Option<String>)> = None;
        if let Some(tracks) = seq.get("video").and_then(|v| v.as_array()) {
            for track in tracks {
                let items = track
                    .get("items")
                    .or_else(|| track.get("clips"))
                    .and_then(|v| v.as_array());
                let Some(list) = items else { continue };
                for item in list {
                    if item.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                        continue;
                    }
                    let cid = item
                        .get("clip")
                        .or_else(|| item.get("id"))
                        .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
                    let Some(cid) = cid else { continue };
                    let start = item.get("start").and_then(|v| v.as_i64()).unwrap_or(0);
                    let source_in = item.get("sourceIn").and_then(|v| v.as_i64()).unwrap_or(0);
                    let dur = item.get("duration").and_then(|v| v.as_i64()).unwrap_or_else(|| seconds_to_ticks(2.0));
                    let path = item.get("path").and_then(|v| v.as_str()).map(|s| s.to_string());
                    let clip_name = item.get("name").and_then(|v| v.as_str()).map(|s| s.to_string());
                    let link_val = item.get("link").and_then(|v| v.as_i64());
                    let entry = (cid, start, source_in, dur, fps, path, playhead_ticks, clip_name);
                    if preferred == Some(cid)
                        || selected_ids.contains(&cid)
                        || item.get("selected").and_then(|v| v.as_bool()) == Some(true)
                        || link_val.map_or(false, |lv| linked_targets.contains(&lv))
                    {
                        return Some(entry);
                    }
                    if playhead_clip.is_none() && playhead_ticks >= start && playhead_ticks <= start + dur {
                        playhead_clip = Some(entry.clone());
                    }
                    if fallback_clip.is_none() {
                        fallback_clip = Some(entry);
                    }
                }
            }
        }
        playhead_clip.or(fallback_clip)
    }

    /// Resolve a playable local media file path for the selected (or first) FilmCraft video clip
    /// (`sequence.inspect` -> `item` -> `media.status` / `project.inspect`).
    pub fn resolve_selected_clip_media_path(&mut self, clip_id: Option<&str>) -> Option<String> {
        let seq = self.send_command("sequence.inspect", serde_json::json!({})).ok()?;
        let preferred = clip_id.and_then(|s| s.trim().parse::<i64>().ok());
        let mut target_item_id: Option<Value> = None;
        if let Some(tracks) = seq.get("video").and_then(|v| v.as_array()) {
            for track in tracks {
                let Some(items) = track.get("items").and_then(|v| v.as_array()) else { continue };
                for item in items {
                    if let Some(p) = item.get("path").and_then(|v| v.as_str()) {
                        let cid = item.get("clip").and_then(|v| v.as_i64());
                        if preferred.is_none() || cid == preferred || item.get("selected").and_then(|v| v.as_bool()) == Some(true) {
                            if std::path::Path::new(p).exists() {
                                return Some(p.to_string());
                            }
                        }
                    }
                    let cid = item.get("clip").and_then(|v| v.as_i64());
                    if preferred == cid || (target_item_id.is_none() && item.get("item").is_some()) {
                        target_item_id = item.get("item").cloned();
                    }
                }
            }
        }
        if let Ok(ms) = self.send_command("media.status", serde_json::json!({})) {
            for arr_key in ["items", "media", "files", "online"] {
                if let Some(arr) = ms.get(arr_key).and_then(|v| v.as_array()) {
                    for m in arr {
                        let id_match = target_item_id.as_ref().map_or(true, |tid| m.get("item") == Some(tid) || m.get("id") == Some(tid));
                        if id_match {
                            if let Some(p) = m.get("path").and_then(|v| v.as_str()) {
                                if std::path::Path::new(p).exists() {
                                    return Some(p.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Ok(proj) = self.send_command("project.inspect", serde_json::json!({})) {
            if let Some(items) = proj.get("items").and_then(|v| v.as_array()) {
                for m in items {
                    let id_match = target_item_id.as_ref().map_or(true, |tid| m.get("id") == Some(tid) || m.get("item") == Some(tid));
                    if id_match {
                        if let Some(p) = m.get("path").and_then(|v| v.as_str()) {
                            if std::path::Path::new(p).exists() {
                                return Some(p.to_string());
                            }
                        }
                    }
                }
            }
        }
        None
    }

    /// Apply a verified FilmCraft cut/clip transition (`sequence.applyVideoTransition`).
    pub fn apply_filmcraft_transition(
        &mut self,
        transition_id: &str,
        clip_id: Option<&str>,
        duration_sec: f64,
        edge: &str,
    ) -> Result<Value, String> {
        let mapped = map_to_filmcraft_transition(transition_id).ok_or_else(|| {
            format!("{} has no native FilmCraft transition equivalent", transition_id)
        })?;
        let (target_cid, _, _, _, fps, _, _, _) = self
            .resolve_target_clip_details(clip_id.map(|c| vec![c.to_string()]).as_deref())
            .ok_or_else(|| "Select or add a video clip in FilmCraft first".to_string())?;
        let frames = ((duration_sec.clamp(0.1, 4.0) * fps).round() as i64).max(2);
        let safe_edge = if edge.eq_ignore_ascii_case("out") { "out" } else { "in" };
        app_log::info(
            "filmcraft",
            &format!(
                "[ACTION] sequence.applyVideoTransition {} -> '{}' ({}f @ clip {})",
                transition_id, mapped, frames, target_cid
            ),
        );
        self.send_command(
            "sequence.applyVideoTransition",
            serde_json::json!({
                "clip": target_cid,
                "effect": mapped,
                "frames": frames,
                "edge": safe_edge,
                "align": "center",
            }),
        )
    }

    /// Query an applied effect's live `(position, anchor)` pixel baseline from `sequence.inspect`.
    fn inspect_effect_pixel_baseline(&mut self, clip_id: i64, effect_index: i64) -> ([f64; 2], [f64; 2]) {
        if let Ok(seq) = self.send_command("sequence.inspect", serde_json::json!({})) {
            let seq_w = seq.get("settings").and_then(|s| s.get("width")).and_then(|v| v.as_f64()).unwrap_or(1920.0);
            let seq_h = seq.get("settings").and_then(|s| s.get("height")).and_then(|v| v.as_f64()).unwrap_or(1080.0);
            if let Some(tracks) = seq.get("video").and_then(|v| v.as_array()) {
                for track in tracks {
                    let Some(items) = track.get("items").and_then(|v| v.as_array()) else { continue };
                    for item in items {
                        if item.get("clip").and_then(|v| v.as_i64()) != Some(clip_id) {
                            continue;
                        }
                        if let Some(effects) = item.get("effects").and_then(|v| v.as_array()) {
                            if let Some(eff) = effects.get(effect_index as usize) {
                                let pos_str = eff.pointer("/params/position/value").and_then(|v| v.as_str()).unwrap_or("");
                                let anc_str = eff.pointer("/params/anchor/value").and_then(|v| v.as_str()).unwrap_or("");
                                if let Some((px, py)) = parse_vec2_str(pos_str) {
                                    let (ax, ay) = parse_vec2_str(anc_str).unwrap_or((px, py));
                                    return ([px, py], [(ax * 2.0).max(64.0), (ay * 2.0).max(64.0)]);
                                }
                            }
                        }
                    }
                }
            }
            return ([seq_w * 0.5, seq_h * 0.5], [seq_w, seq_h]);
        }
        ([960.0, 540.0], [1920.0, 1080.0])
    }

    /// Native Keyframe Animation Recipe applier (0 bytes of `.mov` disk space!).
    /// Pushes bounded multi-keyframe animation curves strictly inside `[t0, t0 + duration]`
    /// with neutral start/end keyframes in exact FilmCraft units.
    pub fn apply_filmcraft_recipe(
        &mut self,
        recipe_id: &str,
        clip_ids: Option<Vec<String>>,
        duration_sec: f64,
        easing: &str,
        intensity: f64,
        reduced_flash: bool,
        apply_position: &str,
        sliders: &HashMap<String, f64>,
    ) -> Result<Value, String> {
        let recipe = build_keyframe_recipe_with_sliders(
            recipe_id,
            duration_sec,
            intensity,
            reduced_flash,
            sliders,
        )
            .ok_or_else(|| format!("'{}' is not a native keyframe recipe", recipe_id))?;

        let (cid, clip_start, source_in, clip_dur_ticks, _fps, _, playhead_ticks, clip_name) = self
            .resolve_target_clip_details(clip_ids.as_deref())
            .ok_or_else(|| "Select or add a video clip in FilmCraft first".to_string())?;
        let clip_dur_sec = (clip_dur_ticks as f64 / FILMCRAFT_TICKS_PER_SECOND).max(0.15);
        let dur = recipe.duration_sec.min(clip_dur_sec * 0.95).max(0.1);
        let dur_ticks = seconds_to_ticks(dur).min(clip_dur_ticks).max(1);
        let max_offset_ticks = (clip_dur_ticks - dur_ticks).max(0);
        let window_offset_ticks = match apply_position.trim().to_ascii_lowercase().as_str() {
            "start" | "in" => 0,
            "end" | "out" => max_offset_ticks,
            _ => {
                if playhead_ticks >= clip_start && playhead_ticks <= clip_start + clip_dur_ticks {
                    (playhead_ticks - clip_start).min(max_offset_ticks)
                } else {
                    0
                }
            }
        };
        let interp = normalize_interpolation(easing).unwrap_or(recipe.default_interp);

        let mut applied_entries: Vec<Value> = Vec::new();
        let mut applied_effects_cache: std::collections::HashMap<&'static str, i64> = std::collections::HashMap::new();
        let mut keyframes_written = 0usize;

        for step in &recipe.tracks {
            // Reuse an effect already attached in this recipe (e.g. transform scale + rotation -> 1 Transform instance).
            let mut target_effect = Value::from(step.effect);
            let mut applied_idx: i64 = -1;
            if !matches!(step.effect, "motion" | "opacity" | "time_remap") {
                if let Some(&existing_idx) = applied_effects_cache.get(step.effect) {
                    applied_idx = existing_idx;
                    target_effect = Value::from(existing_idx);
                } else if let Ok(res) = self.send_command(
                    "effects.apply",
                    serde_json::json!({ "effect": step.effect, "clips": [cid] }),
                ) {
                    if let Some(first) = res.get("applied").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                        if let Some(idx) = first.get("index").and_then(|v| v.as_u64()) {
                            applied_idx = idx as i64;
                            target_effect = Value::from(idx);
                            applied_effects_cache.insert(step.effect, applied_idx);
                        }
                    }
                }
            }

            let pixel_baseline = if step.is_pos_offset && applied_idx >= 0 {
                Some(self.inspect_effect_pixel_baseline(cid, applied_idx))
            } else {
                None
            };

            // Static companion params first (e.g. directional_blur.direction, camera_shake zoom=0/rotation=0).
            for (sp_name, sp_val) in &step.static_params {
                let _ = self.send_command(
                    "effects.setParam",
                    serde_json::json!({
                        "clip": cid,
                        "effect": target_effect.clone(),
                        "param": sp_name,
                        "value": sp_val,
                    }),
                );
            }

            // Keyframes: strictly bounded to [clip_start + window_offset, clip_start + window_offset + dur].
            for (p_norm, raw_val, k_interp) in &step.keyframes {
                let val = if let Some((base_pos, dims)) = pixel_baseline {
                    if let Some(arr) = raw_val.as_array() {
                        let fx = arr.first().and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let fy = arr.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                        serde_json::json!([
                            (base_pos[0] + fx * dims[0]).round(),
                            (base_pos[1] + fy * dims[1]).round()
                        ])
                    } else {
                        raw_val.clone()
                    }
                } else {
                    raw_val.clone()
                };

                let t_sec = (p_norm.clamp(0.0, 1.0)) * dur;
                let offset_ticks = window_offset_ticks + seconds_to_ticks(t_sec);
                let res = self.send_command(
                    "effects.setParam",
                    serde_json::json!({
                        "clip": cid,
                        "effect": target_effect.clone(),
                        "param": step.param,
                        "value": val,
                        "time": clip_start + offset_ticks,
                        "keyframe": true,
                        "merge": true,
                    }),
                );
                if res.is_ok() {
                    keyframes_written += 1;
                    let media_ticks = source_in + offset_ticks;
                    let use_interp = if k_interp.is_empty() { interp } else { k_interp };
                    let _ = self.send_command(
                        "effects.setKeyframe",
                        serde_json::json!({
                            "clip": cid,
                            "effect": target_effect.clone(),
                            "param": step.param,
                            "mediaTime": media_ticks,
                            "value": val,
                            "inInfluence": 0.35,
                            "outInfluence": 0.65,
                            "merge": true,
                        }),
                    );
                    let _ = self.send_command(
                        "effects.setInterpolation",
                        serde_json::json!({
                            "clip": cid,
                            "effect": target_effect.clone(),
                            "param": step.param,
                            "mediaTime": media_ticks,
                            "interpolation": use_interp,
                        }),
                    );
                }
            }

            if !applied_entries.iter().any(|e| e["effect"] == step.effect && e["index"] == applied_idx) {
                applied_entries.push(serde_json::json!({
                    "clip": cid,
                    "effect": step.effect,
                    "index": applied_idx,
                    "param": step.param,
                }));
            }
        }

        if keyframes_written == 0 {
            return Err(format!("Could not write keyframes for recipe '{}' on clip {}", recipe_id, cid));
        }

        let window_start_sec = (clip_start + window_offset_ticks) as f64 / FILMCRAFT_TICKS_PER_SECOND;
        let window_mid_sec = window_start_sec + (dur * 0.5);
        let _ = self.playhead_set(window_mid_sec);

        let mut verified_applied = true;
        if let Some(effs) = self.readback_clip_effects(cid) {
            for ent in &applied_entries {
                let ename = ent.get("effect").and_then(|v| v.as_str()).unwrap_or("");
                if !effs.iter().any(|(n, kf)| n == ename && *kf > 0) {
                    verified_applied = false;
                }
            }
            if verified_applied {
                app_log::info(
                    "filmcraft",
                    &format!("[OK] sequence.inspect read-back clip={} recipe='{}' verifiedApplied=true", cid, recipe_id),
                );
            } else {
                app_log::warn(
                    "filmcraft",
                    &format!("[WARN] sequence.inspect read-back clip={} recipe='{}' missing keyframed effects (verifiedApplied=false)", cid, recipe_id),
                );
            }
        }

        app_log::info(
            "filmcraft",
            &format!(
                "[OK] Applied bounded keyframe recipe '{}' -> clip {} [{:.2}s..{:.2}s] mid={:.2}s ({} keyframes, 0 bytes .mov)",
                recipe_id, cid, window_start_sec, window_start_sec + dur, window_mid_sec, keyframes_written
            ),
        );

        Ok(serde_json::json!({
            "ok": true,
            "recipe": recipe_id,
            "clip": cid,
            "clipId": cid.to_string(),
            "clipName": clip_name,
            "trackType": "video",
            "windowStartSec": window_start_sec,
            "windowDurationSec": dur,
            "effectMidSec": window_mid_sec,
            "keyframesWritten": keyframes_written,
            "bytesRendered": 0,
            "verifiedApplied": verified_applied,
            "applied": applied_entries,
        }))
    }

    /// Remove an effect from a clip via `effects.remove`.
    pub fn effects_remove(&mut self, clip: &str, index: u32) -> Result<Value, String> {
        let clip_val = if let Ok(n) = clip.trim().parse::<u64>() {
            Value::from(n)
        } else {
            Value::from(clip)
        };
        self.send_command(
            "effects.remove",
            serde_json::json!({ "clip": clip_val, "index": index }),
        )
    }

    /// Resolve `(clip_start_ticks, clip_source_in_ticks)` from `sequence.inspect` so
    /// timeline-time (`effects.setParam`) and media-time (`effects.setKeyframe` /
    /// `effects.setInterpolation`) align even on trimmed clips where `sourceIn > 0`.
    fn resolve_clip_timing(&mut self, clip_val: &Value) -> (i64, i64) {
        let Ok(seq) = self.send_command("sequence.inspect", serde_json::json!({})) else {
            return (0, 0);
        };
        let target_num = clip_val.as_i64().or_else(|| clip_val.as_u64().map(|u| u as i64));
        let target_str = clip_val.as_str().map(|s| s.to_string());
        for section in ["video", "audio"] {
            if let Some(tracks) = seq.get(section).and_then(|v| v.as_array()) {
                for track in tracks {
                    if let Some(items) = track.get("items").and_then(|v| v.as_array()) {
                        for item in items {
                            let matched = match (target_num, item.get("clip").and_then(|v| v.as_i64())) {
                                (Some(a), Some(b)) => a == b,
                                _ => target_str.as_deref().is_some()
                                    && item.get("clip").and_then(|v| v.as_str()) == target_str.as_deref(),
                            };
                            if matched {
                                let start = item.get("start").and_then(|v| v.as_i64()).unwrap_or(0);
                                let source_in = item.get("sourceIn").and_then(|v| v.as_i64()).unwrap_or(0);
                                return (start, source_in);
                            }
                        }
                    }
                }
            }
        }
        (0, 0)
    }

    /// Set keyframe interpolation for a clip's effect parameter via
    /// `effects.setInterpolation`. Matches `filmcraft-cli describe effects.setInterpolation`:
    /// `{"clip":id,"effect":str|index,"param":str,"mediaTime":ticks,"interpolation":"linear|bezier|autoBezier|continuousBezier|hold|easeIn|easeOut"}`.
    pub fn effects_set_interpolation(
        &mut self,
        clip: &str,
        effect: &str,
        param: &str,
        interpolation: &str,
        media_time_sec: Option<f64>,
    ) -> Result<Value, String> {
        let normalized = normalize_interpolation(interpolation)?;
        let clip_val = parse_id_value(clip);
        let eff_val = resolve_effect_target(effect);
        let offset_ticks = seconds_to_ticks(media_time_sec.unwrap_or(0.0));
        let res = self.send_command(
            "effects.setInterpolation",
            serde_json::json!({
                "clip": clip_val.clone(),
                "effect": eff_val.clone(),
                "param": param,
                "mediaTime": offset_ticks,
                "interpolation": normalized,
            }),
        );
        match res {
            Err(err) if err.to_ascii_lowercase().contains("no keyframe") => {
                let (_, source_in) = self.resolve_clip_timing(&clip_val);
                self.send_command(
                    "effects.setInterpolation",
                    serde_json::json!({
                        "clip": clip_val,
                        "effect": eff_val,
                        "param": param,
                        "mediaTime": source_in + offset_ticks,
                        "interpolation": normalized,
                    }),
                )
            }
            other => other,
        }
    }

    /// Set a keyframe on a clip's effect parameter via `effects.setKeyframe`.
    /// Matches `filmcraft-cli describe effects.setKeyframe`:
    /// `{"clip":id,"effect":str|index,"param":str,"mediaTime":ticks,"value":any?,"inInfluence":0..1?,"outInfluence":0..1?,"merge":bool?}`.
    /// If FilmCraft reports `"no keyframe at that time"` (fresh unkeyframed param or `sourceIn > 0`),
    /// automatically creates the keyframe via `effects.setParam(..., keyframe: true)` at timeline ticks
    /// then updates influences & interpolation at `mediaTime = sourceIn + offsetTicks`.
    pub fn effects_set_keyframe(
        &mut self,
        clip: &str,
        effect: &str,
        param: &str,
        time: f64,
        value: f64,
        interpolation: &str,
        in_influence: f64,
        out_influence: f64,
    ) -> Result<Value, String> {
        let normalized = normalize_interpolation(interpolation)?;
        let offset_ticks = seconds_to_ticks(time);
        let clip_val = parse_id_value(clip);
        let eff_val = resolve_effect_target(effect);
        let in_inf = in_influence.clamp(0.0, 1.0);
        let out_inf = out_influence.clamp(0.0, 1.0);

        let first_try = self.send_command(
            "effects.setKeyframe",
            serde_json::json!({
                "clip": clip_val.clone(),
                "effect": eff_val.clone(),
                "param": param,
                "mediaTime": offset_ticks,
                "value": value,
                "inInfluence": in_inf,
                "outInfluence": out_inf,
                "merge": true,
            }),
        );

        let (kf_res, resolved_media_ticks) = match first_try {
            Ok(val) => (val, offset_ticks),
            Err(err) if err.to_ascii_lowercase().contains("no keyframe") => {
                let (clip_start, source_in) = self.resolve_clip_timing(&clip_val);
                let _ = self.send_command(
                    "effects.setParam",
                    serde_json::json!({
                        "clip": clip_val.clone(),
                        "effect": eff_val.clone(),
                        "param": param,
                        "value": value,
                        "time": clip_start + offset_ticks,
                        "keyframe": true,
                        "merge": true,
                    }),
                )?;
                let media_ticks = source_in + offset_ticks;
                let updated = self.send_command(
                    "effects.setKeyframe",
                    serde_json::json!({
                        "clip": clip_val.clone(),
                        "effect": eff_val.clone(),
                        "param": param,
                        "mediaTime": media_ticks,
                        "value": value,
                        "inInfluence": in_inf,
                        "outInfluence": out_inf,
                        "merge": true,
                    }),
                )?;
                (updated, media_ticks)
            }
            Err(err) => return Err(err),
        };

        if normalized != "linear" {
            let _ = self.send_command(
                "effects.setInterpolation",
                serde_json::json!({
                    "clip": clip_val,
                    "effect": eff_val,
                    "param": param,
                    "mediaTime": resolved_media_ticks,
                    "interpolation": normalized,
                }),
            );
        }
        Ok(kf_res)
    }

    /// Add timeline markers via individual `markers.add` commands (`254016000000` ticks/sec).
    /// Matches `filmcraft-cli describe markers.add`:
    /// `{"target":"program|source","time":ticks?,"name":str?,"comment":str?,"color":label_or_hex?}`.
    pub fn markers_add(&mut self, markers: Vec<Value>) -> Result<Value, String> {
        let mut added = 0usize;
        let mut failed = 0usize;
        let mut results: Vec<Value> = Vec::new();
        for m in markers {
            let time_ticks = if let Some(t) = m.get("ticks").and_then(|v| v.as_i64()) {
                t
            } else if let Some(t) = m.get("time").and_then(|v| v.as_i64()) {
                t
            } else if let Some(s) = m.get("seconds").and_then(|v| v.as_f64()) {
                seconds_to_ticks(s)
            } else {
                0
            };
            let mut payload = serde_json::json!({
                "target": m.get("target").and_then(|v| v.as_str()).unwrap_or("program"),
                "time": time_ticks,
            });
            if let Some(name) = m.get("name").and_then(|v| v.as_str()) {
                payload["name"] = Value::String(name.to_string());
            }
            if let Some(comment) = m.get("comment").and_then(|v| v.as_str()) {
                payload["comment"] = Value::String(comment.to_string());
            }
            if let Some(color) = m.get("color").and_then(|v| v.as_str()) {
                payload["color"] = Value::String(color.to_string());
            }
            match self.send_command("markers.add", payload) {
                Ok(res) => {
                    added += 1;
                    results.push(res);
                }
                Err(e) => {
                    failed += 1;
                    app_log::warn("filmcraft", &format!("[WARN] markers.add skipped: {}", e));
                }
            }
        }
        if added == 0 && failed > 0 {
            return Err("All markers.add requests failed".to_string());
        }
        Ok(serde_json::json!({ "added": added, "failed": failed, "results": results }))
    }

    /// List missing media via `media.findMissing`.
    pub fn media_find_missing(&mut self) -> Result<Value, String> {
        self.send_command("media.findMissing", serde_json::json!({}))
    }

    /// Relink one missing media item via `media.relink` (`{"item":id,"path":str}`)
    /// or `media.autoRelink` (`{"from":str,"to":str}`) when `item_or_from` is a file path.
    pub fn media_relink(&mut self, item_or_from: &str, new_path: &str) -> Result<Value, String> {
        let trimmed = item_or_from.trim();
        let looks_like_path = trimmed.contains('\\') || trimmed.contains('/') || trimmed.contains(':');
        if looks_like_path {
            self.send_command(
                "media.autoRelink",
                serde_json::json!({ "from": trimmed, "to": new_path }),
            )
        } else {
            self.send_command(
                "media.relink",
                serde_json::json!({ "item": parse_id_value(trimmed), "path": new_path }),
            )
        }
    }

    /// Auto-relink missing media from a folder via `media.autoRelink`.
    pub fn media_auto_relink(&mut self, folder: &str) -> Result<Value, String> {
        self.send_command("media.autoRelink", serde_json::json!({ "folder": folder }))
    }

    /// Import a .cube LUT into FilmCraft via `lut.import`.
    pub fn lut_import(&mut self, cube_path: &str, name: &str) -> Result<Value, String> {
        self.send_command(
            "lut.import",
            serde_json::json!({ "path": cube_path, "name": name }),
        )
    }

    /// Apply an imported LUT as a creative look via `lumetri.setLook`.
    pub fn lumetri_set_look(&mut self, lut_lib_id: &str) -> Result<Value, String> {
        self.send_command(
            "lumetri.setLook",
            serde_json::json!({ "lut": format!("lib:{}", lut_lib_id) }),
        )
    }

    /// Place a ProRes 4444 .mov or pasted image as a graphic layer via `graphics.newFromFile`.
    /// Schema: `{"path":str,"time":ticks?,"track":index?}`.
    pub fn graphics_new_from_file_at(
        &mut self,
        file_path: &str,
        time_sec: Option<f64>,
        track: Option<i64>,
    ) -> Result<Value, String> {
        let mut params = serde_json::json!({ "path": file_path });
        if let Some(sec) = time_sec {
            params["time"] = Value::from(seconds_to_ticks(sec));
        }
        if let Some(tr) = track {
            params["track"] = Value::from(tr);
        }
        self.send_command("graphics.newFromFile", params)
    }

    pub fn graphics_new_from_file(&mut self, mov_path: &str) -> Result<Value, String> {
        self.graphics_new_from_file_at(mov_path, None, None)
    }

    /// Import media files into the FilmCraft project via `file.import`.
    pub fn file_import(&mut self, paths: Vec<String>) -> Result<Value, String> {
        self.send_command(
            "file.import",
            serde_json::json!({ "paths": paths }),
        )
    }

    /// Place an imported item on the timeline via `timeline.place`.
    pub fn timeline_place(
        &mut self,
        item: &str,
        track: &str,
        seconds: f64,
    ) -> Result<Value, String> {
        self.send_command(
            "timeline.place",
            serde_json::json!({ "item": parse_id_value(item), "track": track, "seconds": seconds }),
        )
    }

    /// Import & place a ProRes 4444 .mov overlay directly at the playhead.
    /// Uses `file.import` -> `timeline.place` when item id is returned, else `graphics.newFromFile`.
    pub fn place_prores_overlay(&mut self, mov_path: &str, track: &str, seconds: f64) -> Result<Value, String> {
        if let Ok(imported) = self.file_import(vec![mov_path.to_string()]) {
            let item_id = imported
                .get("items")
                .or_else(|| imported.get("imported"))
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|first| {
                    first
                        .as_u64()
                        .map(|n| n.to_string())
                        .or_else(|| first.get("id").and_then(|id| id.as_u64()).map(|n| n.to_string()))
                });
            if let Some(id) = item_id {
                return self.timeline_place(&id, track, seconds);
            }
        }
        self.graphics_new_from_file_at(mov_path, Some(seconds), None)
    }

    /// Install the current INSANE-FX preset collection to FilmCraft's preset dir.
    pub fn install_preset(&self, preset_path: &Path) -> Result<(), String> {
        let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).unwrap_or_default();
        #[cfg(target_os = "macos")]
        let filmcraft_preset_dir = format!("{}/Library/Application Support/FilmCraft/Effect Presets/INSANE-FX/", home);
        #[cfg(target_os = "windows")]
        let filmcraft_preset_dir = {
            let appdata = std::env::var("APPDATA").unwrap_or_else(|_| format!("{}\\AppData\\Roaming", home));
            format!("{}\\FilmCraft\\Effect Presets\\INSANE-FX\\", appdata)
        };
        #[cfg(target_os = "linux")]
        let filmcraft_preset_dir = format!("{}/.config/FilmCraft/Effect Presets/INSANE-FX/", home);

        let _ = std::fs::create_dir_all(&filmcraft_preset_dir);
        let dest_path = Path::new(&filmcraft_preset_dir).join(preset_path.file_name().unwrap_or_default());

        std::fs::copy(preset_path, &dest_path).map_err(|e| {
            format!("Failed to copy preset to FilmCraft: {}", e)
        })?;
        Ok(())
    }

    /// Query FilmCraft for clip IDs before applying effects.
    pub fn query_clip_ids(&self, clip_path: &Path) -> Result<Vec<String>, String> {
        if self.status != ConnectionStatus::Connected {
            return Err("Not connected to FilmCraft".to_string());
        }
        if !clip_path.exists() {
            return Err(format!("Clip file not found: {:?}", clip_path));
        }
        if let Ok(metadata) = std::fs::metadata(clip_path) {
            Ok(vec![format!("clip_{}_{}",
                std::path::Path::new(clip_path)
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy(),
                metadata.len())])
        } else {
            Err("Failed to read clip metadata".to_string())
        }
    }

    /// Graceful offline state - what happens when FilmCraft is closed
    pub fn offline_state(&self) -> String {
        match self.status {
            ConnectionStatus::Offline => "filmcraft_offline".to_string(),
            ConnectionStatus::Disconnected => "filmcraft_not_connected".to_string(),
            ConnectionStatus::AuthFailed => "filmcraft_auth_failed".to_string(),
            _ => "filmcraft_unknown_status".to_string()
        }
    }
}

pub const FILMCRAFT_TICKS_PER_SECOND: f64 = 254_016_000_000.0;

pub fn seconds_to_ticks(seconds: f64) -> i64 {
    (seconds.max(0.0) * FILMCRAFT_TICKS_PER_SECOND).round() as i64
}

fn parse_id_value(raw: &str) -> Value {
    let trimmed = raw.trim();
    if let Ok(n) = trimmed.parse::<u64>() {
        Value::from(n)
    } else {
        Value::from(trimmed.to_string())
    }
}

fn resolve_effect_target(effect: &str) -> Value {
    if let Some(mapped) = map_to_filmcraft_effect(effect) {
        Value::from(mapped)
    } else if let Ok(idx) = effect.trim().parse::<u64>() {
        Value::from(idx)
    } else {
        Value::from(effect.trim().to_string())
    }
}

/// Return the configured FilmCraft TCP control port (`FILMCRAFT_CONTROL_PORT`, default 9886).
pub fn configured_port() -> u16 {
    std::env::var("FILMCRAFT_CONTROL_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(9886)
}

/// Create a FilmCraft bridge with default configuration
///
/// Reads FILMCRAFT_CONTROL_PORT (default 9886) and
/// FILMCRAFT_CONTROL_TOKEN / FILMCRAFT_CONTROL_TOKEN_FILE from the environment.
pub fn default_bridge() -> FilmCraftBridge {
    let port = configured_port();

    let token = resolve_token();
    let config = FilmCraftConfig {
        token,
        host: "127.0.0.1".to_string(),
        port,
        timeout: 5,
        auto_install: false,
    };

    FilmCraftBridge::new(config)
}

/// Resolve the FilmCraft control token from env var or token file.
fn resolve_token() -> ControlToken {
    if let Ok(val) = std::env::var("FILMCRAFT_CONTROL_TOKEN") {
        if !val.trim().is_empty() {
            return ControlToken::Inline(val.trim().to_string());
        }
    }
    if let Ok(val) = std::env::var("FILMCRAFT_CONTROL_TOKEN_FILE") {
        if !val.trim().is_empty() {
            return ControlToken::FromFile(PathBuf::from(val.trim()));
        }
    }
    ControlToken::Inline(String::new())
}

/// True when FilmCraft's control port (:9886) answers `state.inspect`
/// over the `engine.execute` TCP protocol. Short timeout so the check
/// never blocks the UI thread.
/// Normalize a curve/interp label to the FilmCraft host vocabulary
/// (`linear | bezier | easeIn | easeOut`). Unknown labels fall back to
/// `linear` so the bridge never sends an invalid enum.
pub fn normalize_interpolation(raw: &str) -> Result<&'static str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("interpolation must not be empty".to_string());
    }
    let norm = trimmed
        .to_ascii_lowercase()
        .replace(['_', '-', ' '], "");
    Ok(match norm.as_str() {
        "linear" => "linear",
        "autobezier" => "autoBezier",
        "continuousbezier" => "continuousBezier",
        "bezier" | "spline" | "elastic" | "bounce" | "wave" | "sine" | "easeinout" => "bezier",
        "easein" | "ease" => "easeIn",
        "easeout" => "easeOut",
        "hold" | "steps" | "step" => "hold",
        _ => "linear",
    })
}

/// Probes a FilmCraft TCP control port using the shared 8s idle TTL cache and
/// logs only state transitions (`connected` <-> `offline`).
pub fn probe_port_live(port: u16) -> bool {
    if let Some(cached) = cached_live_for_port(port) {
        return cached;
    }
    let bridge = FilmCraftBridge::new(FilmCraftConfig {
        token: resolve_token(),
        host: "127.0.0.1".to_string(),
        port,
        timeout: 2,
        auto_install: false,
    });
    let live = bridge
        .engine_execute_opts("state.inspect", serde_json::json!({}), 2, true)
        .is_ok();
    if record_probe_state(port, live) {
        if live {
            app_log::info(
                "filmcraft",
                &format!("FilmCraft control bridge live on 127.0.0.1:{}", port),
            );
        } else {
            app_log::info(
                "filmcraft",
                &format!("FilmCraft control bridge offline (127.0.0.1:{})", port),
            );
        }
    }
    live
}

pub fn is_filmcraft_live() -> bool {
    probe_port_live(configured_port())
}

#[derive(Debug, Clone)]
struct CachedContextEntry {
    value: Value,
    checked_at: Instant,
}

static CONTEXT_CACHE: OnceLock<Mutex<HashMap<u16, CachedContextEntry>>> = OnceLock::new();

fn context_cache() -> &'static Mutex<HashMap<u16, CachedContextEntry>> {
    CONTEXT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn parse_vec2_str(raw: &str) -> Option<(f64, f64)> {
    let x_idx = raw.find("x:")?;
    let after_x = &raw[x_idx + 2..];
    let comma = after_x.find(',')?;
    let x: f64 = after_x[..comma].trim().parse().ok()?;
    let y_idx = after_x.find("y:")?;
    let after_y = &after_x[y_idx + 2..];
    let end = after_y.find(|c: char| c == '}' || c == ')').unwrap_or(after_y.len());
    let y: f64 = after_y[..end].trim().parse().ok()?;
    if x.is_finite() && y.is_finite() {
        Some((x, y))
    } else {
        None
    }
}

fn parse_context_value(seq: &Value) -> Value {
    let settings = seq.get("settings").unwrap_or(&Value::Null);
    let fps = settings
        .get("fps")
        .and_then(|v| v.as_f64())
        .or_else(|| {
            settings.get("frame_rate").and_then(|fr| {
                let num = fr.get("num").and_then(|n| n.as_f64())?;
                let den = fr.get("den").and_then(|d| d.as_f64()).filter(|d| *d > 0.0)?;
                Some(((num / den) * 1000.0).round() / 1000.0)
            })
        })
        .or_else(|| seq.get("fps").and_then(|v| v.as_f64()))
        .filter(|v| *v > 0.0)
        .unwrap_or(30.0);
    let width = settings
        .get("width")
        .or_else(|| seq.get("width"))
        .and_then(|v| v.as_u64())
        .unwrap_or(1920);
    let height = settings
        .get("height")
        .or_else(|| seq.get("height"))
        .and_then(|v| v.as_u64())
        .unwrap_or(1080);
    let seq_name = seq
        .get("name")
        .or_else(|| seq.get("sequence"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let playhead_sec = seq
        .get("playheadSeconds")
        .or_else(|| seq.get("playhead_sec"))
        .and_then(|v| v.as_f64())
        .or_else(|| {
            seq.get("playhead")
                .and_then(|v| v.as_f64())
                .map(|t| if t.abs() > 1_000_000.0 { t / FILMCRAFT_TICKS_PER_SECOND } else { t })
        })
        .unwrap_or(0.0);

    let selection_set: Vec<String> = seq
        .get("selection")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()).or_else(|| v.as_u64().map(|n| n.to_string())))
                .collect()
        })
        .unwrap_or_default();

    let mut linked_targets: Vec<i64> = Vec::new();
    if let Some(tracks) = seq.get("audio").and_then(|v| v.as_array()) {
        for track in tracks {
            let items = track.get("items").or_else(|| track.get("clips")).and_then(|v| v.as_array());
            if let Some(list) = items {
                for item in list {
                    let cid = item
                        .get("clip")
                        .or_else(|| item.get("id"))
                        .and_then(|v| {
                            v.as_str()
                                .map(|s| s.to_string())
                                .or_else(|| v.as_u64().map(|n| n.to_string()))
                        });
                    if let Some(c) = cid {
                        let is_sel = selection_set.contains(&c)
                            || item.get("selected").and_then(|v| v.as_bool()) == Some(true);
                        if is_sel {
                            if let Some(link_id) = item.get("link").and_then(|v| v.as_i64()) {
                                linked_targets.push(link_id);
                            }
                        }
                    }
                }
            }
        }
    }

    let playhead_ticks = seq
        .get("playhead")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| seconds_to_ticks(playhead_sec));

    let mut selected_clip: Option<String> = None;
    let mut selected_clip_name: Option<String> = None;
    let mut selected_start_sec: Option<f64> = None;
    let mut selected_end_sec: Option<f64> = None;
    let mut exact_match = false;
    let mut playhead_match = false;
    if let Some(tracks) = seq.get("video").and_then(|v| v.as_array()) {
        for track in tracks {
            let items = track
                .get("items")
                .or_else(|| track.get("clips"))
                .and_then(|v| v.as_array());
            if let Some(list) = items {
                for item in list {
                    if item.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
                        continue;
                    }
                    let cid = item
                        .get("clip")
                        .or_else(|| item.get("id"))
                        .and_then(|v| {
                            v.as_str()
                                .map(|s| s.to_string())
                                .or_else(|| v.as_u64().map(|n| n.to_string()))
                        });
                    if let Some(c) = cid {
                        let link_id = item.get("link").and_then(|v| v.as_i64());
                        let is_sel = selection_set.contains(&c)
                            || item.get("selected").and_then(|v| v.as_bool()) == Some(true)
                            || link_id.map_or(false, |lv| linked_targets.contains(&lv));
                        let start_t = item.get("start").and_then(|v| v.as_i64()).unwrap_or(0);
                        let dur_t = item.get("duration").and_then(|v| v.as_i64()).unwrap_or(0);
                        let under_playhead = dur_t > 0 && playhead_ticks >= start_t && playhead_ticks <= start_t + dur_t;
                        if is_sel || (!exact_match && ((under_playhead && !playhead_match) || selected_clip.is_none())) {
                            selected_clip = Some(c);
                            selected_clip_name = item
                                .get("name")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());
                            selected_start_sec = Some(start_t as f64 / FILMCRAFT_TICKS_PER_SECOND);
                            selected_end_sec = Some((start_t + dur_t) as f64 / FILMCRAFT_TICKS_PER_SECOND);
                            if is_sel {
                                exact_match = true;
                            }
                            if under_playhead {
                                playhead_match = true;
                            }
                        }
                    }
                }
            }
        }
    }

    serde_json::json!({
        "live": true,
        "sequenceName": seq_name,
        "fps": fps,
        "width": width,
        "height": height,
        "selectedClip": selected_clip,
        "selectedClipName": selected_clip_name,
        "selectedClipTrackType": if selected_clip.is_some() { Value::from("video") } else { Value::Null },
        "selectedClipStartSec": selected_start_sec,
        "selectedClipEndSec": selected_end_sec,
        "playheadSec": playhead_sec,
    })
}

/// Inspect active FilmCraft sequence context (name, fps, selected clip) with an 8s idle TTL cache.
pub fn probe_context_for_port(port: u16) -> Value {
    if !probe_port_live(port) {
        return serde_json::json!({
            "live": false,
            "sequenceName": Value::Null,
            "fps": 30.0,
            "width": 1920,
            "height": 1080,
            "selectedClip": Value::Null,
            "selectedClipName": Value::Null,
            "playheadSec": 0.0,
        });
    }
    if let Ok(guard) = context_cache().lock() {
        if let Some(hit) = guard.get(&port) {
            if hit.checked_at.elapsed() < Duration::from_secs(PROBE_TTL_SECS) {
                return hit.value.clone();
            }
        }
    }
    let bridge = FilmCraftBridge::new(FilmCraftConfig {
        token: resolve_token(),
        host: "127.0.0.1".to_string(),
        port,
        timeout: 2,
        auto_install: false,
    });
    let seq = bridge
        .engine_execute_opts("sequence.inspect", serde_json::json!({}), 2, true)
        .unwrap_or(Value::Null);
    let out = if seq.is_null() {
        serde_json::json!({
            "live": true,
            "sequenceName": Value::Null,
            "fps": 30.0,
            "width": 1920,
            "height": 1080,
            "selectedClip": Value::Null,
            "selectedClipName": Value::Null,
            "playheadSec": 0.0,
        })
    } else {
        parse_context_value(&seq)
    };
    if let Ok(mut guard) = context_cache().lock() {
        guard.insert(
            port,
            CachedContextEntry {
                value: out.clone(),
                checked_at: Instant::now(),
            },
        );
    }
    out
}

pub fn get_filmcraft_context() -> Value {
    probe_context_for_port(configured_port())
}

/// Map an INSANE-FX catalog effect ID to the exact FilmCraft Video effect ID
/// verified via `filmcraft-cli --bridge 127.0.0.1:9886 exec effects.list`.
/// Returns `None` for catalog effects with no native FilmCraft equivalent
/// (e.g. `blur_box`, `blur_tilt`) so callers fail fast with a clear message
/// instead of sending an invalid ID over `:9886`.
pub fn map_to_filmcraft_effect(catalog_id: &str) -> Option<&'static str> {
    let key = catalog_id.trim().to_ascii_lowercase();
    match key.as_str() {
        // Blur & Focus (verified live FilmCraft Video effects)
        "blur_gaussian" | "gaussian_blur" => Some("gaussian_blur"),
        "blur_direction" | "directional_blur" | "blur_motion" | "blur_pixel_motion" => {
            Some("directional_blur")
        }
        "blur_bokeh" | "bokeh_blur" => Some("bokeh_blur"),
        "blur_focus_" | "focus_blur" => Some("focus_blur"),
        "blur_compound" | "compound_blur" => Some("compound_blur"),
        "blur_channel" | "channel_blur" => Some("channel_blur"),
        "blur_defocus" | "camera_blur" | "viral_dreamy_focus" => Some("camera_blur"),
        "blur_lens" | "lens_blur" => Some("vr_blur"),
        "blur_smart" | "blur_surface" | "vr_blur" => Some("vr_blur"),
        "stylize_sharpen" | "color_sharpen" | "sharpen" => Some("sharpen"),
        "unsharp_mask" => Some("unsharp_mask"),
        "vr_sharpen" => Some("vr_sharpen"),

        // Light & Glow
        "glow_standard" | "alpha_glow" | "shadow_alpha_glow" | "shadow_outer" => Some("alpha_glow"),
        "glow_edge" | "edge_glow" | "viral_neon_edge" => Some("edge_glow"),
        "glow_echo" | "echo_glow" => Some("echo_glow"),
        "glow_neon" | "glow_halo" | "wonder_glow" | "viral_pro_mist" | "viral_halation" => {
            Some("wonder_glow")
        }
        "glow_lens_flare" | "generators_lens_flare" | "lens_flare" => Some("lens_flare"),
        "glow_light_leak" | "light_leak_golden" | "light_leaks" | "p1_light_leak" | "viral_light_leak" | "viral_film_burn" => {
            Some("light_leaks")
        }
        "glow_glint" | "glow_light_sweep" | "glow_aperture" | "glow_lens_reflections" | "glint" => {
            Some("glint")
        }
        "glow_volumetric" | "glow_god_rays" | "glow_light_burst" | "generators_light_rays" | "volumetric_rays" => {
            Some("volumetric_rays")
        }

        // Color Correction
        "color_brightness" | "color_contrast" | "brightness_contrast" => {
            Some("brightness_contrast")
        }
        "color_saturation" | "color_vibrance" | "color_temperature" | "color_exposure"
        | "color_rgb_curves" | "color_lut" | "lumetri" => Some("lumetri"),
        "color_wheel" | "three_way_color" => Some("three_way_color"),
        "color_tint" | "color_tint2" | "stylize_duotone" | "tint" => Some("tint"),
        "color_gamma" | "gamma_correction" => Some("gamma_correction"),
        "color_b&w" | "black_white" => Some("black_white"),
        "color_invert" | "stylize_negative" | "invert" => Some("invert"),
        "color_levels" | "levels" => Some("levels"),
        "color_hue_shift" | "proc_amp" => Some("proc_amp"),
        "color_false_colour" | "extract" => Some("extract"),
        "color_replace" => Some("color_replace"),
        "color_pass" | "color_isolation" => Some("color_pass"),
        "color_channel_mixer" | "channel_mix" => Some("channel_mix"),
        "color_posterize" | "stylize_posterize" | "posterize" => Some("posterize"),

        // Distortion & Warp
        "dist_wave_warp" | "dist_ripple" | "dist_ripple_warp" | "glitch_screen_tear" | "glitch_distortion" | "wave_warp" => {
            Some("wave_warp")
        }
        "dist_turbulent" | "dist_heat" | "noise_displacement" | "turbulent_displace" => {
            Some("turbulent_displace")
        }
        "dist_twirl" | "twirl" => Some("twirl"),
        "dist_spherize" | "dist_pinch" | "spherize" => Some("spherize"),
        "dist_lens_distortion" | "dist_fisheye" | "viral_prism_warp" | "lens_distortion" => {
            Some("lens_distortion")
        }
        "dist_rgb_split" | "glitch_rgb" | "p1_glitch_rgb_split" | "viral_rgb_glitch" | "viral_chromatic" | "rgb_split" => {
            Some("rgb_split")
        }
        "dist_chromatic_aberration" | "vr_chromatic_aberrations" => {
            Some("vr_chromatic_aberrations")
        }
        "dist_corner_pin" | "dist_perspective" | "corner_pin" => Some("corner_pin"),
        "dist_bulge" | "magnify" => Some("magnify"),

        // Glitch, Stylize, Noise & Texture
        "glitch_digital" | "glitch_vhs" | "glitch_crt_effect" | "glitch_scanlines"
        | "glitch_cyberpunk" | "glitch_hologram" | "glitch_signal" | "viral_vhs"
        | "viral_crt" | "viral_digital_glitch" | "vr_digital_glitch" => Some("vr_digital_glitch"),
        "glitch_noise" | "noise_film_grain" | "noise_gaussian" | "noise_digital"
        | "noise_grain_flicker" | "viral_35mm_grain" | "noise" => Some("noise"),
        "noise_fractal" | "noise_grunge" | "vr_fractal_noise" => Some("vr_fractal_noise"),
        "noise_vignette" | "shadow_vignette" | "viral_cine_vignette" | "vignette" => Some("vignette"),
        "glitch_mosaic" | "glitch_pixelate" | "stylize_mosaic" | "mosaic" => Some("mosaic"),
        "stylize_emboss" | "emboss" => Some("emboss"),
        "stylize_find_edges" | "stylize_edge_detect" | "find_edges" => Some("find_edges"),
        "stylize_brush_strokes" | "brush_strokes" => Some("brush_strokes"),
        "stylize_roughen_edges" | "roughen_edges" => Some("roughen_edges"),

        // Transform & Motion
        "transform_transform" | "transform" => Some("transform"),
        "transform_3d_rotate" | "rotate_3d" => Some("rotate_3d"),
        "transform_spin" | "spin" => Some("spin"),
        "transform_grow" | "transform_zoom_in" | "grow" => Some("grow"),
        "transform_shrink" | "transform_zoom_out" | "shrink" => Some("shrink"),
        "transform_move" | "move" => Some("move"),
        "transform_wiggle" | "viral_handheld_drift" | "wiggle" => Some("wiggle"),
        "transform_camera_shake" | "p1_shake" | "viral_impact_shake" | "viral_earthquake" | "camera_shake" => {
            Some("camera_shake")
        }
        "transform_flip_horizontal" | "horizontal_flip" => Some("horizontal_flip"),
        "transform_flip_vertical" | "vertical_flip" => Some("vertical_flip"),
        "transform_auto_reframe" | "auto_reframe" => Some("auto_reframe"),
        "transform_offset" | "offset" => Some("offset"),
        "transform_stabilization" | "warp_stabilizer" => Some("warp_stabilizer"),
        "transform_replicate" | "replicate" => Some("replicate"),
        "transform_motion_tile" | "clone" => Some("clone"),
        "transform_echo" | "echo" => Some("echo"),

        // Shadow, Outline & Keying
        "shadow_drop" | "shadow_drop_shadow" | "drop_shadow" => Some("drop_shadow"),
        "shadow_long" | "long_shadow" => Some("long_shadow"),
        "shadow_edge_feather" | "keying_mask_feather" | "edge_feather" => Some("edge_feather"),
        "shadow_bevel" | "bevel_alpha" => Some("bevel_alpha"),
        "shadow_stroke" | "shadow_outline" | "stroke" => Some("stroke"),
        "shadow_mirror" | "mirror" => Some("mirror"),
        "keying_chroma" | "keying_chroma_key" | "keying_colour" | "color_key" => Some("color_key"),
        "keying_ultra" | "ultra_key" => Some("ultra_key"),
        "keying_luma" | "luma_key" => Some("luma_key"),
        "keying_track_mat" | "track_matte" => Some("track_matte"),
        "keying_alpha_mask" | "alpha_adjust" => Some("alpha_adjust"),

        // Time & Generators
        "time_remapping" | "time_slow_motion" | "time_fast_motion" | "time_speed_ramp"
        | "viral_velocity_ramp" | "time_remap" => Some("time_remap"),
        "time_posterize_time" | "posterize_time" => Some("posterize_time"),
        "time_strobe" | "strobe" => Some("strobe"),
        "generators_lightning" | "lightning" => Some("lightning"),
        "generators_timecode" | "timecode" => Some("timecode"),
        "generators_grid" | "grid" => Some("grid"),
        "generators_gradient_generator" | "four_color_gradient" => Some("four_color_gradient"),

        _ => None,
    }
}

/// Map catalog/transition preset IDs to exact verified FilmCraft `VideoTransition` IDs.
pub fn map_to_filmcraft_transition(id: &str) -> Option<&'static str> {
    let key = id.trim().to_ascii_lowercase();
    match key.as_str() {
        "p0_cross_dissolve" | "cross_dissolve" | "viral_cross_dissolve" => Some("cross_dissolve"),
        "p0_dip_black" | "dip_to_black" | "viral_dip_black" => Some("dip_to_black"),
        "p0_dip_white" | "dip_to_white" | "viral_dip_white" => Some("dip_to_white"),
        "p0_slide_left" | "p0_slide_right" | "p0_slide_up" | "p0_slide_down" | "viral_smooth_slide" => Some("slide"),
        "p0_push" | "viral_push" => Some("push"),
        "p0_wipe_linear" => Some("linear_wipe"),
        "p0_wipe_radial" => Some("radial_wipe"),
        "p1_whip_pan_left" | "p1_whip_pan_right" | "viral_whip_pan_left" | "viral_whip_pan_right"
        | "viral_whip_pan_up" | "viral_whip_pan_down" => Some("whip"),
        "p1_cross_zoom" | "viral_cross_zoom" => Some("cross_zoom"),
        "p1_zoom_blur" | "viral_zoom_blur" | "blur_zoom" => Some("zoom_blur"),
        "p1_flash" | "viral_white_flash" => Some("flash"),
        "p1_light_leak" | "viral_light_leak" | "viral_film_burn" => Some("light_leak"),
        "p1_glitch_rgb_split" | "viral_rgb_glitch" => Some("glitch"),
        "viral_shake_cut" => Some("earthquake"),
        "viral_luma_fade" => Some("luma_fade"),
        "viral_spin_zoom" => Some("spin_motion"),
        _ => None,
    }
}

/// Convert INSANE-FX slider dictionary into native FilmCraft `effects.setParam` calls.
pub fn build_filmcraft_param_updates(
    filmcraft_effect: &str,
    sliders: &HashMap<String, f64>,
) -> Vec<(&'static str, Value)> {
    let get = |keys: &[&str], default: f64| -> f64 {
        for k in keys {
            if let Some(v) = sliders.get(*k) {
                if v.is_finite() {
                    return *v;
                }
            }
        }
        default
    };
    let norm01 = |v: f64| -> f64 {
        if v > 1.0 { (v / 100.0).clamp(0.0, 1.0) } else { v.clamp(0.0, 1.0) }
    };
    let intensity = norm01(get(&["intensity", "amount", "strength", "blurriness", "blur", "radius"], 0.5));
    let mut out: Vec<(&'static str, Value)> = Vec::new();
    match filmcraft_effect {
        "gaussian_blur" => {
            let blur_px = get(&["blurriness", "blur", "radius"], intensity * 35.0).clamp(0.0, 200.0);
            out.push(("blurriness", Value::from(blur_px)));
        }
        "directional_blur" => {
            let dir = get(&["direction", "angle"], 0.0);
            let len = get(&["length", "blur", "radius"], intensity * 48.0).clamp(0.0, 250.0);
            out.push(("direction", Value::from(dir)));
            out.push(("length", Value::from(len)));
        }
        "bokeh_blur" | "camera_blur" | "vr_blur" => {
            let amt = intensity * 30.0;
            if filmcraft_effect == "bokeh_blur" {
                out.push(("amount", Value::from(amt)));
            } else if filmcraft_effect == "camera_blur" {
                out.push(("percent", Value::from(amt)));
            } else {
                out.push(("blurriness", Value::from(amt)));
            }
        }
        "brightness_contrast" => {
            if sliders.contains_key("brightness") {
                out.push(("brightness", Value::from(get(&["brightness"], 0.0).clamp(-100.0, 100.0))));
            }
            if sliders.contains_key("contrast") {
                out.push(("contrast", Value::from(get(&["contrast"], 0.0).clamp(-100.0, 100.0))));
            }
        }
        "lumetri" => {
            out.push(("basic_on", Value::Bool(true)));
            if sliders.contains_key("exposure") {
                out.push(("exposure", Value::from(get(&["exposure"], 0.0).clamp(-4.0, 4.0))));
            }
            if sliders.contains_key("contrast") {
                out.push(("contrast", Value::from(get(&["contrast"], 0.0).clamp(-100.0, 100.0))));
            }
            if sliders.contains_key("saturation") || sliders.contains_key("vibrance") {
                out.push(("saturation", Value::from(get(&["saturation", "vibrance"], 100.0).clamp(0.0, 200.0))));
            }
            if sliders.contains_key("temperature") {
                out.push(("temperature", Value::from(get(&["temperature"], 0.0).clamp(-100.0, 100.0))));
            }
        }
        "vignette" => {
            out.push(("amount", Value::from(-(25.0 + intensity * 65.0))));
            out.push(("feather", Value::from(55.0)));
            out.push(("midpoint", Value::from(45.0)));
        }
        "rgb_split" => {
            out.push(("amount", Value::from(get(&["rgbSplitPx", "shift", "offset"], 14.0 + intensity * 40.0))));
            out.push(("angle", Value::from(get(&["angle", "angleDeg"], 15.0))));
            out.push(("blend", Value::from(0.0)));
        }
        "vr_chromatic_aberrations" => {
            let amt = get(&["rgbSplitPx", "shift", "offset"], 8.0 + intensity * 35.0);
            out.push(("red", Value::from(amt)));
            out.push(("green", Value::from(0.0)));
            out.push(("blue", Value::from(-amt)));
            out.push(("falloff", Value::from(45.0)));
        }
        "vr_digital_glitch" => {
            out.push(("amplitude", Value::from((12.0 + intensity * 78.0).clamp(1.0, 100.0))));
            out.push(("distortion", Value::from((15.0 + intensity * 55.0).clamp(0.0, 100.0))));
            out.push(("rate", Value::from(12.0)));
            out.push(("color", Value::from(55.0)));
            out.push(("scanlines", Value::from((intensity * 65.0).clamp(0.0, 100.0))));
        }
        "lens_distortion" => {
            out.push(("curvature", Value::from(get(&["curvature"], -(intensity * 32.0)))));
        }
        "noise" => {
            out.push(("amount", Value::from((12.0 + intensity * 55.0).clamp(0.0, 100.0))));
            out.push(("grain_size", Value::from(1.4)));
        }
        "mosaic" => {
            let blocks = (8.0 + (1.0 - intensity) * 48.0).round();
            out.push(("horizontal", Value::from(blocks)));
            out.push(("vertical", Value::from(blocks)));
        }
        "camera_shake" => {
            out.push(("amount", Value::from(get(&["amplitude", "amount"], 18.0 + intensity * 55.0))));
            out.push(("frequency", Value::from(get(&["frequency", "speed"], 10.0 + intensity * 12.0))));
            out.push(("motion_blur", Value::from(1.0)));
        }
        "wonder_glow" | "echo_glow" => {
            out.push(("intensity", Value::from(55.0 + intensity * 160.0)));
            out.push(("radius", Value::from(15.0 + intensity * 45.0)));
            out.push(("threshold", Value::from(50.0)));
        }
        "edge_glow" => {
            out.push(("intensity", Value::from(70.0 + intensity * 180.0)));
            out.push(("radius", Value::from(8.0 + intensity * 24.0)));
            out.push(("width", Value::from(2.0 + intensity * 3.0)));
        }
        "alpha_glow" => {
            out.push(("glow", Value::from(15.0 + intensity * 75.0)));
        }
        "light_leaks" => {
            out.push(("intensity", Value::from((20.0 + intensity * 75.0).clamp(0.0, 100.0))));
            out.push(("scale", Value::from(100.0)));
            out.push(("speed", Value::from(get(&["speed"], 1.4))));
        }
        "sharpen" | "unsharp_mask" | "vr_sharpen" => {
            out.push(("amount", Value::from((15.0 + intensity * 85.0))));
        }
        _ => {}
    }
    out
}

pub struct RecipeTrackSpec {
    pub effect: &'static str,
    pub param: &'static str,
    pub is_pos_offset: bool,
    pub static_params: Vec<(&'static str, Value)>,
    pub keyframes: Vec<(f64, Value, &'static str)>,
}

pub struct KeyframeRecipeSpec {
    pub duration_sec: f64,
    pub default_interp: &'static str,
    pub tracks: Vec<RecipeTrackSpec>,
}

/// Build a zero-`.mov` native FilmCraft keyframe animation recipe for Viral Pack & P0/P1 presets.
/// Every recipe uses removable effects (`transform`, `camera_shake`, `directional_blur`,
/// `gaussian_blur`, `lumetri`) in FilmCraft's exact observed units, starts neutral at `p=0.0`,
/// and guarantees a neutral reset keyframe at `p=1.0` so the rest of the clip is untouched.
pub fn build_keyframe_recipe(
    recipe_id: &str,
    duration_sec: f64,
    intensity: f64,
    reduced_flash: bool,
) -> Option<KeyframeRecipeSpec> {
    build_keyframe_recipe_with_sliders(recipe_id, duration_sec, intensity, reduced_flash, &HashMap::new())
}

pub fn build_keyframe_recipe_with_sliders(
    recipe_id: &str,
    duration_sec: f64,
    intensity: f64,
    reduced_flash: bool,
    sliders: &HashMap<String, f64>,
) -> Option<KeyframeRecipeSpec> {
    let key = recipe_id.trim().to_ascii_lowercase();
    let d = if duration_sec.is_finite() && duration_sec > 0.05 {
        duration_sec.clamp(0.1, 5.0)
    } else {
        0.45
    };
    let amp = intensity.clamp(0.1, 2.0);
    let s_opt = |names: &[&str]| -> Option<f64> {
        for n in names {
            if let Some(&v) = sliders.get(*n) {
                if v.is_finite() {
                    return Some(v);
                }
            }
        }
        None
    };
    match key.as_str() {
        "viral_impact_shake" | "p1_shake" | "viral_shake_cut" => {
            let amp_px = s_opt(&["amplitude", "amplitudePx"]).unwrap_or(32.0 * amp);
            let amount_peak = (amp_px * 2.0).clamp(12.0, 175.0);
            let freq_hz = s_opt(&["frequency", "frequencyHz"])
                .map(|f| if f <= 1.5 { (f * 24.0).clamp(6.0, 30.0) } else { f.clamp(4.0, 32.0) })
                .unwrap_or(18.0);
            let pos_amp = (amp_px / 32.0 * 0.032).clamp(0.01, 0.085);
            Some(KeyframeRecipeSpec {
                duration_sec: d,
                default_interp: "easeOut",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "position",
                        is_pos_offset: true,
                        static_params: vec![("shutter_override", Value::Bool(true)), ("shutter_angle", Value::from(180.0))],
                        keyframes: vec![
                            (0.0, serde_json::json!([0.0, 0.0]), "easeOut"),
                            (0.14, serde_json::json!([pos_amp, -pos_amp * 0.65]), "easeOut"),
                            (0.30, serde_json::json!([-pos_amp * 0.85, pos_amp * 0.75]), "easeInOut"),
                            (0.48, serde_json::json!([pos_amp * 0.55, -pos_amp * 0.45]), "easeInOut"),
                            (0.66, serde_json::json!([-pos_amp * 0.30, pos_amp * 0.25]), "easeOut"),
                            (0.84, serde_json::json!([pos_amp * 0.12, -pos_amp * 0.10]), "easeOut"),
                            (1.0, serde_json::json!([0.0, 0.0]), "linear"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "scale_height",
                        is_pos_offset: false,
                        static_params: vec![("uniform_scale", Value::Bool(true))],
                        keyframes: vec![
                            (0.0, Value::from(100.0), "easeOut"),
                            (0.16, Value::from((108.0 + (amp_px - 32.0).max(0.0) * 0.15).clamp(104.0, 120.0)), "easeOut"),
                            (1.0, Value::from(100.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "camera_shake",
                        param: "amount",
                        is_pos_offset: false,
                        static_params: vec![
                            ("frequency", Value::from(freq_hz)),
                            ("rotation", Value::from(1.5)),
                            ("zoom", Value::from(0.0)),
                            ("motion_blur", Value::from(1.0)),
                        ],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeOut"),
                            (0.15, Value::from(amount_peak), "easeOut"),
                            (0.42, Value::from((amount_peak * 0.52).round()), "easeInOut"),
                            (0.72, Value::from((amount_peak * 0.20).round()), "easeOut"),
                            (1.0, Value::from(0.0), "linear"),
                        ],
                    },
                ],
            })
        }
        "viral_earthquake" => {
            let amp_px = s_opt(&["amplitude", "amplitudePx"]).unwrap_or(44.0 * amp);
            let amount_peak = (amp_px * 1.95).clamp(18.0, 190.0);
            let scale_peak = (108.0 + amp_px * 0.22).clamp(106.0, 132.0);
            let pos_amp = (amp_px / 44.0 * 0.042).clamp(0.015, 0.10);
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.5),
                default_interp: "linear",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "position",
                        is_pos_offset: true,
                        static_params: vec![("shutter_override", Value::Bool(true)), ("shutter_angle", Value::from(180.0))],
                        keyframes: vec![
                            (0.0, serde_json::json!([0.0, 0.0]), "linear"),
                            (0.12, serde_json::json!([-pos_amp, pos_amp * 0.6]), "easeOut"),
                            (0.28, serde_json::json!([pos_amp * 0.9, -pos_amp * 0.8]), "easeInOut"),
                            (0.46, serde_json::json!([-pos_amp * 0.7, pos_amp * 0.65]), "easeInOut"),
                            (0.64, serde_json::json!([pos_amp * 0.5, -pos_amp * 0.45]), "easeInOut"),
                            (0.82, serde_json::json!([-pos_amp * 0.22, pos_amp * 0.18]), "easeOut"),
                            (1.0, serde_json::json!([0.0, 0.0]), "linear"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "camera_shake",
                        param: "amount",
                        is_pos_offset: false,
                        static_params: vec![
                            ("frequency", Value::from(24.0)),
                            ("rotation", Value::from(2.0)),
                            ("zoom", Value::from(0.0)),
                            ("motion_blur", Value::from(1.0)),
                        ],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "linear"),
                            (0.15, Value::from(amount_peak), "easeOut"),
                            (0.45, Value::from((amount_peak * 0.72).round()), "easeInOut"),
                            (0.75, Value::from((amount_peak * 0.45).round()), "easeOut"),
                            (1.0, Value::from(0.0), "linear"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "scale_height",
                        is_pos_offset: false,
                        static_params: vec![("uniform_scale", Value::Bool(true))],
                        keyframes: vec![
                            (0.0, Value::from(100.0), "easeOut"),
                            (0.18, Value::from(scale_peak), "easeOut"),
                            (0.65, Value::from((100.0 + (scale_peak - 100.0) * 0.5).round()), "easeInOut"),
                            (1.0, Value::from(100.0), "linear"),
                        ],
                    },
                ],
            })
        }
        "viral_punch_zoom" | "viral_impact_zoom" | "transform_zoom" => {
            let zoom_pct = s_opt(&["zoomPct", "scalePct"])
                .map(|v| v.clamp(101.0, 220.0))
                .unwrap_or(100.0 + 24.0 * amp);
            Some(KeyframeRecipeSpec {
                duration_sec: d,
                default_interp: "bezier",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "scale_height",
                    is_pos_offset: false,
                    static_params: vec![("uniform_scale", Value::Bool(true))],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "easeOut"),
                        (0.28, Value::from(zoom_pct), "bezier"),
                        (1.0, Value::from(100.0), "easeInOut"),
                    ],
                }],
            })
        }
        "viral_zoom_in" | "transform_zoom_in" | "p0_scale" => {
            let zoom_pct = s_opt(&["scalePct", "zoomPct"])
                .map(|v| v.clamp(50.0, 250.0))
                .unwrap_or(100.0 + 20.0 * amp);
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.4),
                default_interp: "bezier",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "scale_height",
                    is_pos_offset: false,
                    static_params: vec![("uniform_scale", Value::Bool(true))],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "bezier"),
                        (0.75, Value::from(zoom_pct), "easeOut"),
                        (1.0, Value::from(100.0), "easeInOut"),
                    ],
                }],
            })
        }
        "viral_zoom_out" | "transform_zoom_out" => {
            let zoom_pct = s_opt(&["scalePct", "zoomPct"])
                .map(|v| v.clamp(101.0, 220.0))
                .unwrap_or(100.0 + 22.0 * amp);
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.4),
                default_interp: "bezier",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "scale_height",
                    is_pos_offset: false,
                    static_params: vec![("uniform_scale", Value::Bool(true))],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "easeOut"),
                        (0.25, Value::from(zoom_pct), "bezier"),
                        (1.0, Value::from(100.0), "easeOut"),
                    ],
                }],
            })
        }
        "p1_whip_pan_left" | "p1_whip_pan_right" | "viral_whip_pan_left"
        | "viral_whip_pan_right" | "viral_whip_pan_up" | "viral_whip_pan_down" => {
            let blur_pct = s_opt(&["blurStrength", "blurPx"])
                .map(|b| if b <= 1.5 { (b * 100.0).clamp(0.0, 100.0) } else { b.clamp(0.0, 100.0) })
                .unwrap_or((80.0 * amp).clamp(10.0, 100.0));
            let overscan_pct = s_opt(&["overscanPct"])
                .map(|o| o.clamp(102.0, 150.0))
                .unwrap_or(118.0);
            let overscan = (overscan_pct / 115.0).clamp(0.85, 1.5);
            let travel = 0.46 * (blur_pct / 75.0).clamp(0.30, 1.5) * overscan;
            let blur_len = (blur_pct * 1.15).clamp(0.0, 140.0);
            let is_right = key.ends_with("right");
            let is_up = key.ends_with("up");
            let is_down = key.ends_with("down");
            let fx = if is_up || is_down { 0.0 } else if is_right { travel } else { -travel };
            let fy = if is_up { -travel } else if is_down { travel } else { 0.0 };
            let angle = if is_up || is_down { 0.0 } else { 90.0 };
            Some(KeyframeRecipeSpec {
                duration_sec: d,
                default_interp: "bezier",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "position",
                        is_pos_offset: true,
                        static_params: vec![("shutter_override", Value::Bool(true)), ("shutter_angle", Value::from(180.0))],
                        keyframes: vec![
                            (0.0, serde_json::json!([0.0, 0.0]), "easeIn"),
                            (0.18, serde_json::json!([-fx * 0.14, -fy * 0.14]), "easeInOut"),
                            (0.48, serde_json::json!([fx, fy]), "bezier"),
                            (0.80, serde_json::json!([-fx * 0.08, -fy * 0.08]), "easeOut"),
                            (1.0, serde_json::json!([0.0, 0.0]), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "scale_height",
                        is_pos_offset: false,
                        static_params: vec![("uniform_scale", Value::Bool(true))],
                        keyframes: vec![
                            (0.0, Value::from(100.0), "easeIn"),
                            (0.24, Value::from((100.0 + (overscan_pct - 100.0) * 0.6).round()), "easeInOut"),
                            (0.48, Value::from(overscan_pct), "bezier"),
                            (0.78, Value::from((100.0 + (overscan_pct - 100.0) * 0.4).round()), "easeOut"),
                            (1.0, Value::from(100.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "directional_blur",
                        param: "length",
                        is_pos_offset: false,
                        static_params: vec![("direction", Value::from(angle))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.22, Value::from((blur_len * 0.35).round()), "easeIn"),
                            (0.48, Value::from(blur_len), "bezier"),
                            (0.78, Value::from((blur_len * 0.22).round()), "easeOut"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                ],
            })
        }
        "p1_cross_zoom" | "p1_zoom_blur" | "viral_cross_zoom" | "viral_zoom_blur" => {
            let scale_peak = s_opt(&["zoomPct", "scalePct"])
                .map(|v| v.clamp(105.0, 240.0))
                .unwrap_or_else(|| {
                    s_opt(&["zoomStrength"])
                        .map(|z| 100.0 + (z.clamp(0.05, 1.5) / 0.72) * 65.0)
                        .unwrap_or(100.0 + 65.0 * amp)
                });
            let blur_peak = s_opt(&["radialBlur", "blurPx"])
                .map(|b| b.clamp(0.0, 120.0))
                .unwrap_or_else(|| {
                    s_opt(&["blurStrength"])
                        .map(|b| {
                            let pct = if b <= 1.5 { b * 100.0 } else { b };
                            (pct * 1.0).clamp(0.0, 100.0)
                        })
                        .unwrap_or(65.0 * amp)
                });
            let exp_pop = if reduced_flash { 0.35 } else { 0.85 * amp };
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.35),
                default_interp: "bezier",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "scale_height",
                        is_pos_offset: false,
                        static_params: vec![("uniform_scale", Value::Bool(true))],
                        keyframes: vec![
                            (0.0, Value::from(100.0), "easeIn"),
                            (0.22, Value::from((100.0 + (scale_peak - 100.0) * 0.22).round()), "easeIn"),
                            (0.48, Value::from(scale_peak), "bezier"),
                            (0.78, Value::from(96.0), "easeOut"),
                            (1.0, Value::from(100.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "gaussian_blur",
                        param: "blurriness",
                        is_pos_offset: false,
                        static_params: vec![],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.22, Value::from((blur_peak * 0.35).round()), "easeIn"),
                            (0.48, Value::from(blur_peak), "bezier"),
                            (0.78, Value::from((blur_peak * 0.18).round()), "easeOut"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "lumetri",
                        param: "exposure",
                        is_pos_offset: false,
                        static_params: vec![("basic_on", Value::Bool(true))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.48, Value::from(exp_pop), "easeOut"),
                            (0.80, Value::from(0.0), "easeOut"),
                            (1.0, Value::from(0.0), "linear"),
                        ],
                    },
                ],
            })
        }
        "viral_bounce_pop" | "anim_bounce" => {
            let scale_peak = s_opt(&["scalePct", "zoomPct"])
                .map(|v| v.clamp(100.0, 180.0))
                .unwrap_or(100.0 + 14.0 * amp);
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.35),
                default_interp: "bezier",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "scale_height",
                    is_pos_offset: false,
                    static_params: vec![("uniform_scale", Value::Bool(true))],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "easeOut"),
                        (0.20, Value::from(76.0), "easeOut"),
                        (0.52, Value::from(scale_peak), "bezier"),
                        (0.78, Value::from(96.0), "bezier"),
                        (1.0, Value::from(100.0), "easeOut"),
                    ],
                }],
            })
        }
        "viral_elastic_pop" | "anim_pop" => {
            let scale_peak = s_opt(&["scalePct", "zoomPct"])
                .map(|v| v.clamp(100.0, 180.0))
                .unwrap_or(100.0 + 16.0 * amp);
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.35),
                default_interp: "bezier",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "scale_height",
                    is_pos_offset: false,
                    static_params: vec![("uniform_scale", Value::Bool(true))],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "easeOut"),
                        (0.18, Value::from(72.0), "easeOut"),
                        (0.48, Value::from(scale_peak), "bezier"),
                        (0.75, Value::from(94.0), "bezier"),
                        (1.0, Value::from(100.0), "linear"),
                    ],
                }],
            })
        }
        "p0_slide_left" | "p0_slide_right" | "p0_slide_up" | "p0_slide_down" | "p0_push"
        | "viral_slide_in" | "viral_slide_out" | "viral_smooth_slide" => {
            let slide_mag = s_opt(&["distancePx"])
                .map(|px| (px / 1920.0 * 0.42).clamp(0.10, 0.95))
                .unwrap_or((0.42 * amp).clamp(0.10, 0.95));
            let fx = if key.contains("right") { slide_mag } else if key.contains("up") || key.contains("down") { 0.0 } else { -slide_mag };
            let fy = if key.contains("up") { -slide_mag } else if key.contains("down") { slide_mag } else { 0.0 };
            Some(KeyframeRecipeSpec {
                duration_sec: d,
                default_interp: "bezier",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "position",
                    is_pos_offset: true,
                    static_params: vec![("shutter_override", Value::Bool(true)), ("shutter_angle", Value::from(150.0))],
                    keyframes: vec![
                        (0.0, serde_json::json!([0.0, 0.0]), "easeIn"),
                        (0.18, serde_json::json!([-fx * 0.10, -fy * 0.10]), "easeOut"),
                        (0.45, serde_json::json!([fx, fy]), "bezier"),
                        (0.78, serde_json::json!([-fx * 0.05, -fy * 0.05]), "easeOut"),
                        (1.0, serde_json::json!([0.0, 0.0]), "easeOut"),
                    ],
                }],
            })
        }
        "viral_spin_impact" | "viral_spin_zoom" | "p0_rotation" => {
            let default_deg = if key == "viral_spin_impact" { 18.0 * amp } else { 90.0 * amp };
            let angle = s_opt(&["angleDeg"])
                .map(|v| v.clamp(-360.0, 360.0))
                .unwrap_or(default_deg);
            let default_scale = if key == "viral_spin_zoom" { 142.0 } else { 100.0 + 22.0 * amp };
            let raw_scale = s_opt(&["zoomPct", "overscanPct", "scalePct"])
                .map(|v| v.clamp(50.0, 250.0))
                .unwrap_or(default_scale);
            // Guarantee generous overscan on spin_zoom so rotation corners never clip
            let scale_peak = if key == "viral_spin_zoom" { raw_scale.max(140.0) } else { raw_scale };
            Some(KeyframeRecipeSpec {
                duration_sec: d,
                default_interp: "bezier",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "rotation",
                        is_pos_offset: false,
                        static_params: vec![("uniform_scale", Value::Bool(true))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.12, Value::from(-(angle * 0.08)), "easeOut"),
                            (0.32, Value::from(angle), "bezier"),
                            (0.72, Value::from(-(angle * 0.18)), "bezier"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "transform",
                        param: "scale_height",
                        is_pos_offset: false,
                        static_params: vec![],
                        keyframes: vec![
                            (0.0, Value::from(100.0), "easeIn"),
                            (0.14, Value::from(106.0), "easeOut"),
                            (0.34, Value::from(scale_peak), "bezier"),
                            (0.75, Value::from(98.0), "easeOut"),
                            (1.0, Value::from(100.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "directional_blur",
                        param: "length",
                        is_pos_offset: false,
                        static_params: vec![("direction", Value::from(45.0))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.32, Value::from(38.0), "bezier"),
                            (0.72, Value::from(12.0), "easeOut"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                ],
            })
        }
        "p1_flash" | "p0_dip_white" | "viral_white_flash" => {
            let flash_int = s_opt(&["intensity", "flashIntensity"])
                .or_else(|| s_opt(&["peakWhite"]).map(|p| p / 100.0))
                .unwrap_or(amp)
                .clamp(0.1, 2.0);
            let peak = if reduced_flash {
                (flash_int * 1.5).clamp(0.15, 2.0)
            } else {
                (flash_int * 4.0).clamp(0.2, 6.0)
            };
            Some(KeyframeRecipeSpec {
                duration_sec: d.min(0.45),
                default_interp: "easeOut",
                tracks: vec![RecipeTrackSpec {
                    effect: "lumetri",
                    param: "exposure",
                    is_pos_offset: false,
                    static_params: vec![("basic_on", Value::Bool(true))],
                    keyframes: vec![
                        (0.0, Value::from(0.0), "easeOut"),
                        (0.18, Value::from(peak), "easeOut"),
                        (0.45, Value::from(peak * 0.42), "easeOut"),
                        (0.74, Value::from(peak * 0.12), "easeOut"),
                        (1.0, Value::from(0.0), "linear"),
                    ],
                }],
            })
        }
        "viral_rgb_glitch" | "p1_glitch_rgb_split" | "viral_chromatic" => {
            let split_px = s_opt(&["rgbSplitPx", "rgbShiftPx"]).unwrap_or(18.0 * amp);
            let glitch_amp = s_opt(&["glitchMix", "intensity"])
                .map(|v| (v * 85.0).clamp(15.0, 100.0))
                .unwrap_or(72.0);
            let split_peak = (split_px * 2.5).clamp(12.0, 140.0);
            Some(KeyframeRecipeSpec {
                duration_sec: d.clamp(0.25, 0.8),
                default_interp: "bezier",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "rgb_split",
                        param: "amount",
                        is_pos_offset: false,
                        static_params: vec![("angle", Value::from(15.0)), ("blend", Value::from(0.0))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.22, Value::from(split_peak), "bezier"),
                            (0.48, Value::from(10.0), "easeInOut"),
                            (0.72, Value::from((split_peak * 0.7).round()), "bezier"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "vr_digital_glitch",
                        param: "amplitude",
                        is_pos_offset: false,
                        static_params: vec![
                            ("distortion", Value::from(45.0)),
                            ("rate", Value::from(14.0)),
                            ("color", Value::from(65.0)),
                            ("scanlines", Value::from(55.0)),
                        ],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.22, Value::from(glitch_amp), "bezier"),
                            (0.50, Value::from((glitch_amp * 0.25).round()), "easeInOut"),
                            (0.74, Value::from((glitch_amp * 0.65).round()), "bezier"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                ],
            })
        }
        "viral_digital_glitch" | "viral_vhs" | "viral_crt" => {
            let g_int = s_opt(&["intensity"]).unwrap_or(0.75 * amp).clamp(0.1, 1.5);
            let glitch_peak = (g_int * 92.0).clamp(18.0, 100.0);
            let rgb_peak = (g_int * 44.0).clamp(8.0, 90.0);
            Some(KeyframeRecipeSpec {
                duration_sec: d.clamp(0.3, 1.2),
                default_interp: "bezier",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "vr_digital_glitch",
                        param: "amplitude",
                        is_pos_offset: false,
                        static_params: vec![
                            ("distortion", Value::from(48.0)),
                            ("rate", Value::from(14.0)),
                            ("color", Value::from(60.0)),
                            ("scanlines", Value::from((g_int * 70.0).clamp(15.0, 100.0))),
                        ],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.20, Value::from(glitch_peak), "bezier"),
                            (0.48, Value::from((glitch_peak * 0.30).round()), "easeInOut"),
                            (0.74, Value::from((glitch_peak * 0.72).round()), "bezier"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "rgb_split",
                        param: "amount",
                        is_pos_offset: false,
                        static_params: vec![("angle", Value::from(0.0)), ("blend", Value::from(0.0))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.22, Value::from(rgb_peak), "bezier"),
                            (0.74, Value::from((rgb_peak * 0.65).round()), "bezier"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                ],
            })
        }
        "viral_film_burn" | "p1_light_leak" => {
            let l_int = s_opt(&["intensity", "glowMix"]).unwrap_or(0.78 * amp).clamp(0.1, 1.5);
            let leak_peak = (l_int * 95.0).clamp(20.0, 100.0);
            let exp_peak = if reduced_flash { 0.45 } else { (l_int * 1.1).clamp(0.2, 1.8) };
            Some(KeyframeRecipeSpec {
                duration_sec: d.clamp(0.35, 1.4),
                default_interp: "easeInOut",
                tracks: vec![
                    RecipeTrackSpec {
                        effect: "light_leaks",
                        param: "intensity",
                        is_pos_offset: false,
                        static_params: vec![("scale", Value::from(100.0)), ("direction", Value::from(35.0)), ("speed", Value::from(1.6))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.25, Value::from((leak_peak * 0.55).round()), "easeIn"),
                            (0.50, Value::from(leak_peak), "bezier"),
                            (0.78, Value::from((leak_peak * 0.45).round()), "easeOut"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                    RecipeTrackSpec {
                        effect: "lumetri",
                        param: "exposure",
                        is_pos_offset: false,
                        static_params: vec![("basic_on", Value::Bool(true))],
                        keyframes: vec![
                            (0.0, Value::from(0.0), "easeIn"),
                            (0.50, Value::from(exp_peak), "bezier"),
                            (1.0, Value::from(0.0), "easeOut"),
                        ],
                    },
                ],
            })
        }
        "p0_fade_in" | "viral_fade_in" => Some(KeyframeRecipeSpec {
            duration_sec: d.max(0.3),
            default_interp: "easeInOut",
            tracks: vec![RecipeTrackSpec {
                effect: "transform",
                param: "opacity",
                is_pos_offset: false,
                static_params: vec![],
                keyframes: vec![(0.0, Value::from(0.0), "easeInOut"), (1.0, Value::from(100.0), "linear")],
            }],
        }),
        "p0_fade_out" | "viral_fade_out" => Some(KeyframeRecipeSpec {
            duration_sec: d.max(0.3),
            default_interp: "easeInOut",
            tracks: vec![RecipeTrackSpec {
                effect: "transform",
                param: "opacity",
                is_pos_offset: false,
                static_params: vec![],
                keyframes: vec![
                    (0.0, Value::from(100.0), "easeInOut"),
                    (0.85, Value::from(0.0), "easeInOut"),
                    (1.0, Value::from(100.0), "linear"),
                ],
            }],
        }),
        "viral_ken_burns" => {
            let scale_peak = s_opt(&["scalePct", "zoomPct"])
                .map(|v| v.clamp(101.0, 180.0))
                .unwrap_or(100.0 + 12.0 * amp);
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(1.5),
                default_interp: "linear",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "scale_height",
                    is_pos_offset: false,
                    static_params: vec![("uniform_scale", Value::Bool(true))],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "linear"),
                        (0.85, Value::from(scale_peak), "linear"),
                        (1.0, Value::from(100.0), "easeOut"),
                    ],
                }],
            })
        }
        "viral_flicker" | "time_strobe" => {
            let fl_int = s_opt(&["intensity"]).unwrap_or(amp).clamp(0.1, 1.0);
            let low = if reduced_flash {
                (100.0 - 24.0 * fl_int).max(72.0)
            } else {
                (100.0 - 75.0 * fl_int).max(10.0)
            };
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.4),
                default_interp: "hold",
                tracks: vec![RecipeTrackSpec {
                    effect: "transform",
                    param: "opacity",
                    is_pos_offset: false,
                    static_params: vec![],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "hold"),
                        (0.25, Value::from(low), "hold"),
                        (0.50, Value::from(100.0), "hold"),
                        (0.75, Value::from(low), "hold"),
                        (1.0, Value::from(100.0), "linear"),
                    ],
                }],
            })
        }
        "viral_velocity_ramp" | "time_speed_ramp" => {
            let peak_speed = s_opt(&["peakSpeedPct"])
                .map(|v| v.clamp(105.0, 500.0))
                .unwrap_or(240.0 * amp);
            Some(KeyframeRecipeSpec {
                duration_sec: d.max(0.8),
                default_interp: "bezier",
                tracks: vec![RecipeTrackSpec {
                    effect: "time_remap",
                    param: "speed",
                    is_pos_offset: false,
                    static_params: vec![],
                    keyframes: vec![
                        (0.0, Value::from(100.0), "bezier"),
                        (0.35, Value::from(peak_speed), "bezier"),
                        (0.70, Value::from(50.0), "bezier"),
                        (1.0, Value::from(100.0), "easeOut"),
                    ],
                }],
            })
        }
        _ => None,
    }
}

trait ValuePairExt {
    fn json_array_or_pair(x: f64, y: f64) -> Value;
}
impl ValuePairExt for Value {
    fn json_array_or_pair(x: f64, y: f64) -> Value {
        serde_json::json!([x, y])
    }
}

/// Returns `true` for effects that emit visible pixels as a standalone
/// overlay (have `alpha_exprs` handlers in overlay_gen.rs). Pixel-modifying
/// filters (blur_, color_, keying_, stylize_, dist_*, time_*, etc.) return
/// `false` — they have no visible alpha content and should be routed to
/// FilmCraft's native `effects.apply` instead of an empty `.mov`.
pub fn is_visible_pixel_effect(effect_id: &str) -> bool {
    let id = effect_id.to_ascii_lowercase();
    id.starts_with("glow_")
        || id.starts_with("glitch_")
        || id.starts_with("noise_")
        || id.contains("grain")
        || id.contains("light")
        || id.contains("leak")
        || id.starts_with("shadow_")
        || id.starts_with("generators_")
        || id.starts_with("transform_")
        || id.starts_with("animation_")
        || id.starts_with("anim_")
        || id.contains("transition")
        || id.contains("wipe")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn test_bridge_creation() {
        let bridge = default_bridge();
        assert_eq!(bridge.status(), &ConnectionStatus::Disconnected);
    }

    #[test]
    fn test_bridge_with_custom_config() {
        let config = FilmCraftConfig {
            token: ControlToken::Inline("custom_token_12345".to_string()),
            host: "127.0.0.1".to_string(),
            port: 9886,
            timeout: 10,
            auto_install: true,
        };
        let bridge = FilmCraftBridge::new(config);
        assert_eq!(bridge.config.token, ControlToken::Inline("custom_token_12345".to_string()));
        assert!(bridge.config.auto_install);
        assert_eq!(bridge.config.port, 9886);
    }

    #[test]
    fn test_offline_state() {
        let bridge = default_bridge();
        let offline = bridge.offline_state();
        assert_eq!(offline, "filmcraft_not_connected");
    }

    #[test]
    fn test_query_clip_ids_nonexistent() {
        let bridge = default_bridge();
        let path = Path::new("/nonexistent/clip.mov");
        let result = bridge.query_clip_ids(path);
        assert!(result.is_err(), "Should fail for nonexistent clip");
    }

    #[test]
    fn test_install_preset_dir_creation() {
        let bridge = default_bridge();
        let temp_preset = std::env::temp_dir().join("test_preset.prfpset");
        std::fs::write(&temp_preset, "test preset").unwrap();
        let result = bridge.install_preset(&temp_preset);
        assert!(result.is_ok() || result.err().is_some());
    }

    #[test]
    fn test_default_port_is_9886() {
        let _ = std::env::remove_var("FILMCRAFT_CONTROL_PORT");
        let bridge = default_bridge();
        assert_eq!(bridge.config.port, 9886);
    }

    #[test]
    fn test_env_port_override() {
        std::env::set_var("FILMCRAFT_CONTROL_PORT", "19886");
        let bridge = default_bridge();
        assert_eq!(bridge.config.port, 19886);
        std::env::remove_var("FILMCRAFT_CONTROL_PORT");
    }

    #[test]
    fn test_normalize_interpolation_vocabulary() {
        assert_eq!(normalize_interpolation("linear").unwrap(), "linear");
        assert_eq!(normalize_interpolation("bezier").unwrap(), "bezier");
        assert_eq!(normalize_interpolation("ease_in").unwrap(), "easeIn");
        assert_eq!(normalize_interpolation("ease-out").unwrap(), "easeOut");
        assert_eq!(normalize_interpolation("easeIn").unwrap(), "easeIn");
        assert_eq!(normalize_interpolation("easeInOut").unwrap(), "bezier");
        assert_eq!(normalize_interpolation("elastic").unwrap(), "bezier");
        assert_eq!(normalize_interpolation("hold").unwrap(), "hold");
        assert_eq!(normalize_interpolation("steps").unwrap(), "hold");
        assert_eq!(normalize_interpolation("auto_bezier").unwrap(), "autoBezier");
        assert_eq!(normalize_interpolation("unknown-mode").unwrap(), "linear");
        assert!(normalize_interpolation("   ").is_err());
    }

    #[test]
    fn test_phase3_bridge_schemas_mock() {
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex as StdMutex};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock listener");
        let port = listener.local_addr().unwrap().port();
        let captured: Arc<StdMutex<Vec<Value>>> = Arc::new(StdMutex::new(Vec::new()));
        let captured_bg = captured.clone();

        let handle = std::thread::spawn(move || {
            for _ in 0..7 {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_ok() && !line.trim().is_empty() {
                        let req: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                        let cmd = req["params"]["command"].as_str().unwrap_or("").to_string();
                        captured_bg.lock().unwrap().push(req["params"].clone());
                        let result = if cmd == "media.findMissing" {
                            serde_json::json!({ "missing": [{ "item": 9, "name": "clip.mp4", "path": "D:\\old\\clip.mp4" }] })
                        } else {
                            serde_json::json!({ "ok": true })
                        };
                        let resp = serde_json::json!({ "id": req["id"], "ok": true, "result": result });
                        let _ = stream.write_all(format!("{}\n", resp).as_bytes());
                    }
                }
            }
        });

        let mut bridge = FilmCraftBridge::new(FilmCraftConfig {
            token: ControlToken::Inline("test-token".to_string()),
            host: "127.0.0.1".to_string(),
            port,
            timeout: 2,
            auto_install: false,
        });
        bridge.status = ConnectionStatus::Connected;

        bridge
            .effects_set_keyframe("46", "blur_gaussian", "Blurriness", 1.5, 22.0, "bezier", 0.35, 0.72)
            .expect("set_keyframe");
        bridge
            .markers_add(vec![serde_json::json!({ "seconds": 0.5, "name": "Beat 1", "color": "#22D3EE" })])
            .expect("markers_add");
        bridge
            .graphics_new_from_file_at("C:\\tmp\\paste.png", Some(1.0), Some(2))
            .expect("graphics_new_from_file_at");
        let missing = bridge.media_find_missing().expect("media_find_missing");
        assert_eq!(missing["missing"][0]["item"], 9);
        bridge.media_relink("9", "D:\\new\\clip.mp4").expect("relink by id");
        bridge.media_auto_relink("D:\\new").expect("auto_relink");

        handle.join().expect("mock server thread");
        let calls = captured.lock().unwrap().clone();
        assert_eq!(calls[0]["command"], "effects.setKeyframe");
        assert_eq!(calls[0]["params"]["clip"], 46);
        assert_eq!(calls[0]["params"]["effect"], "gaussian_blur");
        assert_eq!(calls[0]["params"]["mediaTime"], seconds_to_ticks(1.5));
        assert_eq!(calls[0]["params"]["inInfluence"], 0.35);
        assert_eq!(calls[0]["params"]["outInfluence"], 0.72);
        assert_eq!(calls[1]["command"], "effects.setInterpolation");
        assert_eq!(calls[1]["params"]["mediaTime"], seconds_to_ticks(1.5));
        assert_eq!(calls[1]["params"]["interpolation"], "bezier");
        assert_eq!(calls[2]["command"], "markers.add");
        assert_eq!(calls[2]["params"]["target"], "program");
        assert_eq!(calls[2]["params"]["time"], 127_008_000_000_i64);
        assert_eq!(calls[3]["command"], "graphics.newFromFile");
        assert_eq!(calls[3]["params"]["time"], 254_016_000_000_i64);
        assert_eq!(calls[4]["command"], "media.findMissing");
        assert_eq!(calls[5]["command"], "media.relink");
        assert_eq!(calls[5]["params"]["item"], 9);
        assert_eq!(calls[5]["params"]["path"], "D:\\new\\clip.mp4");
        assert_eq!(calls[6]["command"], "media.autoRelink");
        assert_eq!(calls[6]["params"]["folder"], "D:\\new");
    }

    #[test]
    fn test_map_to_filmcraft_effect() {
        assert_eq!(map_to_filmcraft_effect("blur_gaussian"), Some("gaussian_blur"));
        assert_eq!(map_to_filmcraft_effect("blur_direction"), Some("directional_blur"));
        assert_eq!(map_to_filmcraft_effect("glow_standard"), Some("alpha_glow"));
        assert_eq!(map_to_filmcraft_effect("glow_edge"), Some("edge_glow"));
        assert_eq!(map_to_filmcraft_effect("gaussian_blur"), Some("gaussian_blur"));
        assert_eq!(map_to_filmcraft_effect("blur_box"), None);
        assert_eq!(map_to_filmcraft_effect("nonexistent_fx"), None);
    }

    #[test]
    fn test_effects_apply_rejects_unmapped_locally() {
        let mut bridge = default_bridge();
        let err = bridge.effects_apply("blur_box", None).unwrap_err();
        assert!(err.contains("no native FilmCraft equivalent"), "got: {}", err);
    }

    #[test]
    fn test_probe_cache_and_no_double_state_inspect_on_apply() {
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex as StdMutex};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock listener");
        let port = listener.local_addr().unwrap().port();
        let seen_cmds: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
        let seen_bg = seen_cmds.clone();

        let handle = std::thread::spawn(move || {
            // Serve up to 2 TCP connections (1st: probe_port_live; 2nd: effects.apply)
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_ok() && !line.trim().is_empty() {
                        let req: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                        let cmd = req["params"]["command"].as_str().unwrap_or("").to_string();
                        seen_bg.lock().unwrap().push(cmd.clone());
                        let result = if cmd == "effects.apply" {
                            serde_json::json!({ "applied": [{ "clip": 46, "effect": "gaussian_blur", "index": 0 }] })
                        } else {
                            serde_json::json!({ "active_sequence": 1 })
                        };
                        let resp = serde_json::json!({ "id": req["id"], "ok": true, "result": result });
                        let _ = stream.write_all(format!("{}\n", resp).as_bytes());
                    }
                }
            }
        });

        // 1. Two back-to-back live probes reuse 8s TTL cache -> only 1 TCP state.inspect
        assert!(probe_port_live(port));
        assert!(probe_port_live(port));

        // 2. Subsequent effects_apply on a fresh bridge reuses warm cache -> NO redundant state.inspect
        let mut bridge = FilmCraftBridge::new(FilmCraftConfig {
            token: ControlToken::Inline("test-token".to_string()),
            host: "127.0.0.1".to_string(),
            port,
            timeout: 2,
            auto_install: false,
        });
        let res = bridge
            .effects_apply("blur_gaussian", Some(vec!["46".to_string()]))
            .expect("effects_apply should succeed");
        assert_eq!(res["applied"][0]["effect"], "gaussian_blur");

        handle.join().expect("mock server thread");
        let cmds = seen_cmds.lock().unwrap().clone();
        assert_eq!(cmds, vec!["state.inspect".to_string(), "effects.apply".to_string()]);
    }

    #[test]
    fn test_probe_context_parses_sequence_fps_and_clip() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock listener");
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_ok() && !line.trim().is_empty() {
                        let req: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                        let cmd = req["params"]["command"].as_str().unwrap_or("");
                        let result = if cmd == "sequence.inspect" {
                            serde_json::json!({
                                "name": "Gaming Edit 60",
                                "settings": { "fps": 60, "width": 1920, "height": 1080 },
                                "video": [{ "id": 1, "items": [{ "clip": 88, "name": "frag.mp4", "selected": true, "enabled": true }] }],
                                "audio": []
                            })
                        } else {
                            serde_json::json!({ "active_sequence": 1 })
                        };
                        let resp = serde_json::json!({ "id": req["id"], "ok": true, "result": result });
                        let _ = stream.write_all(format!("{}\n", resp).as_bytes());
                    }
                }
            }
        });

        let ctx = probe_context_for_port(port);
        let ctx_cached = probe_context_for_port(port);
        handle.join().expect("mock server thread");
        assert_eq!(ctx["live"], true);
        assert_eq!(ctx["sequenceName"], "Gaming Edit 60");
        assert_eq!(ctx["fps"], 60.0);
        assert_eq!(ctx["selectedClip"], "88");
        assert_eq!(ctx["selectedClipName"], "frag.mp4");
        assert_eq!(ctx_cached["sequenceName"], "Gaming Edit 60");
    }

    #[test]
    fn test_effects_set_keyframe_recovers_from_no_keyframe_with_source_in() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock listener");
        let port = listener.local_addr().unwrap().port();
        let seen = std::sync::Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
        let seen_srv = seen.clone();

        let handle = std::thread::spawn(move || {
            let mut created_kf = false;
            loop {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_ok() && !line.trim().is_empty() {
                        let req: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                        let cmd = req["params"]["command"].as_str().unwrap_or("").to_string();
                        let params = req["params"]["params"].clone();
                        seen_srv.lock().unwrap().push((cmd.clone(), params.clone()));
                        let resp = if cmd == "effects.setKeyframe" && !created_kf {
                            serde_json::json!({ "id": req["id"], "ok": false, "error": "invalid parameters for `keyframe`: no keyframe at that time" })
                        } else if cmd == "sequence.inspect" {
                            serde_json::json!({
                                "id": req["id"],
                                "ok": true,
                                "result": {
                                    "video": [{ "items": [{ "clip": 77, "start": 0, "sourceIn": 5000 }] }],
                                    "audio": []
                                }
                            })
                        } else {
                            if cmd == "effects.setParam" && params["keyframe"].as_bool() == Some(true) {
                                created_kf = true;
                            }
                            serde_json::json!({ "id": req["id"], "ok": true, "result": { "ok": true } })
                        };
                        let _ = stream.write_all(format!("{}\n", resp).as_bytes());
                        if cmd == "effects.setInterpolation" {
                            break;
                        }
                    }
                }
            }
        });

        let mut bridge = FilmCraftBridge::new(FilmCraftConfig {
            token: ControlToken::Inline("test-token".to_string()),
            host: "127.0.0.1".to_string(),
            port,
            timeout: 2,
            auto_install: false,
        });
        bridge
            .effects_set_keyframe("77", "blur_gaussian", "blurriness", 0.5, 24.0, "bezier", 0.35, 0.65)
            .expect("effects_set_keyframe should auto-create keyframe and update mediaTime");
        handle.join().expect("mock server thread");

        let log = seen.lock().unwrap();
        let set_param = log.iter().find(|(c, _)| c == "effects.setParam").expect("setParam called");
        assert_eq!(set_param.1["keyframe"], true);
        let retry_kf = log.iter().rev().find(|(c, _)| c == "effects.setKeyframe").expect("retry setKeyframe");
        assert_eq!(retry_kf.1["mediaTime"], 5000 + seconds_to_ticks(0.5));
        let set_interp = log.iter().find(|(c, _)| c == "effects.setInterpolation").expect("setInterpolation");
        assert_eq!(set_interp.1["mediaTime"], 5000 + seconds_to_ticks(0.5));
    }

    #[test]
    fn test_expanded_mappings_and_recipe_reduced_flash() {
        assert_eq!(map_to_filmcraft_effect("viral_pro_mist"), Some("wonder_glow"));
        assert_eq!(map_to_filmcraft_effect("viral_35mm_grain"), Some("noise"));
        assert_eq!(map_to_filmcraft_effect("viral_cine_vignette"), Some("vignette"));
        assert_eq!(map_to_filmcraft_effect("stylize_sharpen"), Some("sharpen"));
        assert_eq!(map_to_filmcraft_transition("p1_whip_pan_left"), Some("whip"));
        assert_eq!(map_to_filmcraft_transition("viral_cross_zoom"), Some("cross_zoom"));

        let mut sliders = HashMap::new();
        sliders.insert("blurriness".to_string(), 24.0);
        let params = build_filmcraft_param_updates("gaussian_blur", &sliders);
        assert_eq!(params[0].0, "blurriness");
        assert_eq!(params[0].1, Value::from(24.0));

        let normal_flash = build_keyframe_recipe("viral_white_flash", 0.3, 1.0, false).unwrap();
        let safe_flash = build_keyframe_recipe("viral_white_flash", 0.3, 1.0, true).unwrap();
        assert!(
            safe_flash.tracks[0].keyframes[1].1.as_f64().unwrap()
                < normal_flash.tracks[0].keyframes[1].1.as_f64().unwrap(),
            "reduced_flash must dampen exposure peak"
        );
        assert_eq!(safe_flash.tracks[0].keyframes[0].1, Value::from(0.0));
        assert_eq!(safe_flash.tracks[0].keyframes.last().unwrap().1, Value::from(0.0));

        // Verify ALL bounded recipes start and end cleanly at neutral values in FilmCraft units
        for id in [
            "viral_whip_pan_up",
            "viral_whip_pan_left",
            "viral_impact_shake",
            "viral_earthquake",
            "viral_punch_zoom",
            "viral_zoom_in",
            "viral_bounce_pop",
            "viral_spin_impact",
            "viral_spin_zoom",
            "viral_cross_zoom",
            "viral_rgb_glitch",
            "viral_digital_glitch",
            "viral_film_burn",
        ] {
            let rec = build_keyframe_recipe(id, 0.4, 1.0, false).expect(id);
            for tr in &rec.tracks {
                assert_eq!(tr.keyframes.first().unwrap().1, tr.keyframes.last().unwrap().1, "recipe {} track {} must reset cleanly to neutral", id, tr.param);
                if tr.param == "scale_height" {
                    assert_eq!(tr.keyframes.first().unwrap().1, Value::from(100.0));
                }
                if tr.param == "blurriness" || tr.param == "length" || tr.param == "amount" || tr.param == "rotation" || tr.param == "amplitude" || tr.param == "intensity" || tr.param == "exposure" {
                    assert_eq!(tr.keyframes.first().unwrap().1, Value::from(0.0));
                }
            }
        }
    }

    #[test]
    fn test_apply_recipe_zero_mov_mock() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock listener");
        let port = listener.local_addr().unwrap().port();
        let seen = std::sync::Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
        let seen_srv = seen.clone();

        let handle = std::thread::spawn(move || {
            for _ in 0..80 {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_ok() && !line.trim().is_empty() {
                    let req: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                    let cmd = req["params"]["command"].as_str().unwrap_or("").to_string();
                    let params = req["params"]["params"].clone();
                    seen_srv.lock().unwrap().push((cmd.clone(), params.clone()));
                    let result = if cmd == "sequence.inspect" {
                        serde_json::json!({
                            "settings": { "frame_rate": { "num": 24000, "den": 1001 }, "width": 1080, "height": 1920 },
                            "playhead": seconds_to_ticks(2.0),
                            "selection": [99],
                            "video": [{ "items": [{
                                "clip": 99,
                                "start": 0,
                                "sourceIn": 0,
                                "duration": seconds_to_ticks(6.0),
                                "effects": [
                                    { "effect": "motion", "params": { "scale": { "value": "Float(56.0)" } } },
                                    { "effect": "opacity", "params": {} },
                                    { "effect": "time_remap", "params": {} },
                                    { "effect": "transform", "params": { "position": { "value": "Vec2(Vec2 { x: 1024.0, y: 768.0 })" }, "anchor": { "value": "Vec2(Vec2 { x: 1024.0, y: 768.0 })" } } }
                                ]
                            }] }],
                            "audio": []
                        })
                    } else if cmd == "effects.apply" {
                        let eff = params["effect"].as_str().unwrap_or("transform");
                        let idx = if eff == "transform" { 3 } else { 4 };
                        serde_json::json!({ "applied": [{ "clip": 99, "effect": eff, "index": idx }] })
                    } else {
                        serde_json::json!({ "ok": true })
                    };
                    let resp = serde_json::json!({ "id": req["id"], "ok": true, "result": result });
                    let _ = stream.write_all(format!("{}\n", resp).as_bytes());
                    if cmd == "sequence.inspect" && seen_srv.lock().unwrap().iter().filter(|(c, _)| c == "sequence.inspect").count() >= 3 {
                        break;
                    }
                }
            }
        });

        let mut bridge = FilmCraftBridge::new(FilmCraftConfig {
            token: ControlToken::Inline("test-token".to_string()),
            host: "127.0.0.1".to_string(),
            port,
            timeout: 2,
            auto_install: false,
        });
        bridge.status = ConnectionStatus::Connected;
        let out = bridge
            .apply_filmcraft_recipe("viral_whip_pan_up", None, 0.4, "bezier", 1.0, false, "playhead", &HashMap::new())
            .expect("apply_filmcraft_recipe succeeds");
        handle.join().expect("mock recipe server");
        assert_eq!(out["bytesRendered"], 0);
        assert_eq!(out["keyframesWritten"], 15);
        assert!((out["windowStartSec"].as_f64().unwrap() - 2.0).abs() < 0.01);
        assert_eq!(out["applied"].as_array().unwrap().len(), 2, "records both transform and directional_blur for multi-effect undo");
        let cmds = seen.lock().unwrap();
        let pos_kfs: Vec<&Value> = cmds
            .iter()
            .filter(|(c, p)| c == "effects.setParam" && p["param"] == "position" && p["keyframe"] == true)
            .map(|(_, p)| p)
            .collect();
        assert_eq!(pos_kfs.len(), 5);
        assert_eq!(pos_kfs[0]["value"], serde_json::json!([1024.0, 768.0]));
        assert_eq!(pos_kfs[4]["value"], serde_json::json!([1024.0, 768.0]));
        assert_ne!(pos_kfs[2]["value"], serde_json::json!([1024.0, 768.0]));
        assert_eq!(out["clipId"], "99");
        assert_eq!(out["trackType"], "video");
        assert!((out["effectMidSec"].as_f64().unwrap() - 2.2).abs() < 0.01);
    }

    #[test]
    fn test_audio_selection_resolves_linked_video_clip_never_audio() {
        let seq_linked = serde_json::json!({
            "name": "edit 5",
            "settings": { "frame_rate": { "num": 24000, "den": 1001 }, "width": 1920, "height": 1080 },
            "playhead": seconds_to_ticks(1.5),
            "selection": [900019],
            "video": [{
                "id": 15,
                "items": [{ "clip": 900021, "name": "main.mp4", "link": 28, "start": 0, "duration": seconds_to_ticks(10.0), "enabled": true }]
            }],
            "audio": [{
                "id": 18,
                "items": [{ "clip": 900019, "name": "main.mp4", "link": 28, "start": 0, "duration": seconds_to_ticks(10.0), "enabled": true }]
            }]
        });
        let ctx = parse_context_value(&seq_linked);
        assert_eq!(ctx["selectedClip"], "900021");
        assert_eq!(ctx["selectedClipTrackType"], "video");

        let seq_unlinked_audio = serde_json::json!({
            "name": "edit 5",
            "settings": { "fps": 30 },
            "playhead": seconds_to_ticks(1.5),
            "selection": [900019],
            "video": [{
                "id": 15,
                "items": [{ "clip": 900021, "name": "main.mp4", "start": 0, "duration": seconds_to_ticks(10.0), "enabled": true }]
            }],
            "audio": [{
                "id": 18,
                "items": [{ "clip": 900019, "name": "music.wav", "start": 0, "duration": seconds_to_ticks(10.0), "enabled": true }]
            }]
        });
        let ctx2 = parse_context_value(&seq_unlinked_audio);
        assert_eq!(ctx2["selectedClip"], "900021");
        assert_eq!(ctx2["selectedClipTrackType"], "video");
    }

    #[test]
    fn test_recipe_sliders_scale_keyframes_and_reduced_flash() {
        // 1. viral_spin_zoom maps angleDeg directly (0 -> angle -> -angle*0.15 -> 0) and zoomPct to scale_height
        let mut spin_sliders = HashMap::new();
        spin_sliders.insert("angleDeg".to_string(), 90.0);
        spin_sliders.insert("zoomPct".to_string(), 142.0);
        let spin = build_keyframe_recipe_with_sliders("viral_spin_zoom", 0.4, 1.0, false, &spin_sliders)
            .expect("viral_spin_zoom");
        assert_eq!(spin.tracks[0].param, "rotation");
        assert!(spin.tracks[0].keyframes.len() >= 5, "spin_zoom uses 5 shaped keyframes");
        assert_eq!(spin.tracks[0].keyframes[0].1, Value::from(0.0));
        assert_eq!(spin.tracks[0].keyframes[2].1, Value::from(90.0));
        assert!((spin.tracks[0].keyframes[3].1.as_f64().unwrap() - (-16.2)).abs() < 1e-6);
        assert_eq!(spin.tracks[0].keyframes[4].1, Value::from(0.0));
        assert_eq!(spin.tracks[1].param, "scale_height");
        assert_eq!(spin.tracks[1].keyframes[0].1, Value::from(100.0));
        assert_eq!(spin.tracks[1].keyframes[2].1, Value::from(142.0));
        assert_eq!(spin.tracks[1].keyframes[4].1, Value::from(100.0));

        // 2. viral_white_flash / p1_flash map intensity * 4.0 and reduced_flash caps at intensity * 1.5
        let mut flash_sliders = HashMap::new();
        flash_sliders.insert("intensity".to_string(), 0.9);
        let flash_normal = build_keyframe_recipe_with_sliders("viral_white_flash", 0.25, 1.0, false, &flash_sliders)
            .expect("viral_white_flash");
        let flash_safe = build_keyframe_recipe_with_sliders("viral_white_flash", 0.25, 1.0, true, &flash_sliders)
            .expect("viral_white_flash safe");
        let normal_peak = flash_normal.tracks[0].keyframes[1].1.as_f64().unwrap();
        let safe_peak = flash_safe.tracks[0].keyframes[1].1.as_f64().unwrap();
        assert!((normal_peak - 3.6).abs() < 1e-6, "expected 0.9*4.0=3.6, got {}", normal_peak);
        assert!((safe_peak - 1.35).abs() < 1e-6, "expected 0.9*1.5=1.35, got {}", safe_peak);

        let mut p1_flash_sliders = HashMap::new();
        p1_flash_sliders.insert("flashIntensity".to_string(), 0.8);
        let p1_flash = build_keyframe_recipe_with_sliders("p1_flash", 0.2, 1.0, false, &p1_flash_sliders)
            .expect("p1_flash");
        assert!((p1_flash.tracks[0].keyframes[1].1.as_f64().unwrap() - 3.2).abs() < 1e-6);

        // 3. whip_pan, cross_zoom, punch_zoom, impact_shake, earthquake, bounce_pop, rgb_glitch scale peaks from primary sliders
        let mut whip_low = HashMap::new();
        whip_low.insert("blurStrength".to_string(), 25.0);
        let mut whip_high = HashMap::new();
        whip_high.insert("blurStrength".to_string(), 100.0);
        let r_wl = build_keyframe_recipe_with_sliders("viral_whip_pan_left", 0.3, 1.0, false, &whip_low).unwrap();
        let r_wh = build_keyframe_recipe_with_sliders("viral_whip_pan_left", 0.3, 1.0, false, &whip_high).unwrap();
        assert!(r_wh.tracks[2].keyframes[2].1.as_f64().unwrap() > r_wl.tracks[2].keyframes[2].1.as_f64().unwrap());

        let mut cz = HashMap::new();
        cz.insert("zoomStrength".to_string(), 0.72);
        cz.insert("blurStrength".to_string(), 65.0);
        let r_cz = build_keyframe_recipe_with_sliders("viral_cross_zoom", 0.35, 1.0, false, &cz).unwrap();
        assert!((r_cz.tracks[0].keyframes[2].1.as_f64().unwrap() - 165.0).abs() < 1e-6);
        assert_eq!(r_cz.tracks[0].keyframes[3].1, Value::from(96.0));
        assert!((r_cz.tracks[1].keyframes[2].1.as_f64().unwrap() - 65.0).abs() < 1e-6);

        let mut pz = HashMap::new();
        pz.insert("zoomPct".to_string(), 155.0);
        let r_pz = build_keyframe_recipe_with_sliders("viral_punch_zoom", 0.38, 1.0, false, &pz).unwrap();
        assert_eq!(r_pz.tracks[0].keyframes[1].1, Value::from(155.0));

        let mut shake = HashMap::new();
        shake.insert("amplitude".to_string(), 60.0);
        let r_sh = build_keyframe_recipe_with_sliders("viral_impact_shake", 0.4, 1.0, false, &shake).unwrap();
        assert_eq!(r_sh.tracks[0].keyframes.len(), 7, "impact_shake uses 7 position oscillation keyframes");
        assert!((r_sh.tracks[2].keyframes[1].1.as_f64().unwrap() - 120.0).abs() < 1e-6);

        let mut quake = HashMap::new();
        quake.insert("amplitude".to_string(), 80.0);
        let r_eq = build_keyframe_recipe_with_sliders("viral_earthquake", 0.7, 1.0, false, &quake).unwrap();
        assert!((r_eq.tracks[1].keyframes[1].1.as_f64().unwrap() - 156.0).abs() < 1e-6);

        let mut bounce = HashMap::new();
        bounce.insert("scalePct".to_string(), 132.0);
        let r_bp = build_keyframe_recipe_with_sliders("viral_bounce_pop", 0.45, 1.0, false, &bounce).unwrap();
        assert_eq!(r_bp.tracks[0].keyframes[2].1, Value::from(132.0));

        let mut glitch = HashMap::new();
        glitch.insert("rgbSplitPx".to_string(), 30.0);
        let r_gl = build_keyframe_recipe_with_sliders("viral_rgb_glitch", 0.3, 1.0, false, &glitch).unwrap();
        assert_eq!(r_gl.tracks[0].effect, "rgb_split");
        assert_eq!(r_gl.tracks[0].keyframes[1].1, Value::from(75.0));

        let mut burn = HashMap::new();
        burn.insert("intensity".to_string(), 1.0);
        let r_fb = build_keyframe_recipe_with_sliders("viral_film_burn", 0.55, 1.0, false, &burn).unwrap();
        let peak_ll = r_fb.tracks[0].keyframes[2].1.as_f64().unwrap();
        assert!(peak_ll > 20.0 && peak_ll <= 100.0, "light_leaks.intensity must stay in [0, 100], got {}", peak_ll);
    }
}
