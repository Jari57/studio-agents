// One contract for agent, orchestrator, and canvas vocal creation.
import { soundtrackChanged } from './songSession.mjs';

export const VOCAL_GENERATION_ENDPOINT = '/api/generate-speech';
// Music creation (300s), stem extraction (180s), then durable media storage.
export const VOCAL_REQUEST_TIMEOUT_MS = 600000;

export function vocalGenerationRequest(options = {}) {
  const request = { ...options };
  const selectedStyle = options.style || options.voiceStyle || 'rapper';
  request.style = ({ 'rapper-melodic': 'rapper', 'rapper-young': 'rapper',
    'rapper-female-melodic': 'rapper-female', 'singer-pop': 'singer',
    'singer-female-pop': 'singer-female' })[selectedStyle] || selectedStyle;
  request.rapStyle = selectedStyle.includes('melodic') ? 'melodic'
    : selectedStyle === 'rapper-young' ? 'trap' : options.rapStyle || 'melodic';
  request.genre = options.genre || (selectedStyle.includes('pop') ? 'pop' : 'hip-hop');
  request.outputFormat = options.outputFormat || 'music';
  const musical = request.outputFormat === 'music' || /singer|rapper/.test(request.style) || !!options.backingTrackUrl;
  if (musical) request.performanceStyle = selectedStyle;
  request.isPersonalVoice = options.isPersonalVoice === true || options.voiceSource === 'personal' || selectedStyle === 'cloned';
  const personalAudition = request.isPersonalVoice && musical && !options.shortVoiceSong;
  request.prompt = String(personalAudition
    ? options.personalLyricsExcerpt || '' : options.prompt || '').trim();
  if (!request.prompt) throw new Error(personalAudition
    ? 'Open Voice & optional references and choose your approved singing reference and exact lyrics excerpt.'
    : 'Add lyrics before creating a vocal.');
  const lyricLimit = personalAudition ? 400 : 3500;
  if (musical && request.prompt.length > lyricLimit) {
    throw new Error(`Lyrics exceed the ${lyricLimit}-character limit. Edit them before generating; nothing has been cut.`);
  }
  if (request.isPersonalVoice && musical && !options.personalReferenceId) {
    throw new Error('Open Voice & optional references and choose an approved personal singing reference. A speech clone cannot substitute for it.');
  }
  request.voice = options.voice || ({ 'rapper-female': 'rapper-female-1', singer: 'singer-male',
    'singer-female': 'singer-female' })[request.style] || (/rapper/.test(request.style) ? 'rapper-male-1' : request.style);
  request.language = options.language || 'English';
  request.duration = options.duration || 120;
  request.agentId = 'vocal-arch';
  request.speakerUrl = request.isPersonalVoice && !options.shortVoiceSong ? options.speakerUrl || null : null;
  request.elevenLabsVoiceId = musical ? null : options.elevenLabsVoiceId || null;
  request.personalReferenceId = request.isPersonalVoice && musical ? options.personalReferenceId : null;
  if (request.personalReferenceId && options.shortVoiceSong) request.personalSong = true;
  else delete request.personalSong;
  request.preferredProvider = musical ? (personalAudition ? 'minimax-music' : null) : options.preferredProvider || null;
  delete request.shortVoiceSong;
  delete request.personalLyricsExcerpt;
  delete request.voiceSource;
  delete request.voiceStyle;
  return request;
}

const playable = value => typeof value === 'string' && /^(https?:\/\/|blob:|data:audio\/)/.test(value);

export function normalizeVocalResult(data = {}) {
  const audioUrl = data.vocalUrl || data.audioUrl || data.output;
  if (!playable(audioUrl)) throw new Error('Vocal generation returned no playable vocal.');
  if (data.performanceType === 'spoken-vocal' && data.outputFormat === 'music') {
    throw new Error('The provider returned speech instead of a musical vocal.');
  }
  if (data.performanceType === 'coherent-song-stems' &&
      (!playable(data.instrumentalUrl) || !playable(data.mixedAudioUrl))) {
    throw new Error('The song is missing its matching accompaniment or master. No incomplete take was added.');
  }
  if (data.performanceType === 'coherent-song-stems' &&
      new Set([audioUrl, data.instrumentalUrl, data.mixedAudioUrl]).size !== 3) {
    throw new Error('The song did not return three separate audio files. No incomplete take was added.');
  }
  if (data.wasMixed && !data.mixedAudioUrl && !data.vocalUrl) {
    throw new Error('The provider returned a mix without a separate vocal stem. No mix was added as a vocal.');
  }
  return { ...data, audioUrl, instrumentalUrl: playable(data.instrumentalUrl) ? data.instrumentalUrl : null,
    mixedAudioUrl: playable(data.mixedAudioUrl) ? data.mixedAudioUrl : null };
}

