import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import ProducerCanvas from '../../src/components/studio/ProducerCanvas.jsx';
import { initialProducerSession } from '../../src/utils/producerSession.mjs';
import ProjectStudioOverview from '../../src/components/studio/ProjectStudioOverview.jsx';
import { projectTakes, projectWithSelectedTake } from '../../src/utils/projectTakes.mjs';
import { projectWithAlternateVocal } from '../../src/utils/vocalGeneration.mjs';
import '../../src/components/studio/ProjectStudio.css';

const url = name => location.origin + '/project-media/' + name;
const initial = projectWithAlternateVocal({
  id: 'test-project', name: 'A long project name that stays readable on a small screen',
  syncedAt: '2026-11-30T18:00:00Z',
  mediaUrls: { mixedAudio: url('current.wav'), vocals: url('vocal.wav'), audio: url('beat.wav'),
    image: url('cover.png'), video: url('song.mp4') },
  songSession: { voiceSource: 'personal', voiceSampleUrl: url('sample.wav') },
  assets: [], outputs: { lyrics: 'A test verse' },
}, {
  id: 'vocal-alternate', type: 'vocal', title: 'Alternate vocal take', audioUrl: url('alternate-vocal.wav'),
  instrumentalUrl: url('alternate-beat.wav'), mixedAudioUrl: url('alternate-master.wav'),
  metadata: { performanceId: 'alternate' },
});

const format = value => value || '';
const headers = async () => ({});
function Fixture() {
  const [project, setProject] = useState(() => JSON.parse(localStorage.getItem('project-studio-fixture')) || initial);
  const [message, setMessage] = useState('');
  const [session, setSession] = useState(null);
  const [playing, setPlaying] = useState(false);
  function persist(updated) {
    localStorage.setItem('project-studio-fixture', JSON.stringify(updated));
    setProject(updated);
    return true;
  }
  return <>
    <ProjectStudioOverview project={project} takes={projectTakes(project)} status="Ready to listen"
      onMix={() => setSession(initialProducerSession(project))}
      onRevise={kind => setMessage('Before spending, show revision: ' + kind)}
      onUseTake={id => persist(projectWithSelectedTake(project, id))}
      onSave={async updated => {
        const isUpload = updated.assets.some(asset => asset.id === 'uploaded');
        if (isUpload && !sessionStorage.getItem('upload-save-failed')) {
          sessionStorage.setItem('upload-save-failed', 'true');
          return false;
        }
        return persist(updated);
      }}
      onUpload={async file => {
        sessionStorage.setItem('uploads', String(Number(sessionStorage.getItem('uploads')) + 1));
        return { id: 'uploaded', type: 'image', title: file.name, imageUrl: url('uploaded.png') };
      }}
      formatAudioSrc={format} formatImageSrc={format} formatVideoSrc={format} getHeaders={headers}
      toast={{ success: setMessage, error: setMessage }} />
    {session && <ProducerCanvas project={project} projects={[]} session={session} playing={playing}
      onSessionChange={setSession} onPlayingChange={setPlaying} onClose={() => setSession(null)} />}
    <p role="status">{message}</p>
  </>;
}

const mount = document.createElement('div');
document.body.replaceChildren(mount);
createRoot(mount).render(<Fixture />);
