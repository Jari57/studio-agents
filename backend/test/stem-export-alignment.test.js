const { test } = require('node:test');
const assert = require('node:assert/strict');
const { alignStemsForExport } = require('../services/stemExportAlignment');

const rate = 44100;
function wav(samples) {
  const buffer = Buffer.alloc(44 + samples.length * 6);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 6, 28);
  buffer.writeUInt16LE(6, 32);
  buffer.writeUInt16LE(24, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples.length * 6, 40);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.round(samples[i] * 8388607);
    buffer.writeIntLE(sample, 44 + i * 6, 3);
    buffer.writeIntLE(sample, 47 + i * 6, 3);
  }
  return buffer;
}

test('export aligns a shared lead when mastering changes the waveform balance', () => {
  const frames = 5 * rate;
  const lead = 220;
  const beat = new Float64Array(frames);
  const vocal = new Float64Array(frames);
  const master = new Float64Array(frames);
  let seed = 163;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) - 0.5;
  for (let i = 0; i < frames; i++) {
    const time = i / rate;
    const beatTransient = 0.24 * random(), vocalTransient = 0.16 * random();
    beat[i] = 0.4 * Math.sin(time * 2 * Math.PI * 40) + beatTransient;
    vocal[i] = 0.25 * Math.sin(time * 2 * Math.PI * 60) + vocalTransient;
    if (i + lead < frames) master[i + lead] = 0.48 * Math.sin(time * 2 * Math.PI * 41) + beatTransient + vocalTransient;
  }
  const originalMaster = wav(master);
  const result = alignStemsForExport(originalMaster, wav(beat), wav(vocal));
  assert.equal(result.status, 'corrected');
  assert.equal(result.stemDelaySamples, -lead);
  assert.equal(alignStemsForExport(originalMaster, result.beat, result.vocal).status, 'already-aligned');
});

test('timing stays unverified for a repeating waveform with ambiguous offsets', () => {
  const source = Float64Array.from({ length: 5 * rate }, (_, i) => 0.3 * Math.sin(i * 2 * Math.PI / 80));
  const master = wav(source);
  const beat = wav(source.map(value => 0.6 * value));
  const vocal = wav(source.map(value => 0.4 * value));
  const result = alignStemsForExport(master, beat, vocal);
  assert.equal(result.status, 'unverified');
  assert.equal(result.beat, beat);
  assert.equal(result.vocal, vocal);
});
