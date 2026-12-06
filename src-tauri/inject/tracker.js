// TubeTheatre tracker: remembers where each video was left off, resumes it
// there, and counts time actually watched. YouTube pages only. Needs core.js.
(() => {
  'use strict';

  const tt = window.__tt;
  if (!tt || tt.ctx !== 'youtube' || window.__ttTracker) return;
  window.__ttTracker = true;

  const REPORT_EVERY_MS = 10000;

  let current = null; // { videoId, listId } being tracked
  let video = null; // the <video> we are listening to
  let watched = 0; // seconds played since the last report
  let lastTick = performance.now();
  let lastSent = 0;
  let lastPosition = -1;
  let resume = null; // { videoId, point, done }

  const player = () => document.getElementById('movie_player');
  const adShowing = () => {
    const p = player();
    return !!p && p.classList.contains('ad-showing');
  };

  /** What the player says it is playing; null while it still holds the previous video. */
  function playerData(videoId) {
    try {
      const p = player();
      const data = p && typeof p.getVideoData === 'function' ? p.getVideoData() : null;
      if (data && data.video_id === videoId) return { title: data.title || '', channel: data.author || '' };
    } catch (_) {}
    return null;
  }

  function flush(ended) {
    if (!current || !video || adShowing()) {
      watched = 0;
      return;
    }
    const data = playerData(current.videoId);
    if (!data) return; // mid-navigation: the numbers belong to another video
    const position = video.currentTime || 0;
    if (!ended && watched < 0.5 && Math.abs(position - lastPosition) < 0.5) return;
    if (!ended && position < 1 && watched < 1) return;

    const report = {
      videoId: current.videoId,
      listId: current.listId || null,
      title: data.title,
      channel: data.channel,
      position,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      watched,
      ended: !!ended,
      day: tt.dayString(0),
    };
    watched = 0;
    lastPosition = position;
    lastSent = performance.now();
    tt.invoke('report_progress', { report }).catch(() => {});
  }

  // Lets tweaks.js save the playhead before it leaves YouTube.
  tt.flushProgress = () => flush(false);

  function hookVideo() {
    const el = document.querySelector('video.html5-main-video');
    if (!el || el === video) return;
    video = el;
    video.addEventListener('pause', () => flush(false), { passive: true });
    video.addEventListener('ended', () => flush(true), { passive: true });
  }

  function setCurrent() {
    const page = tt.currentPage();
    const next = page.videoId ? { videoId: page.videoId, listId: page.listId } : null;
    if (next && current && next.videoId === current.videoId) {
      current.listId = next.listId;
      return;
    }
    current = next;
    watched = 0;
    lastPosition = -1;
    resume = null;
    if (!current) return;

    // A link with its own start time wins over the saved position.
    const params = new URL(location.href).searchParams;
    const state = { videoId: current.videoId, point: null, done: params.has('t') || params.has('start') };
    resume = state;
    if (!state.done) {
      tt.invoke('get_resume', { videoId: current.videoId })
        .then((point) => {
          if (point) state.point = point;
          else state.done = true;
        })
        .catch(() => {
          state.done = true;
        });
    }
  }

  function tryResume() {
    if (!resume || resume.done || !resume.point || !current || resume.videoId !== current.videoId) return;
    if (!video || video.readyState < 1 || adShowing() || !playerData(current.videoId)) return;
    const { position, duration } = resume.point;
    const length = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration;
    resume.done = true;
    // Skip if there is nothing worth resuming, or playback is already past the start
    // (YouTube resumes some videos itself for signed-in viewers).
    if (position < 5 || (length > 0 && position > length * 0.95) || video.currentTime > 5) return;
    video.currentTime = position;
  }

  setInterval(() => {
    const now = performance.now();
    const dt = Math.min((now - lastTick) / 1000, 2);
    lastTick = now;
    hookVideo();
    if (!current || !video) return;
    tryResume();
    if (!video.paused && !video.ended && video.readyState > 2 && !adShowing()) watched += dt;
    if (now - lastSent > REPORT_EVERY_MS) flush(false);
  }, 1000);

  // Save the outgoing video before YouTube swaps it for the next one.
  document.addEventListener('yt-navigate-start', () => {
    flush(false);
    current = null;
  });
  document.addEventListener('yt-navigate-finish', setCurrent);
  window.addEventListener('pagehide', () => flush(false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush(false);
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setCurrent, { once: true });
  else setCurrent();
})();
