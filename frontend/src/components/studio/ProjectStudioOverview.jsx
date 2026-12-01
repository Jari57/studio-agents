import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Download, Edit3, Ellipsis, Film, FileText, Image, Mic, Music, SlidersHorizontal, Sparkles, Upload } from 'lucide-react';
import { BACKEND_URL } from '../../constants';
import { productionJobMatchesProject } from '../../utils/productionRecovery.mjs';
import { fetchActiveProductionJob } from '../../services/productionJobs';
import { restoreProjectOutputs } from '../../utils/projectRestore.mjs';
import { downloadStudioProject } from '../../utils/projectExport.mjs';
import VoiceReferencePlayer from '../VoiceReferencePlayer';
import { readVoiceReferenceAudio } from '../../services/voiceReferenceAudio';
import { auth } from '../../firebase';
import ProjectTakeReview from './ProjectTakeReview';
import ProjectVideoStoryboard from './ProjectVideoStoryboard';

function AssetRow({ icon: Icon, title, available, defaultOpen, onToggle, children }) {
  return (
    <details className="studio-project-row" open={defaultOpen} onToggle={onToggle}>
      <summary><Icon size={17} aria-hidden="true" /><strong>{title}</strong><span>{available ? 'Available' : 'Not added'}</span></summary>
      <div className="studio-project-row-body">{children}</div>
    </details>
  );
}

