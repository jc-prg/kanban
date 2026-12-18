// Reload after an update. A home screen web app on iOS is resumed from memory instead of being
// reloaded, so it kept running the old code until it was removed and added again.
// The server (backend/spa.js) writes a build id — a hash of index.html incl. all ?v= asset hashes —
// into <meta name="app-build"> and serves it as /app-build.json (no-store). On start and whenever the
// app becomes visible again this compares both and reloads once per new build, with ?b=<build> so
// iOS can't answer from its cache. Not while something is unsaved (appUpdateBusy): then the next return.
(function () {
  const meta = document.querySelector('meta[name="app-build"]');
  const current = meta && meta.content;
  if (!current) return;
  const base = document.querySelector('meta[name="base-path"]')?.content || '';

  const KEY = 'kanbanBuildReload';
  const store = {
    get() { try { return sessionStorage.getItem(KEY); } catch { return null; } },
    set(v) { try { sessionStorage.setItem(KEY, v); } catch { /* reload anyway */ } },
  };

  // Drop the ?b= of our own reload from the address again; show "Updated to v…" briefly
  const here = new URL(location.href);
  const updated = here.searchParams.has('b');
  if (updated) {
    here.searchParams.delete('b');
    history.replaceState(history.state, '', here.pathname + here.search + here.hash);
  }

  // Unsaved work blocks the reload. Other modules may add checks to window._appUpdateBusy (a Set of fns).
  const SKIP_BACKDROPS = new Set(['loginBackdrop', 'twoFactorBackdrop']);
  function appUpdateBusy() {
    if (typeof saveTimer !== 'undefined' && saveTimer) return true;            // state.js board autosave
    if (typeof _boardSaving !== 'undefined' && _boardSaving) return true;
    if (typeof _mvCompose !== 'undefined' && _mvCompose) return true;          // mailview.js compose form
    const a = document.activeElement;
    if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return true;
    for (const el of document.querySelectorAll('.modal-backdrop')) {
      if (!SKIP_BACKDROPS.has(el.id) && getComputedStyle(el).display !== 'none') return true;
    }
    return [...(window._appUpdateBusy || [])].some(fn => { try { return fn(); } catch { return false; } });
  }

  let checking = false;
  async function check() {
    if (checking || document.hidden) return;
    checking = true;
    try {
      const r = await fetch(`${base}/app-build.json?t=${Date.now()}`, { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) return;
      const { build } = await r.json();
      if (!build || build === current) return;
      if (store.get() === build) return;   // already reloaded for this build: no loop if iOS stays stale
      if (appUpdateBusy()) return;
      store.set(build);
      const url = new URL(location.href);
      url.searchParams.set('b', build);
      location.replace(url.toString());
    } catch { /* offline: try again on the next return */ } finally {
      checking = false;
    }
  }

  // On return, give timers frozen while in the background (autosave debounce) a moment to flush first
  let pending = null;
  function checkSoon() { clearTimeout(pending); pending = setTimeout(check, 1500); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSoon(); });
  window.addEventListener('pageshow', e => { if (e.persisted) checkSoon(); });
  window.addEventListener('load', checkSoon, { once: true });

  if (updated) {
    const show = async () => {
      let version = '';
      try { version = (await (await fetch(`${base}/app-build.json?t=${Date.now()}`, { cache: 'no-store' })).json()).version || ''; } catch { /* no number then */ }
      const el = document.createElement('div');
      el.className = 'app-update-toast';
      el.setAttribute('role', 'status');
      el.textContent = version ? `Updated to v${version}` : 'Updated';
      document.body.appendChild(el);
      setTimeout(() => el.classList.add('app-update-toast--out'), 2500);
      setTimeout(() => el.remove(), 3000);
    };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
  }
  window.appUpdateBusy = appUpdateBusy;   // tests
})();
