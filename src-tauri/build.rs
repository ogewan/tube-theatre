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

/// The short commit hash, for the version shown in Settings. Empty when the
/// source isn't a git checkout.
fn commit() -> String {
    std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|hash| hash.trim().to_string())
        .unwrap_or_default()
}

fn main() {
    println!("cargo:rustc-env=TT_COMMIT={}", commit());
    println!("cargo:rerun-if-changed=../.git/HEAD");
    println!("cargo:rerun-if-changed=../.git/refs/heads");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
