import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import SongReferencesPanel from '../../src/components/SongReferencesPanel.jsx';
import ProjectTakeReview from '../../src/components/studio/ProjectTakeReview.jsx';

function WorkflowFixture() {
  const [reference, setReference] = useState(null);
  const [voice, setVoice] = useState('studio');
  const [style, setStyle] = useState('singer');
  const [takes, setTakes] = useState([
    { id: 'current', label: 'Current matched take', master: '/fixture/current.wav' },
    { id: 'earlier', master: '/fixture/earlier.wav', vocal: '/fixture/vocal.wav', accompaniment: '/fixture/beat.wav' },
  ]);
  return React.createElement(React.Fragment, null,
    React.createElement(SongReferencesPanel, {
      backendUrl: window.studioFixtureBackend, getHeaders: async () => ({ Authorization: 'Bearer fixture', 'Content-Type': 'application/json' }),
      currentUid: () => 'fixture', accountId: 'fixture', references: [], onReferencesChange() {},
      voiceSource: voice, onVoiceSourceChange: setVoice, voiceStyle: style, onVoiceStyleChange: setStyle,
      personalReferenceId: reference?.id, onPersonalReferenceChange: setReference,
      generatedVocalSrc: '/fixture/generated.wav',
      onLibraryChange() {}, lyricsExcerpt: '', onLyricsExcerptChange() {},
    }),
    React.createElement(ProjectTakeReview, {
      takes,
      onRemoveTake: async id => setTakes(list => list.filter(take => take.id !== id)),
      onMix() {},
    }));
}
const mount = document.createElement('div');
document.body.replaceChildren(mount);
createRoot(mount).render(React.createElement(WorkflowFixture));
