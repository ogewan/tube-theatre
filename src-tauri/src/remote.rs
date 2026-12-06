//! Remote control over WebSocket, for the Chrome extension on another
//! machine on the same network.
//!
//! Off unless the user enables it. A client must send the pairing token as
//! its first message. Traffic is plain `ws://`, so this is for a trusted
//! home network only.
//!
//! Messages are JSON text frames:
//!
//! - client: `{"type":"hello","token":"…"}` first, then
//!   `{"type":"command","id":1,"name":"toggle", …}`
//! - server: `{"type":"welcome"}`, `{"type":"state", …}` whenever playback
//!   changes, and `{"type":"result","id":1,"ok":true,"data":…}` per command.

use crate::{commands, db, links, settings};
use futures_util::{SinkExt, StreamExt};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, watch};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

const TOKEN_KEY: &str = "remote_token";
const MAX_MESSAGE_BYTES: usize = 16 * 1024;
const MAX_CLIENTS: usize = 8;

pub struct Remote {
    /// Bumped to stop the running server and drop every client.
    generation: watch::Sender<u64>,
    states: broadcast::Sender<String>,
    last_state: Mutex<String>,
    clients: AtomicUsize,
    status: Mutex<Status>,
}

#[derive(Clone, Default)]
struct Status {
    /// Port the server is listening on, if it is.
    port: Option<u16>,
    error: Option<String>,
}

impl Remote {
    pub fn new() -> Self {
        Remote {
            generation: watch::channel(0).0,
            states: broadcast::channel(16).0,
            last_state: Mutex::new(json!({"type": "state", "page": "home"}).to_string()),
            clients: AtomicUsize::new(0),
            status: Mutex::new(Status::default()),
        }
    }

    pub fn client_count(&self) -> usize {
        self.clients.load(Ordering::Relaxed)
    }

    /// Records what the page says it is playing and tells every client if it changed.
    pub fn publish_state(&self, mut state: Value) {
        let Some(map) = state.as_object_mut() else {
            return;
        };
        map.insert("type".into(), json!("state"));
        let text = state.to_string();
        if text.len() > MAX_MESSAGE_BYTES {
            return;
        }
        let Ok(mut last) = self.last_state.lock() else {
            return;
        };
        if *last != text {
            *last = text.clone();
            let _ = self.states.send(text);
        }
    }
}

// ----------------------------------------------------------------- token

fn new_token() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("system random source");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The pairing token, created on first use.
pub fn token(conn: &Connection) -> rusqlite::Result<String> {
    let existing: Option<String> = conn
        .query_row("SELECT value FROM app_state WHERE key = ?1", [TOKEN_KEY], |r| r.get(0))
        .optional()?;
    match existing {
        Some(token) if token.len() == 32 => Ok(token),
        _ => replace_token(conn),
    }
}

pub fn replace_token(conn: &Connection) -> rusqlite::Result<String> {
    let token = new_token();
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![TOKEN_KEY, token],
    )?;
    Ok(token)
}

/// Compares without stopping at the first difference.
fn same_token(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ------------------------------------------------------------- lifecycle

/// This machine's address on the local network, for the pairing code.
/// Connecting a UDP socket sends nothing; it only picks the outgoing interface.
fn lan_address() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then(|| ip.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    enabled: bool,
    running: bool,
    port: u16,
    address: Option<String>,
    /// What the extension asks for: `ws://address:port/#token`.
    pairing_code: Option<String>,
    clients: usize,
    error: Option<String>,
}

pub fn info(app: &AppHandle) -> Result<Info, String> {
    let remote = app.state::<Remote>();
    let current = app
        .state::<commands::CurrentSettings>()
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let status = remote.status.lock().map_err(|e| e.to_string())?.clone();
    let address = lan_address();
    let pairing_code = if current.remote_enabled {
        let conn = app.state::<commands::Db>();
        let conn = conn.0.lock().map_err(|e| e.to_string())?;
        let token = token(&conn).map_err(|e| e.to_string())?;
        address
            .as_ref()
            .map(|ip| format!("ws://{ip}:{}/#{token}", current.remote_port))
    } else {
        None
    };
    Ok(Info {
        enabled: current.remote_enabled,
        running: status.port.is_some(),
        port: current.remote_port,
        address,
        pairing_code,
        clients: remote.client_count(),
        error: status.error,
    })
}

/// Starts, stops or restarts the server to match the current settings.
/// `force` restarts even if nothing changed (after a new token).
pub fn apply(app: &AppHandle, force: bool) {
    let remote = app.state::<Remote>();
    let wanted = app
        .state::<commands::CurrentSettings>()
        .0
        .lock()
        .ok()
        .and_then(|s| s.remote_enabled.then_some(s.remote_port));
    let running = remote.status.lock().ok().and_then(|s| s.port);
    if wanted == running && !force {
        return;
    }

    // Stop whatever is running.
    let generation = *remote.generation.borrow() + 1;
    let _ = remote.generation.send(generation);
    if let Ok(mut status) = remote.status.lock() {
        *status = Status::default();
    }

    let Some(port) = wanted else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let remote = app.state::<Remote>();
        let listener = match TcpListener::bind(("0.0.0.0", port)).await {
            Ok(listener) => listener,
            Err(error) => {
                if let Ok(mut status) = remote.status.lock() {
                    status.error = Some(format!("Could not listen on port {port}: {error}"));
                }
                return;
            }
        };
        if let Ok(mut status) = remote.status.lock() {
            status.port = Some(port);
        }
        let mut stop = remote.generation.subscribe();
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    if let Ok((stream, _)) = accepted {
                        tauri::async_runtime::spawn(serve_client(stream, app.clone(), generation));
                    }
                }
                changed = stop.changed() => {
                    if changed.is_err() || *stop.borrow() != generation {
                        break;
                    }
                }
            }
        }
    });
}

