import React, { useCallback, useEffect, useRef, useState } from 'react';
import VoiceSampleRecorder from './VoiceSampleRecorder';

const performerStyles = [
  ['singer', 'Original melodic singer'], ['rapper', 'Deep, commanding rapper'],
  ['rapper-melodic', 'Smooth melodic R&B / rap singer'], ['rapper-young', 'Young trap performer'],
  ['rapper-female', 'Powerful, bold rapper'], ['singer-female', 'Warm, soulful R&B singer'],
  ['singer-female-pop', 'Bright, clear pop singer'],
];

function referenceLabel(item, index) {
  const date = item.createdAt ? new Date(item.createdAt) : null;
  const duration = item.quality?.duration ?? item.excerpt?.duration;
  const details = [date && !Number.isNaN(date.getTime()) && date.toLocaleDateString(),
    Number.isFinite(duration) && `${Math.round(duration)} sec`].filter(Boolean);
  return `${item.name || 'Singing reference'} · ${[...details, `#${index + 1}`].join(' · ')}`;
}

export default function SongReferencesPanel({ backendUrl, getHeaders, currentUid, accountId, references, onReferencesChange, initiallyOpen = false,
  voiceSource, onVoiceSourceChange, voiceStyle, onVoiceStyleChange, personalReferenceId, onPersonalReferenceChange, onLibraryChange, lyricsExcerpt, onLyricsExcerptChange }) {
  const [library, setLibrary] = useState([]);
  const [shortVoiceSongs, setShortVoiceSongs] = useState(false);
  const [file, setFile] = useState(null);
  const [panelOpen, setPanelOpen] = useState(initiallyOpen);
  const [sourceKind, setSourceKind] = useState('isolated-vocal');
  const [sampleUrl, setSampleUrl] = useState('');
  const [recording, setRecording] = useState(false);
  const [showNewSample, setShowNewSample] = useState(false);
  const [start, setStart] = useState(0);
  const [length, setLength] = useState(30);
  const [consent, setConsent] = useState(false);
  const [prepared, setPrepared] = useState(null);
  const [listened, setListened] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const uploadedSample = useRef(null);
  const samplePreview = useRef('');
  const lifecycle = useRef(0);
  const callbackRef = useRef(onLibraryChange);
  callbackRef.current = onLibraryChange;
  const authRef = useRef({ getHeaders, currentUid });
  authRef.current = { getHeaders, currentUid };

  const request = useCallback(async (path, body, owner = accountId) => {
    if (!owner || authRef.current.currentUid() !== owner) throw new Error('Sign in to manage your private references.');
    const headers = await authRef.current.getHeaders();
    if (!headers.Authorization || authRef.current.currentUid() !== owner) throw new Error('Your account changed. Open the reference library again.');
    const response = await fetch(`${backendUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(300000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The reference could not be saved. Retry.');
    if (authRef.current.currentUid() !== owner) throw new Error('Your account changed; the previous account’s result was not opened.');
    return result;
  }, [accountId, backendUrl]);

  useEffect(() => {
    const generations = lifecycle;
    const generation = ++generations.current;
    setLibrary([]); setPrepared(null); setFile(null); setConsent(false); setListened(false); setError(''); setBusy('');
    setShowNewSample(false); setRecording(false); setSampleUrl(''); setShortVoiceSongs(false);
    uploadedSample.current = null;
    callbackRef.current({ references: [], ownerUid: accountId, status: accountId ? 'checking' : 'idle' });
    if (accountId) request('/api/v2/singing-references').then(result => {
      if (lifecycle.current !== generation) return;
      const items = Array.isArray(result.references) ? result.references : [];
      setShortVoiceSongs(result.shortVoiceSongs === true);
      setLibrary(items); callbackRef.current({ references: items, ownerUid: accountId, status: 'loaded', shortVoiceSongs: result.shortVoiceSongs === true });
    }).catch(e => {
      if (lifecycle.current !== generation) return;
      setError(e.message); callbackRef.current({ references: [], ownerUid: accountId, status: 'error' });
    });
    return () => {
      generations.current++;
      if (samplePreview.current) URL.revokeObjectURL(samplePreview.current);
      samplePreview.current = '';
    };
  }, [accountId, request]); // Authentication changes invalidate every pending result.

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
    if (!audioFile || audioFile.size > 15 * 1024 * 1024 || !/\.(mp3|wav|m4a|ogg|webm|flac)$/i.test(audioFile.name)) throw new Error('Choose an audio file no larger than 15MB.');
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('The file could not be read')); reader.readAsDataURL(audioFile);
    });
    const result = await request('/api/upload-asset', { data, fileName: audioFile.name, mimeType: audioFile.type || 'audio/mpeg', assetType: 'audio' });
    if (!result.url || !result.assetId) throw new Error('The server did not confirm a stored audio asset. Retry upload.');
    return { assetId: result.assetId, url: result.url, name: audioFile.name };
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
  function prepare() {
    work(shortSample ? 'Saving your voice…' : 'Preparing your vocal audition…', async isCurrent => {
      if (!consent) throw new Error('Confirm ownership or the singer’s explicit permission first.');
      if (!file) throw new Error('Choose a singing recording.');
      if (!shortSample && (!Number.isFinite(Number(start)) || Number(start) < 0 || Number(length) < 16 || Number(length) > 45)) throw new Error('Choose a valid start and a 16–45 second excerpt.');
      let asset = uploadedSample.current?.file === file ? uploadedSample.current.asset : null;
      if (!asset) {
        asset = await upload(file);
        if (!isCurrent()) return;
        uploadedSample.current = { file, asset };
      }
      const result = await request('/api/v2/singing-references/prepare', {
        assetId: asset.assetId, sourceKind, consentConfirmed: true, name: file.name,
        ...(shortSample ? { listenedAndApproved: true } : { startSeconds: Number(start), durationSeconds: Number(length) }),
      });
      if (isCurrent()) {
        const items = [result.reference, ...library.filter(item => item.id !== result.reference.id)];
        setLibrary(items);
        if (shortSample) {
          callbackRef.current({ references: items, ownerUid: accountId, status: 'loaded', shortVoiceSongs });
          onPersonalReferenceChange(result.reference);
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
    });
  }

  function selectSample(audioFile) {
    if (samplePreview.current) URL.revokeObjectURL(samplePreview.current);
    samplePreview.current = URL.createObjectURL(audioFile);
    setFile(audioFile); setSampleUrl(samplePreview.current); setError(''); setConsent(false);
    setPrepared(null); setListened(false);
    setStart(0); setLength(30);
    setSourceKind(shortVoiceSongs ? 'short-voice' : 'isolated-vocal');
    uploadedSample.current = null;
  }

  const pendingReviews = library.filter(item => item.status === 'needs-listening-review');
  const readyReferences = library.filter(item => item.status === 'ready');
  const selectedReference = readyReferences.find(item => item.id === personalReferenceId);
  const addingSample = showNewSample || (!prepared && !readyReferences.length && !pendingReviews.length);
  const locked = Boolean(busy || recording);
  return <details id="song-voice-settings" className="song-references-panel" open={panelOpen} onToggle={event => {
    if (event.target !== event.currentTarget) return;
    setPanelOpen(event.currentTarget.open);
    if (!event.currentTarget.open) setRecording(false);
  }}>
    <summary>Song voice &amp; references <span>{voiceSource === 'personal' ? selectedReference ? 'My voice sample ready' : 'Add my voice' : 'Studio performer'}</span></summary>
    <div className="song-references-content">
      <label>Vocal identity<select value={voiceSource} disabled={locked} onChange={e => onVoiceSourceChange(e.target.value)}>
        <option value="studio">Studio performer</option><option value="personal">My voice</option>
      </select></label>
      {voiceSource === 'studio' && <label>Performer style<select value={performerStyles.some(([key]) => key === voiceStyle) ? voiceStyle : 'singer'} disabled={!!busy} onChange={event => onVoiceStyleChange(event.target.value)}>
        {performerStyles.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>}
      {voiceSource === 'personal' && <section aria-label="Personal singing reference">
        <p>{shortVoiceSongs ? 'Record a short clip of your speaking voice, then describe the song you want to hear in your voice.' : 'Use one recording for short sung or rapped takes, up to about a minute. Sing or rap a verse for a stronger musical reference.'}</p>
        {!accountId && <p>Sign in to record, upload, or reuse a voice sample.</p>}
        {readyReferences.length > 0 && <label>Approved singing reference<select value={personalReferenceId || ''} disabled={locked} onChange={e => onPersonalReferenceChange(readyReferences.find(item => item.id === e.target.value) || null)}>
          <option value="">Choose a saved sample</option>{readyReferences.map((item, index) => <option key={item.id} value={item.id}>{referenceLabel(item, index)}</option>)}
        </select></label>}
        {accountId && !addingSample && !prepared && <button type="button" disabled={locked} onClick={() => setShowNewSample(true)}>Add a new sample</button>}
        {accountId && addingSample && <div className="song-reference-audition">
          <strong>Record or upload a voice sample</strong>
          <p>{shortVoiceSongs ? 'Speak naturally in a quiet room for 8–12 seconds.' : 'Use 16–30 seconds of one clear voice in a quiet room. Recording stays on this device until you prepare it.'}</p>
          {shortVoiceSongs && !file && <p>Try reading this aloud. “I took the long way home today. The streets were quiet, the windows were open, and I could hear music coming from down the block.”</p>}
          {panelOpen && <VoiceSampleRecorder key={accountId} disabled={!!busy} onFile={selectSample} onError={setError} onActiveChange={setRecording}
            minSeconds={shortVoiceSongs ? 7 : undefined} maxSeconds={shortVoiceSongs ? 12 : undefined} />}
          <label>Upload a recording<input type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm,.flac" disabled={locked} onChange={e => {
            const audio = e.target.files?.[0];
            e.target.value = '';
            if (audio) selectSample(audio);
          }} /></label>
          {file && <>
            <audio controls src={sampleUrl || undefined} preload="metadata" aria-label="Listen to your recording" />
            <details><summary>Recording options</summary>
              <label>Recording contains<select value={sourceKind} onChange={e => { setSourceKind(e.target.value); setConsent(false); }} disabled={locked}>{shortVoiceSongs && <option value="short-voice">Short voice sample</option>}<option value="isolated-vocal">Singing or rapping for a short take</option><option value="song">One vocalist with instruments</option></select></label>
              {!shortSample && <div className="song-reference-excerpt"><label>Start (seconds)<input type="number" min="0" max="1200" value={start} onChange={e => setStart(e.target.value)} disabled={locked} /></label><label>Length (seconds)<input type="number" min="16" max="45" value={length} onChange={e => setLength(e.target.value)} disabled={locked} /></label></div>}
            </details>
            <label className="song-reference-confirm"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} disabled={locked} />{shortSample ? 'I listened to the clip. It contains my voice or a vocalist who gave explicit permission.' : 'This is my voice, or I have the vocalist’s explicit permission to use it.'}</label>
            <p>{shortSample ? 'We use the first 12 seconds. When you create a song, your sample is sent to the singing voice model via Replicate.' : `${sourceKind === 'song' ? 'Replicate isolates the vocal during preparation. ' : ''}When you generate a take, your approved sample is sent to MiniMax via Replicate.`}</p>
            <button type="button" onClick={prepare} disabled={locked || !consent}>{shortSample ? 'Use this voice' : 'Prepare sample'}</button>
          </>}
        </div>}
        {pendingReviews.length > 0 && !prepared && <label>Resume listening review<select value="" disabled={locked} onChange={event => {
          setShowNewSample(false);
          setPrepared(pendingReviews.find(item => item.id === event.target.value) || null);
          setListened(false);
        }}>
          <option value="">Choose a prepared audition</option>
          {pendingReviews.map((item, index) => <option key={item.id} value={item.id}>{referenceLabel(item, index)}</option>)}
        </select></label>}
        {prepared && <div className="song-reference-audition"><strong>Listen back</strong><audio controls src={prepared.url} preload="metadata" aria-label="Listen to the prepared voice sample" />
          <label className="song-reference-confirm"><input type="checkbox" checked={listened} onChange={e => setListened(e.target.checked)} disabled={locked} />I listened. This clip contains only the authorized voice.</label>
          <button type="button" disabled={!listened || locked} onClick={approve}>Save and use sample</button>
          <button type="button" disabled={locked} onClick={() => { setPrepared(null); setListened(false); setShowNewSample(true); }}>Choose another recording</button>
        </div>}
        {selectedReference?.sourceKind === 'short-voice' && <p>{shortVoiceSongs ? 'Your voice is selected for the lead. Add your song idea to get started.' : 'Your voice is saved. Song generation from this sample is temporarily unavailable.'}</p>}
        {selectedReference && selectedReference.sourceKind !== 'short-voice' && <><label>Lyrics for this take<textarea value={lyricsExcerpt} onChange={e => onLyricsExcerptChange(e.target.value)} rows={4} aria-describedby="personal-lyrics-capacity" /></label>
        <p id="personal-lyrics-capacity">{lyricsExcerpt.length}/400 characters. Pick a verse or hook for this take.</p></>}
      </section>}
      <details>
        <summary>Optional style references ({references.length}/3)</summary>
        <p>These guide the arrangement. Your vocal identity is chosen above.</p>
        <ul>{references.map((item, i) => <li key={item.assetId || item.url}><span>{item.name || `Reference ${i + 1}`}</span><button type="button" disabled={locked} aria-label={`Remove ${item.name || `reference ${i + 1}`}`} onClick={() => onReferencesChange(references.filter((_, index) => index !== i))}>Remove</button></li>)}</ul>
        <label>Add style reference<input type="file" accept="audio/*" disabled={locked || !accountId || references.length >= 3} onChange={addReference} /></label>
      </details>
      {busy && <p role="status">{busy} Keep this panel open; the original is safe.</p>}{error && <p role="alert">{error}</p>}
    </div>
  </details>;
}
