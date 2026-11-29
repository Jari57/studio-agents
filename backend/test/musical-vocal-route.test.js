const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { requestsPersonalVoice } = require('../services/voiceRequestPolicy');
const { approvedSingingReference, personalLyricsError } = require('../services/voiceReferences');
const { generateMusicalVocal, generateShortVoiceSong, shortVoiceModelFor, verifyShortVoiceModel, separateSongStems, separateVocal, SONG_MODEL, STEM_MODEL } = require('../services/musicalVocalService');
const conversionVersion = 'a'.repeat(64);
const conversionModel = `studio/my-voice:${conversionVersion}`;
const pilotEnv = { REPLICATE_API_KEY: 'test-only', STUDIO_SEED_VC_MODEL: conversionModel, STUDIO_SHORT_VOICE_PILOT_UIDS: 'test-owner' };
const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
const route = source.slice(source.indexOf("app.post('/api/generate-speech'"), source.indexOf("app.post('/api/generate-audio'"));

async function request(body, failStem = false, options = {}) {
  let handler, result, status = 200, refunds = 0;
  const models = [];
  const inputs = [];
  const events = [];
  vm.runInNewContext(route, {
    app: { post: (...args) => { handler = args.at(-1); } },
    verifyFirebaseToken() {}, requireAuthForPersonalVoice() {}, requireAuthOrFreeLimit() {}, generationLimiter() {}, checkCreditsFor: () => () => {},
    process: { env: options.env || { REPLICATE_API_KEY: 'test-only' } },
    logger: { info() {}, warn() {}, error() {} },
    requestsPersonalVoice, generateMusicalVocal, generateShortVoiceSong, verifyShortVoiceModel, separateSongStems, separateVocal, Buffer,
    shortVoiceModelFor: uid => shortVoiceModelFor(uid, options.env),
    renderShortVoiceSong: async (vocal, _lead, beat) => {
      events.push('render');
      assert.equal(beat, 'https://example.test/instrumental.mp3');
      return { vocal, master: 'data:audio/mpeg;base64,bWl4', duration: 120 };
    },
    crypto: require('node:crypto'), URL, AbortSignal,
    approvedSingingReference: options.personal ? async () => ({ id: 'approved', url: 'https://example.test/approved.wav', sourceKind: options.personal === 'short' ? 'short-voice' : 'isolated-vocal' }) : approvedSingingReference,
    personalLyricsError, getFirestoreDb: () => null, getStorageBucket: () => null,
    analyzeSongReferences: async () => { events.push('reference-analysis'); return { key_characteristics: 'warm guitar' }; },
    fetch: async (url, init) => {
      if (String(url).includes('/music-01/')) { events.push('personal-performance'); inputs.push(JSON.parse(init.body).input); return options.failPersonal ? { ok: false, status: 503, text: async () => 'Unavailable' } : { ok: true, json: async () => ({ status: 'succeeded', output: 'https://example.test/new-personal-song.mp3' }) }; }
      return { ok: true };
    },
    fetchWithTimeout: async () => {
      events.push('converter-preflight');
      return { ok: !options.inaccessibleConverter, json: async () => ({
        id: conversionVersion, openapi_schema: { components: { schemas: {
          Input: { properties: { audio: {}, voice_sample: {}, pitch_shift: {} } },
          Output: { properties: { vocals: {} } },
        } } },
      }) };
    },
    getOwnedVoiceRecord: async () => null,
    refundCredits: async () => { refunds++; },
    safeErrorDetail: error => error.message,
    runReplicateWithRateLimitRetry: async (model, input) => {
      models.push(model);
      events.push(model === SONG_MODEL ? 'performance' : model === STEM_MODEL ? 'separation' : 'conversion');
      inputs.push(input);
      if (model === SONG_MODEL) return 'https://example.test/song.mp3';
      if (model === conversionModel) return { vocals: options.failConversion
        ? 'https://example.test/vocal.mp3' : 'https://example.test/converted.wav' };
      return failStem
        ? { other: 'https://example.test/instrumental.mp3' }
        : {
            vocals: 'https://example.test/vocal.mp3',
            other: 'https://example.test/instrumental.mp3',
          };
    },
    fetchWithRetry: async () => ({ ok: true, arrayBuffer: async () => Buffer.alloc(2000) }),
  });
  await handler({ body: { prompt: 'This original lyric is long enough to sing.', style: 'singer', quality: 'premium', saveToCloud: false, ...body }, headers: {}, user: { uid: 'test-owner' } }, {
    status(value) { status = value; return this; }, json(payload) { result = payload; return this; },
  });
  return { status, result, refunds, models, inputs, events };
}

