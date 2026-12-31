/* Turns music into motor sounds for a Bambu Lab A1, and the recording of those sounds back into music.
   No network, no libraries. Works in a page (window.Engine) and in Node (module.exports).
   The numbers marked "measured" come from one A1. */
(function (root) {
'use strict';

const UNIT = 0.01;                 // M1006 counts time in units of 10 ms (measured)
const OFFSET = 35;                 // M1006 pitch = MIDI note - 35 (measured)
const LOW = 36, HIGH = 90, TOP = 101;   // clear range; up to TOP it is faint (measured)
const BEEP = 84, BEEP_ON = 15, BEEP_EVERY = 50;     // three beeps, half a second apart
const LEAD_IN = 100, AFTER_BEEPS = 60, BEFORE_BEEPS = 60;     // units of silence around them
const RATE = 24000;                // the recording is processed at this rate
const FRAME = 0.02;                // seconds per step of a loudness curve
const MAX_UNITS = 100;
const hz = p => 440 * 2 ** ((p - 69) / 12);

// How loud each motor is, in dB, for the notes 36, 39, 42 ... 99 (measured, smoothed).
const RESPONSE = {
  A: [-56, -46, -40, -40, -60, -70, -62, -50, -47, -50, -45, -50, -50, -58, -60, -61, -54, -53, -61, -62, -63, -65],
  C: [-55, -46, -39, -39, -55, -55, -54, -50, -47, -46, -47, -41, -38, -41, -47, -42, -41, -42, -48, -53, -53, -52],
  E: [-46, -40, -36, -38, -48, -48, -46, -44, -41, -38, -36, -38, -48, -55, -57, -57, -58, -57, -56, -57, -60, -62]
};
const response = (motor, p) => RESPONSE[motor][Math.max(0, Math.min(21, Math.round((p - 36) / 3)))];

/** Lets the page breathe during long work. */
function breather(progress) {
  let next = Date.now() + 40;
  return async share => {
    if (Date.now() < next) return;
    if (progress) progress(share);
    if (root.scheduler && root.scheduler.yield) await root.scheduler.yield();
    else await new Promise(done => setTimeout(done, 0));
    next = Date.now() + 40;
  };
}

// ------------------------------------------------------------------ FFT
const tables = new Map();
function table(n) {
  if (!tables.has(n)) {
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), swap = new Uint32Array(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    for (let i = 0, bits = Math.log2(n); i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r = r << 1 | (i >> b & 1); swap[i] = r >>> 0; }
    tables.set(n, { cos, sin, swap });
  }
  return tables.get(n);
}
function fft(re, im, inverse) {
  const n = re.length, { cos, sin, swap } = table(n), sign = inverse ? 1 : -1;
  for (let i = 0; i < n; i++) { const j = swap[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, step = n / size;
    for (let start = 0; start < n; start += size) for (let k = 0, w = 0; k < half; k++, w += step) {
      const a = start + k, b = a + half, c = cos[w], s = sign * sin[w];
      const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
      re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// ------------------------------------------------------------------ MIDI
const FAMILIES = ['piano', 'bells', 'organ', 'guitar', 'bass', 'strings', 'ensemble', 'brass', 'reed', 'pipe', 'lead', 'pad', 'effects', 'world', 'percussion', 'noises'];

/** Returns [{name, drum, notes: [{s, e, p, v}]}], times in seconds, v 0..1. */
function parseMidi(buffer) {
  const d = new Uint8Array(buffer), word = i => (d[i] << 24 | d[i + 1] << 16 | d[i + 2] << 8 | d[i + 3]) >>> 0;
  if (d.length < 14 || word(0) !== 0x4D546864) throw new Error('This is not a MIDI file.');
  const format = d[8] << 8 | d[9], count = d[10] << 8 | d[11], division = d[12] << 8 | d[13];
  if (format === 2) throw new Error('MIDI format 2 is not supported.');
  if (!division || division & 0x8000) throw new Error('This MIDI file uses film time codes, which are not supported.');
  const tempos = [[0, 500000]], parts = new Map();
  let at = 8 + word(4);
  for (let track = 0; track < count && at + 8 <= d.length;) {
    const tag = word(at), end = at + 8 + word(at + 4);
    if (end > d.length) throw new Error('This MIDI file is cut off.');
    if (tag === 0x4D54726B) readTrack(d, at + 8, end, track++, tempos, parts);
    at = end;
  }
  const last = new Map(tempos), marks = [];
  let sec = 0, prev = 0, us = 500000;
  for (const tick of [...last.keys()].sort((a, b) => a - b)) { sec += (tick - prev) * us / division / 1e6; prev = tick; us = last.get(tick); marks.push([tick, sec, us]); }
  const time = tick => { let m = marks[0]; for (const q of marks) { if (q[0] > tick) break; m = q; } return m[1] + (tick - m[0]) * m[2] / division / 1e6; };
  const loudest = Math.max(1, ...[...parts.values()].map(p => p.notes.reduce((m, n) => Math.max(m, n.v), 0)));
  return [...parts.values()].filter(p => p.notes.length).map(p => ({
    name: p.drum ? 'drums' : FAMILIES[p.program >> 3], drum: p.drum,
    notes: p.notes.map(n => ({ s: time(n.s), e: time(n.e), p: n.p, v: n.v / loudest })).sort((a, b) => a.s - b.s || b.p - a.p)
  }));
}
function readTrack(d, i, end, track, tempos, parts) {
  let tick = 0, status = 0;
  const held = new Map(), volume = {}, program = {};
  const need = n => { if (i + n > end) throw new Error('A track in this MIDI file is damaged.'); };
  const variable = () => { let n = 0, b; do { need(1); b = d[i++]; n = n * 128 + (b & 127); } while (b > 127); return n; };
  const release = (ch, p) => {
    const note = (held.get(ch * 128 + p) || []).shift();
    if (!note || tick <= note.s || !note.v) return;            // v 0: the part is muted
    const key = track * 16 + ch;
    if (!parts.has(key)) parts.set(key, { drum: ch === 9, program: program[ch] || 0, notes: [] });
    parts.get(key).notes.push({ s: note.s, e: tick, p, v: note.v });
  };
  while (i < end) {
    tick += variable(); need(1);
    if (d[i] > 127) status = d[i++]; else if (status < 128 || status > 239) throw new Error('A track in this MIDI file is damaged.');
    if (status === 0xFF) {
      need(1); const kind = d[i++], n = variable(); need(n);
      if (kind === 0x51 && n === 3) tempos.push([tick, d[i] << 16 | d[i + 1] << 8 | d[i + 2]]);
      i += n; if (kind === 0x2F) break;
    } else if (status === 0xF0 || status === 0xF7) { const n = variable(); need(n); i += n; }
    else {
      const op = status >> 4, ch = status & 15, size = op === 12 || op === 13 ? 1 : 2; need(size);
      const a = d[i], b = size === 2 ? d[i + 1] : 0; i += size;
      if (op === 9 && b) { const k = ch * 128 + a; if (!held.has(k)) held.set(k, []); held.get(k).push({ s: tick, v: b * (volume[ch] ?? 100) }); }
      else if (op === 8 || op === 9) release(ch, a);
      else if (op === 11 && a === 7) volume[ch] = b;
      else if (op === 12 && program[ch] === undefined) program[ch] = a;
    }
  }
  for (const [k, list] of held) while (list.length) release(k >> 7, k & 127);
}

// ------------------------------------------------------------------ MIDI parts -> layers
// A layer never holds two notes at once. Drums are short runs of notes: [note, units].
const DRUMS = {
  kick: [[60, 1], [53, 2], [47, 3], [41, 4]],
  snare: [90, 66, 95, 62, 87, 70, 93, 64, 85, 68].map(p => [p, 1]),
  hihat: [[96, 1], [90, 1], [95, 1]],
  openhat: [96, 89, 94, 96, 89, 94, 96, 89, 94].map(p => [p, 1]),
  cymbal: Array.from({ length: 24 }, (_, i) => [[94, 85, 96, 88][i % 4], 1]),
  tom: [[62, 3], [57, 4], [53, 5]],
  perc: [[88, 2], [84, 2]]
};
const DRUM_OF = { 35: 'kick', 36: 'kick', 37: 'snare', 38: 'snare', 39: 'snare', 40: 'snare', 42: 'hihat', 44: 'hihat', 46: 'openhat', 41: 'tom', 43: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom', 49: 'cymbal', 51: 'cymbal', 52: 'cymbal', 53: 'cymbal', 55: 'cymbal', 57: 'cymbal', 59: 'cymbal' };
const DRUM_GAIN = { kick: .6, snare: .32, hihat: .12, cymbal: .1, tom: .3, perc: .2 };

function fitRange(notes) {
  const outside = k => notes.reduce((n, q) => n + (q.p + k < LOW || q.p + k > HIGH), 0);
  let best = 0, least = Infinity;
  for (const k of [0, 12, -12, 24, -24, 36, -36, 48, -48, 60, -60]) { const n = outside(k); if (n < least) { least = n; best = k; } }
  return notes.map(q => { let p = q.p + best; while (p < LOW) p += 12; while (p > HIGH) p -= 12; return { ...q, p }; });
}
function splitVoices(notes) {
  const voices = [];
  for (const n of notes) {
    let pick = null;
    for (const v of voices) { const end = v[v.length - 1]; if (end.e <= n.s + 1e-6 && (!pick || Math.abs(end.p - n.p) < Math.abs(pick[pick.length - 1].p - n.p))) pick = v; }
    if (pick) pick.push(n); else voices.push([n]);
  }
  return voices;
}
function drumLayers(notes) {
  const hits = {};
  for (const n of notes) { const kind = DRUM_OF[n.p] || 'perc', group = kind === 'openhat' ? 'hihat' : kind; (hits[group] ||= new Map()).set(n.s, { kind, v: n.v }); }
  return Object.entries(hits).map(([group, at]) => {
    const times = [...at.keys()].sort((a, b) => a - b), out = [];
    times.forEach((t, i) => {
      const { kind, v } = at.get(t), stop = times[i + 1] ?? Infinity;
      const steps = [];
      let u = 0;
      for (const [p, n] of DRUMS[kind]) { if (t + u * UNIT >= stop - UNIT / 2) break; steps.push([p, Math.min(n, Math.max(1, Math.round((stop - t) / UNIT) - u))]); u += steps[steps.length - 1][1]; }
      if (steps.length) out.push({ s: t, e: t + u * UNIT, p: steps[0][0], v, steps });
    });
    return { name: 'drums: ' + group, drum: group, gain: DRUM_GAIN[group], notes: out };
  });
}
function layersFromMidi(buffer) {
  const parts = parseMidi(buffer), layers = [], groups = [];
  if (!parts.length) throw new Error('There are no notes in this MIDI file.');
  const tonal = parts.filter(p => !p.drum);
  // Guess the tune: sounds often, mostly one note at a time, in the middle of the keyboard, played loudly.
  const tune = p => { const n = p.notes, mean = n.reduce((a, q) => a + q.p, 0) / n.length, long = n.reduce((a, q) => a + q.e - q.s, 0), v = n.reduce((a, q) => a + q.v, 0) / n.length; return mean < 55 || mean > 88 ? 0 : Math.sqrt(long * n.length) * v / splitVoices(n).length ** 1.5; };
  const best = tonal.reduce((a, p) => !a || tune(p) > tune(a) ? p : a, null), names = {};
  const group = name => { names[name] = (names[name] || 0) + 1; groups.push({ name: names[name] > 1 ? `${name} ${names[name]}` : name }); return groups.length - 1; };
  for (const part of tonal) {
    const g = group(part.name), voices = splitVoices(fitRange(part.notes)), mean = part.notes.reduce((a, q) => a + q.p, 0) / part.notes.length;
    const gain = part === best ? 1 : mean < 50 ? .6 : .5 / Math.sqrt(voices.length);
    voices.forEach((notes, i) => layers.push({ group: g, gain: gain * (part === best && i ? .4 : 1), notes, name: groups[g].name }));
  }
  const drums = parts.filter(p => p.drum).flatMap(p => p.notes).sort((a, b) => a.s - b.s);
  if (drums.length) for (const l of drumLayers(drums)) layers.push({ ...l, group: group(l.name) });
  return { mode: 'midi', layers, groups, length: Math.max(...layers.map(l => l.notes[l.notes.length - 1].e)) + .3 };
}

// ------------------------------------------------------------------ audio -> layers
/** Splits sound into bands. Every band becomes one tone that follows the strongest pitch in it. */
async function layersFromAudio(x, rate, count, progress, wide = 1.6) {
  const hop = Math.round(rate * FRAME), frames = Math.floor(x.length / hop), breathe = breather(progress);
  if (frames < 10) throw new Error('This recording is too short.');
  const edge = [], size = 4096, turn = 57, all = (turn - LOW) / wide + TOP + 1 - turn;
  // Below 220 Hz a band may be `wide` times as broad: voices and tunes, higher up, get more of the layers.
  for (let i = 0; i <= count; i++) { const q = all * i / count, low = (turn - LOW) / wide; edge.push(LOW - .5 + (q < low ? q * wide : turn - LOW + q - low)); }
  // Low tones need a long look, high tones change quickly.
  const looks = [{ n: 4096, to: 57 }, { n: 2048, to: 74 }, { n: 1024, to: 200 }].map(k => ({ ...k, w: Float64Array.from({ length: k.n }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / k.n)) }));
  const pitches = TOP - LOW + 1, level = new Float32Array(frames * pitches);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let f = 0; f < frames; f++) {
    let from = 0;
    for (const { n, to, w } of looks) {
      re.fill(0); im.fill(0);
      const first = Math.round((f + .5) * hop - n / 2);
      for (let i = 0; i < n; i++) re[i] = (x[first + i] || 0) * w[i];
      fft(re, im);
      for (let k = from; k < pitches && LOW + k < to; k++, from = k) {
        const a = Math.max(1, Math.round(hz(LOW + k - .5) * size / rate)), b = Math.max(a, Math.round(hz(LOW + k + .5) * size / rate));
        let m = 0;
        for (let q = a; q <= b; q++) m = Math.max(m, re[q] * re[q] + im[q] * im[q]);
        level[f * pitches + k] = Math.sqrt(m) * 4 / n * Math.sqrt(Math.max(300, hz(LOW + k)) / 300);
      }
    }
    await breathe(f / frames);
  }
  let peak = 0;
  for (const v of level) if (v > peak) peak = v;
  if (peak < 1e-5) throw new Error('This recording is silent.');
  const layers = [], groups = [{ name: 'low tones' }, { name: 'middle tones' }, { name: 'high tones' }];
  for (let b = 0; b < count; b++) {
    const lo = Math.ceil(edge[b]) - LOW, hi = Math.ceil(edge[b + 1]) - 1 - LOW, line = new Int16Array(frames).fill(-1);
    let old = -1;
    for (let f = 0; f < frames; f++) {
      let best = lo, m = 0;
      for (let k = lo; k <= hi; k++) { const i = f * pitches + k, v = level[i]; if (v > m && (k === 0 || v >= level[i - 1]) && (k === pitches - 1 || v > level[i + 1])) { m = v; best = k; } }     // real peaks only: a tone on the border belongs to one band
      if (old >= 0 && level[f * pitches + old] > .6 * m) best = old;        // do not flicker
      line[f] = old = m > peak * .004 ? best : -1;
    }
    for (let f = 0; f < frames;) {                       // tones under 60 ms lose their pitch: join them
      let g = f; while (g < frames && line[g] === line[f]) g++;
      if (g - f < 3 && f > 0) line.fill(line[f - 1], f, g);
      f = g;
    }
    const notes = [];
    for (let f = 0; f < frames;) {
      let g = f; while (g < frames && line[g] === line[f]) g++;
      if (line[f] >= 0) { const env = Array.from({ length: g - f }, (_, i) => Math.round(level[(f + i) * pitches + line[f]] / peak * 1000)); notes.push({ s: f * FRAME, e: g * FRAME, p: line[f] + LOW, v: Math.max(...env) / 1000, env }); }
      f = g;
    }
    if (notes.length) layers.push({ group: b < count / 3 ? 0 : b < count * 2 / 3 ? 1 : 2, gain: 1, notes, name: `${Math.round(hz(lo + LOW))}-${Math.round(hz(hi + LOW))} Hz` });
  }
  return { mode: 'audio', layers, groups, length: frames * FRAME };
}

// ------------------------------------------------------------------ layers -> pieces -> motor file
/** Layers that never sound together share a lane. */
function lanesOf(layers) {
  const lanes = [];
  const free = (lane, notes) => { let i = 0; for (const n of notes) { while (i < lane.length && lane[i].e <= n.s + 1e-6) i++; if (i < lane.length && lane[i].s < n.e - 1e-6) return false; } return true; };
  layers.map((l, i) => [l, i]).sort((a, b) => b[0].notes.length - a[0].notes.length).forEach(([l, i]) => {
    const own = l.notes.map(n => ({ ...n, l: i })), lane = lanes.find(q => q.drum === !!l.drum && free(q.notes, own));
    if (lane) lane.notes = lane.notes.concat(own).sort((a, b) => a.s - b.s); else lanes.push({ drum: !!l.drum, notes: own });
  });
  return lanes;
}
const range = n => n.steps ? [Math.min(...n.steps.map(s => s[0])), Math.max(...n.steps.map(s => s[0]))] : [n.p, n.p];
/** How hard two notes sounding together are to separate, 0..1. */
function clash(a, b) {
  const [a0, a1] = range(a), [b0, b1] = range(b);
  if (a.steps && b.steps) return a0 <= b1 && b0 <= a1 ? 1 : .15;
  if (a.steps || b.steps) { const drum = a.steps ? [a0, a1] : [b0, b1], p = a.steps ? b.p : a.p; return p >= drum[0] - 2 && p <= drum[1] + 2 ? 1 : .5; }
  if (Math.abs(a.p - b.p) < 2) return 1;
  const lo = hz(Math.min(a.p, b.p)), hi = hz(Math.max(a.p, b.p)), h = Math.round(hi / lo);
  return Math.abs(hi - h * lo) < Math.max(20, .03 * hi) ? (h <= 2 ? .5 : h <= 4 ? .25 : .1) : 0;
}
function pairLanes(lanes) {
  const pairs = [];
  for (let i = 0; i < lanes.length; i++) for (let j = i + 1; j < lanes.length; j++) {
    let both = 0, bad = 0, k = 0;
    for (const n of lanes[i].notes) {
      while (k < lanes[j].notes.length && lanes[j].notes[k].e <= n.s) k++;
      for (let q = k; q < lanes[j].notes.length && lanes[j].notes[q].s < n.e; q++) { const o = lanes[j].notes[q], t = Math.min(n.e, o.e) - Math.max(n.s, o.s); both += t; bad += t * clash(n, o); }
    }
    pairs.push({ i, j, cost: both ? bad / both : 0 });
  }
  const used = new Set(), out = [];
  for (const { i, j, cost } of pairs.sort((a, b) => a.cost - b.cost)) if (cost < .3 && !used.has(i) && !used.has(j)) { used.add(i).add(j); out.push([lanes[i], lanes[j]]); }
  lanes.forEach((l, i) => { if (!used.has(i)) out.push([l]); });
  const loud = p => Math.max(...p.map(l => l.drum ? 1 : 0));
  return out.sort((a, b) => loud(a) - loud(b));          // drums, the noisiest, at the end
}
function motorsFor(lanes) {
  if (lanes.length === 1) return ['ACE'];
  const level = (lane, motors) => { let sum = 0; for (const n of lane.notes) sum += Math.max(...[...motors].map(m => response(m, n.p))); return sum / lane.notes.length; };
  const score = way => Math.min(level(lanes[0], way[0]), level(lanes[1], way[1]));
  return [['C', 'AE'], ['AE', 'C']].sort((a, b) => score(b) - score(a))[0];
}
const line = (units, tones, volume) => {
  const v = m => tones[m] ? volume : 100, p = m => tones[m] ? tones[m] - OFFSET : 0;
  return `M1006 A${p('A')} B${units} L${v('A')} C${p('C')} D${units} M${v('C')} E${p('E')} F${units} N${v('E')}`;
};
function lanePitches(lane, units) {
  const out = new Uint8Array(units);
  lane.notes.forEach((n, i) => {
    let a = Math.round(n.s / UNIT), b = Math.min(units, Math.round(n.e / UNIT));
    if (n.steps) { for (const [p, len] of n.steps) { out.fill(p, a, Math.min(units, a + len)); a += len; } return; }
    const next = lane.notes[i + 1];
    if (next && !n.env && next.p === n.p && Math.round(next.s / UNIT) - b < 2 && b - a > 5) b = Math.round(next.s / UNIT) - 2;   // so that a repeated note is heard
    out.fill(n.p, a, b);
  });
  return out;
}
/** Returns {gcode, plan}. The plan is all the page needs to understand the recording later. */
function build(song, { volume = 30, pairs = true, name = 'song' } = {}) {
  volume = Math.round(volume);
  if (!(volume >= 5 && volume <= 60)) throw new Error('The volume must be between 5 and 60.');
  const lanes = lanesOf(song.layers), groups = pairs ? pairLanes(lanes) : pairLanes(lanes).flat().map(l => [l]);
  const body = [], units = Math.ceil(song.length / UNIT) + 5;
  let now = 0;
  const add = (n, tones = {}) => { while (n > 0) { const k = Math.min(n, MAX_UNITS); body.push(line(k, tones, volume)); now += k; n -= k; } };
  const beeps = () => { const at = now; for (let i = 0; i < 3; i++) { add(BEEP_ON, { A: BEEP, C: BEEP, E: BEEP }); add(BEEP_EVERY - BEEP_ON); } return at * UNIT; };
  add(LEAD_IN);
  const pieces = groups.map(lanes => {
    const beep = beeps(), motors = motorsFor(lanes), rows = lanes.map(l => lanePitches(l, units)), cuts = [];
    add(AFTER_BEEPS);
    let u = 0, silent = 0;
    const quiet = i => rows.every(r => !r[i]), first = (() => { let i = 0; while (i < units && quiet(i)) i++; return i; })();
    let last = units; while (last > first && quiet(last - 1)) last--;
    u = first; cuts.push([first * UNIT, now * UNIT]);
    while (u < last) {
      let end = u + 1; while (end < last && rows.every(r => r[end] === r[u])) end++;
      if (quiet(u) && end - u > 60) { add(30); cuts.push([(end) * UNIT, now * UNIT]); }     // long silences are not played
      else { const tones = {}; rows.forEach((r, k) => { if (r[u]) for (const m of motors[k]) tones[m] = r[u]; }); add(end - u, tones); }
      u = end;
    }
    add(BEFORE_BEEPS);
    return { beep: +beep.toFixed(2), cuts: cuts.map(c => c.map(t => +t.toFixed(2))), lanes: lanes.map(l => l.notes) };
  });
  const end = beeps();
  add(50);
  const title = name.replace(/[^ -~]/g, '?').slice(0, 60);
  return {
    gcode: [`; ${title}`, '; motor sound only: no heat, no movement, no filament', 'M17', 'M400 S1', 'M1006 S1', ...body, 'M1006 W', 'M18', ''].join('\n'),
    plan: { version: 1, name, mode: song.mode, volume, length: song.length, end: +end.toFixed(2), seconds: now * UNIT, groups: song.groups, layers: song.layers.map(({ group, gain, name, drum }) => ({ group, gain, name, drum })), pieces }
  };
}
function checkPlan(plan) {
  const ok = plan && plan.version === 1 && Array.isArray(plan.pieces) && plan.pieces.length && Array.isArray(plan.layers) && Array.isArray(plan.groups) && plan.length > 0 && plan.length < 3600
    && plan.pieces.every(p => p.beep >= 0 && Array.isArray(p.cuts) && Array.isArray(p.lanes) && p.lanes.every(l => l.every(n => n.e > n.s && n.e <= plan.length + 1 && n.p >= 20 && n.p <= 110 && plan.layers[n.l] && plan.groups[plan.layers[n.l].group])));
  if (!ok) throw new Error('This is not a song plan made by this page.');
  return plan;
}

// ------------------------------------------------------------------ recording -> song
/** Finds the three beeps before every piece. Returns their positions in samples. */
function findBeeps(x, rate, plan) {
  const block = Math.round(rate * .005), n = Math.floor(x.length / block), w = 2 * Math.PI * hz(BEEP) / rate, re = new Float64Array(n + 1), im = new Float64Array(n + 1);
  for (let b = 0; b < n; b++) { let r = 0, q = 0; for (let i = b * block, end = i + block; i < end; i++) { r += x[i] * Math.cos(w * i); q += x[i] * Math.sin(w * i); } re[b + 1] = re[b] + r; im[b + 1] = im[b] + q; }
  const width = 30, tone = new Float32Array(Math.max(0, n - width));
  for (let b = 0; b < tone.length; b++) tone[b] = Math.hypot(re[b + width] - re[b], im[b + width] - im[b]);
  const every = 100, like = new Float32Array(Math.max(0, tone.length - 2 * every)), typical = Float32Array.from(tone).sort()[tone.length >> 1] + 1e-9;
  for (let i = 0; i < like.length; i++) like[i] = Math.max(0, (Math.min(tone[i], tone[i + every], tone[i + 2 * every]) - 1.5 * Math.max(tone[i + 50], tone[i + 150])) / typical);
  const at = [...plan.pieces.map(p => p.beep), plan.end].map(t => t / .005), top = [0, 0];
  const near = (c, r) => { let best = 0, where = -1; for (let i = Math.max(0, Math.round(c - r)); i <= c + r && i < like.length; i++) if (like[i] > best) { best = like[i]; where = i; } return [best, where]; };
  const reach = t => 3 + (t - at[0]) * 4e-4;              // clocks differ by a little
  for (let s = 0; s < like.length; s += 2) {
    if (Math.max(like[s], like[s + 1] || 0, like[s - 1] || 0) < 2) continue;
    let sum = 0; for (const t of at) sum += Math.min(20, near(s + t - at[0], reach(t))[0]);
    if (sum > top[0]) { top[0] = sum; top[1] = s; }
  }
  if (top[0]) top[1] = near(top[1], 40)[1];             // the score is capped, so settle on the exact spot of the first beep
  const found = at.map(t => near(top[1] + t - at[0], reach(t))), good = found.filter(f => f[0] >= 3).length;
  if (good < 2 || good < at.length * .6) throw new Error(good ? `Only ${good} of ${at.length} beep signals were found. Is this the recording of this song, from start to end?` : 'The three beeps were not found in this recording.');
  // sample accuracy: slide a window over each beep
  const exact = found.map(([q, i]) => {
    if (q < 3) return null;
    const len = Math.round(.15 * rate), c = i * block; let best = -1, where = c;
    for (let d = -block; d <= block; d += Math.max(1, block >> 4)) { let sum = 0; for (let k = 0; k < 3; k++) { let r = 0, m = 0; const a = c + d + Math.round(k * .5 * rate); for (let j = Math.max(0, a); j < a + len && j < x.length; j += 2) { r += x[j] * Math.cos(w * j); m += x[j] * Math.sin(w * j); } sum += Math.hypot(r, m); } if (sum > best) { best = sum; where = c + d; } }
    return where;
  });
  const known = exact.map((v, i) => [at[i] * .005, v]).filter(q => q[1] !== null);
  return { good, all: at.length, marks: exact.map((v, i) => { if (v !== null) return v; const t = at[i] * .005; let k = known.findIndex(q => q[0] > t); k = Math.max(1, k < 0 ? known.length - 1 : k); const [a, b] = [known[k - 1], known[k]]; return a[1] + (t - a[0]) * (b[1] - a[1]) / (b[0] - a[0]); }) };
}
/** Keeps what the note can contain and removes what the other motor played at the same time. */
function cleanNote(x, from, count, rate, note, others, pure) {
  const pad = Math.round(.01 * rate), n = count + 2 * pad; let size = 256; while (size < n) size *= 2;
  const re = new Float64Array(size), im = new Float64Array(size), fade = pad;
  for (let i = 0; i < n; i++) re[i] = (x[from - pad + i] || 0) * Math.min(1, (i + .5) / fade, (n - i - .5) / fade);
  fft(re, im);
  const bin = rate / size, blur = 1.6 * rate / n, keep = new Float32Array(size / 2 + 1);
  if (note.steps) {
    const [lo, hi] = range(note).map(hz), a = Math.max(60, lo * .8), b = Math.min(rate / 2 - 200, hi * 5);
    for (let k = 1; k < keep.length; k++) { const f = k * bin; keep[k] = f > a && f < b ? 1 : 0; }
  } else {
    const f0 = hz(note.p);
    for (let h = 1; h <= (pure ? 1 : 12) && h * f0 < rate / 2 - 200; h++) { const c = h * f0, r = Math.max(blur, .025 * f0) + .004 * c; for (let k = Math.max(1, Math.floor((c - 2 * r) / bin)); k <= (c + 2 * r) / bin && k < keep.length; k++) keep[k] = Math.max(keep[k], Math.min(1, 2 - Math.abs(k * bin - c) / r)); }
  }
  const own = note.steps ? null : hz(note.p);
  for (const o of others) {
    if (o.steps) continue;                      // a drum hit is spread out; its share inside a narrow tone is small
    for (let h = 1; h <= 8; h++) { const c = hz(o.p) * h, r = Math.max(blur, .012 * c); if (own && Math.abs(c - own) < r + blur) continue; for (let k = Math.max(1, Math.floor((c - 2 * r) / bin)); k <= (c + 2 * r) / bin && k < keep.length; k++) keep[k] = Math.min(keep[k], Math.max(0, Math.abs(k * bin - c) / r - 1)); }
  }
  for (let k = 0; k <= size / 2; k++) { re[k] *= keep[k]; im[k] *= keep[k]; if (k && k < size / 2) { re[size - k] = re[k]; im[size - k] = -im[k]; } }
  fft(re, im, true);
  return Float32Array.from(re.subarray(pad, pad + count));
}
function strength(x, a, z, f, rate) { const w = 2 * Math.PI * f / rate, n = z - a; let r = 0, m = 0; for (let i = 0; i < n; i++) { const v = (x[a + i] || 0) * (1 - Math.cos(2 * Math.PI * (i + .5) / n)); r += v * Math.cos(w * i); m += v * Math.sin(w * i); } return Math.hypot(r, m) / n; }
/** Returns {rate, groups: [{name, samples: Float32Array}], report}. */
async function restore(x, rate, plan, progress) {
  checkPlan(plan);
  const { marks, good, all } = findBeeps(x, rate, plan), breathe = breather(progress), times = [...plan.pieces.map(p => p.beep), plan.end];
  const size = Math.ceil(plan.length * rate) + rate, groups = plan.groups.map(g => ({ name: g.name, samples: new Float32Array(size) })), byLayer = plan.layers.map(() => []);
  plan.pieces.forEach((piece, k) => {
    const speed = (marks[k + 1] - marks[k]) / (times[k + 1] - times[k]);
    piece.lanes.forEach((lane, which) => { const other = piece.lanes[1 - which] || []; let j = 0;
      for (const n of lane) {
        while (j < other.length && other[j].e <= n.s) j++;
        const others = []; for (let q = j; q < other.length && other[q].s < n.e; q++) others.push(other[q]);
        let cut = piece.cuts[0]; for (const c of piece.cuts) if (c[0] <= n.s + .006) cut = c;
        byLayer[n.l].push({ n, others, from: marks[k] + (n.s - cut[0] + cut[1] - piece.beep) * speed });
      } });
  });
  const total = byLayer.reduce((a, l) => a + l.length, 0); let done = 0, lost = 0, faint = 0, judged = 0;
  for (let l = 0; l < byLayer.length; l++) {
    const layer = plan.layers[l], out = groups[layer.group].samples, bits = [];
    for (const { n, others, from } of byLayer[l]) {
      const count = Math.round((n.e - n.s) * rate), y = cleanNote(x, Math.round(from), count, rate, n, others, plan.mode === 'audio');
      let sum = 0; for (const v of y) sum += v * v;
      bits.push({ n, y, rms: Math.sqrt(sum / count) + 1e-9 });
      if (!n.steps && n.e - n.s >= .08) {        // does the tone stand out from the room?
        const a = Math.round(from) + 240, z = Math.round(from) + count - 240, own = strength(x, a, z, hz(n.p), rate);
        judged++; if (own < 3 * Math.min(strength(x, a, z, hz(n.p - 2.5), rate), strength(x, a, z, hz(n.p + 2.5), rate))) faint++;
      }
      await breathe(done++ / total);
    }
    const typical = bits.map(b => b.rms).sort((a, b) => a - b)[bits.length >> 1];
    for (const { n, y, rms } of bits) {
      if (rms < typical / 8) lost++;
      const at = Math.round(n.s * rate), fade = Math.min(Math.round(.004 * rate), y.length >> 1);
      const gain = (layer.gain || 1) * Math.min(1 / rms, 5.6 / typical) * (n.env ? 1 : .5 + .5 * n.v);
      for (let i = 0; i < y.length; i++) {
        let g = gain * Math.min(1, (i + 1) / fade, (y.length - i) / fade);
        if (n.env) { const q = i / rate / FRAME - .5, a = Math.max(0, Math.floor(q)), b = Math.min(n.env.length - 1, a + 1), t = Math.max(0, Math.min(1, q - a)); g *= (n.env[a] * (1 - t) + n.env[b] * t) / 1000; }
        if (at + i < size) out[at + i] += y[i] * g;
      }
    }
  }
  const drift = ((marks[marks.length - 1] - marks[0]) / rate / (times[times.length - 1] - times[0]) - 1) * 1e6;
  return { rate, groups, report: { beeps: good, expected: all, drift: Math.round(drift), notes: total, lost, faint: judged ? faint / judged : 0 } };
}

// ------------------------------------------------------------------ mixing and preview
/** A calculated version of the song, to hear the arrangement before printing. */
async function preview(plan, rate, progress) {
  const size = Math.ceil(plan.length * rate) + rate, groups = plan.groups.map(g => ({ name: g.name, samples: new Float32Array(size) })), breathe = breather(progress);
  let done = 0; const total = plan.pieces.reduce((a, p) => a + p.lanes.reduce((b, l) => b + l.length, 0), 0);
  for (const piece of plan.pieces) for (const lane of piece.lanes) for (const n of lane) {
    const layer = plan.layers[n.l], out = groups[layer.group].samples; let at = Math.round(n.s * rate);
    for (const [p, len] of n.steps || [[n.p, Math.round((n.e - n.s) / UNIT)]]) {
      const count = Math.round(len * UNIT * rate), w = 2 * Math.PI * hz(p) / rate, fade = Math.min(count >> 1, Math.round(.004 * rate)), g0 = (layer.gain || 1) * 1.41 * (n.env ? 1 : .5 + .5 * n.v);
      for (let i = 0; i < count && at + i < size; i++) {
        let g = g0 * Math.min(1, i / fade, (count - i) / fade);
        if (n.env) { const q = i / rate / FRAME - .5, a = Math.max(0, Math.floor(q)), b = Math.min(n.env.length - 1, a + 1), t = Math.max(0, Math.min(1, q - a)); g *= (n.env[a] * (1 - t) + n.env[b] * t) / 1000; }
        out[at + i] += g * (Math.sin(w * i) + (plan.mode === 'midi' ? .12 * Math.sin(2 * w * i) + .08 * Math.sin(3 * w * i) : 0));
      }
      at += count;
    }
    await breathe(done++ / total);
  }
  return { rate, groups };
}
/** Adds the groups up; peaks are rounded off so that the song can be loud. */
function mix({ groups }, gains = []) {
  const out = new Float32Array(groups[0].samples.length);
  groups.forEach((g, k) => { const a = gains[k] ?? 1; if (a) for (let i = 0; i < out.length; i++) out[i] += g.samples[i] * a; });
  const some = []; for (let i = 0; i < out.length; i += 37) if (out[i]) some.push(Math.abs(out[i]));
  const loud = some.sort((a, b) => a - b)[Math.floor(some.length * .995)] || 1;
  for (let i = 0; i < out.length; i++) out[i] = .92 * Math.tanh(out[i] / loud * .9);
  return out;
}
/** 16-bit WAV. At 24 kHz the sound is doubled to 48 kHz, which every editor understands. */
function wav(samples, rate) {
  let x = samples;
  if (rate <= 24000) {
    const taps = []; for (let k = -15; k <= 15; k += 2) taps.push([(k - 1) / 2, Math.sin(Math.PI * k / 2) / (Math.PI * k / 2) * (.54 + .46 * Math.cos(Math.PI * k / 16))]);
    const sum = taps.reduce((a, t) => a + t[1], 0);
    x = new Float32Array(samples.length * 2); rate *= 2;
    for (let i = 0; i < samples.length; i++) { x[2 * i] = samples[i]; let s = 0; for (const [d, g] of taps) s += (samples[i - d] || 0) * g; x[2 * i + 1] = s / sum; }
  }
  const b = new ArrayBuffer(44 + x.length * 2), v = new DataView(b), text = (i, s) => { for (let k = 0; k < s.length; k++) v.setUint8(i + k, s.charCodeAt(k)); };
  text(0, 'RIFF'); v.setUint32(4, 36 + x.length * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), true);
  return new Uint8Array(b);
}

// ------------------------------------------------------------------ files
const bytes = s => new TextEncoder().encode(s);
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ n >>> 1 : n >>> 1; return n >>> 0; });
function crc32(d) { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ c >>> 8; return (c ^ 0xFFFFFFFF) >>> 0; }
/** A ZIP without compression. files: [[name, Uint8Array]] */
function zip(files) {
  const parts = [], index = []; let at = 0;
  for (const [name, data] of files) {
    const n = bytes(name), crc = crc32(data), head = (sig, extra) => { const h = new Uint8Array(sig === 0x04034b50 ? 30 : 46), v = new DataView(h.buffer), o = sig === 0x04034b50 ? 4 : 6; v.setUint32(0, sig, true); if (o === 6) v.setUint16(4, 20, true); v.setUint16(o, 20, true); v.setUint16(o + 2, 0x800, true); v.setUint16(o + 8, 0x21, true); v.setUint32(o + 10, crc, true); v.setUint32(o + 14, data.length, true); v.setUint32(o + 18, data.length, true); v.setUint16(o + 22, n.length, true); if (extra !== undefined) v.setUint32(42, extra, true); return h; };
    parts.push(head(0x04034b50), n, data); index.push(head(0x02014b50, at), n); at += 30 + n.length + data.length;
  }
  const size = index.reduce((a, b) => a + b.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, size, true); v.setUint32(16, at, true);
  const all = [...parts, ...index, end], out = new Uint8Array(at + size + 22); let i = 0; for (const p of all) { out.set(p, i); i += p.length; } return out;
}
function md5(d) {
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const n = d.length, m = new Uint8Array((n + 8 >> 6) + 1 << 6); m.set(d); m[n] = 128; const v = new DataView(m.buffer); v.setUint32(m.length - 8, n << 3 >>> 0, true); v.setUint32(m.length - 4, Math.floor(n / 2 ** 29), true);
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let p = 0; p < m.length; p += 64) {
    let [a, b, c, e] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) { const r = i >> 4; let f = r === 0 ? b & c | ~b & e : r === 1 ? e & b | ~e & c : r === 2 ? b ^ c ^ e : c ^ (b | ~e); const g = r === 0 ? i : r === 1 ? (5 * i + 1) % 16 : r === 2 ? (3 * i + 5) % 16 : 7 * i % 16; f = f + a + K[i] + v.getUint32(p + g * 4, true) | 0; a = e; e = c; c = b; const s = S[r * 4 + i % 4]; b = b + (f << s | f >>> 32 - s) | 0; }
    a0 = a0 + a | 0; b0 = b0 + b | 0; c0 = c0 + c | 0; d0 = d0 + e | 0;
  }
  const o = new DataView(new ArrayBuffer(16)); [a0, b0, c0, d0].forEach((q, i) => o.setInt32(i * 4, q, true)); return [...new Uint8Array(o.buffer)].map(q => q.toString(16).padStart(2, '0')).join('').toUpperCase();
}
/** The G-code in the package the printer expects for a sliced print. */
function printFile(gcode) {
  const g = bytes(gcode), xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  return zip([
    ['[Content_Types].xml', bytes(xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="gcode" ContentType="text/x.gcode"/></Types>')],
    ['_rels/.rels', bytes(xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')],
    ['3D/3dmodel.model', bytes(xml + '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources/><build/></model>')],
    ['Metadata/plate_1.gcode', g], ['Metadata/plate_1.gcode.md5', bytes(md5(g))]
  ]);
}

/** "Ode to Joy" (Beethoven, 1824, public domain), arranged here for four parts and drums. */
function example() {
  const beat = .5, out = { tune: [], alto: [], bass: [], drums: [] }, A = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64];
  const tune = [...A.map(p => [p, 1]), [64, 1.5], [62, .5], [62, 2], ...A.map(p => [p, 1]), [62, 1.5], [60, .5], [60, 2]], third = { 60: 55, 62: 55, 64: 60, 65: 62, 67: 64 };
  let t = 0; for (const [p, n] of tune) { out.tune.push([t, n, p + 12, 110]); out.alto.push([t, n, third[p] + 12, 80]); t += n; }
  [48, 43, 48, 43, 48, 43, 45, 43, 48, 43, 48, 43, 48, 43, 43, 48].forEach((p, i) => { out.bass.push([i * 2, 1, p, 100], [i * 2 + 1, 1, p === 48 ? 52 : 47, 90]); });
  for (let b = 0; b < 32; b++) { out.drums.push([b, .25, b % 2 ? 38 : 36, 110], [b + .5, .25, 42, 80]); }
  const v = n => { const o = [n & 127]; while (n >>= 7) o.unshift(n & 127 | 128); return o; };
  const track = (ch, program, notes) => { const ev = [[0, 0, [0xC0 | ch, program]]]; for (const [s, n, p, q] of notes) ev.push([s * 480, 2, [0x90 | ch, p, q]], [(s + n) * 480 - 12, 1, [0x80 | ch, p, 0]]); let now = 0; const b = []; for (const [at, , d] of ev.sort((a, c) => a[0] - c[0] || a[1] - c[1])) { b.push(...v(at - now), ...d); now = at; } b.push(0, 0xFF, 0x2F, 0); return [0x4D, 0x54, 0x72, 0x6B, b.length >> 24 & 255, b.length >> 16 & 255, b.length >> 8 & 255, b.length & 255, ...b]; };
  return Uint8Array.from([0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 4, 1, 224, ...track(0, 80, out.tune), ...track(1, 48, out.alto), ...track(2, 33, out.bass), ...track(9, 0, out.drums)]).buffer;
}

const Engine = { RATE, UNIT, OFFSET, BEEP, hz, response, fft, parseMidi, layersFromMidi, layersFromAudio, build, checkPlan, findBeeps, restore, preview, mix, wav, zip, crc32, md5, printFile, example, clash };
if (typeof module !== 'undefined' && module.exports) module.exports = Engine; else root.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
