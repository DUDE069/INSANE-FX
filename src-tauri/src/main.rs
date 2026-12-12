// INSANE-FX Tauri v2 Application
// Pinned floating visual effects & asset drawer for NLEs

mod drag_out;
mod filmcraft_bridge;
mod lut_gen;
mod overlay_gen;
mod prfpset_gen;

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error running tauri application");
}