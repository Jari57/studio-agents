const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { downloadAudio } = require('../services/safeMediaDownload');
const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');

function wavFixture() {
  // Explicit synthetic DSP fixture, not generated music or an artist voice.
  const pcm = Buffer.alloc(44100 * 2);
  for (let n = 11025; n < 33075; n++) pcm.writeInt16LE(Math.round(Math.sin(n * 2 * Math.PI * 440 / 44100) * 6000), n * 2);
  return wavData(pcm);
}

function wavData(pcm) {
  const h = Buffer.alloc(44); h.write('RIFF'); h.writeUInt32LE(pcm.length + 36, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(44100, 24); h.writeUInt32LE(88200, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([h, pcm]).toString('base64')}`;
}

function delayedStems({ beatDelay = 0, vocalDelay = 0, masterDelay = 0, audibleLead = false } = {}) {
  const frames = 88200;
  const beat = Buffer.alloc((frames + beatDelay) * 2);
  const vocal = Buffer.alloc((frames + vocalDelay) * 2);
  const master = Buffer.alloc((frames + masterDelay) * 2);
  let seed = 15;
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 19) - 4096;
  };
  for (let i = 0; i < frames; i++) {
    const accompaniment = sample();
    const singing = sample();
    beat.writeInt16LE(accompaniment, (i + beatDelay) * 2);
    vocal.writeInt16LE(singing, (i + vocalDelay) * 2);
    master.writeInt16LE(accompaniment + singing, (i + masterDelay) * 2);
  }
  if (audibleLead) vocal.writeInt16LE(10000, 0);
  return { beatUrl: wavData(beat), vocalsUrl: wavData(vocal), masterUrl: wavData(master), projectName: 'Timing' };
}

function pcmData(bytes) {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (bytes.toString('ascii', offset, offset + 4) === 'data') return bytes.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  throw new Error('Missing WAV data chunk');
}

function entries(zip) {
  const files = {}; let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(offset + 8), 0);
    const size = zip.readUInt32LE(offset + 18), nameLength = zip.readUInt16LE(offset + 26), extra = zip.readUInt16LE(offset + 28);
    const name = zip.toString('utf8', offset + 30, offset + 30 + nameLength); const start = offset + 30 + nameLength + extra;
    files[name] = zip.subarray(start, start + size); offset = start + size;
  }
  return files;
}

async function invoke(body) {
  let handler; const tempPaths = [];
  const code = source.slice(source.indexOf('function _crc32('), source.indexOf("app.post('/api/translate'"));
  const guardedFs = Object.create(fs);
  guardedFs.mkdtempSync = prefix => { const result = fs.mkdtempSync(prefix); tempPaths.push(result); return result; };
  const auth = () => {}, requireAuth = () => {};
  vm.runInNewContext(code, { require: require('node:module').createRequire(path.join(__dirname, '../server.js')), path, fs: guardedFs, Buffer, downloadAudio,
    verifyFirebaseToken: auth, requireAuth, generationLimiter() {}, safeErrorDetail: err => err.message,
    logger: { info() {}, warn() {}, error() {} },
    app: { post(url, ...handlers) { assert.equal(handlers[0], auth); assert.equal(handlers[1], requireAuth); handler = handlers.at(-1); } },
  });
  const res = { code: 200, headers: {}, status(n) { this.code = n; return this; }, json(value) { this.body = value; return this; },
    setHeader(k, v) { this.headers[k] = v; }, send(value) { this.body = value; } };
  await handler({ body, user: { uid: 'fixture-owner' } }, res);
  assert.ok(tempPaths.every(dir => path.dirname(dir) === os.tmpdir() && !fs.existsSync(dir)), 'request-owned temporary files cleaned');
  return res;
}

test('actual ZIP route converts all stems with real FFmpeg and preserves source timing', async () => {
  const audio = wavFixture();
  const res = await invoke({ beatUrl: audio, vocalsUrl: audio, masterUrl: audio, projectName: 'Audition', bpm: null });
  assert.equal(res.code, 200, JSON.stringify(res.body)); assert.equal(res.headers['Content-Type'], 'application/zip');
  const files = entries(res.body); assert.equal(Object.keys(files).length, 5);
  const manifest = JSON.parse(files['manifest.json']); assert.equal(manifest.files.length, 3); assert.equal(manifest.bpm, null);
  assert.doesNotMatch(JSON.stringify(manifest), /sourceUrl|data:audio/);
  assert.match(manifest.fidelity, /does not restore/);
  assert.equal(manifest.alignment.status, 'unverified', 'periodic tones have ambiguous timing');
  assert.equal(res.headers['X-Studio-Stem-Alignment'], 'unverified');
  for (const [name, bytes] of Object.entries(files).filter(([name]) => name.endsWith('.wav'))) {
    assert.match(name, /Master Mix|Beat \(Instrumental\)|Vocals \(Separated\)/);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF'); let at = 12, pcm;
    while (at + 8 <= bytes.length) {
      const type = bytes.toString('ascii', at, at + 4), size = bytes.readUInt32LE(at + 4);
      if (type === 'fmt ') { assert.equal(bytes.readUInt16LE(at + 10), 2); assert.equal(bytes.readUInt32LE(at + 12), 44100); assert.equal(bytes.readUInt16LE(at + 22), 24); }
      if (type === 'data') { pcm = bytes.subarray(at + 8, at + 8 + size); break; }
      at += 8 + size + (size % 2);
    }
    assert.equal(pcm.length, 44100 * 6); assert.ok(pcm.subarray(0, 11025 * 6).every(b => b === 0), 'leading quarter-second is unchanged');
    assert.ok(pcm.subarray(11026 * 6, 11030 * 6).some(b => b !== 0));
  }
});

test('DAW ZIP removes a shared 1105-sample lag and preserves both stems and the master sample-for-sample', async () => {
  const aligned = await invoke(delayedStems());
  const response = await invoke(delayedStems({ beatDelay: 1105, vocalDelay: 1105 }));
  assert.equal(aligned.code, 200); assert.equal(response.code, 200);
  assert.equal(aligned.headers['X-Studio-Stem-Alignment'], 'already-aligned');
  assert.equal(response.headers['X-Studio-Stem-Alignment'], 'corrected');
  const actual = entries(response.body);
  const expected = entries(aligned.body);
  const manifest = JSON.parse(actual['manifest.json']);
  assert.deepEqual(manifest.alignment, { status: 'corrected', stemDelaySamples: 1105, stemDelayMs: 25.06 });
  assert.match(actual['README.txt'].toString(), /Import all files at the same start point/);
  for (const { name } of manifest.files) {
    assert.deepEqual(actual[name], expected[name], name);
  }
});

test('DAW ZIP pads stems that lead the master and keeps timing when the stems disagree or a trim would remove sound', async () => {
  const negative = await invoke(delayedStems({ masterDelay: 441 }));
  assert.equal(negative.code, 200);
  const files = entries(negative.body);
  const manifest = JSON.parse(files['manifest.json']);
  assert.deepEqual(manifest.alignment, { status: 'corrected', stemDelaySamples: -441, stemDelayMs: -10 });
  for (const { name } of manifest.files) {
    const pcm = pcmData(files[name]);
    assert.equal(pcm.length, (88200 + 441) * 6);
    assert.ok(pcm.subarray(0, 441 * 6).every(byte => byte === 0));
  }

  for (const options of [{ beatDelay: 1105, vocalDelay: 441 }, { beatDelay: 1105, vocalDelay: 1105, audibleLead: true }]) {
    const result = await invoke(delayedStems(options));
    assert.equal(result.code, 200);
    const files = entries(result.body);
    assert.equal(result.headers['X-Studio-Stem-Alignment'], 'unverified');
    assert.equal(pcmData(files['Timing - Beat (Instrumental).wav']).length, (88200 + options.beatDelay) * 6);
    assert.equal(pcmData(files['Timing - Vocals (Separated).wav']).length, (88200 + options.vocalDelay) * 6);
  }
});

test('one failed stem never returns a partial ZIP or a success count', async () => {
  const res = await invoke({ beatUrl: wavFixture(), vocalsUrl: 'data:audio/wav;base64,bm90LWF1ZGlv', projectName: 'Failure' });
  assert.equal(res.code, 422); assert.equal(res.body.code, 'INCOMPLETE_EXPORT');
  assert.deepEqual(Array.from(res.body.failedFiles), ['Vocals (Separated)']); assert.equal(res.headers['Content-Type'], undefined);
});
