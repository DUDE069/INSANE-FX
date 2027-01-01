#!/usr/bin/env node
/**
 * Build Real Pre-Rendered Preview Pack (`.webm` VP9 + `preview_manifest.json`)
 *
 * Bakes genuine multi-clip A -> B transitions (using FFmpeg xfade / motion /
 * directional slide / zoom / spin / flash / glitch) and animated visual effects
 * from existing CC0 `public/scenes/*.webp` stills into `public/previews/`,
 * writing `public/previews/preview_manifest.json`.
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SCENES_DIR = path.join(ROOT, "public", "scenes");
const OUT_DIR = path.join(ROOT, "public", "previews");
const MANIFEST_PATH = path.join(OUT_DIR, "preview_manifest.json");
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

fs.mkdirSync(OUT_DIR, { recursive: true });

// Remove legacy ae_*.webm files if present
for (const f of fs.readdirSync(OUT_DIR)) {
  if (f.startsWith("ae_") && f.endsWith(".webm")) {
    fs.unlinkSync(path.join(OUT_DIR, f));
  }
}

const SCENE_MAP = {
  city_neon: path.join(SCENES_DIR, "city_neon.webp"),
  portrait: path.join(SCENES_DIR, "portrait_studio.webp"),
  street: path.join(SCENES_DIR, "city_street.webp"),
  highway: path.join(SCENES_DIR, "road_highway.webp"),
  fire: path.join(SCENES_DIR, "fire_flames.webp"),
  neon: path.join(SCENES_DIR, "neon_sign.webp"),
  forest: path.join(SCENES_DIR, "forest_path.webp"),
  abstract: path.join(SCENES_DIR, "abstract_light.webp"),
  ocean: path.join(SCENES_DIR, "ocean_wave.webp"),
  waterfall: path.join(SCENES_DIR, "waterfall.webp"),
};

// Real A->B transitions using FFmpeg xfade + motion filters
const TRANSITION_RECIPES = [
  { id: "p0_cross_dissolve", a: "forest", b: "ocean", xfade: "fade" },
  { id: "p0_dip_black", a: "city_neon", b: "street", xfade: "fadeblack" },
  { id: "p0_dip_white", a: "neon", b: "portrait", xfade: "fadewhite" },
  { id: "p0_slide_left", a: "highway", b: "city_neon", xfade: "slideleft" },
  { id: "p0_slide_right", a: "city_neon", b: "highway", xfade: "slideright" },
  { id: "p0_slide_up", a: "waterfall", b: "forest", xfade: "slideup" },
  { id: "p0_slide_down", a: "forest", b: "waterfall", xfade: "slidedown" },
  { id: "p0_push", a: "street", b: "neon", xfade: "smoothleft" },
  { id: "p0_wipe_linear", a: "ocean", b: "fire", xfade: "wipeleft" },
  { id: "p0_wipe_radial", a: "abstract", b: "city_neon", xfade: "radial" },
  { id: "viral_whip_pan_left", a: "highway", b: "city_neon", xfade: "smoothleft" },
  { id: "viral_whip_pan_right", a: "city_neon", b: "highway", xfade: "smoothright" },
  { id: "viral_whip_pan_up", a: "street", b: "neon", xfade: "smoothup" },
  { id: "viral_whip_pan_down", a: "neon", b: "street", xfade: "smoothdown" },
  { id: "p1_whip_pan_left", a: "highway", b: "street", xfade: "smoothleft" },
  { id: "p1_whip_pan_right", a: "street", b: "highway", xfade: "smoothright" },
  { id: "fc_smooth_zoom_in", a: "portrait", b: "city_neon", xfade: "zoomin" },
  { id: "fc_smooth_zoom_out", a: "city_neon", b: "portrait", xfade: "circleopen" },
  { id: "viral_cross_zoom", a: "street", b: "neon", xfade: "zoomin" },
  { id: "p1_cross_zoom", a: "street", b: "city_neon", xfade: "zoomin" },
  { id: "viral_zoom_blur", a: "neon", b: "highway", xfade: "zoomin" },
  { id: "p1_zoom_blur", a: "neon", b: "abstract", xfade: "zoomin" },
  { id: "fc_swish_rotation", a: "abstract", b: "city_neon", xfade: "circlecrop" },
  { id: "viral_spin_zoom", a: "abstract", b: "neon", xfade: "radial" },
  { id: "fc_exposure_dip", a: "city_neon", b: "portrait", xfade: "fadewhite" },
  { id: "viral_white_flash", a: "neon", b: "street", xfade: "fadewhite" },
  { id: "p1_flash", a: "highway", b: "neon", xfade: "fadewhite" },
  { id: "viral_luma_fade", a: "forest", b: "ocean", xfade: "dissolve" },
  { id: "viral_film_burn", a: "fire", b: "city_neon", xfade: "fadegrays" },
  { id: "p1_light_leak", a: "fire", b: "portrait", xfade: "fadewhite" },
  { id: "fc_match_cut_slide", a: "street", b: "highway", xfade: "slideleft" },
  { id: "viral_smooth_slide", a: "ocean", b: "waterfall", xfade: "slideright" },
  { id: "fc_lens_distortion_warp", a: "city_neon", b: "abstract", xfade: "squeezev" },
  { id: "viral_rgb_glitch", a: "neon", b: "city_neon", xfade: "pixelize" },
  { id: "p1_glitch_rgb_split", a: "city_neon", b: "neon", xfade: "pixelize" },
  { id: "viral_shake_cut", a: "highway", b: "fire", xfade: "horzopen" },
];

// Single-clip animated effect previews (tuned with snappy exponential decay & overshoot curves)
const EFFECT_RECIPES = [
  { id: "p0_scale", scene: "portrait", vf: "scale=480:270,zoompan=z='1+0.4*(1-exp(-on/6))':d=1:s=320x180:fps=24" },
  { id: "p0_rotation", scene: "abstract", vf: "scale=320:180,rotate='0.28*sin(2*PI*t/1.2)':fillcolor=black" },
  { id: "p0_fade_in", scene: "forest", vf: "scale=320:180,fade=t=in:st=0:d=0.6" },
  { id: "p0_fade_out", scene: "ocean", vf: "scale=320:180,fade=t=out:st=0.5:d=0.6" },
  { id: "p1_motion_blur", scene: "highway", vf: "scale=480:270,crop=320:180:x='mod(t*180,160)':y=45,gblur=sigma=1.6" },
  { id: "p1_shake", scene: "street", vf: "scale=384:216,crop=320:180:x='32+20*exp(-mod(t,0.7)*4.2)*sin(t*32)':y='18+14*exp(-mod(t,0.7)*4.2)*cos(t*38)'" },
  { id: "viral_prism_warp", scene: "neon", vf: "scale=320:180,lenscorrection=k1=0.25:k2=0.08,rgbashift=rh=4:bh=-4" },
  { id: "fc_beat_camera_shake", scene: "highway", vf: "scale=384:216,crop=320:180:x='32+24*exp(-mod(t,0.55)*5.0)*sin(t*36)':y='18+16*exp(-mod(t,0.55)*5.0)*cos(t*42)'" },
  { id: "viral_impact_shake", scene: "street", vf: "scale=384:216,crop=320:180:x='32+28*exp(-mod(t,0.6)*5.2)*sin(t*40)':y='18+18*exp(-mod(t,0.6)*5.2)*cos(t*46)'" },
  { id: "viral_earthquake", scene: "fire", vf: "scale=384:216,crop=320:180:x='32+26*exp(-mod(t,0.8)*3.0)*sin(t*42)':y='18+18*exp(-mod(t,0.8)*3.0)*cos(t*48)'" },
  { id: "viral_punch_zoom", scene: "portrait", vf: "scale=480:270,zoompan=z='1+0.34*exp(-mod(on,14)/4.5)*abs(sin(on/4.5))':d=1:s=320x180:fps=24" },
  { id: "viral_zoom_in", scene: "ocean", vf: "scale=480:270,zoompan=z='1+0.44*(1-exp(-on/5))':d=1:s=320x180:fps=24" },
  { id: "viral_zoom_out", scene: "waterfall", vf: "scale=480:270,zoompan=z='1+0.44*exp(-on/5)':d=1:s=320x180:fps=24" },
  { id: "viral_velocity_ramp", scene: "highway", vf: "scale=480:270,zoompan=z='1+0.32*(1-exp(-on/4.2))':d=1:s=320x180:fps=24" },
  { id: "viral_bounce_pop", scene: "portrait", vf: "scale=480:270,zoompan=z='1+0.26*(1-exp(-on/3.5))+0.09*exp(-on/6.5)*sin(on/2.1)':d=1:s=320x180:fps=24" },
  { id: "viral_elastic_pop", scene: "neon", vf: "scale=480:270,zoompan=z='1+0.24*(1-exp(-on/3.2))+0.11*exp(-on/7)*cos(on/1.9)':d=1:s=320x180:fps=24" },
  { id: "viral_flicker", scene: "city_neon", vf: "scale=320:180,eq=brightness='0.32*gt(sin(t*22),0.3)'" },
  { id: "viral_spin_impact", scene: "abstract", vf: "scale=320:180,rotate='0.30*exp(-mod(t,0.75)*3.8)*sin(2*PI*t/0.75)':fillcolor=black" },
  { id: "viral_ken_burns", scene: "forest", vf: "scale=480:270,zoompan=z='min(1.25,1+0.01*on)':d=1:s=320x180:fps=24" },
  { id: "viral_handheld_drift", scene: "portrait", vf: "scale=352:198,crop=320:180:x='16+10*sin(t*3.2)':y='9+6*cos(t*2.4)'" },
  { id: "fc_speed_ramp_expo_out", scene: "highway", vf: "scale=480:270,zoompan=z='1+0.30*(1-exp(-on/4.0))':d=1:s=320x180:fps=24" },
  { id: "fc_speed_ramp_overshoot", scene: "highway", vf: "scale=480:270,zoompan=z='1+0.24*(1-exp(-on/3.8))+0.08*exp(-on/7)*sin(on/2.0)':d=1:s=320x180:fps=24" },
  { id: "fc_speed_ramp_snappy", scene: "city_neon", vf: "scale=480:270,zoompan=z='1+0.32*(1-exp(-on/3.5))':d=1:s=320x180:fps=24" },
  { id: "fc_parallax_zoom", scene: "forest", vf: "scale=480:270,zoompan=z='min(1.3,1+0.012*on)':d=1:s=320x180:fps=24" },
  { id: "fc_deep_glow", scene: "neon", vf: "scale=320:180,eq=contrast=1.18:brightness=0.06:saturation=1.28" },
  { id: "viral_pro_mist", scene: "portrait", vf: "scale=320:180,gblur=sigma=0.9,eq=brightness=0.05:contrast=0.95:saturation=1.15" },
  { id: "viral_chromatic", scene: "city_neon", vf: "scale=320:180,rgbashift=rh=5:gh=0:bh=-5" },
  { id: "fc_halation", scene: "fire", vf: "scale=320:180,rgbashift=rh=4:gh=-1:bh=-3,eq=saturation=1.25" },
  { id: "viral_vhs", scene: "street", vf: "scale=320:180,rgbashift=rh=3:bh=-3,noise=alls=14:allf=t+u,eq=saturation=0.85:contrast=1.12" },
  { id: "viral_crt", scene: "neon", vf: "scale=320:180,drawgrid=w=320:h=4:t=1:c=black@0.42,rgbashift=rh=2:bh=-2" },
  { id: "viral_digital_glitch", scene: "city_neon", vf: "scale=328:180,crop=320:180:x='4+4*gt(sin(t*24),0.2)':y=0,rgbashift=rh=6:bh=-6,noise=alls=14:allf=t" },
  { id: "viral_35mm_grain", scene: "portrait", vf: "scale=320:180,noise=alls=14:allf=t+u,eq=contrast=1.08" },
  { id: "viral_cine_vignette", scene: "forest", vf: "scale=320:180,vignette=PI/3.2" },
  { id: "viral_neon_edge", scene: "neon", vf: "scale=320:180,edgedetect=mode=colormix:high=0.15,eq=saturation=1.5" },
  { id: "viral_dreamy_focus", scene: "portrait", vf: "scale=320:180,gblur=sigma=1.6,eq=brightness=0.05" },
  { id: "fc_film_grain_vignette", scene: "portrait", vf: "scale=320:180,noise=alls=12:allf=t+u,vignette=PI/3.5" },
  { id: "fc_focus_pull", scene: "portrait", vf: "scale=360:202,zoompan=z='1+0.08*sin(on/10)':d=1:s=320x180:fps=24,unsharp=5:5:1.2" },
  { id: "fc_twitch_strobe", scene: "city_neon", vf: "scale=320:180,rgbashift=rh=4:bh=-4,eq=brightness='0.3*gt(sin(t*24),0.5)'" },
  { id: "fc_turbulent_heat_displace", scene: "fire", vf: "scale=320:180,rgbashift=rh=2:bh=-2,eq=contrast=1.15:saturation=1.2" },
  { id: "fc_kinetic_slam", scene: "abstract", vf: "scale=320:180,drawbox=x=40:y=60:w=240:h=60:color=black@0.55:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='SLAM':fontcolor=white:fontsize=36:x=(w-text_w)/2:y=(h-text_h)/2:enable='gt(t,0.1)'" },
  { id: "fc_typewriter_glitch", scene: "city_neon", vf: "scale=320:180,drawbox=x=30:y=62:w=260:h=56:color=black@0.65:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/consola.ttf':text='TYPE_FX':fontcolor=#22D3EE:fontsize=28:x=(w-text_w)/2:y=(h-text_h)/2,rgbashift=rh=2:bh=-2" },
  { id: "fc_tracking_expand", scene: "forest", vf: "scale=320:180,drawbox=x=24:y=66:w=272:h=48:color=black@0.45:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='C I N E M A':fontcolor=white:fontsize=24:x=(w-text_w)/2:y=(h-text_h)/2" },
  { id: "fc_glow_flicker", scene: "neon", vf: "scale=320:180,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='NEON':fontcolor=#FDE047:fontsize=38:x=(w-text_w)/2:y=(h-text_h)/2,eq=brightness='0.25*gt(sin(t*18),0.2)'" },
];

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  previews: {},
};

let okCount = 0;

for (const tr of TRANSITION_RECIPES) {
  const inA = SCENE_MAP[tr.a] || SCENE_MAP.city_neon;
  const inB = SCENE_MAP[tr.b] || SCENE_MAP.highway;
  const outFile = `${tr.id}.webm`;
  const outPath = path.join(OUT_DIR, outFile);
  if (!fs.existsSync(outPath)) {
    const args = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-loop", "1", "-t", "0.8", "-i", inA,
      "-loop", "1", "-t", "0.8", "-i", inB,
      "-filter_complex",
      `[0:v]scale=320:180:force_original_aspect_ratio=increase,crop=320:180,fps=24,format=yuv420p[va];[1:v]scale=320:180:force_original_aspect_ratio=increase,crop=320:180,fps=24,format=yuv420p[vb];[va][vb]xfade=transition=${tr.xfade}:duration=0.45:offset=0.35[v]`,
      "-map", "[v]",
      "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-pix_fmt", "yuv420p", "-an",
      outPath,
    ];
    const res = spawnSync(FFMPEG, args, { windowsHide: true, encoding: "utf8" });
    if (res.status !== 0) {
      console.error(`Failed transition ${tr.id}: ${res.stderr}`);
      continue;
    }
  }
  manifest.previews[tr.id] = { src: outFile, kind: "webm", source: "cc0-xfade-pack" };
  okCount++;
}

for (const item of EFFECT_RECIPES) {
  const input = SCENE_MAP[item.scene] || SCENE_MAP.city_neon;
  const outFile = `${item.id}.webm`;
  const outPath = path.join(OUT_DIR, outFile);
  if (!fs.existsSync(outPath)) {
    const args = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-loop", "1", "-t", "1.2", "-i", input,
      "-vf", item.vf,
      "-r", "24",
      "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-pix_fmt", "yuv420p", "-an",
      outPath,
    ];
    const res = spawnSync(FFMPEG, args, { windowsHide: true, encoding: "utf8" });
    if (res.status !== 0) {
      console.error(`Failed effect ${item.id}: ${res.stderr}`);
      continue;
    }
  }
  manifest.previews[item.id] = { src: outFile, kind: "webm", source: "cc0-scene-pack" };
  okCount++;
}

fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
console.log(`Built ${okCount} pre-rendered .webm previews -> ${MANIFEST_PATH}`);
