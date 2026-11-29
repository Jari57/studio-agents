import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VOCAL_REQUEST_TIMEOUT_MS, vocalGenerationRequest, requestVocalGeneration, normalizeVocalResult, vocalTakeAsset, projectWithVocalTake, projectWithCurrentVocal, projectWithAlternateVocal } from '../src/utils/vocalGeneration.mjs';
import { requestPackageVocal } from '../src/utils/vocalGeneration.mjs';

test('a package recovers the server vocal after a dropped POST without a second generation', async () => {
  const calls = [];
  const statuses = ['not_started', 'running', 'completed'];
  const result = { audioUrl: 'https://example.test/voice.wav', instrumentalUrl: 'https://example.test/beat.mp3',
    mixedAudioUrl: 'https://example.test/master.mp3', performanceType: 'coherent-song-stems' };
  const output = await requestPackageVocal('https://example.test', {
    jobId: 'test', request: { outputFormat: 'music' }, headers: {}, delay: async () => {},
    fetchImpl: async (_url, options) => {
      calls.push(options.method || 'GET');
      if (options.method === 'POST') throw new TypeError('Load failed');
      const status = statuses.shift();
      return Response.json({ status, result: status === 'completed' ? result : null });
    },
  });
  assert.deepEqual(calls, ['GET', 'POST', 'GET', 'GET']);
  assert.equal(output.mixedAudioUrl, result.mixedAudioUrl);
});
import { restoreProjectOutputs } from '../src/utils/projectRestore.mjs';
import { initialProducerSession, producerAudioLibrary } from '../src/utils/producerSession.mjs';
import { projectTakes } from '../src/utils/projectTakes.mjs';
import { mergeProductionAssets } from '../src/utils/productionProjectConfig.mjs';

const result = { audioUrl: 'https://example.test/vocal.mp3', instrumentalUrl: 'https://example.test/beat.mp3',
  mixedAudioUrl: 'https://example.test/master.mp3', performanceId: 'performance',
  performanceType: 'coherent-song-stems', wasMixed: true, provider: 'minimax-music-2.6-demucs' };

test('switching the current vocal keeps historical video but only exports a newly synced video', () => {
  const previous = { audio: 'old-beat', vocals: 'old-vocal', mixedAudio: 'old-master', video: 'old-video' };
  const original = { mediaUrls: previous,
    assets: [{ id: 'old-video', type: 'video', videoUrl: 'old-video' }],
    sessionState: { tracks: [{ id: 'vocal', role: 'vocal', url: previous.vocals, offset: 0.25, trimStart: 0.1, volume: 0.7 }] } };
  const take = vocalTakeAsset(result, { id: 'new-take' });
  const replacement = projectWithVocalTake(original, take);
  assert.equal(restoreProjectOutputs(replacement).media.video, null);
  assert.ok(replacement.assets.some(asset => asset.id === 'old-video'));
  assert.equal(replacement.sessionState.tracks[0].offset, 0);
  assert.equal(replacement.sessionState.tracks[0].trimStart, 0);
  assert.equal(replacement.sessionState.tracks[0].volume, 0.7);
  const packageProject = projectWithCurrentVocal({ ...replacement,
    mediaUrls: { ...replacement.mediaUrls, video: 'new-synced-video' } }, take, take.id, previous);
  assert.equal(restoreProjectOutputs(packageProject).media.video, 'new-synced-video');
  assert.equal(restoreProjectOutputs(packageProject).media.vocals, result.audioUrl);
  assert.throws(() => normalizeVocalResult({ ...result, mixedAudioUrl: result.audioUrl }), /three separate audio files/);
  const recovered = projectWithCurrentVocal({ assets: [], mediaUrls: packageProject.mediaUrls, songSession: {
    voiceSource: 'personal', voiceStyle: 'cloned', personalReferenceId: 'saved-sample',
    performance: { id: result.performanceId, vocalUrl: result.audioUrl,
      instrumentalUrl: result.instrumentalUrl, masterUrl: result.mixedAudioUrl },
  } }, null, 'restored-asset');
  assert.equal(recovered.assets.find(asset => asset.type === 'vocal').settings.personalReferenceId, 'saved-sample');
  assert.deepEqual(recovered.assets.map(asset => asset.metadata.performanceId), Array(3).fill(result.performanceId));
});

