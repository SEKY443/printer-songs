'use strict';
/* The page around engine.js. Nothing here talks to a network. */
const $ = id => document.getElementById(id), css = (el, name) => getComputedStyle(el).getPropertyValue(name).trim();
const COLORS = ['#cf4c01', '#8266c6', '#008583', '#957200', '#3c77ca', '#4d8439', '#c35167'];
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let source = null, song = null, made = null, plan = null, result = null, job = 0;

// ---------------------------------------------------------------- small helpers
const minutes = s => s < 90 ? `${Math.round(s)} seconds` : `${Math.round(s / 60)} minutes`;
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const say = text => { $('message').textContent = text; };
function save(data, name, type) { const a = document.createElement('a'), url = URL.createObjectURL(new Blob([data], { type })); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
const fileName = s => s.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'song';
/** Runs one long job at a time and shows how far it is. */
async function work(title, task) {
  const mine = ++job; say(''); player.stop();
  $('doing').textContent = title; $('bar').removeAttribute('value'); $('busy').hidden = false;
  document.querySelectorAll('button, input').forEach(b => { if (!b.disabled) { b.disabled = true; b.dataset.paused = '1'; } });
  await new Promise(done => setTimeout(done, 30));
  try { return await task(p => { if (mine === job) $('bar').value = p; }); }
  catch (e) { console.error(e); say(e instanceof RangeError ? 'This file needs more memory than the browser allows. Try a shorter one.' : e.message || 'Something went wrong.'); return null; }
  finally { $('busy').hidden = true; document.querySelectorAll('[data-paused]').forEach(b => { b.disabled = false; delete b.dataset.paused; }); }
}
async function decode(file, rate) {
  if (file.size > 1.5e9) throw new Error('This file is too big.');
  let sound; try { sound = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await file.arrayBuffer()); } catch (e) { throw new Error('Your browser cannot read this file as sound. Try MP3, M4A or WAV.'); }
  const x = new Float32Array(sound.getChannelData(0));
  for (let c = 1; c < sound.numberOfChannels; c++) { const y = sound.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] += y[i]; }
  return x;
}
function slider(input, text) { const show = () => { for (const k of ['min', 'max', 'value']) input.style.setProperty('--' + k, input[k]); const t = text(+input.value), out = input.parentElement.querySelector('output'); if (out) out.textContent = t; input.setAttribute('aria-valuetext', t); }; input.addEventListener('input', show); show(); return show; }

// ---------------------------------------------------------------- sound
const player = {
  ctx: null, nodes: [], from: 0, length: 0, onstop: null,
  start(groups, rate, gains, onstop) {
    this.stop(); this.ctx ||= new AudioContext(); this.ctx.resume();
    const peak = this.level(groups, gains), master = new GainNode(this.ctx, { gain: .7 / peak }), limit = new DynamicsCompressorNode(this.ctx, { threshold: -8, ratio: 12, attack: .003, release: .15 }); master.connect(limit).connect(this.ctx.destination);
    this.from = this.ctx.currentTime + .08; this.length = groups[0].samples.length / rate; this.onstop = onstop;
    this.nodes = groups.map((g, i) => { const b = this.ctx.createBuffer(1, g.samples.length, rate); b.copyToChannel(g.samples, 0); const s = new AudioBufferSourceNode(this.ctx, { buffer: b }), v = new GainNode(this.ctx, { gain: gains[i] }); s.connect(v).connect(master); s.start(this.from); return { s, v }; });
    this.nodes[0].s.onended = () => this.stop();
  },
  level(groups, gains) { let m = 0, n = 0; const size = groups[0].samples.length; for (let i = 0; i < size; i += 97) { let v = 0; groups.forEach((g, k) => { v += g.samples[i] * gains[k]; }); if (v) { m += v * v; n++; } } return Math.sqrt(m / (n || 1)) * 3 + 1e-6; },
  gain(i, v) { this.nodes[i]?.v.gain.setTargetAtTime(v, this.ctx.currentTime, .02); },
  get time() { return this.nodes.length ? Math.max(0, this.ctx.currentTime - this.from) : -1; },
  stop() { const n = this.nodes, f = this.onstop; this.nodes = []; this.onstop = null; n.forEach(q => { q.s.onended = null; try { q.s.stop(); } catch { /* not started yet */ } }); if (f) f(); }
};
/** A small wooden xylophone note when something lands; never while music plays. */
function chime(...notes) {
  if (!$('chimes').checked || player.nodes.length) return;
  player.ctx ||= new AudioContext(); const c = player.ctx; c.resume();
  notes.forEach((n, i) => { const t = c.currentTime + .02 + i * .1, f = Engine.hz(n); for (const [ratio, level, fade] of [[1, .1, .35], [3, .022, .12], [6.2, .007, .05]]) { const o = new OscillatorNode(c, { frequency: f * ratio }), g = new GainNode(c, { gain: 0 }); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(level, t + .002); g.gain.exponentialRampToValueAtTime(1e-4, t + fade * 2); o.connect(g).connect(c.destination); o.start(t); o.stop(t + fade * 2 + .05); } });
}

