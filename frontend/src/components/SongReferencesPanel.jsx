import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
import VoiceSampleRecorder from './VoiceSampleRecorder';
import VocalTakePlayer from './VocalTakePlayer';

const uploadFormats = {
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
  ogg: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac',
};
const uploadHint = 'Use an MP3, WAV, M4A, OGG, WebM, or FLAC file up to 15 MB.';

function audioUploadType(file) {
  if (!file?.size) throw new Error('This file is empty. Choose another recording.');
  if (file.size > 15 * 1024 * 1024) throw new Error(`This recording is over 15 MB. Trim it or export it as a smaller MP3. ${uploadHint}`);
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
  if (!Object.hasOwn(uploadFormats, extension)) throw new Error(uploadHint);
  return uploadFormats[extension];
}

const performerStyles = [
  ['singer', 'Original melodic singer'], ['rapper', 'Deep, commanding rapper'],
  ['rapper-melodic', 'Smooth melodic R&B / rap singer'], ['rapper-young', 'Young trap performer'],
  ['rapper-female', 'Powerful, bold rapper'], ['singer-female', 'Warm, soulful R&B singer'],
  ['singer-female-pop', 'Bright, clear pop singer'],
];

function referenceDetails(item) {
  const date = item.createdAt ? new Date(item.createdAt) : null;
  const duration = item.quality?.duration ?? item.excerpt?.duration;
  return [Number.isFinite(duration) && `${Math.round(duration)} sec`,
    date && !Number.isNaN(date.getTime()) && date.toLocaleDateString()].filter(Boolean).join(' · ');
}

const practiceVerses = {
  spoken: ['I took the long way home tonight.', 'The windows were open, the air was warm,', 'and a melody followed me down the block.'],
  musical: ['I took the long way home tonight,', 'watched the river carry every light.', 'I kept a little rhythm in my shoes,', 'held a melody I didn’t want to lose.', 'When the morning finds me wide awake,', 'I’ll sing a little louder for my own sake.'],
};

function ReferencePlayer({ reference, label, loadAudio, onPlay }) {
  const [fallbackUrl, setFallbackUrl] = useState('');
  const [status, setStatus] = useState(reference.url ? 'direct' : 'unavailable');
  const load = useRef(null);
  const backup = useRef('');
  useEffect(() => () => {
    load.current?.abort();
    if (backup.current) URL.revokeObjectURL(backup.current);
  }, []);
  async function recover() {
    if (load.current) return;
    const controller = new AbortController();
    load.current = controller;
    setStatus('loading');
    try {
      const blob = await loadAudio(reference.id, controller.signal);
      if (controller.signal.aborted) return;
      if (backup.current) URL.revokeObjectURL(backup.current);
      backup.current = URL.createObjectURL(blob);
      setFallbackUrl(backup.current);
      setStatus('ready');
    } catch {
      if (!controller.signal.aborted) setStatus('unavailable');
    } finally {
      load.current = null;
    }
  }
  return <div className="voice-reference-player">
    {(fallbackUrl || reference.url) && <audio controls src={fallbackUrl || reference.url} preload="none" onPlay={onPlay} aria-label={label}
      onError={() => { if (status === 'direct') void recover(); else if (status === 'ready') setStatus('unavailable'); }} />}
    {status === 'loading' && <p role="status">Recovering playback…</p>}
    {status === 'ready' && <p role="status">Playback recovered. Press Play.</p>}
    {status === 'unavailable' && <><p role="status">Playback could not open. Retry the saved audio.</p>
      <button type="button" onClick={recover}>Retry playback</button></>}
  </div>;
}

