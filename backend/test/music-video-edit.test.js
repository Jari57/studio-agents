const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planMusicVideoCuts } = require('../services/videoCompositionService');

test('music video cuts use nearby detected onsets and cover the selected master', () => {
  const scenes = planMusicVideoCuts(11.4, [2000, 4400, 8200, 9000], 2);
  assert.deepEqual(scenes, [
    { source: 0, frames: 132, cutAtMs: 4400 },
    { source: 1, frames: 138, cutAtMs: 9000 },
    { source: 0, frames: 72, cutAtMs: 11400 },
  ]);
});

test('short soundtracks stay as one shot and a timed edit avoids a sliver at the end', () => {
  assert.deepEqual(planMusicVideoCuts(5.5, [], 1), [{ source: 0, frames: 165, cutAtMs: 5500 }]);
  const scenes = planMusicVideoCuts(6.2, [], 2);
  assert.equal(scenes.at(-1).frames, 30);
  assert.equal(scenes.at(-1).cutAtMs, 6200);
});

test('24-bit WAV beat analysis reads signed audio samples correctly', () => {
  const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { parseWavFile } = require('../services/beatDetectionService');
  const folder = mkdtempSync(join(tmpdir(), 'studio-video-wave-'));
  try {
    const wav = Buffer.alloc(50);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44100, 24);
    wav.writeUInt32LE(132300, 28);
    wav.writeUInt16LE(3, 32);
    wav.writeUInt16LE(24, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(6, 40);
    wav.writeIntLE(-4194304, 44, 3);
    wav.writeIntLE(4194304, 47, 3);
    const file = join(folder, 'master.wav');
    writeFileSync(file, wav);
    assert.deepEqual([...parseWavFile(file).audioData], [-0.5, 0.5]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
