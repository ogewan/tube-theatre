//! Turns a pasted YouTube link into something the library can store.

use url::Url;

#[derive(Debug, PartialEq, Eq)]
pub enum Link {
    /// A playlist, optionally with the video to start on.
    Playlist {
        list_id: String,
        video_id: Option<String>,
    },
    /// A single video.
    Video { video_id: String },
}

pub fn is_video_id(s: &str) -> bool {
    s.len() == 11 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn is_list_id(s: &str) -> bool {
    (2..=64).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_youtube_host(host: &str) -> bool {
    host == "youtube.com" || host.ends_with(".youtube.com")
}

pub fn parse(input: &str) -> Result<Link, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Paste a YouTube link first.".into());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| "That doesn't look like a link.".to_string())?;
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();

    let query = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    let segments: Vec<&str> = url.path_segments().map(|s| s.collect()).unwrap_or_default();

    let video_id = if host == "youtu.be" {
        segments.first().map(|s| s.to_string())
    } else if is_youtube_host(&host) {
        query("v").or_else(|| match segments.as_slice() {
            ["shorts" | "live" | "embed", id, ..] => Some(id.to_string()),
            _ => None,
        })
    } else {
        return Err("Only YouTube links are supported.".into());
    };
    let video_id = video_id.filter(|v| is_video_id(v));

    if let Some(list_id) = query("list").filter(|l| is_list_id(l)) {
        return Ok(Link::Playlist { list_id, video_id });
    }
    match video_id {
        Some(video_id) => Ok(Link::Video { video_id }),
        None => Err("No video or playlist found in that link.".into()),
    }
}

pub fn watch_url(video_id: &str, list_id: Option<&str>) -> String {
    match list_id {
        Some(list) => format!("https://www.youtube.com/watch?v={video_id}&list={list}"),
        None => format!("https://www.youtube.com/watch?v={video_id}"),
    }
}

pub fn playlist_url(list_id: &str) -> String {
    format!("https://www.youtube.com/playlist?list={list_id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlist_page() {
        assert_eq!(
            parse("https://www.youtube.com/playlist?list=PL1234567890abcdef").unwrap(),
            Link::Playlist {
                list_id: "PL1234567890abcdef".into(),
                video_id: None
            }
        );
    }

    #[test]
    fn watch_with_list() {
        assert_eq!(
            parse("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc_123&index=4").unwrap(),
            Link::Playlist {
                list_id: "PLabc_123".into(),
                video_id: Some("dQw4w9WgXcQ".into())
            }
        );
    }

    #[test]
    fn single_forms() {
        for link in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "youtu.be/dQw4w9WgXcQ?t=42",
            "https://m.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
            "music.youtube.com/watch?v=dQw4w9WgXcQ",
        ] {
            assert_eq!(
                parse(link).unwrap(),
                Link::Video {
                    video_id: "dQw4w9WgXcQ".into()
                },
                "{link}"
            );
        }
    }

    #[test]
    fn rejects() {
        assert!(parse("").is_err());
        assert!(parse("https://example.com/watch?v=dQw4w9WgXcQ").is_err());
        assert!(parse("https://notyoutube.com/watch?v=dQw4w9WgXcQ").is_err());
        assert!(parse("https://www.youtube.com/feed/subscriptions").is_err());
        assert!(parse("https://www.youtube.com/watch?v=short").is_err());
    }
}