export default function SongReferencesPanel({ backendUrl, getHeaders, currentUid, accountId, references, onReferencesChange,
  voiceSource, onVoiceSourceChange, voiceStyle, onVoiceStyleChange, personalReferenceId, onPersonalReferenceChange, onLibraryChange,
  lyricsExcerpt, onLyricsExcerptChange, genres = [], projectGenre, generatedVocalSrc, alternateSong, voiceAction, onContinueToSong, onOpenAdvancedVocals }) {
  const [library, setLibrary] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [libraryStatus, setLibraryStatus] = useState('loading');
  const [libraryAttempt, setLibraryAttempt] = useState(0);
  const [shortVoiceSongs, setShortVoiceSongs] = useState(false);
  const [file, setFile] = useState(null);
  const [recordedSample, setRecordedSample] = useState(false);
  const [soundUnverified, setSoundUnverified] = useState(false);
  const [soundSilent, setSoundSilent] = useState(false);
  const [sampleName, setSampleName] = useState('');
  const [sampleGenre, setSampleGenre] = useState(null);
  const [sourceKind, setSourceKind] = useState('isolated-vocal');
  const [sampleUrl, setSampleUrl] = useState('');
  const [reviewPlayback, setReviewPlayback] = useState(false);
  const [recording, setRecording] = useState(false);
  const [showNewSample, setShowNewSample] = useState(false);
  const [start, setStart] = useState(0);
  const [length, setLength] = useState(30);
  const [consent, setConsent] = useState(false);
  const [prepared, setPrepared] = useState(null);
  const [listened, setListened] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removingSample, setRemovingSample] = useState(null);
  const pending = useRef(false);
  const uploadedSample = useRef(null);
  const samplePreview = useRef('');
  const playingAudio = useRef(null);
  const captureHeading = useRef(null);
  const uploadInput = useRef(null);
  const reviewHeading = useRef(null);
  const readyHeading = useRef(null);
  const lifecycle = useRef(0);
  const callbackRef = useRef(onLibraryChange);
  callbackRef.current = onLibraryChange;
  const authRef = useRef({ getHeaders, currentUid });
  authRef.current = { getHeaders, currentUid };

  const request = useCallback(async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const owner = accountId;
    if (!owner || authRef.current.currentUid() !== owner) throw new Error('Sign in to manage your private references.');
    const headers = await authRef.current.getHeaders();
    if (!headers.Authorization || authRef.current.currentUid() !== owner) throw new Error('Your account changed. Open the reference library again.');
    const response = await fetch(`${backendUrl}${path}`, {
      method, headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(300000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) throw new Error('Your session expired. Sign in again and retry.');
      if (response.status === 413) throw new Error('The server rejected the file size. Try a shorter or compressed recording.');
      throw new Error(result.error || `The server could not complete the request (HTTP ${response.status}). Try again.`);
    }
    if (authRef.current.currentUid() !== owner) throw new Error('Your account changed; the previous account’s result was not opened.');
    return result;
  }, [accountId, backendUrl]);

  useEffect(() => {
    const generations = lifecycle;
    const generation = ++generations.current;
    setLibrary([]); setPrepared(null); setFile(null); setConsent(false); setListened(false); setError(''); setBusy('');
    setShowNewSample(false); setRecording(false); setSampleUrl(''); setShortVoiceSongs(false);
    setNextCursor(null); setSampleName(''); setSampleGenre(null); setNotice(''); setLibraryStatus('loading');
    setReviewPlayback(false); setRemovingSample(null);
    uploadedSample.current = null;
    callbackRef.current({ references: [], ownerUid: accountId, status: accountId ? 'checking' : 'idle' });
    if (accountId) request('/api/v2/singing-references').then(result => {
      if (lifecycle.current !== generation) return;
      const items = Array.isArray(result.references) ? result.references : [];
      setShortVoiceSongs(result.shortVoiceSongs === true);
      setNextCursor(result.nextCursor || null);
      setLibraryStatus('loaded');
      setLibrary(items); callbackRef.current({ references: items, ownerUid: accountId, status: 'loaded', shortVoiceSongs: result.shortVoiceSongs === true });
    }).catch(e => {
      if (lifecycle.current !== generation) return;
      setError(e.message); setLibraryStatus('error'); callbackRef.current({ references: [], ownerUid: accountId, status: 'error' });
    });
    return () => {
      generations.current++;
      if (samplePreview.current) URL.revokeObjectURL(samplePreview.current);
      samplePreview.current = '';
    };
  }, [accountId, request, libraryAttempt]); // Authentication changes invalidate every pending result.

  useEffect(() => {
    if (showNewSample) captureHeading.current?.focus();
  }, [showNewSample]);

  useEffect(() => {
    if (prepared) reviewHeading.current?.focus();
  }, [prepared]);

  async function work(label, action) {
    if (pending.current?.generation === lifecycle.current) return;
    const generation = lifecycle.current;
    const operation = { generation };
    pending.current = operation; setBusy(label); setError('');
    try { await action(() => lifecycle.current === generation && currentUid() === accountId); }
    catch (e) { if (lifecycle.current === generation) setError(e.message); }
    finally { if (pending.current === operation) pending.current = null; if (lifecycle.current === generation) setBusy(''); }
  }

  async function upload(audioFile) {
    const mimeType = audioUploadType(audioFile);
    // Pickers and recorders can report generic MIME types or codec parameters.
    // Send a consistent data URL and content type for the supported container.
    const normalizedFile = audioFile.slice(0, audioFile.size, mimeType);
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('The file could not be read. Choose the file again.'));
      reader.readAsDataURL(normalizedFile);
    });
    const result = await request('/api/upload-asset', { data, fileName: audioFile.name, mimeType, assetType: 'audio' });
    if (!result.url || !result.assetId) throw new Error('The server did not confirm that it saved the file. Try again.');
    return { assetId: result.assetId, url: result.url, name: audioFile.name };
  }

  async function loadReferenceAudio(id, signal) {
    if (!accountId || currentUid() !== accountId) throw new Error('Sign in to play your voice sample.');
    const headers = await getHeaders();
    if (!headers.Authorization || currentUid() !== accountId) throw new Error('Your account changed.');
    const response = await fetch(`${backendUrl}/api/v2/singing-references/${encodeURIComponent(id)}/audio`, {
      headers, signal: typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : signal,
      cache: 'no-store',
    });
    if (!response.ok || currentUid() !== accountId) throw new Error('Your voice sample could not be opened.');
    const blob = await response.blob();
    if (!blob.size || currentUid() !== accountId) throw new Error('Your voice sample is unavailable.');
    return blob;
  }

  function addReference(event) {
    const audioFile = event.target.files?.[0]; event.target.value = '';
    if (!audioFile) return;
    work('Uploading style reference…', async isCurrent => {
      if (references.length >= 3) throw new Error('Remove a reference before adding another. Three references is the limit.');
      const result = await upload(audioFile);
      if (isCurrent()) onReferencesChange([...references, result]);
    });
  }

  const shortSample = sourceKind === 'short-voice' && shortVoiceSongs;
  const genre = sampleGenre ?? (genres.includes(projectGenre) ? projectGenre : '');

  function audioPlayed(event) {
    const player = event.currentTarget;
    if (recording) { player.pause(); return; }
    if (playingAudio.current !== player) playingAudio.current?.pause();
    playingAudio.current = player;
  }

  function recordingChanged(active) {
    if (active) playingAudio.current?.pause();
    setRecording(active);
  }

  function loadMore() {
    if (!nextCursor) return;
    work('Loading more samples…', async isCurrent => {
      const result = await request(`/api/v2/singing-references?after=${encodeURIComponent(nextCursor)}`);
      if (!isCurrent()) return;
      const known = new Set(library.map(item => item.id));
      const items = [...library, ...(result.references || []).filter(item => !known.has(item.id))];
      setLibrary(items);
      setNextCursor(result.nextCursor || null);
      callbackRef.current({ references: items, ownerUid: accountId, status: 'loaded', shortVoiceSongs });
    });
  }

  function prepare() {
    const uploadNeeded = uploadedSample.current?.file !== file;
    const preparationLabel = shortSample && !reviewPlayback ? 'Saving your voice…' : 'Preparing your vocal preview…';
    work(uploadNeeded ? 'Uploading your recording…' : preparationLabel, async isCurrent => {
      if (soundSilent) throw new Error('Record again or upload audio before using this sample.');
      if (!consent) throw new Error('Confirm ownership or the singer’s explicit permission first.');
      if (!file) throw new Error('Choose a singing recording.');
      if (!shortSample && (!Number.isFinite(Number(start)) || Number(start) < 0 || Number(length) < 16 || Number(length) > 45)) throw new Error('Choose a valid start and a 16–45 second excerpt.');
      let asset = uploadedSample.current?.file === file ? uploadedSample.current.asset : null;
      if (!asset) {
        try {
          asset = await upload(file);
        } catch (error) {
          throw new Error(`Upload failed. ${error.message} Your recording is still selected.`);
        }
        if (!isCurrent()) return;
        uploadedSample.current = { file, asset };
      }
      setBusy(preparationLabel);
      const result = await request('/api/v2/singing-references/prepare', {
        assetId: asset.assetId, sourceKind, consentConfirmed: true, name: sampleName.trim() || file.name, genre,
        ...(shortSample ? reviewPlayback ? { reviewBeforeSave: true } : { listenedAndApproved: true }
          : { startSeconds: Number(start), durationSeconds: Number(length) }),
      });
      if (isCurrent()) {
        const items = [result.reference, ...library.filter(item => item.id !== result.reference.id)];
        setLibrary(items);
        if (result.reference.status === 'ready') {
          callbackRef.current({ references: items, ownerUid: accountId, status: 'loaded', shortVoiceSongs });
          onPersonalReferenceChange(result.reference);
          setNotice('Sample saved and selected for this song.');
        } else setPrepared(result.reference);
        setListened(false);
        setFile(null);
        URL.revokeObjectURL(samplePreview.current);
        samplePreview.current = '';
        setSampleUrl('');
        setShowNewSample(false);
        uploadedSample.current = null;
      }
    });
  }

  function approve() {
    work('Saving your approved singing reference…', async isCurrent => {
      const result = await request(`/api/v2/singing-references/${prepared.id}/approve`, { listenedAndApproved: listened });
      if (!isCurrent()) return;
      const items = [result.reference, ...library.filter(item => item.id !== result.reference.id)];
      setLibrary(items); callbackRef.current({ references: items, ownerUid: accountId, status: 'loaded', shortVoiceSongs });
      onPersonalReferenceChange(result.reference); setPrepared(null);
      setNotice('Sample saved and selected for this song.');
    });
  }

  function removeSample(sample) {
    work('Removing your saved sample…', async isCurrent => {
      const result = await request(`/api/v2/singing-references/${encodeURIComponent(sample.id)}`, undefined, 'DELETE');
      if (!isCurrent()) return;
      if (result.removed !== true) throw new Error('The server did not confirm removal. Try again.');
      const items = library.filter(item => item.id !== sample.id);
      setLibrary(items);
      if (nextCursor === sample.id) setNextCursor(items.at(-1)?.id || null);
      callbackRef.current({ references: items, ownerUid: accountId, status: 'loaded', shortVoiceSongs });
      if (sample.id === personalReferenceId) onPersonalReferenceChange(null);
      if (sample.id === prepared?.id) { setPrepared(null); setListened(false); }
      setRemovingSample(null);
      setNotice('Voice sample removed from your library.');
    });
  }

  function selectSample(audioFile, take) {
    try {
      audioUploadType(audioFile);
    } catch (error) {
      setError(error.message);
      return;
    }
    if (samplePreview.current) URL.revokeObjectURL(samplePreview.current);
    samplePreview.current = URL.createObjectURL(audioFile);
    setFile(audioFile); setSampleUrl(samplePreview.current); setError(''); setConsent(false); setNotice('');
    setRecordedSample(Boolean(take?.recorded));
    setSoundUnverified(take?.soundUnverified === true);
    setSoundSilent(take?.soundSilent === true);
    setReviewPlayback(false);
    setSampleName(take?.recorded ? 'My voice take' : audioFile.name.replace(/\.[^.]+$/, ''));
    setPrepared(null); setListened(false);
    setStart(0); setLength(take?.recorded && !shortVoiceSongs ? Math.max(16, Math.floor(take.duration)) : 30);
    setSourceKind(shortVoiceSongs ? 'short-voice' : 'isolated-vocal');
    uploadedSample.current = null;
  }

  const selectedReference = library.find(item => item.id === personalReferenceId && item.status === 'ready');
  const addingSample = showNewSample || (!prepared && !library.length);
  const samplesByGenre = new Map();
  for (const sample of library) {
    const group = sample.genre || 'Unsorted';
    if (!samplesByGenre.has(group)) samplesByGenre.set(group, []);
    samplesByGenre.get(group).push(sample);
  }
  const verse = shortVoiceSongs ? practiceVerses.spoken : practiceVerses.musical;
  const locked = Boolean(busy || recording);
  const reviewing = Boolean(file) && !recording;
  const readyToCreate = Boolean(selectedReference) && !addingSample && !prepared;
  const needsExcerpt = readyToCreate && selectedReference.sourceKind !== 'short-voice';
  const savedVoiceUnavailable = selectedReference?.sourceKind === 'short-voice' && !shortVoiceSongs;
  const activeVoiceAction = voiceAction && (voiceSource === 'studio' || readyToCreate);
  useEffect(() => {
    if (voiceSource === 'personal' && readyToCreate) readyHeading.current?.focus();
  }, [readyToCreate, voiceSource]);
  useEffect(() => {
    if (reviewing && file && !prepared) captureHeading.current?.focus();
  }, [file, prepared, reviewing]);

  function cancelSample() {
    if (samplePreview.current) URL.revokeObjectURL(samplePreview.current);
    samplePreview.current = '';
    uploadedSample.current = null;
    setFile(null);
    setSampleUrl('');
    setPrepared(null);
    setConsent(false);
    setListened(false);
    setReviewPlayback(false);
    setShowNewSample(false);
    setError('');
  }

  return <section id="song-voice-settings" className="song-references-panel" aria-labelledby="song-voice-heading">
    <header className="song-voice-header">
      <div className="song-voice-title">
        <span aria-hidden="true" className="song-voice-icon"><Mic size={20} /></span>
        <h2 id="song-voice-heading" tabIndex={-1}>Vocals</h2>
      </div>
      {onOpenAdvancedVocals && <button type="button" className="btn-pill glass" onClick={onOpenAdvancedVocals}>Advanced vocal settings</button>}
    </header>
    <div className="song-references-content">
      <p>Choose who sings this song.</p>
      <div className="song-voice-choice" role="group" aria-label="Voice for this song">
        <button type="button" aria-pressed={voiceSource === 'studio'} disabled={locked}
          onClick={() => { if (voiceSource !== 'studio') onVoiceSourceChange('studio'); }}>Studio performer</button>
        <button type="button" aria-pressed={voiceSource === 'personal'} disabled={locked}
          onClick={() => { if (voiceSource !== 'personal') onVoiceSourceChange('personal'); }}>My voice</button>
      </div>
      {voiceSource === 'studio' && <label>Performer style<select value={performerStyles.some(([key]) => key === voiceStyle) ? voiceStyle : 'singer'} disabled={!!busy} onChange={event => onVoiceStyleChange(event.target.value)}>
        {performerStyles.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>}
      {voiceSource === 'personal' && <section aria-label="Personal singing reference">
        {!accountId && <p>Sign in to record, upload, or reuse a voice sample.</p>}
        {accountId && libraryStatus === 'loading' && <p role="status">Loading your saved samples…</p>}
        {accountId && libraryStatus === 'error' && <button type="button" onClick={() => setLibraryAttempt(attempt => attempt + 1)}>Retry voice library</button>}
        {readyToCreate && <div className="voice-ready">
          <h3 ref={readyHeading} tabIndex={-1}>{savedVoiceUnavailable || needsExcerpt ? 'Voice sample saved' : 'Voice ready for this song'}</h3>
          <p>Using {selectedReference.name || 'your saved voice sample'}.</p>
          <ReferencePlayer key={selectedReference.id} reference={selectedReference} loadAudio={loadReferenceAudio}
            onPlay={audioPlayed} label="Play selected voice sample" />
          {savedVoiceUnavailable && <p>Song generation from this sample is temporarily unavailable. You can still play it below.</p>}
          {!savedVoiceUnavailable && !needsExcerpt && <p>This sample will be used when you create the song below.</p>}
          {!savedVoiceUnavailable && !needsExcerpt && onContinueToSong && <button type="button" className="voice-text-action"
            onClick={onContinueToSong}>Continue to song setup</button>}
        </div>}
        {needsExcerpt && <label>Lyrics for this take<textarea id="personal-vocal-lyrics" value={lyricsExcerpt} onChange={e => onLyricsExcerptChange(e.target.value)} rows={3}
          disabled={locked || voiceAction?.busy} aria-describedby="personal-lyrics-capacity" />
          <span id="personal-lyrics-capacity">This sample creates one sung or rapped take. Add a verse or hook up to 400 characters. {lyricsExcerpt.length}/400</span>
        </label>}
        {activeVoiceAction && voiceSource === 'personal' && <div className="voice-recorder-actions">
          <button type="button" className="voice-primary" disabled={locked || voiceAction.busy || voiceAction.unavailable
            || (needsExcerpt && (!lyricsExcerpt.trim() || lyricsExcerpt.trim().length > 400))}
            onClick={voiceAction.run}>{voiceAction.label}</button>
        </div>}
        {accountId && libraryStatus === 'loaded' && !addingSample && !prepared && <button type="button" className="voice-text-action" disabled={locked || voiceAction?.busy} onClick={() => {
          setShowNewSample(true);
        }}>Add a new sample</button>}
        {accountId && library.length > 0 && <details className="voice-library" open={!addingSample && !prepared && !readyToCreate}>
          <summary>Saved voice samples ({library.length})</summary>
          <p>Voice samples are saved when you approve them for use.</p>
          {[...samplesByGenre.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([label, samples]) =>
            <div key={label} className="voice-genre-group">
              <h4>{label} <small>{samples.length}</small></h4>
              <ul>{samples.map(item => <li key={item.id} className="voice-library-take">
                <div><strong>{item.name || 'Voice sample'}</strong><p>{referenceDetails(item)}</p></div>
                {(!readyToCreate || item.id !== selectedReference.id) &&
                  <ReferencePlayer reference={item} loadAudio={loadReferenceAudio} onPlay={audioPlayed} label={'Play ' + (item.name || 'voice sample')} />}
                <div className="voice-library-actions">
                {item.status === 'ready' && <button type="button" disabled={locked || item.id === personalReferenceId} onClick={() => {
                  onPersonalReferenceChange(item); setNotice('');
                }}>{item.id === personalReferenceId ? 'Selected' : 'Use sample'}</button>}
                {item.status === 'needs-listening-review' && <button type="button" disabled={locked} onClick={() => {
                  setShowNewSample(false); setPrepared(item); setListened(false); setNotice('');
                }}>Review sample</button>}
                {removingSample !== item.id && <button type="button" disabled={locked}
                  aria-label={`Remove ${item.name || 'voice sample'} from library`}
                  onClick={() => { setRemovingSample(item.id); setNotice(''); setError(''); }}>Remove</button>}
                </div>
                {removingSample === item.id && <div className="voice-removal-confirm">
                  <p>Remove this sample from your voice library? Songs you already created and your original upload are kept.</p>
                  <button type="button" disabled={locked} onClick={() => removeSample(item)}>Remove sample</button>
                  <button type="button" disabled={locked} onClick={() => setRemovingSample(null)}>Cancel removal</button>
                </div>}
              </li>)}</ul>
            </div>
          )}
          {nextCursor && <button type="button" disabled={locked} onClick={loadMore}>Load more samples</button>}
        </details>}
        {accountId && libraryStatus === 'loaded' && addingSample && <section className="song-reference-audition voice-capture" aria-label="Make a voice sample">
          <header>
            <h3 ref={captureHeading} tabIndex={-1}>{reviewing ? (soundSilent ? 'Check your recording' : shortSample && !reviewPlayback ? 'Listen and confirm' : 'Prepare your voice sample') : 'Add your voice'}</h3>
            {!soundSilent || !reviewing ? <p>{reviewing ? (shortSample && !reviewPlayback ? 'Play it back. If it sounds clear, save it and we’ll select it for this song.' : 'We’ll make a clean preview for you to listen to and approve.')
              : shortVoiceSongs ? 'Read at your natural pace for 8–12 seconds in a quiet room.'
                : 'Sing or rap for 16–30 seconds without a backing track. Repeat the last two lines if you finish early.'}</p> : null}
          </header>
          {!reviewing && <blockquote className="voice-practice-verse">
            <strong>Practice verse</strong>
            {verse.map(line => <span key={line}>{line}</span>)}
          </blockquote>}
          {reviewing && <p><strong>{file.name}</strong></p>}
          {reviewing && <audio controls src={sampleUrl || undefined} preload="metadata" onPlay={audioPlayed} aria-label="Listen to your recording"
            onError={() => { if (!reviewPlayback) { setReviewPlayback(true); setConsent(false); } }} />}
          {reviewing && soundUnverified && <p>The browser couldn’t check the sound automatically. Play the clip before using it.</p>}
          {reviewing && soundSilent && <p role="alert">The microphone recorded silence. You can play the clip to check it. To use a voice, choose another microphone and redo the recording, or upload an audio file.</p>}
          <div className="voice-capture-actions">
            <VoiceSampleRecorder key={accountId} hasTake={Boolean(file)} disabled={Boolean(busy)}
              onFile={selectSample} onError={setError} onActiveChange={recordingChanged}
              minSeconds={shortVoiceSongs ? 8 : undefined} maxSeconds={shortVoiceSongs ? 12 : undefined} />
            {!recording && <button type="button" disabled={Boolean(busy)} onClick={() => uploadInput.current?.click()}>
              {file ? 'Replace file' : 'Upload audio'}
            </button>}
            <input ref={uploadInput} hidden type="file" aria-label="Audio file"
              accept="audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/webm,audio/flac,.mp3,.wav,.m4a,.ogg,.webm,.flac"
              disabled={locked} onChange={e => {
                const audio = e.target.files?.[0];
                e.target.value = '';
                if (audio) selectSample(audio);
              }} />
          </div>
          {!file && !recording && <p>{uploadHint}</p>}
          {reviewing && !soundSilent && shortSample && !reviewPlayback && <button type="button" className="voice-text-action" disabled={locked} onClick={() => {
            setReviewPlayback(true); setConsent(false);
          }}>Can’t play the recording?</button>}
          {reviewing && !soundSilent && reviewPlayback && <p role="status">Make a playable preview, then listen and confirm before saving.</p>}
          {reviewing && !soundSilent && <>
            {!recordedSample && <label>Recording type<select value={sourceKind} onChange={e => { setSourceKind(e.target.value); setConsent(false); }} disabled={locked}>
              {shortVoiceSongs && <option value="short-voice">Short clip of my voice</option>}
              <option value="isolated-vocal">Vocal with no backing music</option>
              <option value="song">Song with backing music</option>
            </select></label>}
            {sourceKind === 'song' && <p>We’ll separate the voice from the excerpt so you can hear it on its own.</p>}
            {!shortSample && !recordedSample && <details className="voice-upload" open={sourceKind === 'song'}>
              <summary>Choose which part to use</summary>
              <div className="song-reference-excerpt"><label>Start (seconds)<input type="number" min="0" max="1200" value={start} onChange={e => setStart(e.target.value)} disabled={locked} /></label><label>Length (seconds)<input type="number" min="16" max="45" value={length} onChange={e => setLength(e.target.value)} disabled={locked} /></label></div>
            </details>}
            <label className="song-reference-confirm"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} disabled={locked} />{shortSample && !reviewPlayback ? 'I listened back. This is my voice, or the vocalist gave me explicit permission.' : 'This is my voice, or I have the vocalist’s explicit permission to use it.'}</label>
            <div className="voice-recorder-actions">
              <button type="button" className="voice-primary" onClick={prepare} disabled={locked || !consent}>
                {busy || (shortSample && !reviewPlayback ? 'Save and use sample' : 'Make playable preview')}
              </button>
              <button type="button" disabled={locked} onClick={cancelSample}>Cancel</button>
            </div>
          </>}
          {reviewing && soundSilent && <button type="button" className="voice-text-action" onClick={cancelSample}>Cancel</button>}
          {!file && showNewSample && !recording && <button type="button" className="voice-text-action" onClick={cancelSample}>Back to saved samples</button>}
          {reviewing && <>
            <details className="voice-upload"><summary>Sample details</summary><div className="voice-sample-fields">
              <label>Sample name<input value={sampleName} maxLength={120} onChange={e => setSampleName(e.target.value)} disabled={locked} /></label>
              <div className="voice-genre-field">
                <label htmlFor="voice-sample-genre">Genre</label>
                <select id="voice-sample-genre" value={genre} disabled={locked} onChange={e => setSampleGenre(e.target.value)}>
                  <option value="">Unsorted</option>
                  {genres.map(option => <option key={option}>{option}</option>)}
                </select>
              </div>
            </div><p>Your approved sample is sent to the vocal provider via Replicate when you create a take.</p></details>
          </>}
          {error && <p role="alert">{error}</p>}
        </section>}
        {prepared && <div className="song-reference-audition voice-capture"><h3 ref={reviewHeading} tabIndex={-1}>Listen and confirm</h3>
          <p>Play the preview. If the voice sounds clear, save it to select it for this song.</p>
          <ReferencePlayer key={prepared.id} reference={prepared} loadAudio={loadReferenceAudio} onPlay={audioPlayed} label="Listen to the prepared voice sample" />
          <label className="song-reference-confirm"><input type="checkbox" checked={listened} onChange={e => setListened(e.target.checked)} disabled={locked} />I listened. This clip contains only the authorized voice.</label>
          <div className="voice-recorder-actions">
            <button type="button" className="voice-primary" disabled={!listened || locked} onClick={approve}>{busy || 'Save and use sample'}</button>
            <button type="button" disabled={locked} onClick={cancelSample}>Back to saved samples</button>
          </div>
        </div>}

      </section>}
      {activeVoiceAction && voiceSource === 'studio' && <button type="button" className="voice-primary"
        disabled={locked || voiceAction.busy || voiceAction.unavailable} onClick={voiceAction.run}>{voiceAction.label}</button>}
      {generatedVocalSrc && <section className="song-reference-audition" aria-label="Generated vocal take">
        <strong>Generated vocal take</strong>
        <VocalTakePlayer key={generatedVocalSrc} src={generatedVocalSrc} label="Play generated vocal" onPlay={audioPlayed} />
      </section>}
      {alternateSong && (voiceSource === 'studio' || readyToCreate || alternateSong.unsavedTake) && <section className="song-reference-audition" aria-label="Alternate song vocals">
        <strong>Try a different vocal</strong>
        <p>Use the voice selected above with the same lyrics. The new take comes with matching accompaniment, and your current song stays active.</p>
        {alternateSong.unsavedTake ? <>
          <p>The alternate is ready to hear. Retry saving to add it to this project.</p>
          <audio controls src={alternateSong.unsavedTake.mixedAudioUrl} preload="metadata" onPlay={audioPlayed} aria-label="Preview unsaved alternate" />
          <button type="button" className="voice-primary" disabled={locked || alternateSong.busy} onClick={alternateSong.retrySave}>Retry saving alternate</button>
        </> : <>
          {!alternateSong.canGenerate && <p>Choose a studio performer or a saved short voice sample for a full alternate song.</p>}
          <button type="button" className="voice-primary" disabled={locked || alternateSong.busy || !alternateSong.canGenerate} onClick={alternateSong.create}>Generate alternate vocals</button>
        </>}
      </section>}
      <details>
        <summary>Optional style references ({references.length}/3)</summary>
        <p>These guide the arrangement. Your vocal identity is chosen above.</p>
        <ul>{references.map((item, i) => <li key={item.assetId || item.url}><span>{item.name || `Reference ${i + 1}`}</span><button type="button" disabled={locked} aria-label={`Remove ${item.name || `reference ${i + 1}`}`} onClick={() => onReferencesChange(references.filter((_, index) => index !== i))}>Remove</button></li>)}</ul>
        <label>Add style reference<input type="file" accept="audio/*" disabled={locked || !accountId || references.length >= 3} onChange={addReference} /></label>
      </details>
      {(busy || notice) && <p role="status">{busy || notice}</p>}
      {error && !(voiceSource === 'personal' && accountId && libraryStatus === 'loaded' && addingSample) && <p role="alert">{error}</p>}
    </div>
  </section>;
}
