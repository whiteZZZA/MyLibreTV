fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "native_player_available", "native_player_start", "native_player_state", "native_player_stop",
        ]),
    )).expect("failed to prepare Tauri build");
}
