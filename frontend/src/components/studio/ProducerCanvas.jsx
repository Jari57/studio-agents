import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ChevronDown, ChevronUp, Disc3, Download, FileText, Headphones,
  Loader2, Mic2, Music2, Pause, Play, Plus, Save, SlidersHorizontal, Sparkles,
  Trash2, Upload, Volume2, VolumeX, WandSparkles,
} from 'lucide-react';

import './ProducerCanvas.css';
import useBalancePreview from './useBalancePreview';
import ProducerControl from './ProducerControl';
import { producerRenderSignature, producerAudioLibrary, inferProducerRole, producerSessionIssues, producerSavedMixes, defaultProducerMix, isMasterAsset } from '../../utils/producerSession.mjs';
import { songAudioIssue } from '../../utils/deliveryReadiness.mjs';
import { useSongAudioMetadata } from '../../utils/useSongAudioMetadata';

const ROLE_META = {
  beat: { label: 'Beat', color: 'var(--studio-sage)', icon: Disc3 },
  instrument: { label: 'Instrument', color: 'var(--studio-sage)', icon: Music2 },
  vocal: { label: 'Lead vocal', color: 'var(--studio-accent)', icon: Mic2 },
  harmony: { label: 'Harmony', color: 'var(--studio-accent)', icon: Mic2 },
  adlib: { label: 'Ad-lib', color: 'var(--studio-warning)', icon: Mic2 },
  fx: { label: 'FX', color: 'var(--studio-blue)', icon: Sparkles },
};
const EMPTY_TRACKS = [];

const numberValue = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function ProducerTrack({ track, index, onChange, onRemove, disabled }) {
  const [expanded, setExpanded] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const confirmTimer = useRef(null);
  const meta = ROLE_META[track.role] || ROLE_META.instrument;
  const Icon = meta.icon;
  const patch = (changes) => onChange(track.id, changes);
  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);
  const handleRemoveClick = () => {
    if (confirmRemove) {
      window.clearTimeout(confirmTimer.current);
      onRemove(track.id);
      return;
    }
    setConfirmRemove(true);
    confirmTimer.current = window.setTimeout(() => setConfirmRemove(false), 2600);
  };

  return (
    <article className={`producer-track${track.muted ? ' is-muted' : ''}${track.solo ? ' is-solo' : ''}`} style={{ '--track-color': meta.color }}>
      <fieldset disabled={disabled} className="producer-track-fields">
      <div className="producer-track-main">
        <div className="producer-track-index">{String(index + 1).padStart(2, '0')}</div>
        <div className="producer-track-role"><Icon size={17} /></div>
        <div className="producer-track-copy">
          <strong>{track.name || meta.label}</strong>
          <span>{meta.label} · {track.source === 'upload' ? 'Uploaded' : 'Studio asset'}</span>
        </div>
        <div className="producer-level">
          <Volume2 size={15} />
          <input aria-label={`${track.name} volume`} type="range" min="0" max="1.5" step="0.01" value={track.volume ?? 0.8} onChange={(event) => patch({ volume: numberValue(event.target.value, 0.8) })} />
          <output>{Math.round((track.volume ?? 0.8) * 100)}%</output>
        </div>
        <button className={`producer-mini-button${track.solo ? ' active' : ''}`} onClick={() => patch({ solo: !track.solo })} aria-pressed={Boolean(track.solo)} aria-label={`Solo ${track.name}`} title="Solo this track">S</button>
        <button className={`producer-mini-button${track.muted ? ' danger' : ''}`} onClick={() => patch({ muted: !track.muted })} aria-pressed={Boolean(track.muted)} aria-label={`Mute ${track.name}`} title={track.muted ? 'Unmute track' : 'Mute track'}>
          {track.muted ? <VolumeX size={14} /> : 'M'}
        </button>
        <span className="producer-track-divider" aria-hidden="true" />
        <button className="producer-mini-button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded} aria-label={`More controls for ${track.name}`} title="More controls">
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        <button
          className={`producer-mini-button danger${confirmRemove ? ' confirm' : ''}`}
          onClick={handleRemoveClick}
          aria-label={confirmRemove ? `Confirm remove ${track.name} lane` : `Remove ${track.name} lane`}
          title={confirmRemove ? 'Click again to remove' : 'Remove lane'}
        >
          <Trash2 size={14} />
        </button>
      </div>

      {expanded && (
        <div className="producer-track-detail">
          <label>Role
            <select value={track.role} onChange={(event) => patch({ role: event.target.value })}>
              {Object.entries(ROLE_META).map(([value, option]) => <option key={value} value={value}>{option.label}</option>)}
            </select>
          </label>
          <ProducerControl label="Level" name={`${track.name} level`} value={Math.round((track.volume ?? 0.8) * 100)} min={0} max={150} step={1} unit="%" onChange={value => patch({ volume: value / 100 })} />
          <ProducerControl label="Pan" name={`${track.name} pan`} value={track.pan ?? 0} min={-1} max={1} step={0.05} unit="−1 left · 0 center · 1 right" onChange={value => patch({ pan: value })} />
          <ProducerControl label="Start delay" name={`${track.name} start delay`} value={track.offset ?? 0} min={0} max={120} step={0.1} unit="seconds" onChange={value => patch({ offset: value })} />
          <label>Trim in <span>{numberValue(track.trimStart).toFixed(2)}s</span>
            <input type="number" min="0" max="3600" step="0.1" value={track.trimStart ?? 0} onChange={(event) => patch({ trimStart: Math.min(3600, Math.max(0, numberValue(event.target.value))) })} />
          </label>
          <label>Trim out <span>optional</span>
            <input type="number" min="0" max="3600" step="0.1" value={track.trimEnd ?? ''} placeholder="Full track" onChange={(event) => patch({ trimEnd: event.target.value === '' ? null : Math.min(3600, Math.max(0, numberValue(event.target.value))) })} />
          </label>
          <ProducerControl label="Fade in" name={`${track.name} fade in`} value={track.fadeIn ?? 0} min={0} max={30} step={0.1} unit="seconds" onChange={value => patch({ fadeIn: value })} />
          <ProducerControl label="Fade out" name={`${track.name} fade out`} value={track.fadeOut ?? 0} min={0} max={30} step={0.1} unit="seconds" onChange={value => patch({ fadeOut: value })} />
        </div>
      )}
      </fieldset>
    </article>
  );
}

