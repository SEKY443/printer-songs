const test = require('node:test'), assert = require('node:assert/strict');
const E = require('../engine.js'), P = require('./printer.js');
const ALLOWED = /^(;[ -~]*|M17|M18|M400 S1|M1006 (S1|W|A\d+ B\d+ L\d+ C\d+ D\d+ M\d+ E\d+ F\d+ N\d+)|)$/;
const example = opts => E.build(E.layersFromMidi(E.example()), opts);

test('checksums', () => { const b = s => new TextEncoder().encode(s); assert.equal(E.md5(b('')), 'D41D8CD98F00B204E9800998ECF8427E'); assert.equal(E.md5(b('a'.repeat(200))), require('crypto').createHash('md5').update('a'.repeat(200)).digest('hex').toUpperCase()); assert.equal(E.crc32(b('123456789')), 0xcbf43926); });
test('the motor file only makes sound, within the volume', () => {
  const { gcode } = example({ volume: 30, name: 'Ü "x"\nG28' });
  for (const l of gcode.split('\n')) assert.match(l, ALLOWED);
  for (const m of gcode.matchAll(/A(\d+) B(\d+) L(\d+) C(\d+) D\d+ M(\d+) E(\d+) F\d+ N(\d+)/g)) { const [a, u, va, c, vc, e, ve] = m.slice(1).map(Number); assert(u >= 1 && u <= 100); for (const [p, v] of [[a, va], [c, vc], [e, ve]]) { assert(p <= 66); if (p) assert.equal(v, 30); } }
  assert.throws(() => example({ volume: 90 })); assert.throws(() => example({ volume: NaN }));
});
test('no lane holds two notes at once, and no note gets lost', () => {
  const song = E.layersFromMidi(E.example()), { plan } = E.build(song);
  assert.equal(plan.pieces.flatMap(p => p.lanes).flat().length, song.layers.reduce((a, l) => a + l.notes.length, 0));
  for (const lane of plan.pieces.flatMap(p => p.lanes)) lane.forEach((n, i) => { if (i) assert(n.s >= lane[i - 1].e - 1e-6); });
});
test('damaged files give a message, not a crash', () => {
  const good = new Uint8Array(E.example());
  for (const bad of [new Uint8Array(0), new Uint8Array(40), good.slice(0, 60), good.slice(0, good.length - 9)]) assert.throws(() => E.layersFromMidi(bad.buffer), /MIDI|track|notes/);
  for (let i = 0; i < 300; i++) { const b = good.slice(); for (let k = 0; k < 6; k++) b[14 + (i * 7919 + k * 104729) % (b.length - 14)] = (i * 31 + k * 97) & 255; try { E.layersFromMidi(b.buffer); } catch (e) { assert(e instanceof Error && !/undefined|not a function|Maximum/.test(e.message), e.message); } }
  assert.throws(() => E.checkPlan({ version: 1 })); assert.throws(() => E.checkPlan(null));
});
for (const [name, room] of [['quiet room', {}], ['noisy room, fast clock', { room: -52, hiss: -72, drift: -150, delay: 21.7, seed: 5 }]]) test('one recording comes back as the song: ' + name, async () => {
  const { gcode, plan } = example(), r = await E.restore(P.record(gcode, room), E.RATE, JSON.parse(JSON.stringify(plan))), t = P.inTune(plan, r);
  assert.equal(r.report.beeps, r.report.expected); assert(Math.abs(r.report.drift - (room.drift ?? 40)) < 25, 'drift ' + r.report.drift);
  assert(t.share > .97, JSON.stringify(t)); assert(t.leak !== null && t.leak < -25, 'the two tracks are not separated: ' + JSON.stringify(t));
});
test('wrong recordings are refused', async () => {
  const { gcode, plan } = example();
  await assert.rejects(E.restore(new Float32Array(E.RATE * 60), E.RATE, plan), /beep/);
  await assert.rejects(E.restore(P.record(gcode).slice(0, E.RATE * 12), E.RATE, plan), /beep/);
});
test('sound is split into tones and comes back', async () => {
  const rate = 22050, x = new Float32Array(rate * 6); for (let i = 0; i < x.length; i++) { const t = i / rate; x[i] = .3 * Math.sin(2 * Math.PI * 220 * t) + (t > 2 && t < 4 ? .3 : 0) * Math.sin(2 * Math.PI * 1318.5 * t); }
  const song = await E.layersFromAudio(x, rate, 12), { gcode, plan } = E.build(song), r = await E.restore(P.record(gcode), E.RATE, plan), y = E.mix(r);
  const at = (f, a, b) => P.power(y, E.RATE, a, b, f);
  assert(at(220, .5, 1.5) > .1); assert(at(1318.5, 2.3, 3.7) > .1); assert(at(1318.5, .5, 1.5) < at(1318.5, 2.3, 3.7) / 20);
  await assert.rejects(E.layersFromAudio(new Float32Array(rate * 3), rate, 12), /silent/);
});
test('the package is a readable ZIP', () => {
  const { gcode } = example(), fs = require('fs'), os = require('os'), path = require('path'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'songs-')), f = path.join(dir, 'a.zip');
  try { fs.writeFileSync(f, E.printFile(gcode)); const out = require('child_process').execFileSync('unzip', ['-p', f, 'Metadata/plate_1.gcode'], { maxBuffer: 1e9 }).toString(); assert.equal(out, gcode); require('child_process').execFileSync('unzip', ['-t', f]); } finally { fs.rmSync(dir, { recursive: true }); }
});