test('production vocal handler returns one coherent master and its matched stems', async () => {
  const response = await request({ backingTrackUrl: 'https://example.test/beat.mp3' });
  assert.equal(response.status, 200, JSON.stringify(response.result));
  assert.equal(response.result.wasMixed, true);
  assert.equal(response.result.performanceType, 'coherent-song-stems');
  assert.equal(response.result.audioUrl, 'https://example.test/vocal.mp3');
  assert.equal(response.result.instrumentalUrl, 'https://example.test/instrumental.mp3');
  assert.equal(response.result.mixedAudioUrl, 'https://example.test/song.mp3');
  assert.equal(response.result.requiresHumanReview, true);
  assert.equal(response.models.length, 2);
  assert.equal(response.refunds, 0);
});

test('My Voice pilot refuses other accounts and inaccessible converters before generation', async () => {
  const body = { isPersonalVoice: true, personalReferenceId: 'approved' };
  const unauthorized = await request(body, false, {
    personal: 'short', env: { ...pilotEnv, STUDIO_SHORT_VOICE_PILOT_UIDS: 'another-account' },
  });
  const inaccessible = await request(body, false, { personal: 'short', env: pilotEnv, inaccessibleConverter: true });
  for (const outcome of [unauthorized, inaccessible]) {
    assert.equal(outcome.status, 503, JSON.stringify(outcome.result));
    assert.equal(outcome.result.code, 'VOCAL_PROVIDER_UNAVAILABLE');
    assert.equal(outcome.refunds, 1);
    assert.deepEqual(outcome.models, []);
  }
  assert.deepEqual(unauthorized.events, []);
  assert.deepEqual(inaccessible.events, ['converter-preflight']);
});

test('My Voice pilot returns the converted lead and never returns a guide as the user’s voice', async () => {
  const body = { isPersonalVoice: true, personalReferenceId: 'approved', prompt: 'An original line for my song.\n'.repeat(25) };
  const options = { personal: 'short', env: pilotEnv };
  const success = await request(body, false, options);
  assert.equal(success.status, 200, JSON.stringify(success.result));
  assert.equal(success.result.vocalUrl, 'https://example.test/converted.wav');
  assert.equal(success.result.instrumentalUrl, 'https://example.test/instrumental.mp3');
  assert.equal(success.result.mixedAudioUrl, 'data:audio/mpeg;base64,bWl4');
  assert.deepEqual(success.events, ['converter-preflight', 'performance', 'separation', 'conversion', 'render']);
  const failure = await request(body, false, { ...options, failConversion: true });
  assert.equal(failure.status, 503);
  assert.equal(failure.result.failureStage, 'voice-conversion');
  assert.equal(failure.refunds, 1);
  assert.equal(failure.result.vocalUrl, undefined);
  assert.deepEqual(failure.events, ['converter-preflight', 'performance', 'separation', 'conversion']);
});

test('an approved earlier sample can drive a full song only with converter access', async () => {
  const body = { isPersonalVoice: true, personalReferenceId: 'approved', personalSong: true,
    prompt: 'An original line for my song.\n'.repeat(25) };
  const success = await request(body, false, { personal: true, env: pilotEnv });
  assert.equal(success.status, 200, JSON.stringify(success.result));
  assert.equal(success.result.vocalUrl, 'https://example.test/converted.wav');
  assert.equal(success.inputs.at(-1).voice_sample, 'https://example.test/approved.wav');
  const denied = await request(body, false, { personal: true, env: { ...pilotEnv, STUDIO_SHORT_VOICE_PILOT_UIDS: 'another-account' } });
  assert.equal(denied.status, 503);
  assert.equal(denied.refunds, 1);
  assert.deepEqual(denied.models, []);
});

test('missing singing configuration refunds without invoking legacy singing or speech fallbacks', async () => {
  const response = await request({}, false, { env: { SUNO_API_KEY: 'legacy-test-only', ELEVENLABS_API_KEY: 'speech-test-only' } });
  assert.equal(response.status, 503);
  assert.equal(response.result.code, 'VOCAL_PROVIDER_UNAVAILABLE');
  assert.equal(response.refunds, 1);
  assert.equal(response.models.length, 0);
});

test('failed personal singing preserves the requested identity and never creates a speech clone', async () => {
  const response = await request({ isPersonalVoice: true, personalReferenceId: 'approved',
    backingTrackUrl: 'https://example.test/beat.mp3' }, false, { personal: true, failPersonal: true });
  assert.equal(response.status, 503);
  assert.equal(response.refunds, 1);
  assert.equal(response.result.code, 'VOCAL_PROVIDER_FAILED');
  assert.deepEqual(response.events, ['personal-performance']);
});