// ---------------------------------------------------------------- client

/// Counts a connected client for as long as it lives.
struct ClientSlot<'a>(&'a AtomicUsize);

impl Drop for ClientSlot<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Deserialize)]
struct Hello {
    #[serde(rename = "type")]
    kind: String,
    token: String,
}

#[derive(Deserialize)]
struct Command {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    id: Value,
    name: String,
    #[serde(flatten)]
    args: serde_json::Map<String, Value>,
}

async fn serve_client(stream: TcpStream, app: AppHandle, generation: u64) {
    let remote = app.state::<Remote>();
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE_BYTES))
        .max_frame_size(Some(MAX_MESSAGE_BYTES));
    let Ok(Ok(socket)) = tokio::time::timeout(
        Duration::from_secs(5),
        tokio_tungstenite::accept_async_with_config(stream, Some(config)),
    )
    .await
    else {
        return;
    };
    let (mut tx, mut rx) = socket.split();

    // The first message must be the pairing token.
    let hello = tokio::time::timeout(Duration::from_secs(5), rx.next()).await;
    let offered = match hello {
        Ok(Some(Ok(Message::Text(text)))) => serde_json::from_str::<Hello>(text.as_str())
            .ok()
            .filter(|h| h.kind == "hello")
            .map(|h| h.token),
        _ => None,
    };
    let expected = app
        .state::<commands::Db>()
        .0
        .lock()
        .ok()
        .and_then(|conn| token(&conn).ok());
    let paired = matches!((&offered, &expected), (Some(a), Some(b)) if same_token(a, b));
    if !paired {
        // Slow down guessing.
        tokio::time::sleep(Duration::from_secs(1)).await;
        let _ = tx
            .send(Message::text(json!({"type": "error", "error": "Wrong pairing code."}).to_string()))
            .await;
        let _ = tx.close().await;
        return;
    }

    if remote.clients.fetch_add(1, Ordering::Relaxed) >= MAX_CLIENTS {
        remote.clients.fetch_sub(1, Ordering::Relaxed);
        let _ = tx
            .send(Message::text(json!({"type": "error", "error": "Too many remotes connected."}).to_string()))
            .await;
        return;
    }
    let _slot = ClientSlot(&remote.clients);

    let mut states = remote.states.subscribe();
    let mut stop = remote.generation.subscribe();
    let welcome = json!({"type": "welcome", "app": "Tube Theatre", "version": env!("CARGO_PKG_VERSION")});
    let current = remote.last_state.lock().map(|s| s.clone()).unwrap_or_default();
    if tx.send(Message::text(welcome.to_string())).await.is_err()
        || tx.send(Message::text(current)).await.is_err()
    {
        return;
    }
    // Ask the page for a fresh report so the remote doesn't start from a stale one.
    let _ = send_to_page(&app, json!({ "name": "report" }));

    loop {
        tokio::select! {
            incoming = rx.next() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    let reply = match serde_json::from_str::<Command>(text.as_str()) {
                        Ok(cmd) if cmd.kind == "command" => {
                            let id = cmd.id.clone();
                            match run_command(&app, cmd) {
                                Ok(data) => json!({"type": "result", "id": id, "ok": true, "data": data}),
                                Err(error) => json!({"type": "result", "id": id, "ok": false, "error": error}),
                            }
                        }
                        _ => json!({"type": "error", "error": "Unrecognised message."}),
                    };
                    if tx.send(Message::text(reply.to_string())).await.is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {} // pings are answered by the library
            },
            state = states.recv() => match state {
                Ok(text) => {
                    if tx.send(Message::text(text)).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => break,
            },
            changed = stop.changed() => {
                if changed.is_err() || *stop.borrow() != generation {
                    let _ = tx.close().await;
                    break;
                }
            }
        }
    }
}

// -------------------------------------------------------------- commands

/// Commands the page carries out itself (see inject/remote.js).
const PAGE_COMMANDS: &[&str] = &["play", "pause", "toggle", "next", "prev", "seek", "seekBy", "volume", "mute"];

fn number(args: &serde_json::Map<String, Value>, key: &str) -> Result<f64, String> {
    args.get(key)
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("\"{key}\" must be a number."))
}

fn text<'a>(args: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