export async function requestVocalGeneration(backendUrl, { request, headers, signal, fetchImpl = fetch, onResponse }) {
  const response = await fetchImpl(`${backendUrl}${VOCAL_GENERATION_ENDPOINT}`, {
    method: 'POST', headers: { ...headers,
      'Idempotency-Key': headers?.['Idempotency-Key'] || `vocal-${crypto.randomUUID()}` },
    body: JSON.stringify(request),
    signal: signal || AbortSignal.timeout(VOCAL_REQUEST_TIMEOUT_MS),
  });
  onResponse?.(response);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.details || data.error || `Vocal generation failed (${response.status}).`);
    error.providerAccountIssue = data.isSystemCreditIssue === true;
    throw error;
  }
  const result = normalizeVocalResult(data);
  if (request.outputFormat === 'music' && result.performanceType === 'spoken-vocal') {
    throw new Error('The provider returned speech instead of a musical vocal.');
  }
  return result;
}

export async function requestPackageVocal(backendUrl, { jobId, request, headers, fetchImpl = fetch,
  delay = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const endpoint = `${backendUrl}/api/production-jobs/${encodeURIComponent(jobId)}/vocal-result`;
  const check = async () => {
    const response = await fetchImpl(endpoint, { headers, signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error('Studio could not check the existing package vocal safely. Try resuming when the connection returns.');
    return response.json();
  };
  const waitForResult = async initial => {
    let receipt = initial;
    for (let attempt = 0; attempt < 18 && ['running', 'not_started'].includes(receipt.status); attempt++) {
      await delay(5_000);
      receipt = await check();
    }
    if (receipt.status === 'completed') return normalizeVocalResult(receipt.result);
    throw new Error(receipt.status === 'failed'
      ? 'The package vocal failed on the server. Resume production to try that stage again.'
      : 'The vocal result is unconfirmed. Resume production to check the existing request.');
  };
  const previous = await check();
  if (previous.status === 'completed') return normalizeVocalResult(previous.result);
  if (previous.status === 'running') return waitForResult(previous);
  try {
    return await requestVocalGeneration(backendUrl, { request, headers, fetchImpl });
  } catch (error) {
    if (!(error instanceof TypeError) && !['AbortError', 'TimeoutError'].includes(error.name)) throw error;
    return waitForResult(await check());
  }
}

export function vocalTakeAsset(data, { id, title = 'Vocal performance', content = '', settings = {}, createdAt = new Date().toISOString() }) {
  const result = normalizeVocalResult(data);
  return { id, title, type: 'vocal', agent: 'Vocal Architect', content,
    audioUrl: result.audioUrl, vocalUrl: result.audioUrl,
    instrumentalUrl: result.instrumentalUrl, mixedAudioUrl: result.mixedAudioUrl,
    provider: result.provider || result.source || null, mimeType: result.mimeType || 'audio/mpeg',
    storagePath: result.storagePath || result.audioStoragePath || null,
    instrumentalStoragePath: result.instrumentalStoragePath || null,
    songStoragePath: result.songStoragePath || null,
    metadata: { role: 'vocal', performanceId: result.performanceId || id },
    settings: { ...settings, ...(result.personalReferenceId ? { personalReferenceId: result.personalReferenceId } : {}) },
    createdAt, isDurable: result.isDurable !== false };
}

export function projectWithCurrentVocal(project, generatedTake, id, previousMedia) {
  const { audio, vocals, lyricsVocal, mixedAudio } = project.mediaUrls || {};
  const vocalUrl = vocals || lyricsVocal;
  if (!playable(vocalUrl)) return project;
  const take = generatedTake?.audioUrl === vocalUrl ? generatedTake : null;
  const session = project.songSession || {};
  const performance = session.performance;
  const matchedPerformance = performance?.vocalUrl === vocalUrl && performance.instrumentalUrl === audio
    && performance.masterUrl === mixedAudio;
  const asset = take || vocalTakeAsset({
    audioUrl: vocalUrl,
    ...(matchedPerformance && { performanceId: performance.id, instrumentalUrl: audio, mixedAudioUrl: mixedAudio }),
  }, {
    id, content: project.outputs?.vocals || project.outputs?.lyrics || '',
    settings: { isPersonalVoice: session.voiceSource === 'personal', voiceStyle: session.voiceStyle || 'singer',
      personalReferenceId: session.personalReferenceId || null, outputFormat: session.outputFormat || 'music' },
  });
  const updated = projectWithVocalTake({
    ...project, mediaUrls: { ...project.mediaUrls, vocals: previousMedia?.vocals,
      lyricsVocal: previousMedia?.lyricsVocal, audio: previousMedia?.audio || audio },
  }, {
    ...asset,
    instrumentalUrl: asset.instrumentalUrl === audio ? audio : null,
    mixedAudioUrl: mixedAudio || null,
    songStoragePath: take?.mixedAudioUrl === mixedAudio ? take?.songStoragePath : null,
  });
  return { ...updated, mediaUrls: { ...updated.mediaUrls, audio,
    ...(Object.hasOwn(project.mediaUrls || {}, 'video') ? { video: project.mediaUrls.video } : {}) } };
}

export function projectWithAlternateVocal(project, take) {
  if (!take?.audioUrl || !take.instrumentalUrl || !take.mixedAudioUrl || take.isDurable === false) {
    throw new Error('The alternate needs durable vocals, matching accompaniment, and a master.');
  }
  const { assets } = projectWithVocalTake({}, take);
  const priorIds = new Set((project.assets || []).map(asset => asset?.id));
  const alternates = assets.filter(asset => !priorIds.has(asset.id))
    .map(asset => ({ ...asset, metadata: { ...asset.metadata, alternate: true } }));
  return { ...project, assets: [...(project.assets || []), ...alternates] };
}

export function projectWithVocalTake(project, asset) {
  const vocal = { ...asset, audioUrl: asset.vocalUrl || asset.audioUrl,
    metadata: { ...asset.metadata, role: 'vocal' } };
  const performanceId = vocal.metadata.performanceId || vocal.id;
  const related = [vocal];
  if (vocal.instrumentalUrl) related.push({ id: `${vocal.id}-beat`, type: 'beat', title: 'Matching accompaniment',
    audioUrl: vocal.instrumentalUrl, storagePath: vocal.instrumentalStoragePath || null,
    metadata: { role: 'beat', performanceId }, createdAt: vocal.createdAt });
  if (vocal.mixedAudioUrl) related.push({ id: `${vocal.id}-master`, type: 'master', title: 'Original song master',
    audioUrl: vocal.mixedAudioUrl, storagePath: vocal.songStoragePath || null,
    metadata: { role: 'master', performanceId }, createdAt: vocal.createdAt });
  const oldMedia = project.mediaUrls || {};
  const settings = vocal.settings || {};
  const existingLyrics = project.outputs?.lyrics || (project.assets || []).find(item => item.type === 'lyrics')?.content;
  const lyrics = settings.isPersonalVoice && existingLyrics && !settings.replacesLyrics ? existingLyrics : vocal.content;
  const oldVocal = oldMedia.vocals || oldMedia.lyricsVocal;
  const mediaUrls = { ...oldMedia, vocals: vocal.audioUrl, lyricsVocal: vocal.audioUrl,
    mixedAudio: vocal.mixedAudioUrl || null,
    ...(vocal.instrumentalUrl ? { audio: vocal.instrumentalUrl } : {}) };
  if (oldMedia.video && soundtrackChanged(oldMedia, mediaUrls)) mediaUrls.video = null;
  const replaceLane = (tracks, previousUrl, url, role, assetId) => {
    if (!url) return tracks;
    let replaced = false;
    const next = tracks.map(track => {
      if ((previousUrl && track.url === previousUrl) || (!previousUrl && !replaced && track.role === role)) {
        replaced = true;
        const timing = vocal.instrumentalUrl && track.url !== url
          ? { offset: 0, trimStart: 0, trimEnd: null, fadeIn: 0, fadeOut: 0 } : {};
        return { ...track, ...timing, url, assetId };
      }
      return track;
    });
    if (!replaced && !next.some(track => track.url === url)) next.push({
      id: `lane-${role}-${vocal.id}`, assetId, url, role, source: 'studio',
      name: role === 'vocal' ? 'Current vocal' : 'Current accompaniment',
      volume: role === 'vocal' ? 0.95 : 0.48, pan: 0, offset: 0,
      trimStart: 0, trimEnd: null, fadeIn: 0, fadeOut: 0, muted: false, solo: false,
    });
    return next;
  };
  const sessionTracks = Array.isArray(project.sessionState?.tracks)
    ? replaceLane(replaceLane(project.sessionState.tracks, oldVocal, vocal.audioUrl, 'vocal', vocal.id),
      oldMedia.audio, vocal.instrumentalUrl, 'beat', `${vocal.id}-beat`) : null;
  const sessionState = project.sessionState && { ...project.sessionState,
    ...(sessionTracks ? { tracks: sessionTracks } : {
      vocal: { ...project.sessionState.vocal, audioUrl: vocal.audioUrl },
      ...(vocal.instrumentalUrl ? { audio: { ...project.sessionState.audio, audioUrl: vocal.instrumentalUrl } } : {}),
    }) };
  const seen = new Set();
  const assets = [...related, ...(project.assets || [])].filter(item => {
    const key = item.audioUrl ? `${item.type}:${item.audioUrl}` : `id:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  return { ...project, assets, mediaUrls,
    outputs: { ...project.outputs, vocals: vocal.content || '', ...(lyrics ? { lyrics } : {}) },
    ...(sessionState ? { sessionState } : {}),
    songSession: { ...project.songSession,
      voiceSource: settings.isPersonalVoice ? 'personal' : 'studio',
      voiceStyle: settings.voiceStyle || settings.style || 'singer',
      ...Object.fromEntries(['genre', 'rapStyle', 'outputFormat', 'personalReferenceId', 'personalLyricsExcerpt']
        .filter(key => settings[key] != null).map(key => [key, settings[key]])),
      renderedMixSignature: vocal.mixedAudioUrl ? 'provider-original' : '',
      performance: vocal.instrumentalUrl && vocal.mixedAudioUrl ? { id: performanceId,
        vocalUrl: vocal.audioUrl, instrumentalUrl: vocal.instrumentalUrl, masterUrl: vocal.mixedAudioUrl } : null },
    updatedAt: new Date().toISOString() };
}
