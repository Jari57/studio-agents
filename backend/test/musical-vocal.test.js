const test = require('node:test');
const assert = require('node:assert/strict');
const { SONG_MODEL, STEM_MODEL, generateMusicalVocal, separateSongStems, separateVocal, shortVoiceModelFor, verifyShortVoiceModel, generateShortVoiceSong } = require('../services/musicalVocalService');
const { renderShortVoiceSong } = require('../services/audioMixingService');
const { execFileSync } = require('node:child_process');
const brief = { lyrics: '[Verse]\nAn original test lyric line', style: 'singer', genre: 'soul', duration: 30, bpm: 92 };

test('musical generation returns a matched vocal, instrumental, and master with unchanged lyrics', async () => {
  const calls = [];
  const result = await generateMusicalVocal(brief, async (model, input) => {
    calls.push({ model, input });
    return model === SONG_MODEL ? 'https://example.test/song.mp3' : { vocals: 'https://example.test/vocals.mp3', other: 'https://example.test/beat.mp3' };
  });
  assert.equal(result.audioUrl, 'https://example.test/vocals.mp3');
  assert.equal(result.instrumentalUrl, 'https://example.test/beat.mp3');
  assert.equal(result.songUrl, 'https://example.test/song.mp3');
  assert.equal(result.performanceType, 'coherent-song-stems');
  assert.deepEqual(calls.map(call => call.model), [SONG_MODEL, STEM_MODEL]);
  assert.equal(calls[0].input.lyrics, brief.lyrics);
  assert.equal(calls[0].input.lyrics_optimizer, false);
  assert.match(calls[0].input.prompt, /92 BPM/);
  assert.match(calls[0].input.prompt, /lead vocal the primary focus/);
  assert.match(calls[0].input.prompt, /supportive harmonies that never mask the lead/);
  assert.match(calls[0].input.prompt, /defined melody/);
  assert.equal(calls[1].input.audio, 'https://example.test/song.mp3');
  assert.equal(calls[1].input.stem, 'vocals');
});
test('personal rap guides keep an on-beat pocket and a dry solo lead for conversion', async () => {
  const inputs = [];
  await generateMusicalVocal({ ...brief, genre: 'Brooklyn Drill', style: 'cloned', soloLead: true }, async (model, input) => {
    inputs.push(input);
    return model === SONG_MODEL ? 'https://example.test/song.mp3' : { vocals: 'https://example.test/vocals.mp3', other: 'https://example.test/beat.mp3' };
  });
  assert.match(inputs[0].prompt, /rhythmic pocket/);
  assert.match(inputs[0].prompt, /dry, close-mic tone/);
  assert.doesNotMatch(inputs[0].prompt, /Reserve doubles/);
});
test('missing vocal stem cannot fall back to accompaniment or full song', async () => {
  await assert.rejects(generateMusicalVocal(brief, async model => model === SONG_MODEL
    ? 'https://example.test/song.mp3' : { other: 'https://example.test/beat.mp3' }), /usable audio/);
});
test('empty/oversized lyrics fail before any billable provider call', async () => {
  for (const lyrics of ['', ' '.repeat(4), 'a'.repeat(3501)]) {
    await assert.rejects(generateMusicalVocal({ ...brief, lyrics }, () => assert.fail('must not generate')), { status: 422 });
  }
});
test('provider errors do not create duplicate performances', async () => {
  let calls = 0;
  await assert.rejects(generateMusicalVocal(brief, async () => { calls++; throw new Error('provider unavailable'); }), /provider unavailable/);
  assert.equal(calls, 1);
});
test('a separator failure is terminal, without another paid song generation', async () => {
  let calls = 0;
  await assert.rejects(generateMusicalVocal(brief, async () => {
    if (++calls === 1) return 'https://example.test/song.mp3';
    throw new Error('separator unavailable');
  }), { message: 'separator unavailable', stage: 'separation' });
  assert.equal(calls, 2);
});
test('legacy musical output is also explicitly separated, not relabeled', async () => {
  const url = await separateVocal('data:audio/mpeg;base64,test-fixture', async (_model, input) => {
    assert.equal(input.stem, 'vocals');
    return { vocals: 'https://example.test/isolated.mp3', other: 'https://example.test/instrumental.mp3' };
  });
  assert.equal(url, 'https://example.test/isolated.mp3');
});

test('one separation call preserves both sides of the same performance', async () => {
  let calls = 0;
  const stems = await separateSongStems('https://example.test/song.mp3', async () => {
    calls++;
    return { vocals: 'https://example.test/vocals.mp3', other: 'https://example.test/instrumental.mp3' };
  });
  assert.equal(calls, 1);
  assert.deepEqual(stems, {
    vocalUrl: 'https://example.test/vocals.mp3',
    instrumentalUrl: 'https://example.test/instrumental.mp3',
  });
});

