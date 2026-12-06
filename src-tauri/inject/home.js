// Tube Theatre home view: what to resume, watch metrics and play history.
// Drawn on the app's own page, shown at launch. Needs core.js.
(() => {
  'use strict';

  const tt = window.__tt;
  if (!tt || tt.ctx !== 'home' || window.__ttHome) return;
  window.__ttHome = true;

  const { h, invoke, logo, fmtClock, fmtAgo } = tt;

  const CSS = `
    #tt-home {
      min-height: 100vh; box-sizing: border-box; padding: 20px 32px 48px 64px;
      color: #f1f1f1; font: 14px/1.45 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      transition: margin-left .12s ease;
    }
    #tt-home * { box-sizing: border-box; }
    #tt-home .wrap { max-width: 1080px; margin: 0 auto; }
    #tt-home header { display: flex; align-items: center; gap: 10px; height: 36px; margin-bottom: 28px; }
    #tt-home h1 { font-size: 18px; font-weight: 600; margin: 0; }
    #tt-home h2 { font-size: 13px; font-weight: 600; color: #a5a5ab; margin: 32px 0 12px; text-transform: none; }
    #tt-home a { color: inherit; text-decoration: none; }
    #tt-home a:focus-visible { outline: 2px solid #3ea6ff; outline-offset: -2px; border-radius: 10px; }
    #tt-home .thumb { position: relative; display: block; aspect-ratio: 16 / 9; background: #1a1a1d; border-radius: 10px; overflow: hidden; }
    #tt-home .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    #tt-home .thumb .len {
      position: absolute; right: 6px; bottom: 9px; background: rgba(0, 0, 0, .8);
      border-radius: 4px; padding: 0 5px; font-size: 11px; font-variant-numeric: tabular-nums;
    }
    #tt-home .progress { position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: rgba(255, 255, 255, .25); }
    #tt-home .progress i { display: block; height: 100%; background: #f1f1f1; }
    #tt-home .title { font-weight: 600; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    #tt-home .sub { color: #a5a5ab; font-size: 12px; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    #tt-home .resume { display: grid; grid-template-columns: minmax(0, 320px) minmax(0, 1fr); gap: 20px; align-items: center; }
    #tt-home .resume .title { font-size: 20px; }
    #tt-home .resume .cta {
      display: inline-block; margin-top: 14px; padding: 8px 16px; border-radius: 8px;
      background: #f1f1f1; color: #0f0f0f; font-weight: 600;
    }
    #tt-home .resume:hover .cta { background: #fff; }

    #tt-home .row {
      display: flex; gap: 14px; overflow-x: auto; padding-bottom: 14px;
      scroll-snap-type: x proximity; scrollbar-width: thin; scrollbar-color: #3a3a40 transparent;
    }
    #tt-home .card { flex: 0 0 216px; scroll-snap-align: start; }
    #tt-home .card .title { margin-top: 8px; font-size: 13px; }
    #tt-home .card:hover .thumb, #tt-home .resume:hover .thumb { outline: 2px solid #55555c; outline-offset: -2px; }
    #tt-home .chart { max-width: 480px; }
    #tt-home .empty { color: #a5a5ab; padding: 28px; border: 1px dashed #333338; border-radius: 12px; text-align: center; }
    #tt-home .error { color: #ff8a80; }
    @media (max-width: 760px) {
      #tt-home .resume { grid-template-columns: 1fr; }
      #tt-home .stats { --tile-cols: 2; }
    }
    ${tt.STATS_CSS}
  `;

  const fraction = (item) => (item.duration > 0 ? Math.min(1, item.position / item.duration) : 0);
  const finished = (item) => item.completed > 0 && item.position < 5;

  function thumb(item, eager) {
    const img = h('img', {
      src: 'https://i.ytimg.com/vi/' + encodeURIComponent(item.ytId) + '/mqdefault.jpg',
      alt: '',
      loading: eager ? 'eager' : 'lazy',
      decoding: 'async',
    });
    img.addEventListener('error', () => img.remove());
    const bar = document.createElement('i');
    bar.style.width = Math.round((finished(item) ? 1 : fraction(item)) * 100) + '%';
    return h(
      'span',
      { class: 'thumb' },
      img,
      item.duration > 0 && h('span', { class: 'len' }, fmtClock(item.duration)),
      (finished(item) || fraction(item) > 0) && h('span', { class: 'progress' }, bar)
    );
  }

  const titleOf = (item) => item.title || 'Untitled video';

  function resumeCard(item) {
    return h(
      'a',
      { class: 'resume', href: tt.watchUrl(item.ytId, item.listId) },
      thumb(item, true),
      h(
        'div',
        null,
        h('div', { class: 'title' }, titleOf(item)),
        h('div', { class: 'sub' }, [item.channel, fmtClock(item.position) + ' of ' + fmtClock(item.duration)].filter(Boolean).join(' · ')),
        h('span', { class: 'cta' }, 'Resume')
      )
    );
  }

  function historyCard(item) {
    const status = finished(item) ? 'Finished' : fraction(item) > 0 ? Math.round(fraction(item) * 100) + '% watched' : '';
    return h(
      'a',
      { class: 'card', href: tt.watchUrl(item.ytId, item.listId), title: titleOf(item) },
      thumb(item, false),
      h('div', { class: 'title' }, titleOf(item)),
      h('div', { class: 'sub' }, item.channel || ' '),
      h('div', { class: 'sub' }, [status, fmtAgo(item.lastWatchedAt)].filter(Boolean).join(' · '))
    );
  }

  async function render() {
    const root = document.getElementById('tt-home');
    if (!root) return;
    const wrap = h('div', { class: 'wrap' }, h('header', null, logo(26), h('h1', null, 'Tube Theatre')));
    root.replaceChildren(wrap);

    let overview;
    try {
      overview = await invoke('get_overview', { today: tt.dayString(0) });
    } catch (error) {
      wrap.append(h('div', { class: 'empty error', role: 'alert' }, 'Could not load your history: ' + error));
      return;
    }

    if (overview.history.length === 0) {
      wrap.append(h('div', { class: 'empty' }, 'Nothing watched yet. Open the sidebar and paste a playlist or video link to start.'));
      return;
    }

    if (overview.resume) wrap.append(h('h2', null, 'Continue watching'), resumeCard(overview.resume));
    wrap.append(h('h2', null, 'Watch time'), tt.statsView(overview));
    wrap.append(h('h2', null, 'History'), h('div', { class: 'row' }, overview.history.map(historyCard)));
  }

  function start() {
    tt.applyCss(document, CSS);
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  // Coming back from YouTube with the back button restores a cached page.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) render();
  });
})();