test('all vocal entry points preserve the full lyric, language, style and duration', () => {
  const lyrics = `Opening stanza\n${'Sing this line\n'.repeat(180)}[Chorus]\nKeep the opening too`;
  assert.ok(lyrics.length > 1500 && lyrics.length < 3500);
  const payload = vocalGenerationRequest({ prompt: lyrics, style: 'singer-female-pop', language: 'Spanish', duration: 145 });
  assert.equal(payload.prompt, lyrics);
  assert.equal(payload.style, 'singer-female');
  assert.equal(payload.genre, 'pop');
  assert.equal(payload.language, 'Spanish');
  assert.equal(payload.duration, 145);
  assert.throws(() => vocalGenerationRequest({ prompt: 'a'.repeat(3501) }), /nothing has been cut/);
});

test('a short spoken reference uses full song lyrics without exposing the sample URL or asking for a verse', () => {
  const lyrics = 'Original song lyric\n'.repeat(40).trim();
  const payload = vocalGenerationRequest({ style: 'cloned', shortVoiceSong: true, prompt: lyrics,
    personalLyricsExcerpt: 'Old audition excerpt', personalReferenceId: 'approved', speakerUrl: 'https://example.test/private.wav' });
  assert.equal(payload.prompt, lyrics);
  assert.equal(payload.personalReferenceId, 'approved');
  assert.equal(payload.speakerUrl, null);
  assert.equal(payload.preferredProvider, null);
  assert.equal('shortVoiceSong' in payload, false);
  assert.equal(payload.personalSong, true);
});

test('personal identity requires its approved reference and explicit excerpt', () => {
  assert.throws(() => vocalGenerationRequest({ prompt: 'Full song', style: 'cloned', elevenLabsVoiceId: 'speech-clone' }), /approved singing reference/);
  const payload = vocalGenerationRequest({ style: 'cloned', personalLyricsExcerpt: 'These exact words',
    personalReferenceId: 'approved', speakerUrl: 'https://example.test/owned.wav', elevenLabsVoiceId: 'speech-clone' });
  assert.equal(payload.prompt, 'These exact words');
  assert.equal(payload.personalReferenceId, 'approved');
  assert.equal(payload.elevenLabsVoiceId, null);
  const studio = vocalGenerationRequest({ prompt: 'Studio lyric', voiceSource: 'studio', speakerUrl: 'https://example.test/private.wav', elevenLabsVoiceId: 'old-clone' });
  assert.equal(studio.speakerUrl, null);
  assert.equal(studio.isPersonalVoice, false);
  const narration = vocalGenerationRequest({ prompt: 'Read these exact words', style: 'cloned',
    outputFormat: 'podcast', elevenLabsVoiceId: 'owned-speech-identity' });
  assert.equal(narration.elevenLabsVoiceId, 'owned-speech-identity');
  assert.equal(narration.personalReferenceId, null);
});

test('a full mix or incomplete song cannot masquerade as an isolated vocal', () => {
  assert.throws(() => normalizeVocalResult({ audioUrl: result.mixedAudioUrl, wasMixed: true }), /separate vocal stem/);
  assert.throws(() => normalizeVocalResult({ ...result, instrumentalUrl: null }), /missing its matching/);
  assert.equal(normalizeVocalResult({ ...result, vocalUrl: result.audioUrl, audioUrl: result.mixedAudioUrl }).audioUrl, result.audioUrl);
});

test('save and reopen keep only dry vocals and matched accompaniment in mixer lanes', () => {
  const asset = vocalTakeAsset(result, { id: 'take', content: 'Original lyric', settings: { language: 'Spanish' } });
  const project = projectWithVocalTake({ id: 'project', assets: [] }, asset);
  assert.deepEqual(project.assets.map(a => a.type), ['vocal', 'beat', 'master']);
  assert.equal(project.assets[0].audioUrl, result.audioUrl);
  const reopened = JSON.parse(JSON.stringify(project));
  assert.equal(restoreProjectOutputs(reopened).media.mixedAudio, result.mixedAudioUrl);
  const session = initialProducerSession(reopened);
  assert.deepEqual(session.tracks.map(t => t.url), [result.instrumentalUrl, result.audioUrl]);
  assert.ok(!session.tracks.some(t => t.url === result.mixedAudioUrl));
  assert.equal(projectWithVocalTake(project, asset).assets.length, 3);
});

