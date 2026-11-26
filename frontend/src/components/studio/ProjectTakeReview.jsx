import React, { useState } from 'react';
import { songAudioIssue } from '../../utils/deliveryReadiness.mjs';
import { useSongAudioMetadata } from '../../utils/useSongAudioMetadata';

const audioLabels = { master: 'Master', vocal: 'Vocal', accompaniment: 'Accompaniment' };

export default function ProjectTakeReview({ takes, onMix }) {
  const [takeId, setTakeId] = useState('');
  const [track, setTrack] = useState('master');
  const take = takes.find(item => item.id === takeId) || takes[0];
  const sources = Object.keys(audioLabels).filter(key => take?.[key]);
  const selected = sources.includes(track) ? track : sources[0];
  const source = take?.[selected];
  const metadata = useSongAudioMetadata(source);
  if (!source) return null;
  const issue = songAudioIssue(metadata);
  return (
    <section className="project-take-review" aria-labelledby="project-take-heading" style={{ padding: '16px', borderBottom: '1px solid var(--studio-border)' }}>
      <h2 id="project-take-heading" tabIndex={-1} style={{ fontSize: '1.05rem', margin: '0 0 12px' }}>Listen to your takes</h2>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'end' }}>
        <label style={{ minWidth: 0 }}>Take<br />
          <select aria-label="Take" value={take.id} onChange={event => { setTakeId(event.target.value); setTrack('master'); }} style={{ maxWidth: '100%', minHeight: 44 }}>
            {takes.map((item, index) => <option key={item.id} value={item.id}>{item.id === 'current' ? item.label : `Earlier take ${index + (takes[0]?.id === 'current' ? 0 : 1)}`}</option>)}
          </select>
        </label>
        <label>Track<br />
          <select aria-label="Track" value={selected} onChange={event => setTrack(event.target.value)} style={{ minHeight: 44 }}>
            {sources.map(key => <option key={key} value={key}>{audioLabels[key]}</option>)}
          </select>
        </label>
        <button type="button" className="btn-pill glass" onClick={onMix}>Open mixer</button>
      </div>
      <audio key={source} controls preload="metadata" src={source} aria-label={`Play ${audioLabels[selected].toLowerCase()}`} style={{ width: '100%', marginTop: '12px' }} />
      {issue && <p role="status" style={{ color: 'var(--studio-muted)', margin: '6px 0 0' }}>{issue}</p>}
    </section>
  );
}
