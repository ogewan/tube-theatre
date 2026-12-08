//! Commands the injected sidebar calls. Every command checks that the
//! caller is a youtube.com page, on top of the capability file.

use crate::{db, links, remote, settings};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Manager, State, Webview};

pub struct Db(pub Mutex<Connection>);

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub fn is_youtube_host(host: &str) -> bool {
    host == "youtube.com" || host.ends_with(".youtube.com")
}

/// Where the page calling a command lives.
#[derive(PartialEq)]
enum Origin {
    YouTube,
    /// The app's own home page.
    App,
}

fn origin(webview: &Webview) -> CmdResult<Origin> {
    let url = webview.url().map_err(err)?;
    match url.scheme() {
        "https" if url.host_str().is_some_and(is_youtube_host) => Ok(Origin::YouTube),
        "tauri" => Ok(Origin::App),
        // `tauri dev` serves the home page from a local http server.
        "http" if cfg!(debug_assertions) => Ok(Origin::App),
        _ => Err("This page may not control Tube Theatre.".into()),
    }
}

fn guard(webview: &Webview) -> CmdResult<()> {
    origin(webview).map(|_| ())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Added {
    playlist_id: i64,
    kind: &'static str,
    existed: bool,
    open_url: String,
}

#[tauri::command]
pub fn add_link(webview: Webview, db: State<Db>, url: String) -> CmdResult<Added> {
    guard(&webview)?;
    let link = links::parse(&url)?;
    let conn = db.0.lock().map_err(err)?;
    match link {
        links::Link::Playlist { list_id, video_id } => {
            let (playlist_id, existed) = db::add_playlist(&conn, &list_id).map_err(err)?;
            let open_url = match video_id {
                Some(v) => links::watch_url(&v, Some(&list_id)),
                None => links::playlist_url(&list_id),
            };
            Ok(Added {
                playlist_id,
                kind: "playlist",
                existed,
                open_url,
            })
        }
        links::Link::Video { video_id } => {
            let (playlist_id, existed) = db::add_single(&conn, &video_id).map_err(err)?;
            Ok(Added {
                playlist_id,
                kind: "singles",
                existed,
                open_url: links::watch_url(&video_id, None),
            })
        }
    }
}

#[tauri::command]
pub fn get_library(webview: Webview, db: State<Db>) -> CmdResult<Vec<db::PlaylistRow>> {
    guard(&webview)?;
    let conn = db.0.lock().map_err(err)?;
    db::library(&conn).map_err(err)
}

#[tauri::command]
pub fn get_videos(webview: Webview, db: State<Db>, playlist_id: i64) -> CmdResult<Vec<db::VideoRow>> {
    guard(&webview)?;
    let conn = db.0.lock().map_err(err)?;
    db::videos(&conn, playlist_id).map_err(err)
}

#[tauri::command]
pub fn remove_playlist(webview: Webview, db: State<Db>, playlist_id: i64) -> CmdResult<bool> {
    guard(&webview)?;
    let conn = db.0.lock().map_err(err)?;
    db::remove_playlist(&conn, playlist_id).map_err(err)
}

#[tauri::command]
pub fn remove_video(
    webview: Webview,
    db: State<Db>,
    playlist_id: i64,
    video_id: String,
) -> CmdResult<bool> {
    guard(&webview)?;
    let conn = db.0.lock().map_err(err)?;
    db::remove_video(&conn, playlist_id, &video_id).map_err(err)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSync {
    list_id: Option<String>,
    list_title: Option<String>,
    video_id: Option<String>,
    video_title: Option<String>,
    video_channel: Option<String>,
    #[serde(default)]
    items: Vec<db::SyncItem>,
}

/// The page reports what it shows; returns whether the library changed.
#[tauri::command]
pub fn sync_page(webview: Webview, db: State<Db>, page: PageSync) -> CmdResult<bool> {
    guard(&webview)?;
    if page.items.len() > 5000 {
        return Err("Too many items.".into());
    }
    let mut conn = db.0.lock().map_err(err)?;
    db::sync_page(
        &mut conn,
        page.list_id.as_deref(),
        page.list_title.as_deref(),
        page.video_id.as_deref(),
        page.video_title.as_deref(),
        page.video_channel.as_deref(),
        &page.items,
    )
    .map_err(err)
}

/// The video being played reports its position and time watched.
#[tauri::command]
pub fn report_progress(webview: Webview, db: State<Db>, report: db::ProgressReport) -> CmdResult<()> {
    if origin(&webview)? != Origin::YouTube {
        return Err("Only the player reports progress.".into());
    }
    if !db::is_day(&report.day) || !links::is_video_id(&report.video_id) {
        return Err("Malformed progress report.".into());
    }
    let mut conn = db.0.lock().map_err(err)?;
    db::report_progress(&mut conn, &report).map_err(err)
}

/// Metrics and play history for the home view. `today` is the viewer's
/// local date, YYYY-MM-DD.
#[tauri::command]
pub fn get_overview(webview: Webview, db: State<Db>, today: String) -> CmdResult<db::Overview> {
    guard(&webview)?;
    if !db::is_day(&today) {
        return Err("Malformed date.".into());
    }
    let conn = db.0.lock().map_err(err)?;
    db::overview(&conn, &today).map_err(err)
}

#[derive(Serialize)]
pub struct ResumePoint {
    position: f64,
    duration: f64,
}

#[tauri::command]
pub fn get_resume(webview: Webview, db: State<Db>, video_id: String) -> CmdResult<Option<ResumePoint>> {
    guard(&webview)?;
    let conn = db.0.lock().map_err(err)?;
    let point = db::resume_point(&conn, &video_id).map_err(err)?;
    Ok(point.map(|(position, duration)| ResumePoint { position, duration }))
}

/// Leaves YouTube and shows the app's home view, dropping YouTube's caches
/// on the way out.
#[tauri::command]
pub fn go_home(webview: Webview, home: State<crate::Home>) -> CmdResult<()> {
    guard(&webview)?;
    webview.navigate(home.0.clone()).map_err(err)?;
    crate::purge_now(webview.app_handle());
    Ok(())
}

/// Current settings, shared with the cache timer.
pub struct CurrentSettings(pub Mutex<settings::Settings>);

#[derive(Serialize)]
pub struct SettingsBundle {
    settings: settings::Settings,
    rules: Vec<settings::HideRule>,
    /// Shown in the Settings panel, e.g. "0.1.1 (a1b2c3d)".
    version: &'static str,
}

/// The package version plus the commit the build came from, when known.
const VERSION: &str = match option_env!("TT_COMMIT") {
    Some(commit) if !commit.is_empty() => concat!(env!("CARGO_PKG_VERSION"), " (", env!("TT_COMMIT"), ")"),
    _ => env!("CARGO_PKG_VERSION"),
};

#[tauri::command]
pub fn get_settings(webview: Webview, current: State<CurrentSettings>) -> CmdResult<SettingsBundle> {
    guard(&webview)?;
    let dir = webview.app_handle().path().app_data_dir().map_err(err)?;
    Ok(SettingsBundle {
        settings: current.0.lock().map_err(err)?.clone(),
        rules: settings::rules(&dir),
        version: VERSION,
    })
}

/// Replaces the settings; returns them as stored, after range checks.
#[tauri::command]
pub fn set_settings(
    webview: Webview,
    db: State<Db>,
    current: State<CurrentSettings>,
    settings: settings::Settings,
) -> CmdResult<settings::Settings> {
    guard(&webview)?;
    let clean = settings.sanitized();
    settings::save(&*db.0.lock().map_err(err)?, &clean).map_err(err)?;
    *current.0.lock().map_err(err)? = clean.clone();
    remote::apply(webview.app_handle(), false);
    Ok(clean)
}

/// Whether remote control is on, and the pairing code to give the extension.
#[tauri::command]
pub fn get_remote_info(webview: Webview) -> CmdResult<remote::Info> {
    guard(&webview)?;
    remote::info(webview.app_handle())
}

/// Replaces the pairing code and disconnects every paired remote.
#[tauri::command]
pub fn new_remote_token(webview: Webview, db: State<Db>) -> CmdResult<remote::Info> {
    guard(&webview)?;
    remote::replace_token(&*db.0.lock().map_err(err)?).map_err(err)?;
    remote::apply(webview.app_handle(), true);
    remote::info(webview.app_handle())
}

/// The page reports what it is playing, for connected remotes. Returns how
/// many remotes are connected so the page can report less often when none are.
#[tauri::command]
pub fn remote_state(webview: Webview, remote: State<remote::Remote>, state: serde_json::Value) -> CmdResult<usize> {
    guard(&webview)?;
    remote.publish_state(state);
    Ok(remote.client_count())
}

/// Clears web caches now. False where the platform doesn't support it.
#[tauri::command]
pub fn purge_caches(webview: Webview) -> CmdResult<bool> {
    guard(&webview)?;
    Ok(crate::purge_now(webview.app_handle()))
}

