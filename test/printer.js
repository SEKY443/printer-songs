/* A pretend printer and phone: plays a motor file and "records" it. Used by the tests only. */
const E = require('../engine.js');
function random(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
/** delay: seconds before the song; drift: clock error in ppm; room: noise level in dB (the loudest motor tone is about -48 at volume 30). */
exports.record = (gcode, { rate = E.RATE, delay = 6.3, drift = 40, room = -62, hiss = -80, seed = 1 } = {}) => {
  const lines = [...gcode.matchAll(/^M1006 A(\d+) B(\d+) L(\d+) C(\d+) D(\d+) M(\d+) E(\d+) F(\d+) N(\d+)$/gm)].map(m => m.slice(1).map(Number));
  const speed = 1 + drift / 1e6, total = lines.reduce((a, l) => a + l[1], 0) * E.UNIT, x = new Float32Array(Math.ceil((delay + total * speed + 3) * rate)), rnd = random(seed);
  let low = 0; for (let i = 0; i < x.length; i++) { low = low * .985 + (rnd() - .5) * .3; x[i] = low * 10 ** (room / 20) * 1.6 + (rnd() - .5) * 3.4 * 10 ** (hiss / 20); }
  let t = delay;
  for (const [a, units, va, c, , vc, e, , ve] of lines) {
    const from = Math.round(t * rate), n = Math.round(units * E.UNIT * speed * rate);
    for (const [motor, p, v] of [['A', a, va], ['C', c, vc], ['E', e, ve]]) {
      if (!p) continue;
      const note = p + E.OFFSET, g = 10 ** ((E.response(motor, note) - (100 - v) * .16) / 20) * 1.41, w = 2 * Math.PI * E.hz(note) / rate;     // every line starts the vibration again
      for (let i = 0; i < n; i++) { const s = g * Math.min(1, i / 40, (n - i) / 40); x[from + i] += s * (Math.sin(w * i) + .08 * Math.sin(2 * w * i) + .06 * Math.sin(3 * w * i) + .03 * Math.sin(5 * w * i)); }
    }
    t += units * E.UNIT * speed;
  }
  return x;
};
exports.power = (x, rate, from, to, f) => { const a = Math.max(0, Math.round(from * rate)), n = Math.round(to * rate) - a, w = 2 * Math.PI * f / rate; let r = 0, m = 0, k = 0; for (let i = 0; i < n; i++) { const h = .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / n), v = (x[a + i] || 0) * h; r += v * Math.cos(w * i); m += v * Math.sin(w * i); k += h; } return 2 * Math.hypot(r, m) / k; };
/** How many longer notes are the strongest tone within half an octave, at the right time, in their own group. */
exports.inTune = (plan, result, shortest = .15) => {
  let good = 0, all = 0; const leaks = [];
  for (const piece of plan.pieces) piece.lanes.forEach((lane, which) => { for (const n of lane) {
    if (n.steps || n.e - n.s < shortest) continue;
    const g = plan.layers[n.l].group, x = result.groups[g].samples, at = f => exports.power(x, result.rate, n.s + .01, n.e - .01, f), own = at(E.hz(n.p));
    let best = true; for (let k = -6; k <= 6; k++) if (k && Math.abs(k) > 1 && at(E.hz(n.p + k)) > own) { const busy = plan.pieces.some(p => p.lanes.some(l => l.some(o => o !== n && plan.layers[o.l].group === g && o.s < n.e && o.e > n.s && Math.abs(o.p - n.p - k) < 2))); if (!busy) best = false; }
    all++; good += best && own > 0;
    for (const o of piece.lanes[1 - which] || []) if (!o.steps && o.s < n.s + .02 && o.e > n.e - .02 && plan.layers[o.l].group !== g && E.clash(n, o) === 0 && !plan.pieces.some(p => p.lanes.some(l => l.some(m => plan.layers[m.l].group === g && m !== n && m.s < n.e && m.e > n.s && [1, 2, 3, 4, 5].some(h => Math.abs(m.p + 12 * Math.log2(h) - o.p) < 1.5))))) leaks.push(20 * Math.log10(at(E.hz(o.p)) / own + 1e-6));
  } });
  leaks.sort((a, b) => a - b);
  return { good, all, share: good / all, leak: leaks.length ? leaks[Math.floor(leaks.length * .9)] : null, pairs: leaks.length };
};