test('shared frontend request traverses the real route, saves all stems, and reopens a clean producer session', async () => {
  const { vocalGenerationRequest, requestVocalGeneration, vocalTakeAsset, projectWithVocalTake } = await import('../../frontend/src/utils/vocalGeneration.mjs');
  const { initialProducerSession } = await import('../../frontend/src/utils/producerSession.mjs');
  const payload = vocalGenerationRequest({ prompt: 'Original opening stanza\n[Chorus]\nKeep the original opening stanza',
    style: 'singer-female', genre: 'soul', language: 'Spanish', duration: 120 });
  let calls = 0;
  const data = await requestVocalGeneration('https://local.test', { request: payload, headers: {}, fetchImpl: async (_url, init) => {
    calls++;
    const response = await request(JSON.parse(init.body));
    return { ok: response.status === 200, status: response.status, json: async () => response.result };
  } });
  const take = vocalTakeAsset(data, { id: 'new-take', content: payload.prompt, settings: payload });
  const project = projectWithVocalTake({ id: 'synthetic-project', assets: [] }, take);
  const session = initialProducerSession(JSON.parse(JSON.stringify(project)));
  assert.equal(calls, 1);
  assert.deepEqual(project.assets.map(asset => asset.type), ['vocal', 'beat', 'master']);
  assert.equal(session.lyricsDraft, payload.prompt);
  assert.deepEqual(session.tracks.map(track => track.url), ['https://example.test/instrumental.mp3', 'https://example.test/vocal.mp3']);
});
test('production vocal handler refunds a missing stem and never returns a full song', async () => {
  const response = await request({}, true);
  assert.equal(response.status, 503, JSON.stringify(response.result));
  assert.equal(response.refunds, 1);
  assert.equal(response.result.audioUrl, undefined);
  assert.equal(response.result.failureStage, 'separation');
  assert.match(response.result.details, /performance was generated/);
});
test('false personal flag cannot bypass private voice ownership inside the handler', async () => {
  const response = await request({ isPersonalVoice: false, speakerUrl: 'https://example.test/unowned.wav', elevenLabsVoiceId: 'unowned' });
  assert.equal(response.status, 403);
  assert.equal(response.result.code, 'PERSONAL_VOICE_UNAVAILABLE');
  assert.equal(response.models.length, 0);
  assert.equal(response.refunds, 1);
});
test('musical lyrics preserve ordinary opening lines and arrangement tags', async () => {
  const prompt = "I'm walking through the light\nThis is our night\n\n[Verse 1]\nHere we stand together\n\n[Chorus]\nKeep the rhythm alive";
  const response = await request({ prompt });
  assert.equal(response.status, 200, JSON.stringify(response.result));
  assert.match(response.inputs[0].lyrics, /^I'm walking/);
  assert.match(response.inputs[0].lyrics, /This is our night/);
  assert.match(response.inputs[0].lyrics, /Here we stand together/);
  assert.match(response.inputs[0].lyrics, /\[Chorus\]/);
});

test('personal singing is conditioned on music and cannot select a speech provider', () => {
  assert.match(source, /const strictMusicalQuality = requiresMusicalPerformance/);
  assert.match(source, /mmInput\.instrumental_file = backingTrackUrl/);
  assert.match(source, /PERSONAL_VOICE_NEEDS_MUSIC/);
  assert.match(source, /strictMusicalQuality \? 'minimax-music' : 'elevenlabs-clone'/);
});

test('reference analysis precedes song generation, but over-capacity lyrics are rejected before either call', async () => {
  const normal = await request({ songReferences: [{ assetId: 'own' }] });
  assert.equal(normal.status, 200); assert.deepEqual(normal.events, ['reference-analysis', 'performance', 'separation']);
  assert.match(normal.inputs[0].prompt, /warm guitar/);
  const invalid = await request({ prompt: 'x'.repeat(3501), songReferences: [{ assetId: 'own' }] });
  assert.equal(invalid.status, 422); assert.deepEqual(invalid.events, []); assert.equal(invalid.refunds, 1);
});

test('approved personal singing uses the selected excerpt verbatim and returns the new matching accompaniment, not the conditioning beat', async () => {
  const response = await request({ personalReferenceId: 'approved', isPersonalVoice: true, backingTrackUrl: 'https://example.test/old-beat.mp3', prompt: 'My own sung hook', preferredProvider: 'elevenlabs' }, false, { personal: true });
  assert.equal(response.status, 200, JSON.stringify(response.result));
  assert.equal(response.inputs[0].lyrics, 'My own sung hook'); assert.equal(response.inputs[0].voice_file, 'https://example.test/approved.wav');
  assert.equal(response.inputs[0].instrumental_file, 'https://example.test/old-beat.mp3');
  assert.equal(response.result.instrumentalUrl, 'https://example.test/instrumental.mp3'); assert.notEqual(response.result.instrumentalUrl, response.inputs[0].instrumental_file);
  assert.equal(response.result.mixedAudioUrl, 'https://example.test/new-personal-song.mp3'); assert.equal(response.result.personalReferenceId, 'approved');
});