// ---------------------------------------------------------------- pictures
function brush(canvas, height) { const w = canvas.clientWidth || 600, k = devicePixelRatio || 1; canvas.style.height = height + 'px'; canvas.width = Math.round(w * k); canvas.height = Math.round(height * k); const g = canvas.getContext('2d'); g.scale(k, k); return [g, w]; }
const color = group => COLORS[group % COLORS.length];
function drawLanes(time = -1) {
  if (!made) return;
  const lanes = made.plan.layers.map(() => []); for (const p of made.plan.pieces) for (const l of p.lanes) for (const n of l) lanes[n.l].push(n);
  const row = Math.max(7, Math.min(16, 320 / lanes.length)), [g, w] = brush($('lanes'), lanes.length * row + 24), x = t => 12 + (w - 24) * t / made.plan.length;
  lanes.forEach((notes, i) => { g.fillStyle = color(made.plan.layers[i].group); for (const n of notes) { g.globalAlpha = (time < 0 || n.s <= time ? 1 : .3) * (.45 + .55 * n.v); g.beginPath(); g.roundRect(x(n.s), 12 + i * row + 1, Math.max(1.5, x(n.e) - x(n.s) - .5), row - 2, Math.min(4, row / 2 - 1)); g.fill(); } });
  g.globalAlpha = 1; if (time >= 0) { g.fillStyle = css(document.body, 'color'); g.beginPath(); g.roundRect(x(time) - 1.5, 4, 3, lanes.length * row + 16, 2); g.fill(); }
}
/** Every part of the recording slides until its three beeps stand under those of the others. */
function drawAlign(shares) {
  const n = plan.pieces.length, row = Math.max(12, Math.min(30, 300 / n)), [g, w] = brush($('align'), n * row + 24), long = Math.max(...plan.pieces.map((p, i) => (plan.pieces[i + 1]?.beep ?? plan.end) - p.beep));
  plan.pieces.forEach((p, i) => {
    const late = [.18, .05, .28, .1, .34, .02, .22, .13][i * 5 % 8] * w * (1 - shares[i]), size = ((plan.pieces[i + 1]?.beep ?? plan.end) - p.beep) / long * (w * .62), y = 12 + i * row, c = color(plan.layers[p.lanes[0][0].l].group);
    g.globalAlpha = .35 + .3 * shares[i]; g.fillStyle = c; g.beginPath(); g.roundRect(12 + late, y + 2, size, row - 4, (row - 4) / 2); g.fill(); g.globalAlpha = 1;
    g.fillStyle = css(document.body, 'color'); for (let b = 0; b < 3; b++) { g.beginPath(); g.arc(12 + late + row * (.6 + b * .55), y + row / 2, row * .17, 0, 7); g.fill(); }
  });
}
function playAlign() {
  const canvas = $('align'), n = plan.pieces.length; canvas.hidden = false;
  if (calm.matches) { drawAlign(plan.pieces.map(() => 1)); return; }
  const t0 = performance.now(), ease = p => p <= 0 ? 0 : p >= 1 ? 1 : p < .5 ? 8 * p ** 4 : 1 - 8 * (1 - p) ** 4; let rung = 0;
  (function frame() { const t = (performance.now() - t0) / 1000, s = plan.pieces.map((_, i) => ease((t - .3 - i * .12) / .5)); drawAlign(s); while (rung < n && s[rung] === 1) { if (rung < 10) chime([67, 69, 71, 74, 76][rung % 5] + 12 * Math.floor(rung / 5)); rung++; } if (rung < n) requestAnimationFrame(frame); })();
}
function drawWave(canvas, samples, tint, share) {
  const [g, w] = brush(canvas, 48), bars = Math.floor(w / 5), step = Math.floor(samples.length / bars), top = canvas.top ||= samples.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-6); g.fillStyle = tint;
  canvas.shape ||= Array.from({ length: bars }, (_, i) => { let m = 0; for (let k = i * step; k < (i + 1) * step; k += 7) m = Math.max(m, Math.abs(samples[k])); return m / top; });
  canvas.shape.forEach((v, i) => { const h = 3 + 38 * v; g.globalAlpha = i / canvas.shape.length < share ? 1 : .55; g.beginPath(); g.roundRect(3 + i * (w - 6) / canvas.shape.length, 24 - h / 2, 3, h, 1.5); g.fill(); });
}