test('My Voice verifies a pinned singing converter contract before purchasing a prediction', async () => {
  const version = 'a'.repeat(64);
  const model = `studio/voice:${version}`;
  const env = { STUDIO_SEED_VC_MODEL: model, REPLICATE_API_KEY: 'test' };
  assert.equal(shortVoiceModelFor('owner', env), null);
  assert.equal(shortVoiceModelFor('owner', { ...env, STUDIO_SHORT_VOICE_PILOT_UIDS: 'owner', REPLICATE_API_KEY: '' }), null);
  assert.equal(shortVoiceModelFor('owner', { ...env, STUDIO_SHORT_VOICE_PILOT_UIDS: 'owner' }), model);
  assert.equal(shortVoiceModelFor('other', { ...env, STUDIO_SHORT_VOICE_PILOT_UIDS: 'owner' }), null);
  assert.equal(shortVoiceModelFor('owner', { ...env, STUDIO_SHORT_VOICE_PUBLIC: 'true', STUDIO_SEED_VC_MODEL: 'studio/voice' }), null);
  assert.equal(shortVoiceModelFor('other', { ...env, STUDIO_SHORT_VOICE_PUBLIC: 'true' }), model);
  assert.equal(shortVoiceModelFor(null, { ...env, STUDIO_SHORT_VOICE_PUBLIC: 'true' }), null);
  await verifyShortVoiceModel(model, 'test', async (url, options) => {
    assert.equal(url, `https://api.replicate.com/v1/models/studio/voice/versions/${version}`);
    assert.equal(options.headers.Authorization, 'Bearer test');
    return { ok: true, json: async () => ({ id: version, openapi_schema: { components: { schemas: {
      Input: { properties: { audio: {}, voice_sample: {}, pitch_shift: {} } }, Output: { properties: { vocals: {} } },
    } } } }) };
  });
  await assert.rejects(verifyShortVoiceModel(model, 'test', async () => ({ ok: false })), /unavailable or incompatible/);
});

test('My Voice changes the isolated guide vocal and renders it with the same performance accompaniment', async () => {
  const guide = 'https://example.test/guide.mp3';
  const lead = 'https://example.test/lead.mp3';
  const beat = 'https://example.test/beat.mp3';
  const sample = 'https://example.test/private-voice.wav';
  const vocal = 'https://example.test/converted.wav';
  const calls = [];
  const run = async (model, input) => {
    calls.push({ model, input });
    if (model === SONG_MODEL) return guide;
    if (model === STEM_MODEL) return { vocals: lead, other: beat };
    return { vocals: vocal };
  };
  const result = await generateShortVoiceSong(brief, { model: 'fixture', voiceSample: sample, run,
    render: async (...sources) => {
      assert.deepEqual(sources, [vocal, lead, beat]);
      return { vocal, master: 'data:audio/mpeg;base64,bWl4', duration: 30 };
    },
  });
  assert.deepEqual(calls.map(call => call.model), [SONG_MODEL, STEM_MODEL, 'fixture']);
  assert.equal(calls[0].input.lyrics, brief.lyrics);
  assert.match(calls[0].input.prompt, /one clear solo lead/i);
  assert.deepEqual(calls[2].input, { audio: lead, voice_sample: sample, pitch_shift: 0 });
  assert.equal(result.instrumentalUrl, beat);
  assert.equal(result.songUrl, 'data:audio/mpeg;base64,bWl4');
  await assert.rejects(generateShortVoiceSong(brief, { model: 'fixture', voiceSample: sample, render: assert.fail,
    run: (model, input) => model === 'fixture' ? { vocals: lead } : run(model, input),
  }), { stage: 'voice-conversion', message: 'The conversion did not return a new vocal' });
});

test('My Voice renders a playable master with real FFmpeg and rejects a truncated conversion', async () => {
  const ffmpeg = require('ffmpeg-static');
  const tone = (frequency, duration) => {
    const wav = execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
      `sine=frequency=${frequency}:duration=${duration}`, '-f', 'wav', 'pipe:1'], { maxBuffer: 5 * 1024 * 1024 });
    return `data:audio/wav;base64,${wav.toString('base64')}`;
  };
  const vocal = tone(220, 21);
  const guide = tone(330, 21);
  const accompaniment = tone(110, 21);
  const mix = await renderShortVoiceSong(vocal, guide, accompaniment);
  assert.equal(mix.vocal, vocal);
  assert.equal(mix.duration, 21);
  assert.match(mix.master, /^data:audio\/mpeg;base64,/);
  const mp3 = Buffer.from(mix.master.split(',')[1], 'base64');
  const decoded = execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0',
    '-ac', '1', '-ar', '44100', '-f', 's16le', 'pipe:1'], { input: mp3, maxBuffer: 5 * 1024 * 1024 });
  assert.ok(Math.abs(decoded.length / 88200 - 21) < 0.08);
  await assert.rejects(renderShortVoiceSong(tone(220, 6), guide, accompaniment), /did not retain/);
});

test('selected performer, current brief and take phrasing reach the same MiniMax performance', async () => {
  const prompts = [];
  for (const performanceStyle of ['rapper-melodic', 'rapper-young']) {
    await generateMusicalVocal({
      ...brief, style: 'rapper', genre: 'Modern Hip-Hop', performanceStyle,
      musicalDirection: 'Rain taps the ticket machine. Sparse kick and no synth washes. '.repeat(80),
      performanceDirection: 'Let the snare answer the clipped verse. Keep the bass under the stretched hook.',
    }, async (model, input) => {
      if (model === SONG_MODEL) {
        prompts.push(input.prompt);
        assert.equal(input.lyrics, brief.lyrics);
        return 'https://example.test/song.mp3';
      }
      return { vocals: 'https://example.test/vocals.mp3', other: 'https://example.test/beat.mp3' };
    });
  }
  for (const prompt of prompts) {
    assert.match(prompt, /Rain taps the ticket machine/);
    assert.match(prompt, /Let the snare answer the clipped verse/);
    assert.match(prompt, /Follow the lyric stresses with drum accents/);
  }
  assert.match(prompts[0], /pitched phrase endings/);
  assert.match(prompts[1], /triplet bursts/);
});
