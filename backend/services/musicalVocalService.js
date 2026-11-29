// Provider contracts: https://replicate.com/minimax/music-2.6/api/schema
// https://replicate.com/cjwbw/demucs/versions/25a173108cff36ef9f80f854c162d01df9e6528be175794b81158fa03836d953
const SONG_MODEL = 'minimax/music-2.6';
const STEM_MODEL = 'cjwbw/demucs:25a173108cff36ef9f80f854c162d01df9e6528be175794b81158fa03836d953';
const { latinGenreProfile } = require('./genreDirection');

function shortVoiceModel(env = process.env) {
  const version = env.STUDIO_SEED_VC_MODEL?.trim();
  return (env.REPLICATE_API_KEY || env.REPLICATE_API_TOKEN) &&
    /^[\w-]+\/[\w-]+:[a-f\d]{64}$/i.test(version || '') ? version : null;
}

function shortVoiceModelFor(uid, env = process.env) {
  if (!uid) return null;
  const pilotUids = (env.STUDIO_SHORT_VOICE_PILOT_UIDS || '').split(',').map(value => value.trim());
  return env.STUDIO_SHORT_VOICE_PUBLIC === 'true' || pilotUids.includes(uid) ? shortVoiceModel(env) : null;
}

async function verifyShortVoiceModel(model, token, fetchVersion) {
  const [name, version] = model.split(':');
  const response = await fetchVersion(`https://api.replicate.com/v1/models/${name}/versions/${version}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const metadata = response.ok ? await response.json() : null;
  const schema = metadata?.openapi_schema?.components?.schemas;
  const input = schema?.Input?.properties;
  if (metadata?.id !== version || !input?.audio || !input?.voice_sample || !input?.pitch_shift || !schema?.Output?.properties?.vocals) {
    throw new Error('Configured singing converter is unavailable or incompatible');
  }
}

function outputUrl(value) {
  const output = Array.isArray(value) ? value[0] : value;
  const raw = typeof output === 'string' ? output : typeof output?.url === 'function' ? String(output.url()) : output?.url;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Missing media must never become a successful result. */ }
  throw new Error('The provider did not return a usable audio URL.');
}

async function separateSongStems(audio, run, emit = () => {}) {
  emit('separating-vocal');
  try {
    const stems = await run(STEM_MODEL, {
      audio, stem: 'vocals', model_name: 'htdemucs', output_format: 'mp3', mp3_bitrate: 320, clip_mode: 'rescale',
    }, 'Musical vocal stem separation');
    // One separation pass yields the vocal and the exact accompaniment that
    // performed beneath it. Keeping both is what makes the final mix coherent;
    // a separately generated beat can share a BPM while still disagreeing on
    // key, chords, phrasing, bar boundaries, and arrangement.
    return {
      vocalUrl: outputUrl(stems?.vocals),
      instrumentalUrl: outputUrl(stems?.other),
    };
  } catch (error) {
    error.stage = 'separation';
    throw error;
  }
}

async function separateVocal(audio, run, emit = () => {}) {
  return (await separateSongStems(audio, run, emit)).vocalUrl;
}

async function generateMusicalVocal({ lyrics, style, genre, language, rapStyle, duration, bpm, musicalDirection, mood, songStructure, soloLead = false }, run, emit = () => {}) {
  if (typeof lyrics !== 'string' || !lyrics.trim() || lyrics.length > 3500) {
    const error = new Error('Musical vocals require 1–3500 characters of lyrics. Shorten the lyrics and retry.');
    error.status = 422;
    throw error;
  }
  const tempo = Number(bpm);
  const latinProfile = latinGenreProfile(genre);
  const rapDelivery = latinProfile
    ? /^(?:dembow|dembo)$/i.test(genre.trim())
    : /\b(?:rap|hip[- ]?hop|trap|drill|boom[- ]?bap|phonk)\b/i.test(genre || '') || /^rapper/i.test(style || '');
  const delivery = rapDelivery
    ? 'Perform verses in a clear rhythmic pocket with intentional rests and accents against the drums. Give the hook a repeatable pitched or rhythmic motif. Keep consonants clear and avoid a spoken recital.'
    : 'Sing a defined melody with intentional breaths and clear vowels. Keep verses intimate, then lift the hook with a repeatable melody and sustained notes at phrase endings.';
  const direction = [genre, soloLead ? 'One clear solo lead. Keep the guide vocal free of overlapping singers, vocal doubles, and sung harmonies.' : style, rapDelivery ? rapStyle : '', mood, songStructure,
    `Language: ${language || 'English'}`,
    Number.isFinite(tempo) && tempo >= 40 && tempo <= 240 ? `${tempo} BPM` : '',
    `Create one complete, coherent song performance. Make the lead vocal the primary focus: clearly intelligible, present, melodic, rhythmically locked to the instrumental, and emotionally performed. ${soloLead ? '' : 'Use supportive harmonies that never mask the lead. '}Keep the instrumental beneath the vocal with space in the midrange. Original vocalist, melodic or rhythmic delivery appropriate to the genre, and an arrangement written around the supplied lyrics. Perform the supplied lyrics; no spoken introduction. Target approximately ${duration || 120} seconds.`,
    delivery,
    soloLead ? 'Keep the lead centered with a dry, close-mic tone. Avoid strong tuning, effects, or long reverb tails that will smear the conversion.' : 'Keep the lead centered and forward. Reserve doubles or harmonies for hook accents and leave gaps for the lead phrasing. Avoid heavy tuning, washed-out reverb and ad-libs over the lyric.',
    latinProfile ? `${latinProfile.instrumental}${soloLead ? '' : `. Vocal arrangement: ${latinProfile.vocal}`}` : '',
    typeof musicalDirection === 'string' ? musicalDirection.trim() : '',
  ].filter(Boolean).join('. ').slice(0, 2000);
  emit('generating-musical-performance');
  let song;
  try {
    song = outputUrl(await run(SONG_MODEL, {
      prompt: direction, lyrics: lyrics.trim(), is_instrumental: false, lyrics_optimizer: false,
      audio_format: 'mp3', sample_rate: 44100, bitrate: 256000,
    }, 'MiniMax vocal generation'));
  } catch (error) {
    error.stage = 'performance';
    throw error;
  }
  const stems = await separateSongStems(song, run, emit);
  return {
    audioUrl: stems.vocalUrl,
    instrumentalUrl: stems.instrumentalUrl,
    songUrl: song,
    provider: 'minimax-music-2.6-demucs',
    performanceType: 'coherent-song-stems',
  };
}

async function generateShortVoiceSong(settings, { model, voiceSample, run, render, emit = () => {} }) {
  const guide = await generateMusicalVocal({ ...settings, soloLead: true }, run, emit);
  emit('performing-in-your-voice');
  try {
    const converted = await run(model, {
      audio: guide.audioUrl, voice_sample: voiceSample, pitch_shift: 0,
    }, 'Singing voice conversion');
    const vocalUrl = outputUrl(converted?.vocals);
    if ([guide.audioUrl, guide.instrumentalUrl, guide.songUrl, voiceSample].includes(vocalUrl)) {
      throw new Error('The conversion did not return a new vocal');
    }
    emit('mixing-your-performance');
    const { vocal, master, duration } = await render(vocalUrl, guide.audioUrl, guide.instrumentalUrl);
    return { audioUrl: vocal, instrumentalUrl: guide.instrumentalUrl, songUrl: master,
      provider: 'minimax-seed-vc', duration };
  } catch (error) {
    error.stage = 'voice-conversion';
    throw error;
  }
}

module.exports = { SONG_MODEL, STEM_MODEL, generateMusicalVocal, separateSongStems, separateVocal, shortVoiceModelFor, verifyShortVoiceModel, generateShortVoiceSong };
