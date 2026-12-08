// Tube Theatre tweaks: hides the parts of YouTube the user switched off,
// keeps ambient mode available, sets the starting video quality, and leaves YouTube when
// it has sat idle. YouTube pages only. Needs core.js.
(() => {
  'use strict';

  const tt = window.__tt;
  if (!tt || tt.ctx !== 'youtube' || window.__ttTweaks) return;
  window.__ttTweaks = true;

  const { settings } = tt;

  // ------------------------------------------------------- hidden elements

  let sheet = null;
  let styleEl = null;

  function setCss(css) {
    if (!sheet && !styleEl) {
      sheet = tt.applyCss(document, '');
      // Without constructable sheets, applyCss appended a <style> element instead.
      if (!sheet) styleEl = document.documentElement.lastElementChild;
    }
    if (sheet) {
      // One rule per selector: a selector this browser can't parse then
      // drops only itself, not the rest of its group.
      while (sheet.cssRules.length) sheet.deleteRule(0);
      for (const rule of css) {
        try {
          sheet.insertRule(rule, sheet.cssRules.length);
        } catch (_) {}
      }
    } else if (styleEl) {
      styleEl.textContent = css.join('\n');
    }
  }

  function applyHiding(value, rules) {
    const css = [];
    for (const rule of rules) {
      if (!settings.isHidden(rule)) continue;
      for (const selector of rule.css || []) css.push(selector + ' { display: none !important; }');
      for (const extra of rule.also || []) css.push(extra.selector + ' { ' + extra.set + '; }');
    }
    // Never hide the glow layer unless ambient mode is switched off.
    if (!value.ambient) css.push('#cinematics-container, #cinematics { display: none !important; }');
    setCss(css);
  }

  // -------------------------------------------------------- fit to window

  // YouTube lays the watch page out from the window's width, but the sidebar
  // takes part of that, and hidden elements leave their column behind. These
  // rules make the page fit the space it really has, so it never scrolls
  // sideways:
  //  - tt-solo: nothing is showing beside the video (or "Center the video"
  //    is on), so the side column goes and the video takes the full width.
  //  - tt-narrow: under 1000px is left for the page, so the side column moves
  //    below the player the way YouTube does in a narrow window.
  // Selectors were checked against youtube.com in December 2026.
  const TWO_COLUMN = 'ytd-watch-flexy[is-two-columns_]:not([fullscreen])';
  const STACKED = 'html.tt-narrow:not(.tt-solo) ' + TWO_COLUMN + ':not([theater])';
  const FIT_CSS = `
    ytd-watch-flexy #columns, ytd-watch-flexy #primary, ytd-watch-flexy #player-container-outer { min-width: 0 !important; }
    html.tt-solo ytd-watch-flexy:not([fullscreen]) #secondary { display: none !important; }
    ${STACKED} #columns { flex-direction: column !important; align-items: center !important; }
    ${STACKED} #primary, ${STACKED} #primary-inner, ${STACKED} #secondary, ${STACKED} #secondary-inner { display: contents !important; }
    ${STACKED} #primary-inner > *, ${STACKED} #secondary-inner > * {
      width: calc(100% - 32px) !important; max-width: var(--ytd-watch-flexy-max-player-width) !important;
      margin-left: auto !important; margin-right: auto !important; box-sizing: border-box !important; order: 4;
    }
    ${STACKED} #player { order: 1 !important; margin-top: 12px !important; }
    ${STACKED} #secondary-inner > #playlist, ${STACKED} #secondary-inner > #panels,
    ${STACKED} #secondary-inner > #chat-container, ${STACKED} #secondary-inner > #donation-shelf { order: 2 !important; margin-top: 12px !important; }
    ${STACKED} #below { order: 3 !important; }
  `;
  tt.applyCss(document, FIT_CSS);

  // An element's own display, whatever its ancestors are doing.
  const shown = (el) => !!el && !el.hasAttribute('hidden') && getComputedStyle(el).display !== 'none';

  /** Whether anything the viewer wants is in the column beside the video. */
  function sideColumnInUse() {
    const side = document.querySelector('ytd-watch-flexy #secondary-inner');
    if (!side) return true;
    if (shown(side.querySelector('#playlist'))) return true;
    const related = side.querySelector('#related');
    if (shown(related) && related.children.length > 0) return true;
    if (shown(side.querySelector('ytd-live-chat-frame'))) return true;
    // An open transcript, description or comments panel. Ad panels don't count.
    return !!side.querySelector(
      '#panels ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]:not([target-id="engagement-panel-ads"])'
    );
  }

  function updateLayout() {
    const root = document.documentElement;
    if (!root) return; // the page has not started parsing yet
    const app = document.querySelector('ytd-app');
    const onWatchPage = !!document.querySelector('ytd-watch-flexy');
    const center = settings.rules.find((rule) => rule.id === 'centerVideo');
    const solo = onWatchPage && ((!!center && settings.isHidden(center)) || !sideColumnInUse());
    const narrow = !!app && app.clientWidth > 0 && app.clientWidth < 1000;
    if (root.classList.contains('tt-solo') === solo && root.classList.contains('tt-narrow') === narrow) return;
    root.classList.toggle('tt-solo', solo);
    root.classList.toggle('tt-narrow', narrow);
  }

  window.addEventListener('resize', updateLayout);
  document.addEventListener('yt-navigate-finish', updateLayout);
  setInterval(updateLayout, 1000);

  // ---------------------------------------------------------- dark theme

  // Ambient mode only exists in YouTube's dark theme, which is stored in the
  // PREF cookie's f6 flags. Returns true if the cookie had to change.
  function ensureDarkTheme() {
    const DARK = 0x400;
    const LIGHT = 0x80000;
    try {
      const match = document.cookie.match(/(?:^|;\s*)PREF=([^;]*)/);
      const parts = match && match[1] ? match[1].split('&').filter(Boolean) : [];
      const index = parts.findIndex((part) => part.startsWith('f6='));
      const flags = index >= 0 ? parseInt(parts[index].slice(3), 16) || 0 : 0;
      const wanted = (flags | DARK) & ~LIGHT;
      if (wanted === flags) return false;
      const entry = 'f6=' + wanted.toString(16);
      if (index >= 0) parts[index] = entry;
      else parts.push(entry);
      document.cookie = 'PREF=' + parts.join('&') + '; domain=.youtube.com; path=/; secure; max-age=' + 2 * 365 * 86400;
      return true;
    } catch (_) {
      return false;
    }
  }

  function applyTheme(value) {
    if (!value.ambient) return;
    const changed = ensureDarkTheme();
    // The theme is chosen by the server, so a changed cookie needs one reload.
    let reloaded = false;
    try {
      reloaded = sessionStorage.getItem('tt:dark-reload') === '1';
      if (changed && !reloaded) sessionStorage.setItem('tt:dark-reload', '1');
    } catch (_) {
      reloaded = true;
    }
    if (changed && !reloaded) location.reload();
  }

  // ---------------------------------------------------- default quality

  // YouTube's quality names, best first, and the height each stands for.
  const ORDER = ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
  const HEIGHT = { hd1080: 1080, hd720: 720, large: 480, medium: 360 };

  // The player reads its starting quality from here.
  function seedQuality(value) {
    const height = HEIGHT[value.defaultQuality];
    if (!height) return;
    try {
      const now = Date.now();
      let current = null;
      try {
        current = JSON.parse(JSON.parse(localStorage.getItem('yt-player-quality')).data).quality;
      } catch (_) {}
      if (current === height) return;
      localStorage.setItem(
        'yt-player-quality',
        JSON.stringify({
          data: JSON.stringify({ quality: height, previousQuality: height }),
          expiration: now + 365 * 86400 * 1000,
          creation: now,
        })
      );
    } catch (_) {}
  }

  // Each video is stepped down to the default once, when it starts. After
  // that the quality menu is the viewer's: a higher pick is left alone.
  let qualityAppliedTo = null;

  function applyDefaultQuality() {
    const wanted = settings.value && settings.value.defaultQuality;
    const wantedRank = ORDER.indexOf(wanted);
    if (wantedRank < 0) return;
    try {
      const player = document.getElementById('movie_player');
      if (!player || typeof player.getAvailableQualityLevels !== 'function' || player.classList.contains('ad-showing')) return;
      const data = typeof player.getVideoData === 'function' ? player.getVideoData() : null;
      const videoId = data && data.video_id;
      if (!videoId || videoId === qualityAppliedTo) return;
      const levels = player.getAvailableQualityLevels();
      const now = ORDER.indexOf(player.getPlaybackQuality());
      if (!levels.length || now < 0) return; // not loaded yet; try again next tick
      qualityAppliedTo = videoId;
      if (now >= wantedRank) return;
      const target = levels.find((q) => ORDER.indexOf(q) >= wantedRank);
      if (!target) return;
      // The same call the player's own quality menu makes, so a later pick
      // in that menu simply replaces it.
      if (typeof player.setPlaybackQualityRange === 'function') player.setPlaybackQualityRange(target, target);
      else if (typeof player.setPlaybackQuality === 'function') player.setPlaybackQuality(target);
    } catch (_) {}
  }

  // -------------------------------------------------------- idle unload

  let lastActive = Date.now();
  let leaving = false;
  const active = () => {
    lastActive = Date.now();
  };
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'scroll']) {
    window.addEventListener(type, active, { capture: true, passive: true });
  }

  let lastCheck = Date.now();

  function checkIdle() {
    const now = Date.now();
    // A long gap between checks means the computer slept or the page was
    // suspended. That is not the viewer being idle, so start counting afresh
    // instead of leaving the moment the page wakes up.
    if (now - lastCheck > 30000) active();
    lastCheck = now;

    // Never leave while something is playing, whichever player it is in.
    if (tt.isPlaying()) active();

    const minutes = settings.value ? settings.value.idleUnloadMinutes : 0;
    if (leaving || !minutes || Date.now() - lastActive < minutes * 60000) return;
    leaving = true;
    // Save the playhead, then free YouTube's memory by going to the home view,
    // where "Continue watching" brings the video back.
    if (typeof tt.flushProgress === 'function') tt.flushProgress();
    setTimeout(() => {
      // Playback may have started in the meantime.
      if (tt.isPlaying()) {
        leaving = false;
        active();
        return;
      }
      tt.invoke('go_home').catch(() => {
        leaving = false;
        active();
      });
    }, 400);
  }

  // ---------------------------------------------------------------- wiring

  let lastDefault = null;
  settings.subscribe((value, rules) => {
    applyHiding(value, rules);
    updateLayout();
    applyTheme(value);
    seedQuality(value);
    if (value.defaultQuality !== lastDefault) {
      lastDefault = value.defaultQuality;
      qualityAppliedTo = null;
    }
  });

  setInterval(() => {
    applyDefaultQuality();
    checkIdle();
  }, 3000);
})();
