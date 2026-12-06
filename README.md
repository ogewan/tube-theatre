# Tube Theatre

A minimalist, low-memory YouTube browser for macOS. It plays playlists and
single videos you add by link, with a sidebar for your library.

It keeps one system webview, loads YouTube only while you watch, hides the
parts of YouTube you don't want, remembers where you stopped, and can be
controlled from another computer with the bundled Chrome extension.

## Install

Download `TubeTheatre-macos-universal.dmg` from the latest
[release](../../releases) or from the newest run under
[Actions](../../actions), open it and drag Tube Theatre to Applications. It
runs on Apple silicon and Intel Macs (macOS 11 or later) with nothing else
installed.

The app is not signed with an Apple developer certificate, so macOS blocks it
the first time. Either run

```sh
xattr -dr com.apple.quarantine "/Applications/Tube Theatre.app"
```

or try to open it once, then go to System Settings → Privacy & Security and
choose "Open Anyway".

## Build from source

Requires Rust (via rustup), Node 18+ and the Xcode command line tools.

```sh
npm install
npm run dev
```

The first build takes a few minutes. Toggle the sidebar with ⌘B.

To build the installable app yourself:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri build -- --target universal-apple-darwin
```

The app and disk image land in
`src-tauri/target/universal-apple-darwin/release/bundle/`. Every push to
`main` is also built by GitHub Actions, and pushing a tag such as `v0.1.0`
publishes a release.

## How it works

- One Tauri window with a single system webview. It opens on the app's own
  home page (`dist/index.html`) and loads youtube.com only when you play
  something. There is no bundled browser engine and no second webview.
- Four scripts in `src-tauri/inject/` are injected into every page:
  - `core.js` decides whether the page is the home page or YouTube and holds
    shared helpers.
  - `sidebar.js` draws the sidebar (library, analytics, settings).
  - `tracker.js` saves the playhead, resumes videos and counts watch time.
  - `tweaks.js` hides the parts of YouTube you switched off, keeps ambient
    mode available, sets the starting video quality and leaves YouTube when it
    sits idle.
  - `remote.js` carries out commands from the remote and reports playback.
  - `home.js` draws the home view: continue watching, metrics and history.
- The scripts call Rust commands. Only the home page and youtube.com pages may
  call them (`src-tauri/capabilities/`).
- Data is a SQLite file in the app's data folder
  (`~/Library/Application Support/com.tubetheatre.app/tubetheatre.db`).
- Navigation is limited to the home page, YouTube and Google sign-in pages.

## Remote control

The `extension/` folder is a Chrome extension that controls the player from
another computer on the same network.

1. In Tube Theatre, open the sidebar → Settings → Remote control, turn it on
   and copy the pairing code. macOS may ask whether to allow incoming
   connections; allow it.
2. On the other computer, open `chrome://extensions`, turn on Developer mode,
   choose "Load unpacked" and select the `extension/` folder.
3. Click the extension's icon and paste the pairing code.

The popup shows what is playing and has play/pause, previous/next, seek,
volume, the library and the hide toggles. Keyboard shortcuts for play/pause,
next and previous can be set at `chrome://extensions/shortcuts`.

Remote control is off by default. The app listens on port 8765 and accepts
only clients that send the pairing code. The connection is unencrypted
`ws://`, so use it on a network you trust. "New pairing code" in Settings
disconnects every paired remote. The message format is described at the top
of `src-tauri/src/remote.rs`.

## Memory

- YouTube is loaded only while you are using it. After the idle time set in
  Settings with nothing playing and no input, the app saves the playhead and
  returns to the home view, which frees YouTube's memory.
- Web caches (disk, memory and fetch caches, service workers) are cleared at
  launch, when leaving YouTube, and on the interval set in Settings. Cookies
  and local storage are kept, so you stay signed in.
- Each video starts at 720p by default; change that in Settings. You can still
  pick any quality in the player.

## Changing what gets hidden

The built-in rules are in `src-tauri/inject/hide-rules.json`. To fix or add
selectors without rebuilding, put a file of the same shape at
`~/Library/Application Support/com.tubetheatre.app/hide-rules.json`; it
replaces the built-in rules on the next page load. An invalid file is ignored.

## Test

```sh
cd src-tauri && cargo test
```

## License

MIT. See [LICENSE](LICENSE).
