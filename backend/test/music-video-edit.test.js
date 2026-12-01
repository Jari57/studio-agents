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