test('the first orchestrator save keeps a separate vocal asset, the original lyrics, and both mixer lanes', () => {
  const lyrics = 'Original song lyric';
  const take = vocalTakeAsset(result, { id: 'first-take', content: 'Personal excerpt',
    settings: { isPersonalVoice: true, personalReferenceId: 'owned-sample' } });
  const firstSave = {
    id: 'new-project', outputs: { lyrics }, assets: [{ id: 'lyrics', type: 'lyrics', content: lyrics }],
    mediaUrls: { vocals: result.audioUrl, audio: result.instrumentalUrl, mixedAudio: result.mixedAudioUrl },
  };
  const project = projectWithCurrentVocal(firstSave, take, 'fallback');
  const reopened = JSON.parse(JSON.stringify(project));
  assert.deepEqual(reopened.assets.map(asset => asset.type), ['vocal', 'beat', 'master', 'lyrics']);
  assert.equal(reopened.outputs.lyrics, lyrics);
  assert.equal(reopened.songSession.personalReferenceId, 'owned-sample');
  assert.deepEqual(initialProducerSession(reopened).tracks.map(track => [track.role, track.url]), [
    ['beat', result.instrumentalUrl], ['vocal', result.audioUrl],
  ]);
  assert.equal(projectWithCurrentVocal(project, take, 'fallback').assets.length, 4);
  const recovered = projectWithCurrentVocal(firstSave, null, 'recovered');
  assert.equal(recovered.assets.find(asset => asset.type === 'vocal').audioUrl, result.audioUrl);
  assert.equal(initialProducerSession(recovered).tracks[1].url, result.audioUrl);
});

test('replacing a vocal clears its stale master and updates saved mixer lanes without deleting history', () => {
  const project = { id: 'project', assets: [{ id: 'old-master', type: 'master', audioUrl: 'https://example.test/old-master' }],
    mediaUrls: { vocals: 'https://example.test/old-vocal', audio: 'https://example.test/old-beat', mixedAudio: 'https://example.test/old-master' },
    sessionState: { tracks: [{ id: 'v', role: 'vocal', url: 'https://example.test/old-vocal', volume: 0.8 }, { id: 'b', role: 'beat', url: 'https://example.test/old-beat' }] } };
  const asset = vocalTakeAsset({ audioUrl: result.audioUrl }, { id: 'new' });
  const updated = projectWithVocalTake(project, asset);
  assert.equal(updated.mediaUrls.mixedAudio, null);
  assert.equal(restoreProjectOutputs(updated).media.mixedAudio, null);
  assert.equal(updated.sessionState.tracks[0].url, result.audioUrl);
  assert.equal(updated.sessionState.tracks[0].volume, 0.8);
  assert.equal(updated.assets.at(-1).id, 'old-master');
  assert.equal(project.sessionState.tracks[0].url, 'https://example.test/old-vocal');
});

test('an alternate song survives reopening without changing the original lyrics, mixer, or master', () => {
  const original = projectWithVocalTake({ id: 'first-project', sessionState: { tracks: [] } },
    vocalTakeAsset(result, { id: 'first', content: 'Original lyrics' }));
  const alt = vocalTakeAsset({ ...result, performanceId: 'alternate', audioUrl: 'https://example.test/alt-vocal.wav',
    instrumentalUrl: 'https://example.test/alt-beat.wav', mixedAudioUrl: 'https://example.test/alt-master.wav' },
  { id: 'alternate', title: 'Alternate vocal take', content: original.outputs.lyrics });
  const added = projectWithAlternateVocal(original, alt);
  const reopened = JSON.parse(JSON.stringify(added));
  assert.deepEqual(reopened.outputs, original.outputs);
  assert.deepEqual(initialProducerSession(reopened).tracks, original.sessionState.tracks);
  assert.deepEqual(projectTakes(reopened).map(take => [take.id, take.master]), [
    ['current', result.mixedAudioUrl], ['alternate', alt.mixedAudioUrl],
  ]);
  assert.equal(projectWithAlternateVocal(added, alt).assets.length, 6);
  assert.throws(() => projectWithAlternateVocal(original, { ...alt, isDurable: false }), /needs durable/);
  const legacy = projectWithAlternateVocal({ id: 'legacy', assets: original.assets }, alt);
  assert.equal(restoreProjectOutputs(legacy).media.vocals, result.audioUrl);
  assert.equal(restoreProjectOutputs(legacy).media.audio, result.instrumentalUrl);
  assert.equal(restoreProjectOutputs(legacy).media.mixedAudio, result.mixedAudioUrl);
  assert.equal(projectTakes(legacy).find(take => take.id === 'alternate').vocal, alt.audioUrl);
  const sharedBeat = projectWithAlternateVocal(original, { ...alt, instrumentalUrl: result.instrumentalUrl });
  const merged = mergeProductionAssets(original.assets, sharedBeat.assets);
  assert.equal(merged.filter(asset => asset.type === 'beat' && asset.audioUrl === result.instrumentalUrl).length, 2);
  assert.equal(restoreProjectOutputs({ assets: merged }).media.audio, result.instrumentalUrl);
});

