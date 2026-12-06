// Connection to the Tube Theatre app. Shared by the popup and the
// keyboard-shortcut handler.

const STORAGE_KEY = 'pairing';

/** Turns a pairing code (`ws://host:port/#token`) into `{ url, token }`, or throws. */
export function parsePairingCode(code) {
  let parsed;
  try {
    parsed = new URL(String(code).trim());
  } catch (_) {
    throw new Error('That is not a pairing code. Copy it from Tube Theatre → Settings → Remote control.');
  }
  const token = parsed.hash.slice(1);
  if (parsed.protocol !== 'ws:' || !parsed.hostname || !/^[0-9a-f]{32}$/.test(token)) {
    throw new Error('That is not a pairing code. Copy it from Tube Theatre → Settings → Remote control.');
  }
  return { url: 'ws://' + parsed.host + '/', token };
}

export async function loadPairing() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return stored[STORAGE_KEY] || null;
}

export async function savePairing(pairing) {
  if (pairing) await chrome.storage.local.set({ [STORAGE_KEY]: pairing });
  else await chrome.storage.local.remove(STORAGE_KEY);
}

/**
 * Opens a connection and pairs. Handlers: onOpen(), onState(state),
 * onClose(reason). Returns { send(name, args) -> Promise<data>, close() }.
 */
export function connect(pairing, handlers = {}) {
  let socket;
  try {
    socket = new WebSocket(pairing.url);
  } catch (error) {
    // A malformed saved address throws here rather than failing to connect.
    queueMicrotask(() => handlers.onClose && handlers.onClose('The saved pairing code is not usable. Paste it again.'));
    return { send: () => Promise.reject(new Error('Not connected.')), close() {} };
  }
  const pending = new Map();
  let nextId = 1;
  let reason = 'Could not reach Tube Theatre. Check that it is running with remote control on, and that both computers are on the same network.';
  let paired = false;

  socket.addEventListener('open', () => {
    socket.send(JSON.stringify({ type: 'hello', token: pairing.token }));
  });

  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (_) {
      return;
    }
    if (message.type === 'welcome') {
      paired = true;
      if (handlers.onOpen) handlers.onOpen();
    } else if (message.type === 'state') {
      if (handlers.onState) handlers.onState(message);
    } else if (message.type === 'result') {
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      if (message.ok) waiting.resolve(message.data);
      else waiting.reject(new Error(message.error || 'The command failed.'));
    } else if (message.type === 'error') {
      reason = message.error || reason;
    }
  });

  socket.addEventListener('close', () => {
    for (const waiting of pending.values()) waiting.reject(new Error('Disconnected.'));
    pending.clear();
    if (handlers.onClose) handlers.onClose(paired ? 'Disconnected from Tube Theatre.' : reason);
  });

  return {
    send(name, args) {
      return new Promise((resolve, reject) => {
        if (!paired || socket.readyState !== WebSocket.OPEN) {
          reject(new Error('Not connected.'));
          return;
        }
        const id = nextId++;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ type: 'command', id, name, ...(args || {}) }));
      });
    },
    close() {
      handlers.onClose = null;
      socket.close();
    },
  };
}
