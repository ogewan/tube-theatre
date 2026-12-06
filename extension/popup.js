import { connect, loadPairing, parsePairingCode, savePairing } from './client.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props || {});
  node.append(...children.filter((c) => c != null));
  return node;
};

const clock = (seconds) => {
  const s = Math.max(0, Math.floor(seconds || 0));
  const pad = (n) => String(n).padStart(2, '0');
  const hrs = Math.floor(s / 3600);
  const min = Math.floor((s % 3600) / 60);
  return (hrs ? hrs + ':' + pad(min) : String(min)) + ':' + pad(s % 60);
};

let pairing = null;
let connection = null;
let state = { page: 'home' };
let retryTimer = null;
let seeking = false; // the position slider is being dragged
let settingVolume = false;
const openPlaylists = new Set();

// ------------------------------------------------------------- commands

async function send(name, args) {
  if (!connection) return undefined;
  try {
    return await connection.send(name, args);
  } catch (error) {
    showOffline(error.message);
    return undefined;
  }
}

// --------------------------------------------------------------- pairing

function showPairing(message) {
  $('remote').hidden = true;
  $('pairing').hidden = false;
  $('pair-cancel').hidden = !pairing;
  $('pair-forget').hidden = !pairing;
  $('pair-error').textContent = message || '';
  $('status').textContent = pairing ? '' : 'Not paired';
  $('status').className = '';
  $('code').value = '';
  $('code').focus();
}

function showRemote() {
  $('pairing').hidden = true;
  $('remote').hidden = false;
}

$('pair-open').addEventListener('click', () => {
  if ($('pairing').hidden) showPairing();
  else if (pairing) showRemote();
});
$('pair-cancel').addEventListener('click', showRemote);
$('pair-forget').addEventListener('click', async () => {
  disconnect();
  pairing = null;
  await savePairing(null);
  showPairing();
});

async function pairFromInput() {
  let next;
  try {
    next = parsePairingCode($('code').value);
  } catch (error) {
    $('pair-error').textContent = error.message;
    return;
  }
  disconnect();
  pairing = next;
  await savePairing(pairing);
  showRemote();
  open();
}
$('pair-save').addEventListener('click', pairFromInput);
$('code').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') pairFromInput();
});

// ------------------------------------------------------------ connection

function showOffline(message) {
  $('offline').textContent = message || '';
  $('offline').hidden = !message;
}

function setConnected(on) {
  $('status').textContent = on ? 'Connected' : 'Offline';
  $('status').className = on ? 'on' : '';
  for (const control of document.querySelectorAll('#remote button, #remote input')) control.disabled = !on;
  if (on) render();
}

function disconnect() {
  clearTimeout(retryTimer);
  if (connection) connection.close();
  connection = null;
}

function open() {
  disconnect();
  $('status').textContent = 'Connecting…';
  $('status').className = '';
  connection = connect(pairing, {
    onOpen() {
      showOffline('');
      setConnected(true);
      loadLibrary();
      loadToggles();
    },
    onState(next) {
      state = next;
      render();
    },
    onClose(reason) {
      connection = null;
      setConnected(false);
      showOffline(reason);
      // A wrong code won't fix itself; anything else is worth retrying.
      if (!/pairing code/i.test(reason)) retryTimer = setTimeout(open, 3000);
    },
  });
}

// ------------------------------------------------------------- rendering

function render() {
  const playing = state.page === 'youtube' && !!state.videoId;
  $('title').textContent = playing ? state.title || 'Loading…' : state.page === 'home' ? 'Home view' : 'Browsing YouTube';
  $('channel').textContent = playing ? (state.ad ? 'Advertisement' : state.channel || '') : 'Pick something from the library';
  $('thumb').style.backgroundImage = playing ? `url("https://i.ytimg.com/vi/${encodeURIComponent(state.videoId)}/mqdefault.jpg")` : '';

  const position = $('position');
  position.max = String(state.duration || 0);
  position.disabled = !connection || !playing || !state.duration;
  if (!seeking) {
    position.value = String(state.position || 0);
    $('elapsed').textContent = clock(state.position);
  }
  $('length').textContent = clock(state.duration);

  const toggle = $('toggle');
  const paused = !playing || state.paused;
  toggle.textContent = paused ? '▶' : '⏸';
  toggle.title = paused ? 'Play' : 'Pause';
  toggle.setAttribute('aria-label', toggle.title);
  for (const button of document.querySelectorAll('#transport button')) button.disabled = !connection || !playing;

  if (!settingVolume) $('volume').value = String(state.muted ? 0 : state.volume ?? 100);
  const mute = $('mute');
  mute.textContent = state.muted ? '🔇' : '🔊';
  mute.title = state.muted ? 'Unmute' : 'Mute';
  mute.setAttribute('aria-label', mute.title);

  for (const item of document.querySelectorAll('#library .video')) {
    item.classList.toggle('current', playing && item.dataset.video === state.videoId);
  }
}

