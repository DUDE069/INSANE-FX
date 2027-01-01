//! Concat desktop editor JSON-RPC bridge (Phase 1 — verified against `jub0t/Concat`).
//!
//! Discovers a running Concat instance via `%APPDATA%\concat\automation.json`
//! (or `%LOCALAPPDATA%\concat\automation.json` / `CONCAT_AUTOMATION_JSON`),
//! authenticates with `{"jsonrpc":"2.0","id":1,"method":"auth","params":{"token":...}}`,
//! and invokes `project.list` / `media.import` / `edit.apply`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationListing {
    pub version: u32,
    pub address: String,
    pub token: String,
    #[serde(default)]
    pub pid: u32,
    #[serde(default)]
    pub concat: String,
    #[serde(default)]
    pub api_version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatStatus {
    pub live: bool,
    pub address: Option<String>,
    pub version: Option<String>,
    pub api_version: Option<String>,
    pub active_project: Option<String>,
    pub discovery_path: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatImportResult {
    pub imported: bool,
    pub project_path: Option<String>,
    pub file_path: String,
    pub message: String,
}

pub fn candidate_discovery_paths() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(explicit) = std::env::var("CONCAT_AUTOMATION_JSON") {
        let p = PathBuf::from(explicit.trim());
        if !explicit.trim().is_empty() {
            out.push(p);
        }
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        out.push(PathBuf::from(appdata).join("concat").join("automation.json"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        out.push(PathBuf::from(local).join("concat").join("automation.json"));
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        out.push(PathBuf::from(&home).join(".config").join("concat").join("automation.json"));
    }
    out
}

pub fn read_discovery_listing() -> Option<(PathBuf, AutomationListing)> {
    for path in candidate_discovery_paths() {
        if !path.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(listing) = serde_json::from_str::<AutomationListing>(&raw) else {
            continue;
        };
        if listing.version == 1 && !listing.address.trim().is_empty() {
            return Some((path, listing));
        }
    }
    None
}

fn rpc_exchange(
    reader: &mut BufReader<TcpStream>,
    writer: &mut TcpStream,
    id: u64,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    let mut line = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    line.push('\n');
    writer
        .write_all(line.as_bytes())
        .map_err(|e| format!("Concat write error: {}", e))?;
    writer.flush().map_err(|e| format!("Concat flush error: {}", e))?;

    loop {
        let mut resp_line = String::new();
        let n = reader
            .read_line(&mut resp_line)
            .map_err(|e| format!("Concat read error: {}", e))?;
        if n == 0 {
            return Err("Concat closed connection".to_string());
        }
        let trimmed = resp_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let val: Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("Invalid Concat JSON-RPC reply: {}", e))?;
        if val.get("id").is_none() {
            // Skip asynchronous notifications/events
            continue;
        }
        if let Some(err) = val.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("Concat RPC error");
            return Err(msg.to_string());
        }
        return Ok(val.get("result").cloned().unwrap_or(Value::Null));
    }
}

fn connect_authenticated(listing: &AutomationListing) -> Result<(BufReader<TcpStream>, TcpStream), String> {
    let addr: SocketAddr = listing
        .address
        .parse()
        .map_err(|e| format!("Invalid Concat address '{}': {}", listing.address, e))?;
    if !addr.ip().is_loopback() {
        return Err(format!("Refusing non-loopback Concat address: {}", addr));
    }
    let stream = TcpStream::connect_timeout(&addr, Duration::from_millis(800))
        .map_err(|e| format!("Concat offline at {}: {}", addr, e))?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut writer = stream.try_clone().map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(stream);
    let _ = rpc_exchange(&mut reader, &mut writer, 1, "auth", json!({ "token": listing.token }))?;
    Ok((reader, writer))
}

