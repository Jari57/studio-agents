import React, { useState } from 'react';
import { songAudioIssue } from '../../utils/deliveryReadiness.mjs';
import { useSongAudioMetadata } from '../../utils/useSongAudioMetadata';

const audioLabels = { master: 'Master', vocal: 'Vocal', accompaniment: 'Accompaniment' };

export default function ProjectTakeReview({ takes, onMix, onRemoveTake, onUseTake }) {
  const [takeId, setTakeId] = useState('');
  const [track, setTrack] = useState('master');
  const [removalId, setRemovalId] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [removalError, setRemovalError] = useState('');
  const [switching, setSwitching] = useState(false);
  const [removalNotice, setRemovalNotice] = useState('');
  const take = takes.find(item => item.id === takeId) || takes[0];
  const sources = Object.keys(audioLabels).filter(key => take?.[key]);
  const selected = sources.includes(track) ? track : sources[0];
  const source = take?.[selected];
  const metadata = useSongAudioMetadata(source);
  if (!source) return null;
  const issue = songAudioIssue(metadata);
  const confirmRemoval = removalId === take.id;
  async function removeTake() {
    setRemoving(true);
    setRemovalError('');
    try {
      await onRemoveTake(take.id);
      setTakeId('');
      setTrack('master');
      setRemovalId(null);
      setRemovalNotice('Take removed from the project.');
    } catch (error) {
      setRemovalError(error.message);
    } finally {
      setRemoving(false);
    }
  }
  return (
    <section className="project-take-review" aria-labelledby="project-take-heading" style={{ padding: '16px', borderBottom: '1px solid var(--studio-border)' }}>
      <h2 id="project-take-heading" tabIndex={-1} style={{ fontSize: '1.05rem', margin: '0 0 12px' }}>Listen to your takes</h2>
      <audio key={source} controls preload="metadata" src={source} aria-label={`Play ${audioLabels[selected].toLowerCase()}`} style={{ width: '100%' }} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'end' }}>
        <label style={{ minWidth: 0 }}>Take<br />
          <select aria-label="Take" value={take.id} disabled={removing || switching} onChange={event => {
            setTakeId(event.target.value); setTrack('master'); setRemovalId(null); setRemovalError(''); setRemovalNotice('');
          }} style={{ maxWidth: '100%', minHeight: 44 }}>
            {takes.map((item, index) => <option key={item.id} value={item.id}>
              {item.id === 'current' ? item.label : `${item.label === 'Alternate vocal take' ? item.label : 'Earlier take'} ${index + (takes[0]?.id === 'current' ? 0 : 1)}`}
            </option>)}
          </select>
        </label>
        <label>Track<br />
          <select aria-label="Track" value={selected} onChange={event => setTrack(event.target.value)} style={{ minHeight: 44 }}>
            {sources.map(key => <option key={key} value={key}>{audioLabels[key]}</option>)}
          </select>
        </label>
        {onMix && <button type="button" className="btn-pill glass" onClick={onMix}>{take.id === 'current' ? 'Open mixer' : 'Open current mix'}</button>}
        {onUseTake && take.id !== 'current' && <button type="button" className="btn-pill glass" disabled={switching || removing}
          onClick={async () => {
            setSwitching(true);
            try {
              if (await onUseTake(take.id)) {
                setTakeId(''); setTrack('master'); setRemovalId(null);
                setRemovalNotice('This take is now the current song.');
              }
            } finally { setSwitching(false); }
          }}>{switching ? 'Saving take...' : 'Use this take'}</button>}
        {onRemoveTake && take.id !== 'current' && !confirmRemoval && <button disabled={switching} type="button" className="btn-pill glass"
          onClick={() => setRemovalId(take.id)}>Remove take</button>}
      </div>
      {confirmRemoval && take.id !== 'current' && <div>
        <p>Remove this earlier vocal, its accompaniment, and its master from this project?</p>
        <button type="button" className="btn-pill glass" disabled={removing} onClick={removeTake}>{removing ? 'Removing…' : 'Confirm removal'}</button>
        <button type="button" className="btn-pill glass" disabled={removing} onClick={() => { setRemovalId(null); setRemovalError(''); }}>Cancel</button>
      </div>}
      {removalError && <p role="alert">{removalError}</p>}
      {removalNotice && <p role="status">{removalNotice}</p>}
      {issue && <p role="status" style={{ color: 'var(--studio-muted)', margin: '6px 0 0' }}>{issue}</p>}
    </section>
  );
}
