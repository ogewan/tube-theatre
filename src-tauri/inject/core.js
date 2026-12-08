// Tube Theatre core. Injected first into every page, before the page's own
// scripts. Decides whether the page is one of ours and, if so, exposes the
// helpers the other injected scripts share as window.__tt.
//
// YouTube enforces Trusted Types, so nothing here assigns HTML strings:
// all DOM is built with createElement / textContent.
(() => {
  'use strict';

  if (window.top !== window || window.__tt) return;

  const host = location.hostname;
  const onYouTube = location.protocol === 'https:' && (host === 'youtube.com' || host.endsWith('.youtube.com'));
  // The app's own page: tauri://localhost, or a local http server under `tauri dev`.
  const onHome = location.protocol === 'tauri:' || location.protocol === 'http:';
  if (!onYouTube && !onHome) return;

  function invoke(cmd, args) {
    const bridge = window.__TAURI_INTERNALS__;
    if (!bridge || typeof bridge.invoke !== 'function') {
      return Promise.reject(new Error('App bridge unavailable'));
    }
    return bridge.invoke(cmd, args || {});
  }

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      node.append(child);
    }
    return node;
  }

  // The app mark: a rounded tile with a play triangle.
  function logo(size) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'logo');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('aria-hidden', 'true');
    const tile = document.createElementNS(NS, 'rect');
    for (const [k, v] of Object.entries({ x: 1, y: 1, width: 22, height: 22, rx: 6, fill: '#f1f1f1' })) tile.setAttribute(k, v);
    const play = document.createElementNS(NS, 'path');
    play.setAttribute('d', 'M9.5 7.2v9.6l8-4.8z');
    play.setAttribute('fill', '#1d1d22');
    svg.append(tile, play);
    return svg;
  }

  // Sheets added to the document, re-attached if the page replaces the list.
  const documentSheets = [];

  function applyCss(root, css) {
    let sheet = null;
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
    } catch (_) {
      sheet = null;
    }
    if (sheet && 'adoptedStyleSheets' in root) {
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      if (root === document) documentSheets.push(sheet);
    } else {
      sheet = null;
      const style = document.createElement('style');
      style.textContent = css;
      (root === document ? document.documentElement : root).append(style);
    }
    return sheet;
  }

  setInterval(() => {
    const missing = documentSheets.filter((sheet) => !document.adoptedStyleSheets.includes(sheet));
    if (missing.length) document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...missing];
  }, 3000);

  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem('tt:' + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (_) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem('tt:' + key, JSON.stringify(value));
      } catch (_) {}
    },
  };

  function currentPage() {
    if (!onYouTube) return { path: location.pathname, videoId: null, listId: null };
    const url = new URL(location.href);
    let videoId = url.pathname === '/watch' ? url.searchParams.get('v') : null;
    const alt = url.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/);
    if (alt) videoId = alt[1];
    return { path: url.pathname, videoId, listId: url.searchParams.get('list') };
  }

  // YouTube can keep more than one player in the page (a hover preview, the
  // mini player, Shorts), so "the first video element" is not always the one
  // on screen. Prefer the watch page's player, then whatever is playing.
  function mainVideo() {
    const videos = [...document.querySelectorAll('video')];
    if (videos.length < 2) return videos[0] || null;
    const playing = (v) => !v.paused && !v.ended;
    const inMain = videos.filter((v) => v.closest('#movie_player'));
    return inMain.find(playing) || videos.find(playing) || inMain[0] || videos[0];
  }

  /** True while any video in the page is playing or buffering. */
  function isPlaying() {
    if ([...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended)) return true;
    try {
      const player = document.getElementById('movie_player');
      const state = player && typeof player.getPlayerState === 'function' ? player.getPlayerState() : -1;
      return state === 1 || state === 3; // playing, buffering
    } catch (_) {
      return false;
    }
  }

  function watchUrl(videoId, listId) {
    const url = new URL('https://www.youtube.com/watch');
    url.searchParams.set('v', videoId);
    if (listId) url.searchParams.set('list', listId);
    return url.href;
  }

  // ------------------------------------------------------------ navigation

  // Describes a YouTube URL the way YouTube's own links do, so its router
  // can load the page in place. Null for pages we don't know how to describe.
  function endpointFor(target) {
    const path = target.pathname + target.search;
    const videoId = target.searchParams.get('v');
    const listId = target.searchParams.get('list');
    if (target.pathname === '/watch' && videoId) {
      return {
        commandMetadata: { webCommandMetadata: { url: path, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
        watchEndpoint: listId ? { videoId, playlistId: listId } : { videoId },
      };
    }
    if (target.pathname === '/playlist' && listId) {
      return {
        commandMetadata: { webCommandMetadata: { url: path, webPageType: 'WEB_PAGE_TYPE_PLAYLIST', rootVe: 5754, apiUrl: '/youtubei/v1/browse' } },
        browseEndpoint: { browseId: 'VL' + listId },
      };
    }
    return null;
  }

  function showsTarget(target) {
    const here = new URL(location.href);
    return (
      here.pathname === target.pathname &&
      here.searchParams.get('v') === target.searchParams.get('v') &&
      here.searchParams.get('list') === target.searchParams.get('list')
    );
  }

  /**
   * Goes to `url`. Between YouTube pages this asks YouTube's own router to
   * swap the page in place, which keeps the player and loaded scripts alive;
   * if the router doesn't pick it up, it falls back to a normal page load.
   */
  function navigate(url) {
    if (location.href === url) return;
    const target = new URL(url, location.href);
    const app = onYouTube && target.origin === location.origin ? document.querySelector('ytd-app') : null;
    const endpoint = app ? endpointFor(target) : null;
    if (!endpoint) {
      location.assign(url);
      return;
    }
    let started = false;
    const onStart = () => {
      started = true;
    };
    document.addEventListener('yt-navigate-start', onStart, { once: true });
    try {
      app.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }));
    } catch (_) {}
    setTimeout(() => {
      document.removeEventListener('yt-navigate-start', onStart);
      if (!started && !showsTarget(target)) location.assign(url);
    }, 800);
  }

  // -------------------------------------------------------------- settings

  // Settings and hide rules. A copy is cached per origin so the page can be
  // adjusted before its first paint, then refreshed from the app.
  const settings = {
    value: null,
    rules: [],
    version: '',  // the app's version, for the Settings panel
    listeners: new Set(),

    use(bundle) {
      if (!bundle || !bundle.settings) return;
      this.value = bundle.settings;
      this.rules = Array.isArray(bundle.rules) ? bundle.rules : this.rules;
      this.version = bundle.version || this.version;
      store.set('settings', { settings: this.value, rules: this.rules, version: this.version });
      for (const listener of this.listeners) {
        try {
          listener(this.value, this.rules);
        } catch (_) {}
      }
    },

    /** Calls `listener(settings, rules)` now if known, and on every change. */
    subscribe(listener) {
      this.listeners.add(listener);
      if (this.value) listener(this.value, this.rules);
    },

    async refresh() {
      this.use(await invoke('get_settings'));
    },

    /** Merges `patch` into the settings and stores them. */
    async update(patch) {
      const next = Object.assign({}, this.value, patch);
      const stored = await invoke('set_settings', { settings: next });
      this.use({ settings: stored, rules: this.rules });
    },

    isHidden(rule) {
      const chosen = this.value && this.value.hide ? this.value.hide[rule.id] : undefined;
      return typeof chosen === 'boolean' ? chosen : !!rule.default;
    },
  };
  settings.use(store.get('settings', null));
  settings.refresh().catch(() => {});

  // ------------------------------------------------------------ formatting

  const pad = (n) => String(n).padStart(2, '0');

  /** Local calendar date as YYYY-MM-DD, `offset` days from today. */
  function dayString(offset) {
    const d = new Date();
    d.setDate(d.getDate() + (offset || 0));
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /** 3725 -> "1h 2m"; 95 -> "1m"; 40 -> "40s". */
  function fmtDuration(seconds) {
    const s = Math.max(0, Math.round(seconds || 0));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }

  /** 3725 -> "1:02:05"; 95 -> "1:35". */
  function fmtClock(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    const hrs = Math.floor(s / 3600);
    const min = Math.floor((s % 3600) / 60);
    return (hrs ? hrs + ':' + pad(min) : String(min)) + ':' + pad(s % 60);
  }

  function fmtAgo(unixSeconds) {
    const diff = Math.max(0, Date.now() / 1000 - unixSeconds);
    if (diff < 90) return 'just now';
    if (diff < 3600) return Math.round(diff / 60) + ' min ago';
    if (diff < 86400) return Math.round(diff / 3600) + ' h ago';
    const days = Math.round(diff / 86400);
    return days === 1 ? 'yesterday' : days + ' days ago';
  }

  // --------------------------------------------------------- metrics view

  const STATS_CSS = `
    .tiles { display: grid; grid-template-columns: repeat(var(--tile-cols, 4), minmax(0, 1fr)); gap: 8px; }
    .tile { background: #1a1a1d; border: 1px solid #2a2a2e; border-radius: 10px; padding: 12px; min-width: 0; }
    .tile .k { color: #a5a5ab; font-size: 12px; }
    .tile .v { color: #f1f1f1; font-size: 22px; font-weight: 600; margin-top: 2px; white-space: nowrap; }
    .chart { margin-top: 16px; }
    .chart .k { color: #a5a5ab; font-size: 12px; margin-bottom: 8px; }
    .bars { display: grid; grid-template-columns: repeat(7, 1fr); align-items: end; height: 72px; border-bottom: 1px solid #333338; }
    .bar { position: relative; height: 100%; display: flex; align-items: flex-end; justify-content: center; outline: none; }
    .bar i { display: block; width: 14px; max-width: 60%; background: #338ced; border-radius: 4px 4px 0 0; }
    .bar:hover i, .bar:focus-visible i { background: #6fb0f5; }
    .bar:focus-visible { box-shadow: inset 0 0 0 2px #3ea6ff; border-radius: 4px; }
    .bar .tip {
      display: none; position: absolute; bottom: calc(100% + 4px); left: 50%; transform: translateX(-50%);
      background: #2c2c31; color: #f1f1f1; border: 1px solid #44444b; border-radius: 6px;
      padding: 3px 7px; font-size: 11px; white-space: nowrap; z-index: 2; pointer-events: none;
    }
    .bar:first-child .tip { left: 0; transform: none; }
    .bar:last-child .tip { left: auto; right: 0; transform: none; }
    .bar:hover .tip, .bar:focus-visible .tip { display: block; }
    .axis { display: grid; grid-template-columns: repeat(7, 1fr); margin-top: 4px; color: #8a8a90; font-size: 11px; text-align: center; }
  `;

  /** Stat tiles plus a seven-day watch-time bar chart, from `get_overview`. */
  function statsView(overview) {
    const tile = (label, value) => h('div', { class: 'tile' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value));

    const byDay = new Map(overview.days.map((d) => [d.day, d.seconds]));
    const week = [];
    for (let offset = -6; offset <= 0; offset++) {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      week.push({ date: d, seconds: byDay.get(dayString(offset)) || 0 });
    }
    const max = Math.max(1, ...week.map((d) => d.seconds));

    const bars = h('div', { class: 'bars', role: 'list' });
    const axis = h('div', { class: 'axis', 'aria-hidden': 'true' });
    for (const d of week) {
      const label = d.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      const value = d.seconds > 0 ? fmtDuration(d.seconds) : 'nothing watched';
      const fill = document.createElement('i');
      // At least 2px when there is any watch time, so a short day still shows.
      fill.style.height = d.seconds > 0 ? Math.max(2, Math.round((d.seconds / max) * 64)) + 'px' : '0';
      bars.append(
        h('div', { class: 'bar', role: 'listitem', tabindex: '0', 'aria-label': label + ': ' + value }, fill, h('span', { class: 'tip' }, label + ' · ' + value))
      );
      axis.append(h('span', null, d.date.toLocaleDateString(undefined, { weekday: 'narrow' })));
    }

    return h(
      'div',
      { class: 'stats' },
      h(
        'div',
        { class: 'tiles' },
        tile('Watched today', fmtDuration(overview.todaySeconds)),
        tile('Last 7 days', fmtDuration(overview.weekSeconds)),
        tile('All time', fmtDuration(overview.totalSeconds)),
        tile('Videos finished', overview.videosFinished + ' of ' + overview.videosPlayed)
      ),
      h('div', { class: 'chart' }, h('div', { class: 'k' }, 'Watch time, last 7 days'), bars, axis)
    );
  }

  window.__tt = {
    ctx: onYouTube ? 'youtube' : 'home',
    invoke,
    h,
    logo,
    applyCss,
    store,
    settings,
    currentPage,
    mainVideo,
    isPlaying,
    watchUrl,
    navigate,
    dayString,
    fmtDuration,
    fmtClock,
    fmtAgo,
    statsView,
    STATS_CSS,
    SIDEBAR_WIDTH: 320,
  };
})();
