/**
 * public/js/sound.js — sons de l'Agence, synthétisés en Web Audio (aucun fichier, aucun CDN),
 * et vibrations. Expose Spy.sound.play(nom), Spy.sound.configure(prefs), Spy.vibrate(motif).
 *
 * Les navigateurs n'autorisent le son qu'après un geste de l'utilisateur : le contexte audio
 * est créé au premier toucher ou à la première touche, et tout son demandé avant est ignoré.
 * Les préférences du compte (sons, vibrations) sont respectées et gardées en localStorage
 * pour les pages qui jouent un son avant d'avoir interrogé le serveur.
 */
'use strict';

(function () {
  const STORE = 'spyered.prefs';
  let prefs = { sound: true, vibration: true };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (_) { /* défaut */ }

  let ctx = null;
  let master = null;

  function unlock() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach(ev => window.addEventListener(ev, unlock, { passive: true }));

  /** Une note : oscillateur + enveloppe. */
  function tone({ type = 'sine', freq = 440, to = null, start = 0, dur = 0.12, vol = 0.6, attack = 0.005 }) {
    const t0 = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  /** Bruit blanc filtré (tampon, souffle). */
  function noise({ start = 0, dur = 0.08, vol = 0.5, freq = 1200 }) {
    const t0 = ctx.currentTime + start;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    src.buffer = buffer;
    filter.type = 'lowpass';
    filter.frequency.value = freq;
    gain.gain.value = vol;
    src.connect(filter).connect(gain).connect(master);
    src.start(t0);
  }

  const SOUNDS = {
    click:   () => tone({ type: 'square', freq: 1800, dur: 0.03, vol: 0.15 }),
    type:    () => tone({ type: 'square', freq: 2400 + Math.random() * 400, dur: 0.015, vol: 0.05 }),
    tick:    () => tone({ type: 'triangle', freq: 1000, dur: 0.05, vol: 0.3 }),
    // Message secret reçu : deux notes claires.
    notify:  () => { tone({ freq: 880, dur: 0.14, vol: 0.5 }); tone({ freq: 1320, start: 0.12, dur: 0.22, vol: 0.45 }); },
    // Réussite : arpège montant (vert radar).
    success: () => [523, 659, 784, 1047].forEach((f, i) => tone({ type: 'triangle', freq: f, start: i * 0.08, dur: 0.18, vol: 0.4 })),
    // Refus, erreur : bourdon descendant.
    denied:  () => { tone({ type: 'sawtooth', freq: 220, to: 140, dur: 0.22, vol: 0.25 }); },
    // Alerte, élimination : sirène grave en deux temps.
    alert:   () => [0, 0.28].forEach(s => tone({ type: 'sawtooth', freq: 330, to: 660, start: s, dur: 0.24, vol: 0.3 })),
    // Coup de tampon : choc sourd.
    stamp:   () => { noise({ dur: 0.09, vol: 0.7, freq: 900 }); tone({ freq: 120, to: 60, dur: 0.16, vol: 0.7 }); },
    // Révélation : balayage montant.
    reveal:  () => tone({ type: 'sine', freq: 300, to: 1600, dur: 0.5, vol: 0.35, attack: 0.05 }),
  };

  function play(name) {
    if (!prefs.sound || !ctx || ctx.state !== 'running' || !SOUNDS[name]) return;
    try { SOUNDS[name](); } catch (_) { /* audio indisponible : silence */ }
  }

  /** Vibration (Android ; iOS l'ignore). Motif en millisecondes, ex. [100, 50, 100]. */
  function vibrate(pattern) {
    if (!prefs.vibration || !navigator.vibrate) return;
    // Avant le premier geste, le navigateur refuse (et le signale en erreur) : on s'abstient.
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try { navigator.vibrate(pattern); } catch (_) { /* ignoré */ }
  }

  function configure(next) {
    prefs = { ...prefs, ...next };
    try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch (_) { /* navigation privée */ }
  }

  window.Spy = window.Spy || {};
  window.Spy.sound = { play, configure, names: Object.keys(SOUNDS), unlock };
  window.Spy.vibrate = vibrate;
})();