export default function ProducerCanvas({
  project,
  projects = [],
  session,
  playing,
  rendering,
  uploading,
  onSessionChange,
  onPlayingChange,
  onAddAsset,
  onUploadAudio,
  onUploadLyrics,
  onSave,
  onRender,
  onClose,
}) {
  const reviewAudio = useRef(null);
  const [assetRole, setAssetRole] = useState('beat');
  const [showLibrary, setShowLibrary] = useState(false);
  const [savedSession, setSavedSession] = useState(() => JSON.stringify(session));
  const [saveStatus, setSaveStatus] = useState('');
  const [confirmExit, setConfirmExit] = useState(false);
  const dirty = savedSession !== JSON.stringify(session);
  const saving = saveStatus === 'Saving...';
  useEffect(() => {
    if (!dirty) return;
    const confirmNavigation = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', confirmNavigation);
    return () => window.removeEventListener('beforeunload', confirmNavigation);
  }, [dirty]);

  async function saveChanges(closeAfterSave = false) {
    setSaveStatus('Saving...');
    try {
      if (await onSave() !== true) throw new Error('Save failed. Try again.');
      setSavedSession(JSON.stringify(session));
      setSaveStatus('Saved');
      if (closeAfterSave) onClose();
    } catch (error) { setSaveStatus(error.message || 'Save failed. Try again.'); }
  }
  const [librarySearch, setLibrarySearch] = useState('');
  const [libraryScope, setLibraryScope] = useState('project');
  const [selectedMixId, setSelectedMixId] = useState(null);
  const [rejectedMixUrls, setRejectedMixUrls] = useState([]);
  const [playbackError, setPlaybackError] = useState('');

  const tracks = Array.isArray(session?.tracks) ? session.tracks : EMPTY_TRACKS;
  const balance = useBalancePreview(tracks);
  const audibleTracks = useMemo(() => {
    const solos = tracks.filter((track) => track.solo && !track.muted);
    return solos.length ? solos : tracks.filter((track) => !track.muted);
  }, [tracks]);
  const audioAssets = useMemo(
    () => producerAudioLibrary(project, libraryScope === 'all' ? projects : [], librarySearch),
    [project, projects, librarySearch, libraryScope]
  );
  const unusedAssets = useMemo(() => {
    const urls = new Set(tracks.map((track) => track.url));
    return audioAssets.filter((asset) => !urls.has(asset.audioUrl));
  }, [audioAssets, tracks]);
  const savedMixes = useMemo(() => producerSavedMixes(project), [project]);
  const signature = producerRenderSignature(session);
  const chosenMix = savedMixes.find(asset => asset.id === selectedMixId);
  const selectedMix = chosenMix || defaultProducerMix(savedMixes, project, signature, rejectedMixUrls);
  function rejectInvalidDefault(metadata) {
    if (chosenMix || !metadata || !songAudioIssue(metadata)) return;
    const { url } = metadata;
    setRejectedMixUrls(previous => previous.includes(url) ? previous : [...previous, url]);
  }
  const mixMetadata = useSongAudioMetadata(selectedMix?.audioUrl, metadata => {
    if (!playing) rejectInvalidDefault(metadata);
  });
  const mixIssue = selectedMix ? songAudioIssue(mixMetadata) : '';
  const matchesCurrent = selectedMix?.metadata?.renderSignature === signature;
  const sessionIssues = producerSessionIssues(session);

  const finishPlayback = () => {
    onPlayingChange(false);
    rejectInvalidDefault(mixMetadata);
  };

  useEffect(() => {
    const audio = reviewAudio.current;
    audio?.pause();
    onPlayingChange(false);
    return () => audio?.pause();
  }, [signature, selectedMix?.audioUrl, onPlayingChange]);

  useEffect(() => {
    const audio = reviewAudio.current;
    if (!playing) { audio?.pause(); return; }
    let active = true;
    audio?.play().catch(() => {
      if (!active) return;
      onPlayingChange(false);
      setPlaybackError('Playback could not start. Try the audio play control or download this saved mix.');
    });
    return () => { active = false; };
  }, [playing, selectedMix?.audioUrl, onPlayingChange]);

  const setTracks = (nextTracks) => onSessionChange({ ...session, tracks: nextTracks });
  const updateTrack = (id, changes) => setTracks(tracks.map((track) => track.id === id ? { ...track, ...changes } : track));
  const removeTrack = (id) => setTracks(tracks.filter((track) => track.id !== id));
  const patchSession = (changes) => onSessionChange({ ...session, ...changes });

  return (
    <div className="producer-canvas" role="dialog" aria-modal="true" aria-label="Producer canvas">
      <header className="producer-topbar">
        <div className="producer-brand">
          <button className="producer-icon-button" onClick={() => dirty ? setConfirmExit(true) : onClose()} disabled={rendering || uploading || saving} aria-label="Back to project" title="Back to project"><ArrowLeft size={19} /></button>
          <div className="producer-brand-mark"><SlidersHorizontal size={19} /></div>
          <div><span>Producer Canvas</span><strong>{project?.name || project?.title || 'Untitled session'}</strong></div>
        </div>

        <div className="producer-transport">
          <button className="producer-play" onClick={() => { balance.stop(); onPlayingChange(!playing); }} disabled={!selectedMix || rendering} aria-label={playing ? 'Pause saved mix' : 'Play saved mix'}>
            {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </button>
          <div><strong>{session?.bpm || 120}</strong><span>BPM</span></div>
          <div><strong>{session?.key || 'C Major'}</strong><span>KEY</span></div>
          <div><strong>{session?.timeSignature || '4/4'}</strong><span>METER</span></div>
        </div>

        <div className="producer-actions">
          <button onClick={() => saveChanges()} disabled={uploading || rendering || saving}><Save size={16} /> Save changes</button>
          <button className="producer-render" onClick={async () => {
            setSelectedMixId(null); onPlayingChange(false);
            const committed = await onRender();
            if (committed) { setSavedSession(JSON.stringify(committed)); setSaveStatus('Saved'); }
          }} disabled={rendering || uploading || saving || !audibleTracks.length || sessionIssues.length > 0}>
            {rendering ? <Loader2 size={16} className="spin" /> : <WandSparkles size={16} />}
            {rendering ? 'Rendering…' : 'Render mix · 10 credits'}
          </button>
        </div>
      </header>

      {(saveStatus || dirty) && <div className="producer-save-notice" role="status">{saveStatus === 'Saved' && dirty ? 'Unsaved mix changes' : saveStatus || 'Unsaved mix changes'}</div>}
      {confirmExit && <div className="producer-save-notice" role="group" aria-label="Unsaved mix changes">
        <p>You have unsaved mix changes.</p>
        <button type="button" autoFocus onClick={() => saveChanges(true)} disabled={saving}>Save and close</button>
        <button type="button" onClick={() => setConfirmExit(false)} disabled={saving}>Keep editing</button>
        <button type="button" onClick={() => onClose({ discard: true })} disabled={saving}>Close without saving</button>
      </div>}
      <main className="producer-body">
        <section className="producer-arrangement">
          <div className="producer-section-heading">
            <div><span>ARRANGEMENT</span><h2>Build the record, lane by lane</h2></div>
            <fieldset disabled={rendering || uploading} className="producer-format-controls">
              <label>BPM<input type="number" min="40" max="240" value={session?.bpm || 120} onChange={(event) => patchSession({ bpm: Math.max(40, Math.min(240, numberValue(event.target.value, 120))) })} /></label>
              <label>Key<input value={session?.key || 'C Major'} onChange={(event) => patchSession({ key: event.target.value.slice(0, 32) })} /></label>
              <label className="producer-toggle"><input type="checkbox" checked={session?.autoDuck !== false} onChange={(event) => patchSession({ autoDuck: event.target.checked })} /><span /> Vocal pocket</label>
            </fieldset>
          </div>

          <section className="producer-review" aria-label="Mix review">
            <div className="producer-review-heading"><strong>Listen to your saved mix</strong><span role="status">{mixIssue || (matchesCurrent ? 'Current settings rendered' : selectedMix ? 'Mix changes pending. Render to hear them.' : 'Render your first mix to listen')}</span></div>
            <p>Playback and download use the same rendered file, including pan, fades, vocal ducking and master processing. Render again after changing controls. BPM and key are session notes, not automatic time-stretch or pitch correction.</p>
            <p>New renders use 10 Studio credits; administrator exemptions apply. Replaying or downloading an existing mix uses no generation credits.</p>
            {selectedMix && <>
              <label>Compare saved mixes<select aria-label="Compare saved mixes" value={selectedMix.id} onChange={event => { onPlayingChange(false); setSelectedMixId(event.target.value); }}>
                {savedMixes.map(mix => <option key={mix.id} value={mix.id}>{mix.title}{rejectedMixUrls.includes(mix.audioUrl) ? ' · short or unavailable' : ''}</option>)}
              </select></label>
              <audio key={selectedMix.audioUrl} ref={reviewAudio} src={selectedMix.audioUrl} preload="metadata" controls aria-label="Rendered mix playback"
                onLoadedData={() => setPlaybackError('')}
                onPlay={() => { balance.stop(); onPlayingChange(true); }} onPause={finishPlayback} onEnded={finishPlayback}
                onError={() => { onPlayingChange(false); setPlaybackError('This saved mix could not load. Your source tracks are unchanged; retry or render another version.'); }} />
              <a href={selectedMix.audioUrl} target="_blank" rel="noreferrer"><Download size={14} /> Download this mix</a>
            </>}
            {playbackError && <p role="alert">{playbackError}</p>}
          </section>

          {balance.available && <section className="producer-review" aria-label="Live balance preview">
            <div className="producer-review-heading"><strong>Preview vocal and beat balance</strong>
              <button type="button" className="btn-pill glass" disabled={rendering || uploading} onClick={() => {
                if (balance.state !== 'idle') balance.stop();
                else { onPlayingChange(false); void balance.play(); }
              }}>{balance.state === 'loading' ? 'Cancel preview' : balance.state === 'playing' ? 'Stop preview' : 'Play 15-second preview'}</button>
            </div>
            <p>Volume, mute, and solo apply as you listen. Render a mix for the full session and its export.</p>
            {balance.error && <p role="alert">{balance.error}</p>}
          </section>}
          <div className="producer-track-stack">
            {sessionIssues.length > 0 && <div className="producer-session-errors" role="alert"><strong>Adjust your trim points before rendering</strong>{sessionIssues.map((issue, index) => <p key={index}>{issue}</p>)}</div>}
            {tracks.length ? tracks.map((track, index) => (
              <ProducerTrack key={track.id} track={track} index={index} onChange={updateTrack} onRemove={removeTrack} disabled={rendering || uploading || saving} />
            )) : (
              <div className="producer-empty">
                <Headphones size={34} />
                <h3>Your session is ready for its first layer</h3>
                <p>Add a generated Studio asset or upload your own beat, vocal, stem, or sound.</p>
              </div>
            )}
          </div>

          <div className="producer-dropbar">
            <label className="producer-upload-button">
              {uploading ? <Loader2 size={17} className="spin" /> : <Upload size={17} />}
              {uploading ? 'Uploading…' : 'Upload audio or stems'}
              <input type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg" multiple disabled={uploading || rendering} onChange={async (event) => {
                const files = Array.from(event.target.files || []);
                event.target.value = '';
                for (const file of files) await onUploadAudio(file, assetRole);
              }} />
            </label>
            <select value={assetRole} onChange={(event) => setAssetRole(event.target.value)} aria-label="Role for uploaded tracks">
              {Object.entries(ROLE_META).map(([value, option]) => <option key={value} value={value}>Add as {option.label}</option>)}
            </select>
            <span>WAV, MP3, M4A, AAC, FLAC or OGG · up to 100MB each</span>
          </div>
        </section>

        <aside className="producer-sidebar">
          <section className="producer-panel">
            <button className="producer-panel-title" onClick={() => setShowLibrary((value) => !value)} aria-expanded={showLibrary}>
              <span><Music2 size={16} /> Studio asset library</span>{showLibrary ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
            {showLibrary && <div className="producer-asset-list">
              <div className="producer-scope-toggle" role="group" aria-label="Asset library scope">
                <button type="button" className={libraryScope === 'project' ? 'active' : ''} onClick={() => setLibraryScope('project')}>This project</button>
                <button type="button" className={libraryScope === 'all' ? 'active' : ''} onClick={() => setLibraryScope('all')}>All projects</button>
              </div>
              <input type="search" aria-label="Search your audio library" placeholder={libraryScope === 'all' ? 'Find audio across your projects…' : 'Find audio in this project…'} value={librarySearch} onChange={event => setLibrarySearch(event.target.value)} />
              {unusedAssets.length ? unusedAssets.map((asset) => (
                <button disabled={rendering || uploading || tracks.length >= 12} key={asset.audioUrl} aria-label={`Add ${asset.title || asset.agent || 'audio asset'} as a track`} onClick={() => onAddAsset(asset, inferProducerRole(asset))}>
                  <span><Music2 size={13} /></span>
                  <div><strong>{asset.title || asset.agent || 'Audio asset'}</strong><small>{isMasterAsset(asset) ? 'Master mix · may already include vocals' : ROLE_META[inferProducerRole(asset)].label} · {asset.projectName}</small></div>
                  <Plus size={15} />
                </button>
              )) : <p className="producer-panel-empty">{libraryScope === 'all' ? 'No matching unused audio. Search another project or upload a stem.' : 'No unused audio in this project yet. Switch to "All projects" or upload a stem.'}</p>}
              <p className="producer-panel-empty">Up to 12 lanes. Adding audio keeps the original project and asset intact.</p>
            </div>}
          </section>

          <section className="producer-panel producer-lyrics-panel">
            <div className="producer-panel-title static"><span><FileText size={16} /> Lyrics & arrangement notes</span></div>
            <textarea aria-label="Lyrics and arrangement notes" disabled={rendering || uploading} value={session?.lyricsDraft ?? session?.lyrics ?? ''} onChange={(event) => patchSession({ lyricsDraft: event.target.value })} placeholder={'[Intro]\n\n[Verse 1]\nWrite or paste lyrics here…'} />
            <label className="producer-lyrics-upload"><Upload size={14} /> Import TXT, MD or LRC
              <input type="file" disabled={rendering || uploading} accept=".txt,.md,.lrc,text/plain" onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onUploadLyrics(file);
                event.target.value = '';
              }} />
            </label>
          </section>

          <section className="producer-panel producer-master-panel">
            <div className="producer-panel-title static"><span><SlidersHorizontal size={16} /> Master bus</span></div>
            <ProducerControl label="Target loudness" value={session?.lufsTarget ?? -14} min={-24} max={-10} step={1} unit="LUFS" disabled={rendering || uploading} onChange={value => patchSession({ lufsTarget: value })} />
            <div className="producer-master-summary"><span>{audibleTracks.length} audible lanes</span><span>{tracks.filter((track) => ['vocal', 'harmony', 'adlib'].includes(track.role)).length} vocal layers</span></div>
            <p>This render is a polished preview master. Final release decisions still belong to the artist and mix engineer.</p>
          </section>
        </aside>
      </main>
    </div>
  );
}