#[tauri::command]
pub fn concat_status() -> ConcatStatus {
    let Some((path, listing)) = read_discovery_listing() else {
        return ConcatStatus {
            live: false,
            address: None,
            version: None,
            api_version: None,
            active_project: None,
            discovery_path: None,
            reason: "Concat automation.json not found (open Concat or drag overlay directly)".to_string(),
        };
    };
    let disc_str = path.to_string_lossy().into_owned();
    match connect_authenticated(&listing) {
        Ok((mut reader, mut writer)) => {
            let projects = rpc_exchange(&mut reader, &mut writer, 2, "project.list", json!({})).ok();
            let active_project = projects
                .as_ref()
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|item| item.get("path").and_then(|p| p.as_str()))
                .map(|s| s.to_string());
            ConcatStatus {
                live: true,
                address: Some(listing.address),
                version: if listing.concat.is_empty() { None } else { Some(listing.concat) },
                api_version: if listing.api_version.is_empty() { None } else { Some(listing.api_version) },
                active_project,
                discovery_path: Some(disc_str),
                reason: "Concat JSON-RPC bridge connected".to_string(),
            }
        }
        Err(reason) => ConcatStatus {
            live: false,
            address: Some(listing.address),
            version: if listing.concat.is_empty() { None } else { Some(listing.concat) },
            api_version: if listing.api_version.is_empty() { None } else { Some(listing.api_version) },
            active_project: None,
            discovery_path: Some(disc_str),
            reason,
        },
    }
}

#[tauri::command]
pub fn concat_import_media(file_path: String, project_path: Option<String>) -> Result<ConcatImportResult, String> {
    if !Path::new(&file_path).is_file() {
        return Err(format!("Media file does not exist: {}", file_path));
    }
    let Some((_disc, listing)) = read_discovery_listing() else {
        return Ok(ConcatImportResult {
            imported: false,
            project_path: None,
            file_path: file_path.clone(),
            message: format!("Concat offline — file ready to drag into Concat bin: {}", file_path),
        });
    };
    let (mut reader, mut writer) = connect_authenticated(&listing)?;
    let target_project = match project_path {
        Some(p) if !p.trim().is_empty() => p,
        _ => {
            let projects = rpc_exchange(&mut reader, &mut writer, 2, "project.list", json!({}))?;
            projects
                .as_array()
                .and_then(|arr| arr.first())
                .and_then(|item| item.get("path").and_then(|p| p.as_str()))
                .map(|s| s.to_string())
                .ok_or_else(|| "No open/recent project found in Concat (`project.list` empty)".to_string())?
        }
    };
    let _ = rpc_exchange(
        &mut reader,
        &mut writer,
        3,
        "media.import",
        json!({ "path": target_project, "file": file_path }),
    )?;
    Ok(ConcatImportResult {
        imported: true,
        project_path: Some(target_project.clone()),
        file_path: file_path.clone(),
        message: format!("Imported into Concat project ({})", target_project),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn concat_json_rpc_auth_and_media_import_roundtrip() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();

        let srv = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut writer = stream.try_clone().unwrap();
            let mut reader = BufReader::new(stream);
            for expected in ["auth", "project.list", "media.import"] {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let req: Value = serde_json::from_str(line.trim()).unwrap();
                assert_eq!(req["method"], expected);
                let result = match expected {
                    "auth" => json!({ "ok": true }),
                    "project.list" => json!([{ "path": "D:\\Projects\\DemoConcat" }]),
                    "media.import" => json!({ "ok": true }),
                    _ => Value::Null,
                };
                let reply = json!({ "jsonrpc": "2.0", "id": req["id"], "result": result });
                writeln!(writer, "{}", reply).unwrap();
                writer.flush().unwrap();
            }
        });

        let listing = AutomationListing {
            version: 1,
            address: addr.to_string(),
            token: "test-token".to_string(),
            pid: 1234,
            concat: "0.2.7".to_string(),
            api_version: "0.2".to_string(),
        };
        let (mut reader, mut writer) = connect_authenticated(&listing).expect("connect & auth");
        let projects = rpc_exchange(&mut reader, &mut writer, 2, "project.list", json!({})).unwrap();
        let proj_path = projects[0]["path"].as_str().unwrap().to_string();
        assert_eq!(proj_path, "D:\\Projects\\DemoConcat");
        let imported = rpc_exchange(
            &mut reader,
            &mut writer,
            3,
            "media.import",
            json!({ "path": proj_path, "file": "C:\\tmp\\glow.mov" }),
        )
        .unwrap();
        assert_eq!(imported["ok"], true);
        srv.join().unwrap();
    }
}
