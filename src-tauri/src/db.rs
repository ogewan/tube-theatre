//! SQLite storage: the library of playlists and single videos.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// `yt_id` of the built-in list that holds single videos.
pub const SINGLES_ID: &str = "__singles__";

type Result<T> = rusqlite::Result<T>;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Each entry moves the schema forward one version; `PRAGMA user_version`
/// records how many have been applied. Append only, never edit an old entry.
const MIGRATIONS: &[&str] = &["
    CREATE TABLE playlists (
        id        INTEGER PRIMARY KEY,
        yt_id     TEXT NOT NULL UNIQUE,
        kind      TEXT NOT NULL CHECK (kind IN ('playlist', 'singles')),
        title     TEXT NOT NULL DEFAULT '',
        added_at  INTEGER NOT NULL
    );
    CREATE TABLE videos (
        id          INTEGER PRIMARY KEY,
        playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        yt_id       TEXT NOT NULL,
        title       TEXT NOT NULL DEFAULT '',
        channel     TEXT NOT NULL DEFAULT '',
        idx         INTEGER NOT NULL DEFAULT 0,
        added_at    INTEGER NOT NULL,
        UNIQUE (playlist_id, yt_id)
    );
    CREATE INDEX videos_by_playlist ON videos (playlist_id, idx);
    CREATE TABLE app_state (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
", "
    -- One row per video ever played, whether or not it is in the library.
    CREATE TABLE playback (
        yt_id            TEXT PRIMARY KEY,
        title            TEXT NOT NULL DEFAULT '',
        channel          TEXT NOT NULL DEFAULT '',
        duration_s       REAL NOT NULL DEFAULT 0,
        position_s       REAL NOT NULL DEFAULT 0,
        completed        INTEGER NOT NULL DEFAULT 0,
        list_id          TEXT,
        first_watched_at INTEGER NOT NULL,
        last_watched_at  INTEGER NOT NULL
    );
    CREATE INDEX playback_recent ON playback (last_watched_at DESC);
    -- Seconds actually watched, per local calendar day and video.
    CREATE TABLE watch_days (
        day     TEXT NOT NULL,
        yt_id   TEXT NOT NULL,
        seconds REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (day, yt_id)
    );
"];

pub fn open(path: &Path) -> Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&mut conn)?;
    Ok(conn)
}

