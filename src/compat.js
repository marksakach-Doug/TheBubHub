// BubHub v10 — compat shim for legacy iframe games (chess.html, lotr.html…).
// Old games speak postMessage { t:'gu', game, k, p }; the hub used to reply
// { t:'gd', game, k, p }. This shim keeps that contract alive inside the new
// hub: roster/state/intent/result/denied all translated to/from room/store.
import { T } from '../net/protocol.js';

export function createCompat(stageRoot) {
  const frames = new Map(); // gameId -> { el, ready, queue: [] }
  let openId = null;
  const hooks = { onIntent: null, onResult: null, onTouched: null };

  function ensureFrame(meta, file) {
    let f = frames.get(meta.id);
    // A cached frame that has left the document has lost its browsing context,
    // so it can never postMessage again. Rebuild rather than hand back a dead
    // iframe — this is what used to make the second visit to any legacy game
    // open as a blank stage.
    if (f && !f.el.isConnected) { frames.delete(meta.id); f = null; }
    if (f) return f;
    const el = document.createElement('iframe');
    el.id = 'frame-' + meta.id;
    el.className = 'hidden';
    el.setAttribute('src', file);
// `fill` = the hub owns the frame height (canvas worlds); `grow` = the frame is
// sized to the game and the whole page scrolls. They are mutually exclusive, and
// only `fill` needs a CSS hook, because only `fill` overrides a reported height.
if (meta.fill) el.classList.add('frame-fill');
el.style.minHeight = (meta.height || 420) + 'px';
stageRoot.appendChild(el);
stageRoot.classList.remove('stage-idle');
f = { el: el, ready: false, queue: [], meta: meta };
    frames.set(meta.id, f);
    return f;
  }

  function down(gameId, k, p, from) {
    const f = frames.get(gameId);
    const m = { t: 'gd', game: gameId, k: k, p: p };
    if (from !== undefined) m.from = from;
    if (!f) return;
    if (!f.ready) { f.queue.push(m); return; }
    // A game the host never opened has no frame to speak to. That is a
    // silently dropped intent otherwise — say so once instead of vanishing.
    if (!f.el.isConnected || !f.el.contentWindow) {
      warnDeadFrame(gameId);
      return;
    }
    try { f.el.contentWindow.postMessage(m, '*'); } catch (e) { warnDeadFrame(gameId); }
  }

  const warnedDead = new Set();
  function warnDeadFrame(gameId) {
    if (warnedDead.has(gameId)) return;
    warnedDead.add(gameId);
    console.warn('legacy frame for "' + gameId + '" is gone — messages to it are dropped. Re-open the game.');
  }

  function pushRoster(gameId, rosterMsg) { down(gameId, 'roster', rosterMsg); }

  function open(meta, file) {
    frames.forEach(function (f) { f.el.classList.add('hidden'); });
    const f = ensureFrame(meta, file);
    // Frames live in the stage and hide rather than unmount, so re-assert
    // parenthood in case anything upstream moved them.
    if (f.el.parentNode !== stageRoot) stageRoot.appendChild(f.el);
    f.el.classList.remove('hidden');
    f.el.focus();
    f.el.contentWindow?.focus();
    stageRoot.classList.remove('stage-idle');
    openId = meta.id;
    document.body.classList.add('focus-mode');
    // fill games pin the frame to the viewport (no scroll); every other game
    // gets the scrollable stage so tall content stays reachable under the
    // fixed focus bar while the body stays locked.
    document.body.classList.toggle('stage-scroll', !meta.fill);
  }

  function close(gameId) {
    const id = gameId || openId;
    if (!id) return;
    const f = frames.get(id);
    if (f) {
      f.el.classList.add('hidden');
      try { f.el.contentWindow.postMessage({ t: 'gd', game: id, k: 'hide' }, '*'); } catch (e) {}
    }
    if (id === openId) openId = null;
    if (!openId) {
      let anyVisible = false;
      let anyScroll = false;
      frames.forEach(function (x) {
        if (!x.el.classList.contains('hidden')) {
          anyVisible = true;
          if (!(x.meta && x.meta.fill)) anyScroll = true;
        }
      });
      if (!anyVisible) {
        document.body.classList.remove('focus-mode', 'drawer-open', 'stage-scroll');
        if (!stageRoot.querySelector('.stage-host')) stageRoot.classList.add('stage-idle');
      } else {
        // another game is still visible (e.g. one close raced another open):
        // keep the scroll mode matching what remains on screen.
        document.body.classList.toggle('stage-scroll', anyScroll);
      }
    }
  }

  function closeAll() {
    frames.forEach(function (f, id) { close(id); });
  }

  function onMessage(e, ctx) {
    const m = e.data;
    if (!m || m.t !== 'gu') return;
    const game = m.game;
    const f = frames.get(game);
    if (m.k === 'hello') {
      if (f) {
        f.ready = true;
        const q = f.queue.splice(0);
        q.forEach(function (qm) { try { f.el.contentWindow.postMessage(qm, '*'); } catch (err) {} });
      }
      if (ctx && ctx.onHello) ctx.onHello(game);
      return;
    }
    if (m.k === 'height') {
      // `fill` games never own their height — the CSS pins the frame to the
      // viewport. `grow` games do report it; that's the point of `grow`.
      if (f && f.meta && !f.meta.fill && typeof m.p === 'number') {
        f.el.style.height = Math.min(Math.max(m.p, 200), 4000) + 'px';
      }
      return;
    }
    if (m.k === 'close') { close(game); return; }
    if (m.k === 'intent') {
      // Goldberg-style engines never post result; any intent counts as play.
      if (hooks.onTouched) { try { hooks.onTouched(game); } catch (err) {} }
      if (ctx && ctx.routeIntent) ctx.routeIntent(game, m.p);
      return;
    }
    if (m.k === 'state') {
      if (ctx && ctx.routeState) ctx.routeState(game, m.p);
      return;
    }
    if (m.k === 'result') {
      if (hooks.onResult) { try { hooks.onResult(game, m.p); } catch (err) {} }
      return;
    }
    if (m.k === 'denied') {
      if (ctx && ctx.routeDenied) ctx.routeDenied(game, m.p);
      return;
    }
    // 'say' and 'invite' from legacy: say is dropped (chat log stays clean),
    // invite is handled by hub invite plugin via ctx.
    if (m.k === 'invite') {
      if (ctx && ctx.onInvite) ctx.onInvite(game);
    }
  }

  return {
    hooks: hooks,
    open: open,
    close: close,
    closeAll: closeAll,
    pushRoster: pushRoster,
    down: down,
    onMessage: onMessage,
    get openId() { return openId; },
    isCompat(id) { return frames.has(id); }
  };
}

// Build the legacy roster payload old games expect:
// { you:{id,name,isHost}, room, roster:[{id,name,host}] }
export function legacyRoster(store) {
  const s = store.state;
  return {
    you: { id: s.me.id, name: s.me.name, isHost: s.isHost },
    room: s.roomId || '',
    roster: s.roster.map(function (m) { return { id: m.id, name: m.name, host: !!m.host }; })
  };
}

export { T };
