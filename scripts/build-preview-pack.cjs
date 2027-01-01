#!/usr/bin/env node
/**
 * Build Pre-Rendered Preview Pack (`.webm` VP9 + `preview_manifest.json`)
 *
 * Uses existing CC0 `public/scenes/*.webp` stills + FFmpeg filters to bake
 * lightweight 320x180 looping `.webm` preview clips for the top-rated AE Essentials
 * and Viral presets into `public/previews/`, writing `public/previews/preview_manifest.json`.
 *
 * Zero custom WebGL/PixiJS shader code — pure pre-rendered media assets.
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

const SCENE_MAP = {
  city_neon: path.join(SCENES_DIR, "city_neon.webp"),
  portrait: path.join(SCENES_DIR, "portrait_studio.webp"),
  street: path.join(SCENES_DIR, "city_street.webp"),
  highway: path.join(SCENES_DIR, "road_highway.webp"),
  fire: path.join(SCENES_DIR, "fire_flames.webp"),
  neon: path.join(SCENES_DIR, "neon_sign.webp"),
  forest: path.join(SCENES_DIR, "forest_path.webp"),
  abstract: path.join(SCENES_DIR, "abstract_light.webp"),
};

// Lightweight pre-rendered VP9 clips for everyday AE & viral presets
const PREVIEW_RECIPES = [
  { id: "viral_whip_pan_left", scene: "highway", vf: "scale=640:360,crop=320:180:x='mod(t*420,320)':y=90,gblur=sigma=1.8" },
  { id: "viral_whip_pan_right", scene: "highway", vf: "scale=640:360,crop=320:180:x='320-mod(t*420,320)':y=90,gblur=sigma=1.8" },
  { id: "viral_whip_pan_up", scene: "city_neon", vf: "scale=640:360,crop=320:180:x=160:y='mod(t*240,180)',gblur=sigma=1.6" },
  { id: "viral_whip_pan_down", scene: "city_neon", vf: "scale=640:360,crop=320:180:x=160:y='180-mod(t*240,180)',gblur=sigma=1.6" },
  { id: "ae_smooth_zoom_in", scene: "portrait", vf: "scale=480:270,zoompan=z='min(1.5,1+0.025*on)':d=1:s=320x180:fps=24" },
  { id: "ae_smooth_zoom_out", scene: "portrait", vf: "scale=480:270,zoompan=z='max(1.0,1.5-0.025*on)':d=1:s=320x180:fps=24" },
  { id: "viral_cross_zoom", scene: "street", vf: "scale=480:270,zoompan=z='1+0.35*abs(sin(on/12))':d=1:s=320x180:fps=24" },
  { id: "viral_zoom_blur", scene: "neon", vf: "scale=480:270,zoompan=z='1+0.4*abs(sin(on/10))':d=1:s=320x180:fps=24,gblur=sigma=1.5" },
  { id: "ae_swish_rotation", scene: "abstract", vf: "scale=320:180,rotate='0.45*sin(2*PI*t/1.2)':fillcolor=black" },
  { id: "viral_spin_zoom", scene: "abstract", vf: "scale=320:180,rotate='0.35*sin(2*PI*t/1.2)':fillcolor=black,eq=contrast=1.1" },
  { id: "ae_exposure_dip", scene: "city_neon", vf: "scale=320:180,eq=brightness='0.45*pow(sin(PI*t/1.2),4)'" },
  { id: "viral_white_flash", scene: "neon", vf: "scale=320:180,eq=brightness='0.55*pow(sin(PI*t/0.9),6)'" },
  { id: "viral_luma_fade", scene: "forest", vf: "scale=320:180,fade=t=in:st=0:d=0.6,fade=t=out:st=0.7:d=0.6" },
  { id: "viral_film_burn", scene: "fire", vf: "scale=320:180,eq=saturation=1.4:brightness='0.25*sin(PI*t/1.2)'" },
  { id: "ae_match_cut_slide", scene: "street", vf: "scale=640:360,crop=320:180:x='160+120*sin(2*PI*t/1.2)':y=90" },
  { id: "viral_smooth_slide", scene: "street", vf: "scale=640:360,crop=320:180:x='160+100*sin(2*PI*t/1.2)':y=90" },
  { id: "ae_lens_distortion_warp", scene: "city_neon", vf: "scale=320:180,lenscorrection=k1=-0.22:k2=-0.06" },
  { id: "viral_prism_warp", scene: "neon", vf: "scale=320:180,lenscorrection=k1=0.25:k2=0.08,rgbashift=rh=4:bh=-4" },
  { id: "ae_beat_camera_shake", scene: "highway", vf: "scale=384:216,crop=320:180:x='32+18*sin(t*28)':y='18+12*cos(t*34)'" },
  { id: "viral_impact_shake", scene: "street", vf: "scale=384:216,crop=320:180:x='32+22*sin(t*32)':y='18+14*cos(t*38)'" },
  { id: "viral_handheld_drift", scene: "portrait", vf: "scale=352:198,crop=320:180:x='16+10*sin(t*3.2)':y='9+6*cos(t*2.4)'" },
  { id: "ae_speed_ramp_expo_out", scene: "highway", vf: "scale=480:270,zoompan=z='1+0.25*(1-exp(-on/6))':d=1:s=320x180:fps=24" },
  { id: "ae_speed_ramp_overshoot", scene: "highway", vf: "scale=480:270,zoompan=z='1+0.22*abs(sin(on/8))':d=1:s=320x180:fps=24" },
  { id: "ae_speed_ramp_snappy", scene: "city_neon", vf: "scale=480:270,zoompan=z='1+0.3*abs(sin(on/7))':d=1:s=320x180:fps=24" },
  { id: "ae_parallax_zoom", scene: "forest", vf: "scale=480:270,zoompan=z='min(1.3,1+0.012*on)':d=1:s=320x180:fps=24" },
  { id: "ae_deep_glow", scene: "neon", vf: "scale=320:180,eq=contrast=1.18:brightness=0.06:saturation=1.28" },
  { id: "viral_pro_mist", scene: "portrait", vf: "scale=320:180,gblur=sigma=0.9,eq=brightness=0.05:contrast=0.95:saturation=1.15" },
  { id: "viral_chromatic", scene: "city_neon", vf: "scale=320:180,rgbashift=rh=5:gh=0:bh=-5" },
  { id: "ae_halation", scene: "fire", vf: "scale=320:180,rgbashift=rh=4:gh=-1:bh=-3,eq=saturation=1.25" },
  { id: "viral_vhs", scene: "street", vf: "scale=320:180,rgbashift=rh=3:bh=-3,noise=alls=14:allf=t+u,eq=saturation=0.85:contrast=1.12" },
  { id: "viral_crt", scene: "neon", vf: "scale=320:180,drawgrid=w=320:h=4:t=1:c=black@0.42,rgbashift=rh=2:bh=-2" },
  { id: "ae_film_grain_vignette", scene: "portrait", vf: "scale=320:180,noise=alls=12:allf=t+u,vignette=PI/3.5" },
  { id: "ae_focus_pull", scene: "portrait", vf: "scale=360:202,zoompan=z='1+0.08*sin(on/10)':d=1:s=320x180:fps=24,unsharp=5:5:1.2" },
  { id: "ae_twitch_strobe", scene: "city_neon", vf: "scale=320:180,rgbashift=rh=4:bh=-4,eq=brightness='0.3*gt(sin(t*24),0.5)'" },
  { id: "ae_turbulent_heat_displace", scene: "fire", vf: "scale=320:180,rgbashift=rh=2:bh=-2,eq=contrast=1.15:saturation=1.2" },
  { id: "ae_kinetic_slam", scene: "abstract", vf: "scale=320:180,drawbox=x=40:y=60:w=240:h=60:color=black@0.55:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='SLAM':fontcolor=white:fontsize=36:x=(w-text_w)/2:y=(h-text_h)/2:enable='gt(t,0.1)'" },
  { id: "ae_typewriter_glitch", scene: "city_neon", vf: "scale=320:180,drawbox=x=30:y=62:w=260:h=56:color=black@0.65:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/consola.ttf':text='TYPE_FX':fontcolor=#22D3EE:fontsize=28:x=(w-text_w)/2:y=(h-text_h)/2,rgbashift=rh=2:bh=-2" },
  { id: "ae_tracking_expand", scene: "forest", vf: "scale=320:180,drawbox=x=24:y=66:w=272:h=48:color=black@0.45:t=fill,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='C I N E M A':fontcolor=white:fontsize=24:x=(w-text_w)/2:y=(h-text_h)/2" },
  { id: "ae_glow_flicker", scene: "neon", vf: "scale=320:180,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='NEON':fontcolor=#FDE047:fontsize=38:x=(w-text_w)/2:y=(h-text_h)/2,eq=brightness='0.25*gt(sin(t*18),0.2)'" },
];

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  previews: {},
};

let okCount = 0;
for (const item of PREVIEW_RECIPES) {
  const input = SCENE_MAP[item.scene] || SCENE_MAP.city_neon;
  const outFile = `${item.id}.webm`;
  const outPath = path.join(OUT_DIR, outFile);
  if (!fs.existsSync(outPath)) {
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-loop",
      "1",
      "-t",
      "1.2",
      "-i",
      input,
      "-vf",
      item.vf,
      "-r",
      "24",
      "-c:v",
      "libvpx-vp9",
      "-b:v",
      "0",
      "-crf",
      "34",
      "-pix_fmt",
      "yuv420p",
      "-an",
      outPath,
    ];
    const res = spawnSync(FFMPEG, args, { windowsHide: true, encoding: "utf8" });
    if (res.status !== 0) {
      console.error(`Failed ${item.id}: ${res.stderr}`);
      continue;
    }
  }
  manifest.previews[item.id] = {
    src: outFile,
    kind: "webm",
    source: "cc0-scene-pack",
  };
  okCount++;
}

fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
console.log(`Built ${okCount} pre-rendered .webm previews -> ${MANIFEST_PATH}`);
