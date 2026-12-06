#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod db;
mod links;
mod purge;
mod remote;
mod settings;

use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Google refuses sign-in from browsers it sees as embedded. The macOS
/// webview is the Safari engine, so presenting as Safari is accurate.
const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

/// The app's own page, shown on launch and from the sidebar's Home button.
pub struct Home(pub tauri::Url);

/// The window only ever shows the app's home page, YouTube, and Google's
/// sign-in pages.
fn navigation_allowed(url: &tauri::Url) -> bool {
    match url.scheme() {
        "https" => url.host_str().is_some_and(|h| {
            commands::is_youtube_host(h)
                || h == "youtu.be"
                || h == "google.com"
                || h.ends_with(".google.com")
        }),
        // `tauri dev` serves the home page over local http; release builds don't.
        "http" => cfg!(debug_assertions),
        // tauri: (the home page), about:blank, blob: and similar.
        _ => true,
    }
}

/// When the caches were last cleared.
struct LastPurge(Mutex<Instant>);

/// Clears the webview's caches (not cookies or local storage) and restarts
/// the purge timer. False if there is no window or no platform support.
pub fn purge_now(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    if let Ok(mut last) = app.state::<LastPurge>().0.lock() {
        *last = Instant::now();
    }
    purge::purge_caches(&window)
}

/// Clears caches on the interval the user chose, checking once a minute so a
/// changed setting takes effect without a restart.
fn start_purge_timer(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        let minutes = app
            .state::<commands::CurrentSettings>()
            .0
            .lock()
            .map(|s| s.cache_purge_minutes)
            .unwrap_or(0);
        if minutes == 0 {
            continue;
        }
        let due = app
            .state::<LastPurge>()
            .0
            .lock()
            .map(|last| last.elapsed() >= Duration::from_secs(u64::from(minutes) * 60))
            .unwrap_or(false);
        if due {
            purge_now(&app);
        }
    });
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = db::open(&dir.join("tubetheatre.db"))?;
            app.manage(commands::CurrentSettings(Mutex::new(settings::load(&conn))));
            app.manage(commands::Db(Mutex::new(conn)));
            app.manage(LastPurge(Mutex::new(Instant::now())));
            app.manage(remote::Remote::new());

            let home = match &app.config().build.dev_url {
                Some(dev_url) if cfg!(dev) => dev_url.clone(),
                _ => "tauri://localhost".parse()?,
            };
            app.manage(Home(home));

            // Each script is injected into every page before the page's own
            // scripts; core.js decides whether the page is one of ours.
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Tube Theatre")
                .inner_size(1280.0, 800.0)
                .min_inner_size(640.0, 400.0)
                .user_agent(USER_AGENT)
                .initialization_script(include_str!("../inject/core.js"))
                .initialization_script(include_str!("../inject/sidebar.js"))
                .initialization_script(include_str!("../inject/tracker.js"))
                .initialization_script(include_str!("../inject/tweaks.js"))
                .initialization_script(include_str!("../inject/remote.js"))
                .initialization_script(include_str!("../inject/home.js"))
                .on_navigation(|url| {
                    let ok = navigation_allowed(url);
                    if !ok {
                        eprintln!("blocked navigation to {}", url.host_str().unwrap_or("?"));
                    }
                    ok
                })
                .build()?;

            // Start each session without whatever the last one left cached.
            purge_now(app.handle());
            start_purge_timer(app.handle().clone());
            remote::apply(app.handle(), false);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::add_link,
            commands::get_library,
            commands::get_videos,
            commands::remove_playlist,
            commands::remove_video,
            commands::sync_page,
            commands::report_progress,
            commands::get_overview,
            commands::get_resume,
            commands::go_home,
            commands::get_settings,
            commands::set_settings,
            commands::purge_caches,
            commands::get_remote_info,
            commands::new_remote_token,
            commands::remote_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tube Theatre");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_rules() {
        let ok = |u: &str| navigation_allowed(&u.parse().unwrap());
        assert!(ok("https://www.youtube.com/watch?v=x"));
        assert!(ok("https://accounts.google.com/signin"));
        assert!(ok("https://consent.youtube.com/"));
        assert!(ok("about:blank"));
        assert!(!ok("https://example.com/"));
        assert!(!ok("https://evilyoutube.com/"));
        assert!(!ok("https://google.com.evil.example/"));
        assert!(ok("tauri://localhost/"));
    }
}