/// Hands a command to the page. Only checked values are put into the script.
fn send_to_page(app: &AppHandle, command: Value) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("The player window is closed.")?;
    let script = format!("window.__tt && window.__tt.remote && window.__tt.remote({command});");
    window.eval(script).map_err(|e| e.to_string())
}

fn poisoned<T>(error: std::sync::PoisonError<T>) -> String {
    error.to_string()
}

fn run_command(app: &AppHandle, cmd: Command) -> Result<Value, String> {
    let name = cmd.name.as_str();
    let args = &cmd.args;

    if PAGE_COMMANDS.contains(&name) {
        let mut command = json!({ "name": name });
        match name {
            "seek" | "seekBy" | "volume" => command["value"] = json!(number(args, "value")?),
            "mute" => command["value"] = json!(args.get("value").and_then(Value::as_bool).unwrap_or(true)),
            _ => {}
        }
        send_to_page(app, command)?;
        return Ok(Value::Null);
    }

    match name {
        "open" => {
            let video_id = text(args, "videoId").filter(|v| links::is_video_id(v));
            let list_id = text(args, "listId").filter(|l| links::is_list_id(l));
            let url = match (video_id, list_id) {
                (Some(video), list) => links::watch_url(video, list),
                (None, Some(list)) => links::playlist_url(list),
                (None, None) => return Err("Nothing to open.".into()),
            };
            send_to_page(app, json!({ "name": "open", "url": url }))?;
            Ok(Value::Null)
        }
        "home" => {
            let window = app.get_webview_window("main").ok_or("The player window is closed.")?;
            window
                .navigate(app.state::<crate::Home>().0.clone())
                .map_err(|e| e.to_string())?;
            crate::purge_now(app);
            Ok(Value::Null)
        }
        "getLibrary" => {
            let db = app.state::<commands::Db>();
            let conn = db.0.lock().map_err(poisoned)?;
            serde_json::to_value(db::library(&conn).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
        }
        "getVideos" => {
            let playlist_id = number(args, "playlistId")? as i64;
            let db = app.state::<commands::Db>();
            let conn = db.0.lock().map_err(poisoned)?;
            serde_json::to_value(db::videos(&conn, playlist_id).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
        }
        "getToggles" => {
            let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let current = app.state::<commands::CurrentSettings>();
            let current = current.0.lock().map_err(poisoned)?;
            let toggles: Vec<Value> = settings::rules(&dir)
                .iter()
                .map(|rule| {
                    let hidden = current.hide.get(&rule.id).copied().unwrap_or(rule.default);
                    json!({ "id": rule.id, "label": rule.label, "hidden": hidden, "layout": rule.layout })
                })
                .collect();
            Ok(json!(toggles))
        }
        "setHidden" => {
            let rule = text(args, "rule").ok_or("\"rule\" is missing.")?.to_string();
            let hidden = args.get("hidden").and_then(Value::as_bool).ok_or("\"hidden\" must be true or false.")?;
            let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
            if !settings::rules(&dir).iter().any(|r| r.id == rule) {
                return Err("Unknown toggle.".into());
            }
            let updated = {
                let current = app.state::<commands::CurrentSettings>();
                let mut current = current.0.lock().map_err(poisoned)?;
                current.hide.insert(rule, hidden);
                current.clone()
            };
            {
                let db = app.state::<commands::Db>();
                let conn = db.0.lock().map_err(poisoned)?;
                settings::save(&conn, &updated).map_err(|e| e.to_string())?;
            }
            // The page re-reads its settings and applies them at once.
            send_to_page(app, json!({ "name": "refreshSettings" }))?;
            Ok(Value::Null)
        }
        _ => Err(format!("Unknown command \"{name}\".")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)").unwrap();
        let first = token(&conn).unwrap();
        assert_eq!(first.len(), 32);
        assert_eq!(token(&conn).unwrap(), first, "stable until replaced");
        let second = replace_token(&conn).unwrap();
        assert_ne!(first, second);
        assert_eq!(token(&conn).unwrap(), second);

        assert!(same_token(&first, &first));
        assert!(!same_token(&first, &second));
        assert!(!same_token(&first, &first[..31]));
        assert!(!same_token("", &first));
    }

    #[test]
    fn state_is_published_only_when_it_changes() {
        let remote = Remote::new();
        let mut rx = remote.states.subscribe();
        remote.publish_state(json!({"page": "youtube", "paused": true}));
        remote.publish_state(json!({"page": "youtube", "paused": true}));
        remote.publish_state(json!({"page": "youtube", "paused": false}));
        remote.publish_state(json!("not an object"));
        let first: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(first["type"], "state");
        assert_eq!(first["paused"], true);
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn command_parsing_keeps_extra_fields_as_arguments() {
        let cmd: Command = serde_json::from_str(r#"{"type":"command","id":7,"name":"seek","value":42.5}"#).unwrap();
        assert_eq!(cmd.name, "seek");
        assert_eq!(number(&cmd.args, "value").unwrap(), 42.5);
        assert!(number(&cmd.args, "missing").is_err());
    }
}
