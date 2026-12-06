// TubeTheatre remote: carries out commands that arrive from the Chrome
// extension (through the app) and reports what is playing. Needs core.js.
(() => {
  'use strict';

  const tt = window.__tt;
  if (!tt || window.__ttRemote) return;
  window.__ttRemote = true;

  const onYouTube = tt.ctx === 'youtube';
  const player = () => document.getElementById('movie_player');
  const video = () => document.querySelector('video.html5-main-video');

  /** Calls a method of YouTube's player if it exists. Returns [worked, result]. */
  function call(name, ...args) {
    const p = player();
    if (p && typeof p[name] === 'function') {
      try {
        return [true, p[name](...args)];
      } catch (_) {}
    }
    return [false, undefined];
  }

  function snapshot() {
    if (!onYouTube) return { page: 'home' };
    const page = tt.currentPage();
    const v = video();
    let data = null;
    try {
      const p = player();
      data = p && typeof p.getVideoData === 'function' ? p.getVideoData() : null;
    } catch (_) {}
    // While navigating, the player still holds the previous video.
    const current = data && data.video_id === page.videoId ? data : null;
    const [hasVolume, volume] = call('getVolume');
    const [hasMuted, muted] = call('isMuted');
    const p = player();
    return {
      page: 'youtube',
      videoId: page.videoId,
      listId: page.listId,
      title: current ? current.title || '' : '',
      channel: current ? current.author || '' : '',
      position: v ? Math.floor(v.currentTime || 0) : 0,
      duration: v && Number.isFinite(v.duration) ? Math.floor(v.duration) : 0,
      paused: !v || v.paused || v.ended,
      volume: hasVolume ? Math.round(volume) : v ? Math.round(v.volume * 100) : 100,
      muted: hasMuted ? !!muted : v ? v.muted : false,
      ad: !!p && p.classList.contains('ad-showing'),
    };
  }

  let clients = 0;
  let lastReport = 0;

  function report() {
    lastReport = Date.now();
    tt.invoke('remote_state', { state: snapshot() })
      .then((count) => {
        clients = typeof count === 'number' ? count : 0;
      })
      .catch(() => {});
  }

  const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

  const actions = {
    play() {
      if (!call('playVideo')[0]) {
        const v = video();
        if (v) v.play().catch(() => {});
      }
    },
    pause() {
      if (!call('pauseVideo')[0]) {
        const v = video();
        if (v) v.pause();
      }
    },
    toggle() {
      const v = video();
      if (!v || v.paused || v.ended) actions.play();
      else actions.pause();
    },
    next() {
      if (!call('nextVideo')[0]) {
        const button = document.querySelector('.ytp-next-button');
        if (button) button.click();
      }
    },
    prev() {
      call('previousVideo');
    },
    seek({ value }) {
      const v = video();
      const max = v && Number.isFinite(v.duration) ? v.duration : Infinity;
      const to = clamp(value, 0, max);
      if (!call('seekTo', to, true)[0] && v) v.currentTime = to;
    },
    seekBy({ value }) {
      const v = video();
      if (v) actions.seek({ value: (v.currentTime || 0) + value });
    },
    volume({ value }) {
      const level = clamp(Math.round(value), 0, 100);
      if (call('setVolume', level)[0]) {
        if (level > 0) call('unMute');
      } else {
        const v = video();
        if (v) {
          v.volume = level / 100;
          if (level > 0) v.muted = false;
        }
      }
    },
    mute({ value }) {
      if (!call(value ? 'mute' : 'unMute')[0]) {
        const v = video();
        if (v) v.muted = !!value;
      }
    },
    open({ url }) {
      tt.navigate(url);
    },
    refreshSettings() {
      tt.settings.refresh().catch(() => {});
    },
    report() {},
  };

  // Called by the app with a command it has already validated.
  tt.remote = (command) => {
    const action = command && actions[command.name];
    if (!action) return;
    try {
      action(command);
    } catch (_) {}
    // Let the player act, then tell the remotes what changed.
    setTimeout(report, 150);
  };

  // Every second while a remote is connected; otherwise just often enough
  // that a remote connecting later starts from something recent.
  setInterval(() => {
    if (Date.now() - lastReport >= (clients > 0 ? 1000 : 5000) - 50) report();
  }, 1000);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', report, { once: true });
  else report();
})();