// --------------------------------------------------------------- controls

$('toggle').addEventListener('click', () => send('toggle'));
for (const button of document.querySelectorAll('#transport [data-cmd]')) {
  button.addEventListener('click', () => {
    const value = button.dataset.value;
    send(button.dataset.cmd, value ? { value: Number(value) } : undefined);
  });
}

$('position').addEventListener('input', () => {
  seeking = true;
  $('elapsed').textContent = clock(Number($('position').value));
});
$('position').addEventListener('change', async () => {
  await send('seek', { value: Number($('position').value) });
  seeking = false;
});

$('volume').addEventListener('input', () => {
  settingVolume = true;
  send('volume', { value: Number($('volume').value) });
});
$('volume').addEventListener('change', () => {
  settingVolume = false;
});
$('mute').addEventListener('click', () => send('mute', { value: !state.muted }));
$('home').addEventListener('click', () => send('home'));

// ---------------------------------------------------------------- library

async function loadLibrary() {
  const playlists = await send('getLibrary');
  if (!playlists) return;
  const box = $('library');
  box.replaceChildren();
  if (!playlists.some((p) => p.videoCount > 0 || p.kind === 'playlist')) {
    box.append(el('div', { className: 'hint' }, 'Nothing in the library yet.'));
    return;
  }
  for (const playlist of playlists) {
    const title = playlist.title || (playlist.kind === 'singles' ? 'Singles' : 'Untitled playlist');
    const videos = el('div', { hidden: !openPlaylists.has(playlist.id) });
    const row = el('button', { className: 'item', title }, el('span', { className: 'count' }, String(playlist.videoCount)), title);
    row.addEventListener('click', async () => {
      if (openPlaylists.has(playlist.id)) openPlaylists.delete(playlist.id);
      else openPlaylists.add(playlist.id);
      videos.hidden = !openPlaylists.has(playlist.id);
      if (!videos.hidden) await fillVideos(videos, playlist);
    });
    box.append(row, videos);
    if (!videos.hidden) fillVideos(videos, playlist);
  }
}

async function fillVideos(box, playlist) {
  const videos = await send('getVideos', { playlistId: playlist.id });
  if (!videos) return;
  box.replaceChildren();
  if (!videos.length) {
    box.append(el('div', { className: 'hint item video' }, 'No videos yet.'));
    return;
  }
  for (const video of videos) {
    const label = video.title || video.ytId;
    const row = el('button', { className: 'item video', title: label }, label);
    row.dataset.video = video.ytId;
    row.addEventListener('click', () =>
      send('open', { videoId: video.ytId, listId: playlist.kind === 'singles' ? undefined : playlist.ytId })
    );
    box.append(row);
  }
  render();
}

async function loadToggles() {
  const toggles = await send('getToggles');
  if (!toggles) return;
  const box = $('toggles');
  box.replaceChildren();
  for (const toggle of toggles) {
    const input = el('input', { type: 'checkbox', checked: toggle.hidden });
    input.addEventListener('change', () => send('setHidden', { rule: toggle.id, hidden: input.checked }));
    box.append(el('label', { className: 'opt' }, input, toggle.layout ? toggle.label : 'Hide ' + toggle.label.toLowerCase()));
  }
}

// ------------------------------------------------------------------ start

pairing = await loadPairing();
if (pairing) {
  showRemote();
  setConnected(false);
  open();
} else {
  showPairing();
}
