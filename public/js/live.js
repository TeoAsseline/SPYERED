/**
 * public/js/live.js — liaison temps réel commune aux pages de l'app.
 *
 * - Ouvre le socket (socket.io servi par le serveur, aucun CDN) et signale si la page est visible :
 *   page cachée = le serveur passe par le Web Push.
 * - Affiche les notifications reçues (toast, son, vibration) et tient à jour le compteur #notif-count.
 * - Gère l'abonnement Web Push de cet appareil.
 * Expose Spy.live = { socket, on(evt, fn), refreshCount(), push: { status(), enable(), disable() } }.
 */
'use strict';

(function () {
  const Spy = window.Spy;
  const listeners = { notification: [], state: [], connect: [] };
  let socket = null;

  function connect() {
    if (socket || typeof window.io !== 'function') return socket;
    socket = window.io({ transports: ['websocket', 'polling'] });
    const presence = () => socket.emit('presence', { visible: document.visibilityState === 'visible' });
    socket.on('connect', () => { presence(); listeners.connect.forEach(fn => fn()); });
    socket.on('state', s => listeners.state.forEach(fn => fn(s)));
    socket.on('notification', n => {
      if (document.visibilityState === 'visible') {
        Spy.toast(n.title + (n.body ? ' — ' + n.body : ''), n.kind === 'kill' ? 'error' : 'ok');
        if (Spy.sound) Spy.sound.play(n.kind === 'kill' ? 'alert' : 'notify');
        if (Spy.vibrate) Spy.vibrate(n.kind === 'kill' ? [200, 80, 200, 80, 200] : [120, 60, 120]);
      }
      bump(1);
      listeners.notification.forEach(fn => fn(n));
    });
    document.addEventListener('visibilitychange', presence);
    return socket;
  }

  function bump(delta) {
    const el = document.getElementById('notif-count');
    if (!el) return;
    const n = Math.max(0, (Number(el.dataset.n) || 0) + delta);
    setCount(n);
  }
  function setCount(n) {
    const el = document.getElementById('notif-count');
    if (!el) return;
    el.dataset.n = String(n);
    el.textContent = n > 9 ? '9+' : String(n);
    el.hidden = n === 0;
  }
  async function refreshCount() {
    const r = await Spy.api('GET', '/api/notifications');
    if (r.ok) setCount(r.data.unread);
    return r.ok ? r.data : null;
  }

  // ── Web Push ─────────────────────────────────────────────────────
  const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const b64ToBytes = b64 => {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  };

  async function pushStatus() {
    if (!supported()) return { state: 'unsupported' };
    const r = await Spy.api('GET', '/api/push/key');
    if (!r.ok || !r.data.enabled) return { state: 'server-off' };
    if (Notification.permission === 'denied') return { state: 'denied' };
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    return { state: sub ? 'on' : 'off', key: r.data.publicKey };
  }

  async function enablePush() {
    const st = await pushStatus();
    if (st.state !== 'off' && st.state !== 'on') return st.state;
    if (await Notification.requestPermission() !== 'granted') return 'denied';
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(st.key) });
    const r = await Spy.api('POST', '/api/push/subscribe', { subscription: sub.toJSON() });
    return r.ok ? 'on' : (r.data.error || 'error');
  }

  async function disablePush() {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) {
      await Spy.api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    return 'off';
  }

  Spy.live = {
    get socket() { return connect(); },
    on(evt, fn) { connect(); (listeners[evt] || (listeners[evt] = [])).push(fn); },
    refreshCount, setCount,
    push: { supported, status: pushStatus, enable: enablePush, disable: disablePush },
  };
  connect();
})();
