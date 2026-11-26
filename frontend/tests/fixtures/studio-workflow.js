import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import SongReferencesPanel from '../../src/components/SongReferencesPanel.jsx';
import ProjectTakeReview from '../../src/components/studio/ProjectTakeReview.jsx';

function WorkflowFixture() {
  const [reference, setReference] = useState(null);
  const [voice, setVoice] = useState('studio');
  const [style, setStyle] = useState('singer');
  return React.createElement(React.Fragment, null,
    React.createElement(SongReferencesPanel, {
      backendUrl: window.studioFixtureBackend, getHeaders: async () => ({ Authorization: 'Bearer fixture', 'Content-Type': 'application/json' }),
      currentUid: () => 'fixture', accountId: 'fixture', references: [], onReferencesChange() {},
      voiceSource: voice, onVoiceSourceChange: setVoice, voiceStyle: style, onVoiceStyleChange: setStyle,
      personalReferenceId: reference?.id, onPersonalReferenceChange: setReference,
      onLibraryChange() {}, lyricsExcerpt: '', onLyricsExcerptChange() {},
    }),
    React.createElement(ProjectTakeReview, {
      takes: [{ id: 'current', label: 'Current matched take', master: '/fixture/current.wav' },
        { id: 'earlier', master: '/fixture/earlier.wav', vocal: '/fixture/vocal.wav', accompaniment: '/fixture/beat.wav' }],
      onMix() {},
    }));
}
const mount = document.createElement('div');
document.body.replaceChildren(mount);
createRoot(mount).render(React.createElement(WorkflowFixture));