export default function ProjectStudioOverview({
  project, takes, status, onBack, onMix, onCreate, onOpenVoice, onRevise, onRemoveTake, onUseTake,
  onUpload, onSave, onDetails, onLibrary, getHeaders, formatAudioSrc, formatImageSrc, formatVideoSrc, toast,
}) {
  const { media, outputs } = restoreProjectOutputs(project);
  const moreMenu = useRef(null);
  const current = takes.find(take => take.id === 'current');
  const master = formatAudioSrc(current?.master);
  const voice = formatAudioSrc(current?.vocal);
  const beat = formatAudioSrc(current?.accompaniment);
  const cover = formatImageSrc(media.image);
  const video = formatVideoSrc(media.video);
  const lyrics = project.sessionState?.lyricsDraft || outputs.lyrics;
  const sampleName = project.assets?.find(asset => asset?.settings?.personalReferenceId === project.songSession?.personalReferenceId && asset?.settings?.voiceSampleName)?.settings.voiceSampleName;
  const sampleId = project.songSession?.voiceSource === 'personal' ? project.songSession.personalReferenceId : null;
  const sample = project.songSession?.voiceSource === 'personal' ? formatAudioSrc(project.songSession.voiceSampleUrl) : null;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [saveState, setSaveState] = useState(null);
  const [busyExport, setBusyExport] = useState('');
  const [exportResult, setExportResult] = useState(null);
  const [job, setJob] = useState(null);
  const sectionKey = 'studio-canvas-sections:' + (auth.currentUser?.uid || 'guest') + ':' + project.id;
  const [openSections, setOpenSections] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(sectionKey)) || {}; }
    catch { return {}; }
  });
  function savedRow(id) {
    return { defaultOpen: Boolean(openSections[id]), onToggle: event => {
      const open = event.currentTarget.open;
      setOpenSections(current => current[id] === open ? current : { ...current, [id]: open });
    } };
  }
  useEffect(() => {
    try { sessionStorage.setItem(sectionKey, JSON.stringify(openSections)); }
    catch { /* local preference only */ }
  }, [openSections, sectionKey]);
  const saveLocked = useRef(false);

  useEffect(() => {
    let active = true;
    getHeaders().then(headers => headers.Authorization && fetchActiveProductionJob(headers)).then(result => {
      if (!active) return;
      const activeJob = result?.job;
      setJob(productionJobMatchesProject(activeJob, project.id) ? activeJob : null);
    }).catch(() => {});
    return () => { active = false; };
  }, [getHeaders, project.id, project.updatedAt]);

  async function save(change) {
    if (saveLocked.current) return;
    saveLocked.current = true;
    setSaveState({ label: 'Saving...' });
    try {
      await change();
      setSaveState({ label: 'Saved' });
      return true;
    } catch (error) {
      setSaveState({ label: error.message || 'Cloud save failed.', retry: change });
      return false;
    } finally {
      saveLocked.current = false;
    }
  }

  function saveName(event) {
    event.preventDefault();
    const updatedName = name.trim();
    if (!updatedName) return;
    setEditing(false);
    if (updatedName === project.name) return;
    void save(async () => {
      if (await onSave({ ...project, name: updatedName }) !== true) throw new Error('Project name could not be saved.');
    });
  }

  async function exportProject(kind) {
    setBusyExport(kind);
    try {
      const alignment = await downloadStudioProject(kind, {
        backendUrl: BACKEND_URL, headers: await getHeaders(), projectName: project.name, bpm: project.bpm,
        masterUrl: master, beatUrl: beat, vocalsUrl: voice, cover, video, lyrics,
      });
      if (kind === 'stems') setExportResult({ master, voice, beat, alignment });
      toast.success(alignment === 'corrected' || alignment === 'already-aligned' ? 'Stems aligned to the master.'
        : kind === 'stems' ? 'Stems downloaded. Check timing when importing.' : 'Download ready.');
    } catch (error) {
      toast.error(error.message || 'Export failed. Try again.');
    } finally {
      setBusyExport('');
    }
  }

  const upload = <label className="project-studio-upload">
    <Upload size={16} aria-hidden="true" /> Add a file
    <input aria-label="Add a project file" type="file" accept="audio/*,image/*,video/*"
      disabled={saveState?.label === 'Saving...' || Boolean(saveState?.retry)}
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        if (!/^(audio|image|video)\//.test(file.type) || !file.size || file.size >= 50 * 1024 * 1024) {
          toast.error('Choose a non-empty audio, image, or video file under 50 MB.');
          return;
        }
        let uploaded;
        void save(async () => {
          uploaded ||= await onUpload(file);
          if (await onSave({ ...project, assets: [uploaded, ...(project.assets || [])] }) !== true) {
            throw new Error('The file uploaded but the project save failed.');
          }
        });
      }} />
  </label>;
  const needsResume = job?.status === 'needs_attention';
  const persistedStatus = project.syncedAt ? 'Saved to cloud' : null;
  const inProgress = job?.status === 'running';
  const currentSaveBlocked = saveState?.label === 'Saving...' || Boolean(saveState?.retry);
  const hasPackage = Boolean(master || voice || beat || cover || video || lyrics);

  return (
    <div className="project-studio-overview">
      <header className="project-canvas-header">
        <button type="button" className="project-studio-icon" onClick={onBack} aria-label="Back to projects"><ArrowLeft size={19} /></button>
        <div className="project-studio-title">
          {editing ? <form className="project-studio-actions" onSubmit={saveName}>
            <input autoFocus aria-label="Project name" required maxLength={160} value={name} onChange={event => setName(event.target.value)} />
            <button type="submit">Save name</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </form> : <div className="project-studio-title-line">
            <h1>{project.name || 'Untitled project'}</h1>
            <button type="button" className="project-studio-icon" aria-label="Rename project" disabled={currentSaveBlocked}
              onClick={() => { setName(project.name || ''); setEditing(true); }}><Edit3 size={15} /></button>
          </div>}
          <div className="project-studio-status" aria-live="polite">
            {saveState?.retry ? <><span role="alert">{saveState.label}</span><button type="button" onClick={() => save(saveState.retry)}>Retry save</button></>
              : <span>{saveState?.label || persistedStatus || status}</span>}
          </div>
        </div>
        <details ref={moreMenu} className="project-studio-menu">
          <summary aria-label="More project actions"><Ellipsis size={20} /></summary>
          <div className="project-studio-menu-options">
            <button type="button" onClick={event => { onDetails(event); moreMenu.current.open = false; }}>Project details</button>
            <button type="button" onClick={() => { moreMenu.current.open = false; onLibrary(); }}>Asset library</button>
            {master && <button type="button" onClick={() => { moreMenu.current.open = false; onCreate(); }}>Creation tools</button>}
            {master && upload}
          </div>
        </details>
      </header>

      <section className="project-studio-player" aria-labelledby="project-master-heading">
        <h2 id="project-master-heading">{master ? 'Current master' : 'Your song'}</h2>
        {master && <audio key={master} src={master} controls preload="metadata" aria-label="Play current master" />}
        {master && status === 'Needs review' && <p role="status">The saved master may be short or unavailable. Check the player before exporting.</p>}
        {needsResume && <p role="status">{job.steps?.find(step => step.status === 'error')?.label || 'Production paused'}. Open production to review and resume.</p>}
        {inProgress && <p role="status">A production is in progress.</p>}
        {exportResult && exportResult.master === master && exportResult.voice === voice && exportResult.beat === beat && <p role="status">
          {['corrected', 'already-aligned'].includes(exportResult.alignment)
            ? 'DAW stems are aligned to this master. Import them at the same start point.'
            : 'Stem alignment could not be confirmed for this master.'}
        </p>}
        {!master && !needsResume && !inProgress && <p>{voice || beat ? 'Your tracks are ready to review.' : 'Start with a song idea or add a file you already have.'}</p>}
        <div className="project-studio-actions">
          {(needsResume || inProgress || !master) && <button type="button" className="project-studio-primary" onClick={onCreate}>
            <Sparkles size={16} /> {needsResume ? 'Resume production' : inProgress ? 'Open production' : voice || beat ? 'Continue song' : 'Create song'}</button>}
          {(master || voice || beat) && <button type="button" onClick={onMix}><SlidersHorizontal size={16} /> Mix</button>}
          {hasPackage && <details className="project-studio-menu">
            <summary><Download size={16} /> {busyExport ? 'Preparing export...' : 'Export'}</summary>
            <div className="project-studio-menu-options">
              {master && <button type="button" disabled={!!busyExport} onClick={() => exportProject('master')}>Master WAV</button>}
              {(voice || beat) && <button type="button" disabled={!!busyExport} onClick={() => exportProject('stems')}>DAW stems (WAV)</button>}
              <button type="button" disabled={!!busyExport} onClick={() => exportProject('package')}>Full package</button>
            </div>
          </details>}
          {!master && upload}
        </div>
      </section>

      <div className="project-studio-sections">
        <section aria-labelledby="project-audio-heading">
          <h2 id="project-audio-heading">Audio</h2>
          <AssetRow {...savedRow('vocal')} icon={Mic} title="Vocal" available={voice}>
            {voice && <audio src={voice} controls preload="none" aria-label="Play current vocal" />}
            <div className="project-studio-actions">
              <span>{project.songSession?.voiceSource === 'personal' ? ((sample || sampleId) ? sampleName || 'My Voice sample selected' : 'My Voice used for this vocal') : voice ? 'Saved vocal' : 'Choose a voice to add vocals'}</span>
              {voice && lyrics && onRevise
                ? <button type="button" onClick={() => onRevise('voice')}>Try a new vocal take</button>
                : <button type="button" onClick={onOpenVoice}>Choose voice</button>}
            </div>
            {(sample || sampleId) && <details>
              <summary>Preview saved sample</summary>
              {sampleId ? <VoiceReferencePlayer key={sampleId} reference={{ id: sampleId, url: sample }} label="Play saved voice sample"
                loadAudio={(id, signal) => readVoiceReferenceAudio({ backendUrl: BACKEND_URL, getHeaders, id, signal,
                  accountId: auth.currentUser?.uid, currentUid: () => auth.currentUser?.uid })} />
                : <audio src={sample} controls preload="none" aria-label="Play saved voice sample" />}
            </details>}
            {takes.some(take => take.id !== 'current') && <details>
              <summary>Compare takes</summary>
              <ProjectTakeReview takes={takes} onRemoveTake={onRemoveTake} onUseTake={takeId => save(() => onUseTake(takeId))} />
            </details>}
          </AssetRow>
          <AssetRow {...savedRow('beat')} icon={Music} title="Accompaniment" available={beat}>
            {beat ? <audio src={beat} controls preload="none" aria-label="Play accompaniment" /> : <p>Accompaniment will appear here after generation.</p>}
            {voice && lyrics && onRevise && <div className="project-studio-actions"><button type="button" onClick={() => onRevise('beat')}>Try a different beat</button></div>}
          </AssetRow>
        </section>
        <section aria-labelledby="project-visuals-heading">
          <h2 id="project-visuals-heading">Visuals</h2>
          <AssetRow {...savedRow('cover')} icon={Image} title="Cover art" available={cover}>
            {cover ? <img src={cover} alt="Project cover art" loading="lazy" /> : <p>Cover art will appear here when added.</p>}
          </AssetRow>
          <AssetRow {...savedRow('video')} icon={Film} title="Music video" available={video}>
            {video && <video src={video} controls playsInline preload="none" aria-label="Play music video" />}
            {!video && project.songSession?.videoSoundtrackUrl && <p>The previous video is in the asset library. Create a video to use the current master.</p>}
            {video && <p>{media.mixedAudio && project.songSession?.videoSoundtrackUrl === media.mixedAudio
              ? 'Soundtrack uses the current master.'
              : 'This video’s soundtrack has not been confirmed against the current master.'}</p>}
            {current?.master && onSave && <ProjectVideoStoryboard key={current.master}
              project={project} soundtrack={current.master} playerSrc={master} video={video} cover={cover}
              lyrics={lyrics} getHeaders={getHeaders} onSave={onSave} scope={sectionKey + ':video-job'} />}
            {master && onRevise && <div className="project-studio-actions">
              <button type="button" onClick={() => onRevise('video')}>Open video tools</button>
            </div>}
          </AssetRow>
        </section>
        <section aria-labelledby="project-lyrics-heading">
          <h2 id="project-lyrics-heading">Lyrics & notes</h2>
          <AssetRow {...savedRow('lyrics')} icon={FileText} title="Song brief and lyrics" available={lyrics || project.songIdea}>
            {project.songIdea && <p>{project.songIdea}</p>}
            {lyrics && <div className="project-studio-lyrics">{lyrics}</div>}
            {voice && lyrics && onRevise && <div className="project-studio-actions"><button type="button" onClick={() => onRevise('lyrics')}>Rewrite lyrics</button></div>}
            {!lyrics && !project.songIdea && <p>Your brief and lyrics will appear here.</p>}
          </AssetRow>
        </section>
      </div>
    </div>
  );
}
