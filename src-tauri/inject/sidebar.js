// Tube Theatre sidebar: library, analytics and settings, drawn beside the
// page on both YouTube and the app's home view. Needs core.js.
(() => {
  'use strict';

  const tt = window.__tt;
  if (!tt || window.__ttSidebar) return;
  window.__ttSidebar = true;

  const { invoke, h, logo, applyCss, store, currentPage, watchUrl } = tt;
  const WIDTH = tt.SIDEBAR_WIDTH;
  const onYouTube = tt.ctx === 'youtube';

  // Where to find things on YouTube's pages. Expect to adjust these when
  // YouTube changes its markup.
  const SELECTORS = {
    watchTitle: 'ytd-watch-metadata h1',
    watchChannel: 'ytd-watch-metadata ytd-channel-name a',
    panelItems: 'ytd-playlist-panel-video-renderer',
    panelTitle: 'ytd-playlist-panel-renderer .title',
    pageItems: 'ytd-playlist-video-renderer',
    itemTitle: '#video-title',
    itemChannel: '#byline, ytd-channel-name a',
  };

  // ----------------------------------------------------------------- state

  const state = {
    open: store.get('open', true),
    tab: store.get('tab', 'library'),
    library: [],
    expanded: new Set(store.get('expanded', [])),
    videos: new Map(), // playlist row id -> videos
    message: null, // { text, error }
  };

  // -------------------------------------------------------------------- UI

  const PANEL_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .panel {
      position: fixed; top: 0; left: 0; bottom: 0; width: ${WIDTH}px;
      z-index: 2147483647; display: flex; flex-direction: column;
      background: #0f0f0f; color: #f1f1f1; border-right: 1px solid #2a2a2a;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    }
    .panel[hidden], .opener[hidden] { display: none; }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; }
    .brand { font-weight: 600; font-size: 14px; flex: 1; }
    button {
      font: inherit; color: inherit; background: none; border: 0; padding: 0;
      cursor: pointer;
    }
    button:focus-visible, input:focus-visible { outline: 2px solid #3ea6ff; outline-offset: 1px; }
    .icon { width: 26px; height: 26px; border-radius: 6px; color: #aaa; }
    .icon:hover { background: #272727; color: #fff; }
    .tabs { display: flex; padding: 0 8px; border-bottom: 1px solid #2a2a2a; }
    .tab { padding: 8px 10px; color: #aaa; border-bottom: 2px solid transparent; }
    .tab:hover { color: #fff; }
    .tab[aria-selected="true"] { color: #fff; border-bottom-color: #fff; }
    .body { flex: 1; overflow-y: auto; padding: 12px; }
    .add { display: flex; gap: 6px; }
    input {
      flex: 1; min-width: 0; font: inherit; color: #f1f1f1; background: #181818;
      border: 1px solid #333; border-radius: 6px; padding: 6px 8px;
    }
    input::placeholder { color: #777; }
    .primary { padding: 6px 12px; border-radius: 6px; background: #f1f1f1; color: #0f0f0f; font-weight: 600; }
    .primary:hover { background: #fff; }
    .primary:disabled { opacity: .5; cursor: default; }
    .msg { margin-top: 8px; color: #aaa; min-height: 18px; }
    .msg.error { color: #ff8a80; }
    .list { margin-top: 8px; }
    .row { display: flex; align-items: center; gap: 4px; border-radius: 6px; }
    .row:hover { background: #1c1c1c; }
    .row .main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; padding: 7px 6px; text-align: left; }
    .row .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row .count { color: #888; font-variant-numeric: tabular-nums; }
    .row .remove { visibility: hidden; flex: none; }
    .row:hover .remove, .row .remove:focus-visible { visibility: visible; }
    .caret { width: 12px; color: #888; flex: none; }
    .videos { margin: 0 0 6px 18px; }
    .video .main { padding: 5px 6px; }
    .video .sub { color: #888; font-size: 11px; }
    .video .text { flex: 1; min-width: 0; }
    .video .text > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .video.current { background: #263850; }
    .playlist.current > .main .label { font-weight: 600; }
    .empty { color: #888; padding: 6px; }
    .brand { display: flex; align-items: center; gap: 8px; }
    .logo { display: block; flex: none; }
    /* Slightly lifted from YouTube's #0f0f0f so the button reads as ours.
       On YouTube it sits just under the top bar, clear of the menu button. */
    .opener {
      position: fixed; left: 0; top: ${onYouTube ? 64 : 14}px; z-index: 2147483647;
      width: 36px; height: 36px; display: grid; place-items: center;
      border-radius: 0 9px 9px 0; background: #1d1d22;
      border: 1px solid #34343c; border-left: 0;
      box-shadow: 0 1px 6px rgba(0, 0, 0, .5); cursor: pointer;
    }
    .opener:hover { background: #2a2a31; }
    .stats { --tile-cols: 2; }
    h3 { font-size: 12px; font-weight: 600; color: #a5a5ab; margin: 18px 0 6px; }
    h3:first-child { margin-top: 0; }
    .opt { display: flex; align-items: flex-start; gap: 8px; padding: 5px 2px; cursor: pointer; }
    .opt input { flex: none; margin: 2px 0 0; width: 15px; height: 15px; accent-color: #3ea6ff; }
    .opt.stack { flex-direction: column; gap: 4px; cursor: default; }
    .hint { display: block; color: #8a8a90; font-size: 12px; }
    select {
      width: 100%; font: inherit; color: #f1f1f1; background: #181818;
      border: 1px solid #333; border-radius: 6px; padding: 5px 6px;
    }
    select:focus-visible { outline: 2px solid #3ea6ff; outline-offset: 1px; }
    .secondary { margin-top: 8px; padding: 6px 12px; border-radius: 6px; border: 1px solid #44444b; }
    .secondary:hover { background: #272727; }
    .secondary:disabled { opacity: .5; cursor: default; }
    .pair { margin: 6px 0; }
    .version { margin-top: 22px; padding-top: 10px; border-top: 1px solid #2a2a2a; font-variant-numeric: tabular-nums; }
    .pair .secondary { margin-top: 0; flex: none; }
    .pair input { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
    ${tt.STATS_CSS}
  `;

  // Makes room for the panel instead of covering the page.
  const PAGE_CSS = `
    html.tt-open ytd-app { margin-left: ${WIDTH}px !important; width: calc(100% - ${WIDTH}px) !important; }
    html.tt-open #masthead-container { left: ${WIDTH}px !important; width: calc(100% - ${WIDTH}px) !important; }
    html.tt-open ytd-mini-guide-renderer, html.tt-open tp-yt-app-drawer { left: ${WIDTH}px !important; }
    html.tt-open #tt-home { margin-left: ${WIDTH}px; }
    /* In theater and single-column layouts YouTube sizes the player from the
       window's width; size it from the width that is left instead. */
    html.tt-open ytd-watch-flexy[full-bleed-player]:not([fullscreen]) #full-bleed-container {
      height: calc(var(--ytd-watch-flexy-height-ratio, 9) / var(--ytd-watch-flexy-width-ratio, 16) * (100vw - ${WIDTH}px)) !important;
      min-height: 0 !important;
    }
  `;

  let hostEl, panel, opener, body, input, addButton, message;
  const tabButtons = {};

  function mount() {
    if (hostEl) return;
    hostEl = document.createElement('div');
    hostEl.id = 'tube-theatre';
    const shadow = hostEl.attachShadow({ mode: 'open' });
    applyCss(shadow, PANEL_CSS);
    applyCss(document, PAGE_CSS);

    const tab = (id, label) =>
      (tabButtons[id] = h('button', { class: 'tab', role: 'tab', onclick: () => setTab(id) }, label));

    body = h('div', { class: 'body' });
    panel = h(
      'div',
      { class: 'panel', role: 'complementary', 'aria-label': 'Tube Theatre' },
      h(
        'div',
        { class: 'head' },
        h('div', { class: 'brand' }, logo(18), 'Tube Theatre'),
        onYouTube && h('button', { class: 'icon', title: 'Home', 'aria-label': 'Home', onclick: goHome }, '⌂'),
        h('button', { class: 'icon', title: 'Hide sidebar (⌘B)', 'aria-label': 'Hide sidebar', onclick: () => setOpen(false) }, '‹')
      ),
      h('div', { class: 'tabs', role: 'tablist' }, tab('library', 'Library'), tab('analytics', 'Analytics'), tab('settings', 'Settings')),
      body
    );
    opener = h('button', { class: 'opener', title: 'Show sidebar (⌘B)', 'aria-label': 'Show sidebar', onclick: () => setOpen(true) }, logo(20));
    shadow.append(panel, opener);
    document.documentElement.append(hostEl);

    applyOpen();
    renderTab();
    refreshLibrary();

    // With YouTube's top bar hidden the button can sit in the corner.
    tt.settings.subscribe(() => {
      const topBar = tt.settings.rules.find((rule) => rule.id === 'topBar');
      opener.style.top = onYouTube && topBar && tt.settings.isHidden(topBar) ? '14px' : '';
    });
  }

  function panelVisible() {
    return state.open && !document.fullscreenElement;
  }

  function applyOpen() {
    if (!hostEl) return;
    const visible = panelVisible();
    panel.hidden = !visible;
    opener.hidden = visible || !!document.fullscreenElement;
    document.documentElement.classList.toggle('tt-open', visible);
    // YouTube sizes its player from window resize events.
    window.dispatchEvent(new Event('resize'));
  }

  function setOpen(open) {
    state.open = open;
    store.set('open', open);
    applyOpen();
    if (open) refreshLibrary();
  }

  function setTab(id) {
    state.tab = id;
    store.set('tab', id);
    renderTab();
  }

  function renderTab() {
    for (const [id, button] of Object.entries(tabButtons)) {
      button.setAttribute('aria-selected', String(id === state.tab));
    }
    if (state.tab === 'library') renderLibrary();
    else if (state.tab === 'analytics') renderAnalytics();
    else renderSettings();
  }

  // ------------------------------------------------------------- settings

  const QUALITY_OPTIONS = [
    ['auto', 'Let YouTube decide'],
    ['hd1080', '1080p'],
    ['hd720', '720p'],
    ['large', '480p'],
    ['medium', '360p'],
  ];
  const IDLE_OPTIONS = [[0, 'Never'], [5, '5 minutes'], [10, '10 minutes'], [30, '30 minutes'], [60, '1 hour']];
  const PURGE_OPTIONS = [[0, 'Only at launch'], [15, 'Every 15 minutes'], [30, 'Every 30 minutes'], [60, 'Every hour']];

  let settingsNote = null; // { text, error } shown under the settings

  async function saveSettings(patch) {
    try {
      await tt.settings.update(patch);
      settingsNote = null;
    } catch (error) {
      settingsNote = { text: 'Could not save: ' + error, error: true };
    }
    if (state.tab === 'settings') renderSettings();
  }

  function check(label, checked, onchange, hint) {
    const box = h('input', { type: 'checkbox' });
    box.checked = checked;
    box.addEventListener('change', () => onchange(box.checked));
    return h('label', { class: 'opt' }, box, h('span', null, label, hint && h('span', { class: 'hint' }, hint)));
  }

  function select(label, options, value, onchange) {
    const control = h('select', null, options.map(([v, text]) => h('option', { value: String(v) }, text)));
    control.value = String(value);
    control.addEventListener('change', () => onchange(control.value));
    return h('label', { class: 'opt stack' }, h('span', null, label), control);
  }

  function renderSettings() {
    const value = tt.settings.value;
    if (!value) {
      body.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
      tt.settings.refresh().then(
        () => state.tab === 'settings' && renderSettings(),
        (error) => state.tab === 'settings' && body.replaceChildren(h('div', { class: 'msg error' }, 'Could not load settings: ' + error))
      );
      return;
    }

    const ruleRow = (rule, hint) =>
      check(rule.label, tt.settings.isHidden(rule), (on) => saveSettings({ hide: Object.assign({}, value.hide, { [rule.id]: on }) }), hint);
    const hideRows = tt.settings.rules.filter((rule) => !rule.layout).map((rule) => ruleRow(rule));
    const layoutRows = tt.settings.rules
      .filter((rule) => rule.layout)
      .map((rule) => ruleRow(rule, rule.id === 'centerVideo' ? 'Hides the column beside the video so the video is centered at full width.' : null));

    const clearButton = h('button', { class: 'secondary' }, 'Clear caches now');
    clearButton.addEventListener('click', async () => {
      clearButton.disabled = true;
      try {
        const supported = await invoke('purge_caches');
        settingsNote = supported ? { text: 'Caches cleared. You stay signed in.' } : { text: 'Cache clearing is only available on macOS.', error: true };
      } catch (error) {
        settingsNote = { text: 'Could not clear caches: ' + error, error: true };
      }
      if (state.tab === 'settings') renderSettings();
    });

    body.replaceChildren(
      h('h3', null, 'Hide on YouTube'),
      ...hideRows,
      h('h3', null, 'Playback'),
      ...layoutRows,
      check('Ambient mode', value.ambient, (on) => saveSettings({ ambient: on }), 'Keeps YouTube in its dark theme, which the glow needs.'),
      select('Default video quality', QUALITY_OPTIONS, value.defaultQuality, (v) => saveSettings({ defaultQuality: v })),
      h('div', { class: 'hint' }, 'Each video starts here. You can still pick any quality in the player.'),
      h('h3', null, 'Memory'),
      select('Leave YouTube when idle for', IDLE_OPTIONS, value.idleUnloadMinutes, (v) => saveSettings({ idleUnloadMinutes: Number(v) })),
      select('Clear caches', PURGE_OPTIONS, value.cachePurgeMinutes, (v) => saveSettings({ cachePurgeMinutes: Number(v) })),
      clearButton,
      h('div', { class: 'msg' + (settingsNote && settingsNote.error ? ' error' : ''), role: 'status' }, settingsNote ? settingsNote.text : ''),
      h('h3', null, 'Remote control'),
      ...remoteSection(value),
      h('div', { class: 'hint version' }, 'Tube Theatre ' + (tt.settings.version || ''))
    );

    if (!remoteLoaded) refreshRemote();
  }

  // What the app says about its remote-control server; null until asked.
  let remoteInfo = null;
  let remoteLoaded = false;

  async function refreshRemote() {
    remoteLoaded = true;
    try {
      remoteInfo = await invoke('get_remote_info');
    } catch (_) {
      remoteInfo = null;
    }
    if (state.tab === 'settings') renderSettings();
  }

  function remoteSection(value) {
    const rows = [
      check(
        'Allow remote control on this network',
        value.remoteEnabled,
        async (on) => {
          await saveSettings({ remoteEnabled: on });
          // Give the server a moment to start or stop before asking about it.
          setTimeout(refreshRemote, 400);
        },
        'For the Tube Theatre Chrome extension on another computer. Anyone on your network who has the pairing code can control playback, and the connection is not encrypted.'
      ),
    ];
    if (!value.remoteEnabled) return rows;

    const info = remoteInfo;
    if (!info || !info.enabled) {
      rows.push(h('div', { class: 'hint' }, 'Starting…'));
      return rows;
    }
    if (info.error) {
      rows.push(h('div', { class: 'msg error', role: 'alert' }, info.error));
      return rows;
    }
    if (!info.pairingCode) {
      rows.push(h('div', { class: 'msg error', role: 'alert' }, 'This computer is not on a network.'));
      return rows;
    }

    const code = h('input', { type: 'text', readonly: true, 'aria-label': 'Pairing code', spellcheck: 'false' });
    code.value = info.pairingCode;
    code.addEventListener('focus', () => code.select());
    const copy = h('button', { class: 'secondary' }, 'Copy');
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(info.pairingCode);
        copy.textContent = 'Copied';
      } catch (_) {
        code.focus();
        copy.textContent = 'Press ⌘C';
      }
    });
    const renew = h('button', { class: 'secondary' }, 'New pairing code');
    renew.addEventListener('click', async () => {
      if (!confirm('Create a new pairing code?\n\nEvery paired remote is disconnected and has to be paired again.')) return;
      try {
        remoteInfo = await invoke('new_remote_token');
      } catch (error) {
        settingsNote = { text: 'Could not create a new code: ' + error, error: true };
      }
      setTimeout(refreshRemote, 400);
    });
    const connected = info.clients === 1 ? '1 remote connected' : info.clients + ' remotes connected';
    rows.push(
      h('div', { class: 'hint' }, 'Paste this pairing code into the extension:'),
      h('div', { class: 'add pair' }, code, copy),
      h('div', { class: 'hint' }, (info.running ? 'Listening on port ' + info.port : 'Starting…') + ' · ' + connected),
      renew
    );
    return rows;
  }

  async function renderAnalytics() {
    body.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
    try {
      const overview = await invoke('get_overview', { today: tt.dayString(0) });
      if (state.tab === 'analytics') body.replaceChildren(tt.statsView(overview));
    } catch (error) {
      if (state.tab === 'analytics') body.replaceChildren(h('div', { class: 'msg error' }, 'Could not load metrics: ' + error));
    }
  }

  function setMessage(text, error) {
    state.message = text ? { text, error: !!error } : null;
    if (message) {
      message.textContent = text || '';
      message.className = 'msg' + (error ? ' error' : '');
    }
  }

  function renderLibrary() {
    if (state.tab !== 'library' || !body) return;
    const draft = input ? input.value : '';
    const hadFocus = input && hostEl.shadowRoot.activeElement === input;

    input = h('input', { type: 'text', placeholder: 'Paste a playlist or video link', 'aria-label': 'YouTube link', spellcheck: 'false' });
    input.value = draft;
    addButton = h('button', { class: 'primary', onclick: addFromInput }, 'Add');
    message = h('div', { class: 'msg', role: 'status' });
    if (state.message) setMessage(state.message.text, state.message.error);

    const page = currentPage();
    const list = h('div', { class: 'list' });
    for (const playlist of state.library) {
      list.append(renderPlaylist(playlist, page));
    }

    body.replaceChildren(h('div', { class: 'add' }, input, addButton), message, list);
    if (hadFocus) input.focus();
  }

  function renderPlaylist(playlist, page) {
    const isSingles = playlist.kind === 'singles';
    const expanded = state.expanded.has(playlist.id);
    const isCurrent = !isSingles && page.listId === playlist.ytId;
    const title = playlist.title || (isSingles ? 'Singles' : 'Untitled playlist');

    const row = h(
      'div',
      { class: 'row playlist' + (isCurrent ? ' current' : '') },
      h(
        'button',
        { class: 'main', 'aria-expanded': String(expanded), title, onclick: () => toggleExpanded(playlist.id) },
        h('span', { class: 'caret' }, expanded ? '▾' : '▸'),
        h('span', { class: 'label' }, title),
        h('span', { class: 'count' }, String(playlist.videoCount))
      ),
      !isSingles && h('button', { class: 'icon', title: 'Play playlist', 'aria-label': 'Play ' + title, onclick: () => openPlaylist(playlist) }, '▶'),
      !isSingles &&
        h('button', { class: 'icon remove', title: 'Remove from library', 'aria-label': 'Remove ' + title, onclick: () => removePlaylist(playlist, title) }, '×')
    );
    if (!expanded) return row;

    const videos = state.videos.get(playlist.id);
    const children = h('div', { class: 'videos' });
    if (!videos) {
      children.append(h('div', { class: 'empty' }, 'Loading…'));
    } else if (videos.length === 0) {
      children.append(
        h('div', { class: 'empty' }, isSingles ? 'No single videos yet.' : 'Videos appear once the playlist has been opened.')
      );
    } else {
      for (const video of videos) {
        const current = page.videoId === video.ytId && (isSingles ? !page.listId : isCurrent);
        const label = video.title || video.ytId;
        children.append(
          h(
            'div',
            { class: 'row video' + (current ? ' current' : '') },
            h(
              'button',
              { class: 'main', title: label, 'aria-current': current ? 'true' : null, onclick: () => openVideo(playlist, video) },
              h('span', { class: 'text' }, h('div', null, label), video.channel && h('div', { class: 'sub' }, video.channel))
            ),
            h('button', { class: 'icon remove', title: 'Remove from library', 'aria-label': 'Remove ' + label, onclick: () => removeVideo(playlist, video) }, '×')
          )
        );
      }
    }
    return h('div', null, row, children);
  }

  // --------------------------------------------------------------- actions

  const go = tt.navigate;

  function goHome() {
    if (!onYouTube) return;
    invoke('go_home').catch((error) => setMessage('Could not open Home: ' + error, true));
  }

  async function refreshLibrary() {
    try {
      state.library = await invoke('get_library');
      const known = new Set(state.library.map((p) => p.id));
      for (const id of [...state.expanded]) if (!known.has(id)) state.expanded.delete(id);
      await Promise.all([...state.expanded].map(loadVideos));
      renderLibrary();
    } catch (error) {
      setMessage('Could not load the library: ' + (error && error.message ? error.message : error), true);
    }
  }

  async function loadVideos(playlistId) {
    state.videos.set(playlistId, await invoke('get_videos', { playlistId }));
  }

  async function toggleExpanded(playlistId) {
    if (state.expanded.has(playlistId)) state.expanded.delete(playlistId);
    else state.expanded.add(playlistId);
    store.set('expanded', [...state.expanded]);
    renderLibrary();
    if (state.expanded.has(playlistId)) {
      try {
        await loadVideos(playlistId);
      } catch (error) {
        setMessage(String(error), true);
      }
      renderLibrary();
    }
  }

  async function addFromInput() {
    const url = input.value.trim();
    if (!url) return;
    addButton.disabled = true;
    try {
      const added = await invoke('add_link', { url });
      input.value = '';
      state.expanded.add(added.playlistId);
      store.set('expanded', [...state.expanded]);
      setMessage(added.existed ? 'Already in your library. Opening it.' : 'Added.');
      await refreshLibrary();
      go(added.openUrl);
    } catch (error) {
      setMessage(typeof error === 'string' ? error : (error && error.message) || 'Could not add that link.', true);
    } finally {
      addButton.disabled = false;
    }
  }

  function openPlaylist(playlist) {
    const videos = state.videos.get(playlist.id);
    if (videos && videos.length) go(watchUrl(videos[0].ytId, playlist.ytId));
    else go('https://www.youtube.com/playlist?list=' + encodeURIComponent(playlist.ytId));
  }

  function openVideo(playlist, video) {
    go(watchUrl(video.ytId, playlist.kind === 'singles' ? null : playlist.ytId));
  }

  async function removePlaylist(playlist, title) {
    if (!confirm('Remove "' + title + '" from your Tube Theatre library?\n\nThe playlist on YouTube is not affected.')) return;
    try {
      await invoke('remove_playlist', { playlistId: playlist.id });
      setMessage('Removed.');
      await refreshLibrary();
    } catch (error) {
      setMessage(String(error), true);
    }
  }

  async function removeVideo(playlist, video) {
    try {
      await invoke('remove_video', { playlistId: playlist.id, videoId: video.ytId });
      await refreshLibrary();
    } catch (error) {
      setMessage(String(error), true);
    }
  }

  // ------------------------------------------------- reading the open page

  const text = (node) => (node && node.textContent ? node.textContent.replace(/\s+/g, ' ').trim() : '');

  function idFromHref(href) {
    try {
      const v = new URL(href, location.origin).searchParams.get('v');
      return v && /^[\w-]{11}$/.test(v) ? v : null;
    } catch (_) {
      return null;
    }
  }

  function collectPage() {
    const page = currentPage();
    if (!page.videoId && !page.listId) return null;

    const pageTitle = document.title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*-\s*YouTube$/, '').trim();
    const out = {
      listId: page.listId,
      listTitle: null,
      videoId: page.videoId,
      videoTitle: null,
      videoChannel: null,
      items: [],
    };

    if (page.videoId) {
      out.videoTitle = text(document.querySelector(SELECTORS.watchTitle)) || null;
      out.videoChannel = text(document.querySelector(SELECTORS.watchChannel)) || null;
    }

    if (page.listId) {
      const onPlaylistPage = page.path === '/playlist';
      out.listTitle = onPlaylistPage ? pageTitle || null : text(document.querySelector(SELECTORS.panelTitle)) || null;
      const seen = new Set();
      const rows = document.querySelectorAll(onPlaylistPage ? SELECTORS.pageItems : SELECTORS.panelItems);
      rows.forEach((row) => {
        const link = row.querySelector('a[href*="watch?v="]');
        const ytId = link && idFromHref(link.getAttribute('href'));
        if (!ytId || seen.has(ytId)) return;
        seen.add(ytId);
        out.items.push({
          ytId,
          title: text(row.querySelector(SELECTORS.itemTitle)),
          channel: text(row.querySelector(SELECTORS.itemChannel)),
          idx: out.items.length + 1,
        });
      });
    }
    return out;
  }

  let lastSync = '';
  async function syncPage() {
    const page = collectPage();
    if (!page) return;
    const key = JSON.stringify(page);
    if (key === lastSync) return;
    try {
      const changed = await invoke('sync_page', { page });
      lastSync = key;
      if (changed) await refreshLibrary();
    } catch (_) {
      // Not signed in to the bridge yet, or the page is mid-navigation.
    }
  }

  let syncTimers = [];
  function scheduleSync() {
    if (!onYouTube) return;
    syncTimers.forEach(clearTimeout);
    // The page fills in titles and playlist rows a little after navigating.
    syncTimers = [1500, 5000, 15000].map((ms) => setTimeout(syncPage, ms));
    renderLibrary();
  }

  // ---------------------------------------------------------------- wiring

  // Registered before YouTube's own scripts, so it runs first. Keys typed in
  // the sidebar must not reach YouTube's player shortcuts (k, f, space…).
  function onKey(event) {
    if (event.type === 'keydown' && event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(!state.open);
      return;
    }
    if (!hostEl || !event.composedPath().includes(hostEl)) return;
    event.stopImmediatePropagation();
    if (event.type === 'keydown' && event.key === 'Enter' && event.composedPath()[0] === input) {
      event.preventDefault();
      addFromInput();
    }
  }
  for (const type of ['keydown', 'keypress', 'keyup']) window.addEventListener(type, onKey, true);

  document.addEventListener('fullscreenchange', applyOpen);
  document.addEventListener('yt-navigate-finish', scheduleSync);

  function start() {
    mount();
    scheduleSync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
