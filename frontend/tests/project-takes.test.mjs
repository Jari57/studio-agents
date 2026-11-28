import test from 'node:test';
import assert from 'node:assert/strict';
import { projectTakes } from '../src/utils/projectTakes.mjs';
import { defaultProducerMix } from '../src/utils/producerSession.mjs';

test('project take comparison groups explicit performance IDs and preserves cleared tracks', () => {
  const asset = (type, audioUrl, performanceId) => ({ type, audioUrl, metadata: { performanceId } });
  const project = {
    mediaUrls: { vocals: null, audio: 'current-beat', mixedAudio: null },
    assets: [
      asset('vocal', 'old-vocal', 'old'), asset('beat', 'old-beat', 'old'), asset('master', 'old-master', 'old'),
      asset('master', 'unmatched-master', 'partial'), asset('vocal', 'unrelated-vocal', 'different'),
    ],
  };
  const [current, older] = projectTakes(project);
  assert.equal(current.label, 'Current project audio');
  assert.equal(current.master, null);
  assert.equal(current.accompaniment, 'current-beat');
  assert.equal(older.master, 'old-master');
  assert.equal(projectTakes(project).length, 2);
  assert.equal(project.mediaUrls.vocals, null);
});

test('the mixer prefers an arrangement render and falls back to the canonical master', () => {
  const mixes = [{ audioUrl: 'newer-history' }, { audioUrl: 'canonical' }, { audioUrl: 'rendered', metadata: { renderSignature: 'layout' } }];
  const project = { mediaUrls: { mixedAudio: 'canonical' } };
  assert.equal(defaultProducerMix(mixes, project, 'layout').audioUrl, 'rendered');
  assert.equal(defaultProducerMix(mixes, project, 'other').audioUrl, 'canonical');
});

test('automatic mixer selection skips a rejected short master and keeps it if all takes fail', () => {
  const short = { audioUrl: 'short', metadata: { renderSignature: 'layout' } };
  const full = { audioUrl: 'full' };
  const project = { mediaUrls: { mixedAudio: 'short' } };
  assert.equal(defaultProducerMix([short, full], project, 'layout', ['short']), full);
  assert.equal(defaultProducerMix([short, full], project, 'layout', ['short', 'full']), short);
});