// ---------------------------------------------------------------- step 1: the music
async function open(file) {
  if (!file) return;
  const done = await work('Reading the music', async () => {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer()), midi = head[0] === 0x4D && head[1] === 0x54 && head[2] === 0x68 && head[3] === 0x64;
    source = midi ? { midi: await file.arrayBuffer(), name: fileName(file.name) } : { audio: await decode(file, 22050), name: fileName(file.name) };
    return true;
  });
  if (done) await arrange(true);
}
async function arrange(fresh) {
  if (!source) return;
  if (source.audio) {
    const long = source.audio.length / 22050; $('from').max = Math.max(0, Math.floor(long - 5)); $('long').max = Math.max(5, Math.min(240, Math.ceil(long))); if (fresh) { $('from').value = 0; $('long').value = 30; } showFrom(); showLong();
  }
  document.querySelectorAll('.audioOnly').forEach(e => { e.hidden = !source.audio; });
  const next = await work(source.audio ? 'Splitting the sound into tones' : 'Splitting the tracks', async progress => {
    if (source.midi) return Engine.layersFromMidi(source.midi);
    const a = +$('from').value * 22050; return Engine.layersFromAudio(source.audio.subarray(a, a + +$('long').value * 22050), 22050, +$('count').value, progress);
  });
  if (!next) return;
  song = next; $('step2').hidden = false; build(); if (fresh) { chime(67, 71, 74); $('step2').scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' }); }
}
function build() {
  if (!song) return;
  made = Engine.build(song, { volume: +$('volume').value, pairs: $('pairs').checked, name: source.name });
  const parts = made.plan.pieces.length, n = song.layers.length;
  $('about').textContent = `“${source.name}”, ${clock(song.length)} long, became ${n} ${song.mode === 'midi' ? 'tracks with one note at a time' : 'tones that follow the sound'}.`;
  $('time').textContent = `The printer will play for about ${minutes(made.plan.seconds)}, in ${parts} ${parts === 1 ? 'part' : 'parts'}.`;
  hear.groups = null; drawLanes();
}
const hear = { groups: null };
$('hear').addEventListener('click', async () => {
  if (player.nodes.length) { player.stop(); return; }
  hear.groups ||= await work('Calculating a simulation', p => Engine.preview(made.plan, Engine.RATE, p));
  if (!hear.groups) return;
  $('hear').textContent = 'Stop'; player.start(hear.groups.groups, hear.groups.rate, hear.groups.groups.map(() => 1), () => { $('hear').textContent = 'Hear a simulation'; drawLanes(); });
  (function frame() { if (player.time < 0 || $('hear').textContent !== 'Stop') return; drawLanes(player.time); requestAnimationFrame(frame); })();
});
function printed(data, ending, type) {
  save(data, made.plan.name + ending, type); plan = made.plan; keep(); ready(); chime(67, 74);
}
$('print').addEventListener('click', () => printed(Engine.printFile(made.gcode), '.gcode.3mf', 'model/3mf'));
$('gcode').addEventListener('click', () => printed(made.gcode, '.gcode', 'text/plain'));

// ---------------------------------------------------------------- the song plan, remembered in this browser
const store = mode => new Promise((ok, no) => { const r = indexedDB.open('printer-songs', 1); r.onupgradeneeded = () => r.result.createObjectStore('plans'); r.onerror = () => no(r.error); r.onsuccess = () => ok(r.result.transaction('plans', mode).objectStore('plans')); });
async function keep() { try { (await store('readwrite')).put(plan, 'last'); } catch { say('This browser does not remember the song. Please use “Save song plan”.'); } }
async function remember() { try { const s = await store('readonly'), r = s.get('last'); r.onsuccess = () => { if (r.result && !plan) { try { plan = Engine.checkPlan(r.result); ready(); } catch { plan = null; } } }; } catch { /* private window: nothing to remember */ } }
function ready() { $('align').hidden = true; $('which').textContent = `Waiting for the recording of “${plan.name}”, about ${minutes(plan.seconds)} long.`; $('take').disabled = $('savePlan').disabled = false; }
$('savePlan').addEventListener('click', () => save(JSON.stringify(plan), plan.name + '.plan.json', 'application/json'));
$('loadPlan').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { plan = Engine.checkPlan(JSON.parse(await f.text())); say(''); keep(); ready(); } catch { say('This is not a song plan made by this page.'); } });