fn migrate(conn: &mut Connection) -> Result<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let current = current.max(0) as usize;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
        tx.commit()?;
    }
    conn.execute(
        "INSERT OR IGNORE INTO playlists (yt_id, kind, title, added_at)
         VALUES (?1, 'singles', 'Singles', ?2)",
        params![SINGLES_ID, now()],
    )?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistRow {
    pub id: i64,
    pub yt_id: String,
    pub kind: String,
    pub title: String,
    pub video_count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRow {
    pub yt_id: String,
    pub title: String,
    pub channel: String,
    pub idx: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncItem {
    pub yt_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub channel: String,
    pub idx: i64,
}

/// Singles first, then playlists in the order they were added.
pub fn library(conn: &Connection) -> Result<Vec<PlaylistRow>> {
    let mut stmt = conn.prepare(
        "SELECT p.id, p.yt_id, p.kind, p.title,
                (SELECT COUNT(*) FROM videos v WHERE v.playlist_id = p.id)
         FROM playlists p
         ORDER BY p.kind = 'singles' DESC, p.added_at, p.id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(PlaylistRow {
            id: r.get(0)?,
            yt_id: r.get(1)?,
            kind: r.get(2)?,
            title: r.get(3)?,
            video_count: r.get(4)?,
        })
    })?;
    rows.collect()
}

pub fn videos(conn: &Connection, playlist_id: i64) -> Result<Vec<VideoRow>> {
    let mut stmt = conn.prepare(
        "SELECT yt_id, title, channel, idx FROM videos
         WHERE playlist_id = ?1 ORDER BY idx, id",
    )?;
    let rows = stmt.query_map([playlist_id], |r| {
        Ok(VideoRow {
            yt_id: r.get(0)?,
            title: r.get(1)?,
            channel: r.get(2)?,
            idx: r.get(3)?,
        })
    })?;
    rows.collect()
}

fn playlist_id_by_yt(conn: &Connection, yt_id: &str) -> Result<Option<i64>> {
    conn.query_row("SELECT id FROM playlists WHERE yt_id = ?1", [yt_id], |r| r.get(0))
        .optional()
}

/// Returns `(row id, already existed)`.
pub fn add_playlist(conn: &Connection, list_id: &str) -> Result<(i64, bool)> {
    if let Some(id) = playlist_id_by_yt(conn, list_id)? {
        return Ok((id, true));
    }
    conn.execute(
        "INSERT INTO playlists (yt_id, kind, title, added_at) VALUES (?1, 'playlist', '', ?2)",
        params![list_id, now()],
    )?;
    Ok((conn.last_insert_rowid(), false))
}

/// Returns `(singles row id, already existed)`.
pub fn add_single(conn: &Connection, video_id: &str) -> Result<(i64, bool)> {
    let singles = playlist_id_by_yt(conn, SINGLES_ID)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let added = conn.execute(
        "INSERT OR IGNORE INTO videos (playlist_id, yt_id, idx, added_at)
         VALUES (?1, ?2,
                 (SELECT COALESCE(MAX(idx), 0) + 1 FROM videos WHERE playlist_id = ?1),
                 ?3)",
        params![singles, video_id, now()],
    )?;
    Ok((singles, added == 0))
}

/// Removes a playlist and its videos. The Singles list itself can't be removed.
pub fn remove_playlist(conn: &Connection, playlist_id: i64) -> Result<bool> {
    let n = conn.execute(
        "DELETE FROM playlists WHERE id = ?1 AND kind = 'playlist'",
        [playlist_id],
    )?;
    Ok(n > 0)
}

pub fn remove_video(conn: &Connection, playlist_id: i64, video_id: &str) -> Result<bool> {
    let n = conn.execute(
        "DELETE FROM videos WHERE playlist_id = ?1 AND yt_id = ?2",
        params![playlist_id, video_id],
    )?;
    Ok(n > 0)
}

/// Applies what the page currently shows to rows we already track.
/// Never adds a playlist or a single the user didn't add. Returns whether
/// anything changed.
pub fn sync_page(
    conn: &mut Connection,
    list_id: Option<&str>,
    list_title: Option<&str>,
    video_id: Option<&str>,
    video_title: Option<&str>,
    video_channel: Option<&str>,
    items: &[SyncItem],
) -> Result<bool> {
    let tx = conn.transaction()?;
    let mut changed = 0usize;

    if let Some(list_id) = list_id {
        let playlist: Option<i64> = tx
            .query_row(
                "SELECT id FROM playlists WHERE yt_id = ?1 AND kind = 'playlist'",
                [list_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(pid) = playlist {
            if let Some(title) = list_title.filter(|t| !t.is_empty()) {
                changed += tx.execute(
                    "UPDATE playlists SET title = ?1 WHERE id = ?2 AND title <> ?1",
                    params![title, pid],
                )?;
            }
            let ts = now();
            for item in items {
                changed += tx.execute(
                    "INSERT INTO videos (playlist_id, yt_id, title, channel, idx, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT (playlist_id, yt_id) DO UPDATE SET
                         title   = CASE WHEN excluded.title   <> '' THEN excluded.title   ELSE title   END,
                         channel = CASE WHEN excluded.channel <> '' THEN excluded.channel ELSE channel END,
                         idx     = excluded.idx
                     WHERE title   <> (CASE WHEN excluded.title   <> '' THEN excluded.title   ELSE title   END)
                        OR channel <> (CASE WHEN excluded.channel <> '' THEN excluded.channel ELSE channel END)
                        OR idx     <> excluded.idx",
                    params![pid, item.yt_id, item.title, item.channel, item.idx, ts],
                )?;
            }
        }
    }

    // Fill in the title of the video being watched wherever we track it.
    if let (Some(video_id), Some(title)) = (video_id, video_title.filter(|t| !t.is_empty())) {
        let channel = video_channel.unwrap_or("");
        changed += tx.execute(
            "UPDATE videos SET
                 title   = ?2,
                 channel = CASE WHEN ?3 <> '' THEN ?3 ELSE channel END
             WHERE yt_id = ?1
               AND (title <> ?2 OR (?3 <> '' AND channel <> ?3))",
            params![video_id, title, channel],
        )?;
    }

    tx.commit()?;
    Ok(changed > 0)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressReport {
    pub video_id: String,
    pub list_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub channel: String,
    /// Playhead, in seconds.
    pub position: f64,
    pub duration: f64,
    /// Seconds played since the previous report.
    pub watched: f64,
    #[serde(default)]
    pub ended: bool,
    /// The viewer's local date, YYYY-MM-DD.
    pub day: String,
}

pub fn is_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b'-',
            _ => c.is_ascii_digit(),
        })
}

pub fn report_progress(conn: &mut Connection, r: &ProgressReport) -> Result<()> {
    let duration = r.duration.max(0.0);
    let position = if r.ended { 0.0 } else { r.position.max(0.0) };
    let watched = r.watched.clamp(0.0, 120.0);
    let ts = now();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO playback
             (yt_id, title, channel, duration_s, position_s, completed, list_id,
              first_watched_at, last_watched_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
         ON CONFLICT (yt_id) DO UPDATE SET
             title      = CASE WHEN excluded.title   <> '' THEN excluded.title   ELSE title   END,
             channel    = CASE WHEN excluded.channel <> '' THEN excluded.channel ELSE channel END,
             duration_s = CASE WHEN excluded.duration_s > 0 THEN excluded.duration_s ELSE duration_s END,
             position_s = excluded.position_s,
             completed  = completed + excluded.completed,
             list_id    = excluded.list_id,
             last_watched_at = excluded.last_watched_at",
        params![r.video_id, r.title, r.channel, duration, position, r.ended as i64, r.list_id, ts],
    )?;
    if watched > 0.0 {
        tx.execute(
            "INSERT INTO watch_days (day, yt_id, seconds) VALUES (?1, ?2, ?3)
             ON CONFLICT (day, yt_id) DO UPDATE SET seconds = seconds + excluded.seconds",
            params![r.day, r.video_id, watched],
        )?;
    }
    // The player knows the real title; fill it in where the library lacks one.
    if !r.title.is_empty() {
        tx.execute(
            "UPDATE videos SET title = ?2,
                 channel = CASE WHEN channel = '' THEN ?3 ELSE channel END
             WHERE yt_id = ?1 AND title = ''",
            params![r.video_id, r.title, r.channel],
        )?;
    }
    tx.commit()
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub yt_id: String,
    pub title: String,
    pub channel: String,
    pub duration: f64,
    pub position: f64,
    pub completed: i64,
    pub list_id: Option<String>,
    pub last_watched_at: i64,
}

impl HistoryItem {
    /// Started, and not within the last 5% (credits, outros).
    fn resumable(&self) -> bool {
        self.duration > 0.0 && self.position > 5.0 && self.position < self.duration * 0.95
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaySeconds {
    pub day: String,
    pub seconds: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// The most recent video that still has something left to watch.
    pub resume: Option<HistoryItem>,
    pub history: Vec<HistoryItem>,
    pub today_seconds: f64,
    pub week_seconds: f64,
    pub total_seconds: f64,
    pub videos_played: i64,
    pub videos_finished: i64,
    /// Days with watch time among the last seven, oldest first.
    pub days: Vec<DaySeconds>,
}

pub fn overview(conn: &Connection, today: &str) -> Result<Overview> {
    let mut stmt = conn.prepare(
        "SELECT yt_id, title, channel, duration_s, position_s, completed, list_id, last_watched_at
         FROM playback ORDER BY last_watched_at DESC, rowid DESC LIMIT 30",
    )?;
    let history: Vec<HistoryItem> = stmt
        .query_map([], |r| {
            Ok(HistoryItem {
                yt_id: r.get(0)?,
                title: r.get(1)?,
                channel: r.get(2)?,
                duration: r.get(3)?,
                position: r.get(4)?,
                completed: r.get(5)?,
                list_id: r.get(6)?,
                last_watched_at: r.get(7)?,
            })
        })?
        .collect::<Result<_>>()?;

    let mut stmt = conn.prepare(
        "SELECT day, SUM(seconds) FROM watch_days
         WHERE day > date(?1, '-7 days') AND day <= ?1
         GROUP BY day ORDER BY day",
    )?;
    let days: Vec<DaySeconds> = stmt
        .query_map([today], |r| {
            Ok(DaySeconds {
                day: r.get(0)?,
                seconds: r.get(1)?,
            })
        })?
        .collect::<Result<_>>()?;

    let total_seconds: f64 =
        conn.query_row("SELECT COALESCE(SUM(seconds), 0.0) FROM watch_days", [], |r| r.get(0))?;
    let (videos_played, videos_finished): (i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(completed > 0), 0) FROM playback",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    Ok(Overview {
        resume: history.iter().find(|h| h.resumable()).cloned(),
        today_seconds: days.iter().filter(|d| d.day == today).map(|d| d.seconds).sum(),
        week_seconds: days.iter().map(|d| d.seconds).sum(),
        total_seconds,
        videos_played,
        videos_finished,
        days,
        history,
    })
}

/// Where to pick a video back up: `(position, duration)` in seconds.
pub fn resume_point(conn: &Connection, video_id: &str) -> Result<Option<(f64, f64)>> {
    conn.query_row(
        "SELECT position_s, duration_s FROM playback WHERE yt_id = ?1",
        [video_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        migrate(&mut conn).unwrap();
        conn
    }

    fn item(id: &str, title: &str, idx: i64) -> SyncItem {
        SyncItem {
            yt_id: id.into(),
            title: title.into(),
            channel: String::new(),
            idx,
        }
    }

    #[test]
    fn migrate_is_rerunnable() {
        let mut conn = mem();
        migrate(&mut conn).unwrap();
        let lib = library(&conn).unwrap();
        assert_eq!(lib.len(), 1);
        assert_eq!(lib[0].kind, "singles");
    }

    #[test]
    fn add_and_remove() {
        let conn = mem();
        let (pid, existed) = add_playlist(&conn, "PLabc").unwrap();
        assert!(!existed);
        assert_eq!(add_playlist(&conn, "PLabc").unwrap(), (pid, true));

        let (sid, existed) = add_single(&conn, "aaaaaaaaaaa").unwrap();
        assert!(!existed);
        assert!(add_single(&conn, "aaaaaaaaaaa").unwrap().1);
        add_single(&conn, "bbbbbbbbbbb").unwrap();
        let vids = videos(&conn, sid).unwrap();
        assert_eq!(vids.iter().map(|v| v.idx).collect::<Vec<_>>(), vec![1, 2]);

        assert!(!remove_playlist(&conn, sid).unwrap(), "Singles is permanent");
        assert!(remove_video(&conn, sid, "aaaaaaaaaaa").unwrap());
        assert!(remove_playlist(&conn, pid).unwrap());
        assert_eq!(library(&conn).unwrap().len(), 1);
    }

    #[test]
    fn sync_updates_only_tracked_rows() {
        let mut conn = mem();
        // Untracked playlist: nothing happens.
        let changed = sync_page(&mut conn, Some("PLnope"), Some("X"), None, None, None, &[item("aaaaaaaaaaa", "A", 1)]).unwrap();
        assert!(!changed);
        assert_eq!(library(&conn).unwrap().len(), 1);

        let (pid, _) = add_playlist(&conn, "PLabc").unwrap();
        let items = [item("aaaaaaaaaaa", "A", 1), item("bbbbbbbbbbb", "", 2)];
        assert!(sync_page(&mut conn, Some("PLabc"), Some("Mix"), None, None, None, &items).unwrap());
        // Same data again is a no-op.
        assert!(!sync_page(&mut conn, Some("PLabc"), Some("Mix"), None, None, None, &items).unwrap());

        // Watching the second video fills in its missing title.
        assert!(sync_page(&mut conn, Some("PLabc"), None, Some("bbbbbbbbbbb"), Some("B"), Some("Chan"), &[]).unwrap());
        let vids = videos(&conn, pid).unwrap();
        assert_eq!(vids[1].title, "B");
        assert_eq!(vids[1].channel, "Chan");
        // An empty scraped title never erases a known one.
        assert!(!sync_page(&mut conn, Some("PLabc"), None, None, None, None, &[item("bbbbbbbbbbb", "", 2)]).unwrap());
        assert_eq!(library(&conn).unwrap()[1].title, "Mix");
    }

    fn report(id: &str, position: f64, watched: f64, ended: bool, day: &str) -> ProgressReport {
        ProgressReport {
            video_id: id.into(),
            list_id: None,
            title: format!("Title {id}"),
            channel: "Chan".into(),
            position,
            duration: 600.0,
            watched,
            ended,
            day: day.into(),
        }
    }

    #[test]
    fn day_format() {
        assert!(is_day("2026-12-05"));
        assert!(!is_day("2026-12-5"));
        assert!(!is_day("2026/12/05"));
        assert!(!is_day("'; DROP --"));
    }

    #[test]
    fn progress_and_overview() {
        let mut conn = mem();
        add_single(&conn, "aaaaaaaaaaa").unwrap();

        report_progress(&mut conn, &report("aaaaaaaaaaa", 100.0, 10.0, false, "2026-12-01")).unwrap();
        report_progress(&mut conn, &report("aaaaaaaaaaa", 130.0, 10.0, false, "2026-12-05")).unwrap();
        report_progress(&mut conn, &report("bbbbbbbbbbb", 600.0, 9999.0, true, "2026-12-05")).unwrap();
        // Outside the seven-day window.
        report_progress(&mut conn, &report("ccccccccccc", 590.0, 30.0, false, "2026-11-20")).unwrap();

        assert_eq!(resume_point(&conn, "aaaaaaaaaaa").unwrap(), Some((130.0, 600.0)));
        assert_eq!(resume_point(&conn, "bbbbbbbbbbb").unwrap(), Some((0.0, 600.0)), "finished restarts");
        assert_eq!(resume_point(&conn, "zzzzzzzzzzz").unwrap(), None);

        let o = overview(&conn, "2026-12-05").unwrap();
        assert_eq!(o.history.len(), 3);
        // c is at 98%, b finished: a is the one to resume.
        assert_eq!(o.resume.unwrap().yt_id, "aaaaaaaaaaa");
        assert_eq!(o.today_seconds, 130.0, "one report is capped at 120s");
        assert_eq!(o.week_seconds, 140.0);
        assert_eq!(o.total_seconds, 170.0);
        assert_eq!((o.videos_played, o.videos_finished), (3, 1));
        assert_eq!(o.days.iter().map(|d| d.day.as_str()).collect::<Vec<_>>(), vec!["2026-12-01", "2026-12-05"]);

        // The player's title filled in the library row that had none.
        let singles = library(&conn).unwrap()[0].id;
        assert_eq!(videos(&conn, singles).unwrap()[0].title, "Title aaaaaaaaaaa");
    }

    #[test]
    fn upgrades_a_phase_one_database() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(MIGRATIONS[0]).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute("INSERT INTO playlists (yt_id, kind, title, added_at) VALUES ('PLold', 'playlist', 'Old', 1)", []).unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(library(&conn).unwrap().len(), 2);
        assert!(overview(&conn, "2026-12-05").unwrap().history.is_empty());
    }
}
