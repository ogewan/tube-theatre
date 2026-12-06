//! User settings and the rules for hiding parts of YouTube's interface.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

const KEY: &str = "settings";
const QUALITIES: &[&str] = &["auto", "hd1080", "hd720", "large", "medium"];

/// Built-in rules. A `hide-rules.json` in the app's data folder replaces
/// them, so selectors can be fixed without rebuilding when YouTube changes.
const DEFAULT_RULES: &str = include_str!("../inject/hide-rules.json");
pub const RULES_FILE: &str = "hide-rules.json";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Rule id -> hidden. A rule not listed here uses its own default.
    pub hide: BTreeMap<String, bool>,
    /// Keep YouTube's ambient glow around the player (needs dark theme).
    pub ambient: bool,
    /// Quality each video starts at, in YouTube's names; "auto" leaves it to
    /// YouTube. The viewer can still pick any quality in the player.
    #[serde(alias = "maxQuality")]
    pub default_quality: String,
    /// Leave YouTube for the home view after this long without playback or input. 0 = never.
    pub idle_unload_minutes: u32,
    /// Clear web caches this often. 0 = only at launch and when leaving YouTube.
    pub cache_purge_minutes: u32,
    /// Accept remote-control connections from the local network.
    pub remote_enabled: bool,
    pub remote_port: u16,
}

pub const DEFAULT_REMOTE_PORT: u16 = 8765;

impl Default for Settings {
    fn default() -> Self {
        Settings {
            hide: BTreeMap::new(),
            ambient: true,
            default_quality: "hd720".into(),
            idle_unload_minutes: 10,
            cache_purge_minutes: 30,
            remote_enabled: false,
            remote_port: DEFAULT_REMOTE_PORT,
        }
    }
}

impl Settings {
    /// Forces every field into its allowed range.
    pub fn sanitized(mut self) -> Self {
        if !QUALITIES.contains(&self.default_quality.as_str()) {
            self.default_quality = Settings::default().default_quality;
        }
        self.idle_unload_minutes = self.idle_unload_minutes.min(24 * 60);
        self.cache_purge_minutes = self.cache_purge_minutes.min(24 * 60);
        if self.remote_port < 1024 {
            self.remote_port = DEFAULT_REMOTE_PORT;
        }
        self.hide.retain(|id, _| is_rule_id(id));
        while self.hide.len() > 100 {
            self.hide.pop_last();
        }
        self
    }
}

fn is_rule_id(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn load(conn: &Connection) -> Settings {
    conn.query_row("SELECT value FROM app_state WHERE key = ?1", [KEY], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<Settings>(&json).ok())
        .unwrap_or_default()
        .sanitized()
}

pub fn save(conn: &Connection, settings: &Settings) -> rusqlite::Result<()> {
    let json = serde_json::to_string(settings).expect("settings serialize");
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![KEY, json],
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct HideRule {
    pub id: String,
    pub label: String,
    /// Hidden unless the user says otherwise.
    #[serde(default)]
    pub default: bool,
    /// A layout option rather than something to hide; listed under
    /// Playback in Settings.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub layout: bool,
    /// Selectors of the elements to hide.
    pub css: Vec<String>,
    /// Other adjustments to make while the rule is on, such as closing the
    /// gap an element leaves behind.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also: Vec<StyleRule>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StyleRule {
    pub selector: String,
    /// CSS declarations, e.g. `margin-top: 0 !important`.
    pub set: String,
}

fn parse_rules(json: &str) -> Option<Vec<HideRule>> {
    let rules: Vec<HideRule> = serde_json::from_str(json).ok()?;
    let ok = !rules.is_empty()
        && rules.len() <= 100
        && rules.iter().all(|r| {
            is_rule_id(&r.id)
                && !r.label.is_empty()
                && r.css.len() <= 50
                // A selector must not be able to close the rule and start another.
                && r.css.iter().all(|s| !s.is_empty() && !s.contains(['{', '}', ';']))
                && r.also.len() <= 20
                && r.also.iter().all(|a| {
                    !a.selector.is_empty()
                        && !a.selector.contains(['{', '}', ';'])
                        && !a.set.is_empty()
                        && !a.set.contains(['{', '}'])
                })
        });
    ok.then_some(rules)
}

/// The rules file in `data_dir` if it exists and is valid, else the built-in rules.
pub fn rules(data_dir: &Path) -> Vec<HideRule> {
    std::fs::read_to_string(data_dir.join(RULES_FILE))
        .ok()
        .and_then(|json| parse_rules(&json))
        .unwrap_or_else(|| parse_rules(DEFAULT_RULES).expect("built-in hide rules are valid"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_rules_are_valid() {
        let rules = parse_rules(DEFAULT_RULES).unwrap();
        assert!(rules.iter().any(|r| r.id == "comments"));
        let mut ids: Vec<_> = rules.iter().map(|r| &r.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), rules.len(), "rule ids are unique");
    }

    #[test]
    fn rejects_rules_that_could_inject_css() {
        assert!(parse_rules(r##"[{"id":"x","label":"X","css":["#a"]}]"##).is_some());
        assert!(parse_rules(r##"[{"id":"x","label":"X","css":["#a{} body{display:none}"]}]"##).is_none());
        assert!(parse_rules(r#"[{"id":"bad id","label":"X","css":["a"]}]"#).is_none());
        assert!(parse_rules(r##"[{"id":"x","label":"X","css":["#a"],"also":[{"selector":"b","set":"margin:0"}]}]"##).is_some());
        assert!(parse_rules(r##"[{"id":"x","label":"X","css":["#a"],"also":[{"selector":"b","set":"margin:0} body{display:none"}]}]"##).is_none());
        assert!(parse_rules("[]").is_none());
        assert!(parse_rules("not json").is_none());
    }

    #[test]
    fn override_file_wins_when_valid() {
        let dir = std::env::temp_dir().join(format!("tt-rules-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(rules(&dir).len() > 1, "falls back to built-in");
        std::fs::write(dir.join(RULES_FILE), r#"[{"id":"only","label":"Only","css":["x-y"]}]"#).unwrap();
        assert_eq!(rules(&dir).len(), 1);
        std::fs::write(dir.join(RULES_FILE), "broken").unwrap();
        assert!(rules(&dir).len() > 1, "broken file is ignored");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn settings_round_trip_and_sanitize() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)").unwrap();
        assert_eq!(load(&conn), Settings::default());

        let mut s = Settings::default();
        s.hide.insert("comments".into(), true);
        s.hide.insert("bad id!".into(), true);
        s.default_quality = "8k-please".into();
        s.idle_unload_minutes = 999_999;
        let s = s.sanitized();
        assert_eq!(s.default_quality, "hd720");
        assert_eq!(s.idle_unload_minutes, 1440);
        assert_eq!(s.hide.len(), 1);
        save(&conn, &s).unwrap();
        assert_eq!(load(&conn), s);

        // Unknown or missing fields from an older version don't break loading.
        conn.execute("UPDATE app_state SET value = '{\"ambient\":false,\"future\":1,\"maxQuality\":\"large\"}'", []).unwrap();
        let loaded = load(&conn);
        assert!(!loaded.ambient);
        assert_eq!(loaded.default_quality, "large", "the old field name still loads");
        assert_eq!(loaded.cache_purge_minutes, 30);
    }
}