// ---------------------------------------------------------------- step 3 and 4: the recording
async function bring(file) {
  if (!file || !plan) return;
  const r = await work('Listening for the beeps', async progress => { const x = await decode(file, Engine.RATE); $('doing').textContent = 'Taking the tracks apart and cleaning them'; return Engine.restore(x, Engine.RATE, plan, progress); });
  if (!r) { chime(55); return; }
  result = r; result.name = plan.name; playAlign(); show();
}
let gains = [];
function show() {
  const { beeps, expected, faint } = result.report; gains = result.groups.map(() => 1);
  $('report').textContent = `Found ${beeps} of ${expected} beep signals. ${faint > .08 ? `${Math.round(faint * 100)} % of the longer notes hardly stand out from the room. Put the phone right next to the printer and record again for a fuller sound.` : 'The recording is loud and clear.'}`;
  $('faders').replaceChildren(...result.groups.map((g, i) => {
    const row = document.createElement('div'), label = document.createElement('label'), input = document.createElement('input'), wave = document.createElement('canvas');
    row.className = 'field'; label.textContent = g.name; label.htmlFor = input.id = 'fader' + i; Object.assign(input, { type: 'range', min: 0, max: 200, value: 100, step: 5 }); wave.setAttribute('aria-hidden', 'true'); row.append(label, input, wave);
    slider(input, v => v + ' %'); input.addEventListener('input', () => { gains[i] = +input.value / 100; player.gain(i, gains[i]); }); return row;
  }));
  $('step4').hidden = false; waves(0); $('step4').scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
}
function waves(share) { document.querySelectorAll('#faders canvas').forEach((c, i) => drawWave(c, result.groups[i].samples, color(i), share)); }
$('play').addEventListener('click', () => {
  if (player.nodes.length) { player.stop(); return; }
  $('play').textContent = 'Stop'; player.start(result.groups, result.rate, gains, () => { $('play').textContent = 'Play'; waves(0); });
  (function frame() { if (player.time < 0 || $('play').textContent !== 'Stop') return; waves(player.time / player.length); requestAnimationFrame(frame); })();
});
$('wav').addEventListener('click', () => { save(Engine.wav(Engine.mix(result, gains), result.rate), result.name + ' (printer).wav', 'audio/wav'); chime(67, 71, 74, 79); });
$('stems').addEventListener('click', () => { const files = result.groups.map((g, i) => { const top = g.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-6); return [`${String(i + 1).padStart(2, '0')} ${g.name.replace(/[^\w -]/g, '')}.wav`, Engine.wav(g.samples.map(v => v / top * .9), result.rate)]; }); save(Engine.zip(files), result.name + ' (tracks).zip', 'application/zip'); });

// ---------------------------------------------------------------- wiring
const showFrom = slider($('from'), clock), showLong = slider($('long'), v => v + ' s'); slider($('count'), v => String(v)); slider($('volume'), v => v + ' %');
for (const id of ['from', 'long', 'count']) $(id).addEventListener('change', () => arrange(false));
for (const id of ['volume', 'pairs']) $(id).addEventListener('change', () => { player.stop(); build(); });
$('song').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; open(f); });
$('take').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; bring(f); });
$('example').addEventListener('click', () => { source = { midi: Engine.example(), name: 'Ode to Joy' }; arrange(true); });
for (const [id, action] of [['dropSong', open], ['dropTake', bring]]) {
  const el = $(id), over = on => e => { e.preventDefault(); el.classList.toggle('over', on && !el.querySelector('input').disabled); };
  el.addEventListener('dragenter', over(true)); el.addEventListener('dragover', over(true)); el.addEventListener('dragleave', over(false));
  el.addEventListener('drop', e => { over(false)(e); if (!el.querySelector('input').disabled) action(e.dataTransfer.files[0]); });
}
for (const type of ['dragover', 'drop']) addEventListener(type, e => e.preventDefault());       // a file dropped beside the target must not replace the page
addEventListener('resize', () => { drawLanes(); if (result) { document.querySelectorAll('#faders canvas').forEach(c => { c.shape = null; }); waves(0); } if (!$('align').hidden) drawAlign(plan.pieces.map(() => 1)); });
remember();
