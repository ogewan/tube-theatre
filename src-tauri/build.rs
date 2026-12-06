// Declaring the commands here puts them behind Tauri's permission system,
// so only the origins listed in capabilities/ can call them.
const COMMANDS: &[&str] = &[
    "add_link",
    "get_library",
    "get_videos",
    "remove_playlist",
    "remove_video",
    "sync_page",
    "report_progress",
    "get_overview",
    "get_resume",
    "go_home",
    "get_settings",
    "set_settings",
    "purge_caches",
    "get_remote_info",
    "new_remote_token",
    "remote_state",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