test('Canvas vocal generation waits for cloud confirmation and retry only saves the completed take', async () => {
  const source = readFileSync(new URL('../src/components/studio/CanvasView.jsx', import.meta.url), 'utf8');
  const normal = source.slice(source.indexOf('const updated = projectWithVocalTake'), source.indexOf("} else if (assetType === 'video')"));
  assert.ok(normal.indexOf('setPendingVocalSave({') < normal.indexOf('await saveGeneratedVocal(updated)'));
  assert.ok(normal.indexOf('await saveGeneratedVocal(updated)') < normal.indexOf('toast.success('));
  const retry = source.slice(source.indexOf('  async function retryVocalSave()'), source.indexOf('// ── INLINE TEXT EDIT'));
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('regenerationInFlightRef', 'pendingVocalSave', 'selectedProject', 'canvasGenerationEpochRef',
    'setRegeneratingAssetId', 'saveGeneratedVocal', 'setPendingVocalSave', 'toast', retry + '\nreturn retryVocalSave()');
  const project = { id: 'project' };
  for (const sameProject of [true, false]) {
    let calls = 0;
    let cleared = false;
    await run({ current: false }, { project }, { id: sameProject ? 'project' : 'another' }, { current: 1 },
      () => {}, async payload => { assert.equal(payload, project); calls++; return true; },
      value => { cleared = value === null; }, { success() {}, error: assert.fail });
    assert.equal(calls, sameProject ? 1 : 0);
    assert.equal(cleared, sameProject);
  }
});

test('legacy mixed previews recover the dry stem in playback and mixer libraries', () => {
  const project = { mediaUrls: { vocals: result.mixedAudioUrl, lyricsVocal: result.mixedAudioUrl },
    sessionState: { tracks: [{ role: 'vocal', url: result.mixedAudioUrl }] },
    assets: [{ id: 'legacy', type: 'vocal', audioUrl: result.mixedAudioUrl, vocalUrl: result.audioUrl,
    instrumentalUrl: result.instrumentalUrl, mixedAudioUrl: result.mixedAudioUrl }] };
  assert.equal(restoreProjectOutputs(project).media.vocals, result.audioUrl);
  assert.equal(restoreProjectOutputs(project).media.audio, result.instrumentalUrl);
  assert.equal(producerAudioLibrary(project)[0].audioUrl, result.audioUrl);
  assert.equal(initialProducerSession(project).tracks[0].url, result.audioUrl);
});

test('one vocal request allows both provider stages and personal auditions preserve full project lyrics', () => {
  assert.ok(VOCAL_REQUEST_TIMEOUT_MS > 300000 + 180000);
  const asset = vocalTakeAsset(result, { id: 'personal-take', content: 'Only this excerpt',
    settings: { isPersonalVoice: true, style: 'cloned', personalReferenceId: 'approved' } });
  const project = projectWithVocalTake({ outputs: { lyrics: 'Full original song' } }, asset);
  assert.equal(project.outputs.lyrics, 'Full original song');
  assert.equal(project.songSession.voiceSource, 'personal');
});

test('adding vocals to a beat-only saved session creates the missing vocal lane and replaces the accompaniment', () => {
  const asset = vocalTakeAsset(result, { id: 'first-vocal', content: 'Lyrics' });
  const project = projectWithVocalTake({ sessionState: { tracks: [{ id: 'beat', role: 'beat', url: 'https://example.test/old-beat' }] } }, asset);
  assert.equal(project.sessionState.tracks.length, 2);
  assert.equal(project.sessionState.tracks.find(track => track.role === 'beat').url, result.instrumentalUrl);
  assert.equal(project.sessionState.tracks.find(track => track.role === 'vocal').url, result.audioUrl);
});

test('shared transport makes one request and reports the provider failure without retrying another engine', async () => {
  let calls = 0;
  const request = vocalGenerationRequest({ prompt: 'Sing these words' });
  await assert.rejects(requestVocalGeneration('https://example.test', { request, headers: {}, fetchImpl: async () => {
    calls++; return { ok: false, status: 503, json: async () => ({ details: 'Provider account needs attention', isSystemCreditIssue: true }) };
  } }), { message: 'Provider account needs attention', providerAccountIssue: true });
  assert.equal(calls, 1);
  await assert.rejects(requestVocalGeneration('https://example.test', { request, headers: {}, fetchImpl: async () => ({
    ok: true, json: async () => ({ audioUrl: result.audioUrl, performanceType: 'spoken-vocal' }),
  }) }), /speech instead/);
});
