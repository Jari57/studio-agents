import { useEffect, useRef, useState } from 'react';
import { Download, Film, Play } from 'lucide-react';
import { BACKEND_URL } from '../../constants';

const FPS = 30;
const time = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
const asSeconds = frames => Math.round(frames / FPS * 100) / 100;

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function suggestedPromo(board, lyrics) {
  const hook = board.scenes.findIndex(scene => /hook|chorus/i.test(scene.label));
  const start = hook > 0 ? asSeconds(board.scenes[hook - 1].endFrame) : 0;
  const duration = Math.min(15, Math.max(1, asSeconds(board.durationFrames) - start));
  const lines = typeof lyrics === 'string' ? lyrics.match(/\[(?:hook|chorus)[^\]]*\]([^[]+)/i)?.[1] : '';
  const captions = lines?.trim().split(/\r?\n/).filter(line => line.trim()).slice(0, 4).join('\n') || '';
  return { start, duration: Number(duration.toFixed(2)), captions };
}

export default function ProjectVideoStoryboard({ project, soundtrack, playerSrc, video, cover, lyrics, getHeaders, onSave, scope }) {
  const projectRef = useRef(project);
  projectRef.current = project;
  const savedEdit = project.videoStoryboard?.soundtrack === soundtrack && project.videoStoryboard.videoUrl === video
    ? project.videoStoryboard : null;
  const [board, setBoard] = useState(() => savedEdit?.board || null);
  const [opened, setOpened] = useState(Boolean(savedEdit));
  const [selected, setSelected] = useState(0);
  const [promo, setPromo] = useState(() => savedEdit ? suggestedPromo(savedEdit.board, lyrics) : { start: 0, duration: 15, captions: '' });
  const [promoOpen, setPromoOpen] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [job, setJob] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(scope));
      return saved?.soundtrack === soundtrack ? saved : null;
    } catch { return null; }
  });
  const [result, setResult] = useState(null);
  const [statusPaused, setStatusPaused] = useState(false);
  const [pollAttempt, setPollAttempt] = useState(0);
  const working = useRef(false);
  const audio = useRef(null);
  const endAt = useRef(0);
  const pollHeaders = useRef(getHeaders);
  pollHeaders.current = getHeaders;
  const images = [...new Map([
    ...(cover ? [[cover, 'Current cover art']] : []),
    ...(project.assets || []).filter(asset => /^(image|cover|visual)$/.test(asset?.type))
      .map(asset => [asset.imageUrl || asset.url, asset.title || 'Project image']),
  ].filter(([url]) => typeof url === 'string' && url.startsWith('https://'))).entries()];

  function remember(pending) {
    setJob(pending);
    try {
      if (pending) sessionStorage.setItem(scope, JSON.stringify(pending));
      else sessionStorage.removeItem(scope);
    } catch { /* browser storage may be unavailable */ }
  }

  useEffect(() => {
    if (!job?.id) return;
    const controller = new AbortController();
    let timer;
    const schedule = () => { timer = setTimeout(check, 4000); };
    async function check() {
      try {
        const response = await fetch(BACKEND_URL + '/api/video-job-status/' + encodeURIComponent(job.id),
          { headers: await pollHeaders.current(), signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setStatusPaused(response.status !== 404);
          setError(response.status === 404 ? 'This render is no longer available. Check your saved videos.' : 'Sign in to the original account to check this render.');
          if (response.status === 404) {
            setJob(null);
            try { sessionStorage.removeItem(scope); } catch { /* browser storage may be unavailable */ }
          }
          return;
        }
        if (!response.ok) throw new Error('Could not check progress.');
        setStatusPaused(false);
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (data.status === 'completed' && data.videoUrl && data.storyboard) {
          setResult(data);
          setOpened(true);
          setStatus('The edit is ready to preview and save.');
        } else if (data.status === 'failed') {
          setError(data.error || 'Video generation failed.');
          setStatus('');
          setJob(null);
          try { sessionStorage.removeItem(scope); } catch { /* browser storage may be unavailable */ }
        } else {
          setStatus(job.replace ? 'Replacing one scene…' : 'Rendering your music video…');
          schedule();
        }
      } catch {
        if (!controller.signal.aborted) {
          setStatus('Waiting to reconnect to the render.');
          schedule();
        }
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [job, scope, pollAttempt]);

  async function post(endpoint, body) {
    const response = await fetch(BACKEND_URL + endpoint, { method: 'POST',
      headers: { ...await getHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      throw new Error(failure.error || failure.message || 'The video request could not be completed.');
    }
    return response;
  }

  async function run(action, operation) {
    if (working.current) return;
    working.current = true;
    setBusy(action);
    setError('');
    try { await operation(); } catch (failure) { setError(failure.message || 'Something went wrong. Try again.'); }
    finally { working.current = false; setBusy(''); }
  }

  function preview() {
    return run('preview', async () => {
      const { storyboard } = await (await post('/api/music-video/storyboard', { audioUrl: soundtrack, lyrics })).json();
      setBoard({ ...storyboard, look: '', referenceUrl: null });
      setSelected(0);
      setOpened(true);
      setStatus('');
    });
  }

  function editScene(index, patch) {
    setBoard(current => ({ ...current, scenes: current.scenes.map((scene, i) => i === index ? { ...scene, ...patch } : scene) }));
  }

  function playScene(start, end) {
    if (!audio.current) return;
    audio.current.currentTime = start / FPS;
    endAt.current = end / FPS;
    void audio.current.play().catch(() => setError('The saved master could not be played.'));
  }

  function render(replace) {
    return run('render', async () => {
      const payload = { audioUrl: soundtrack, projectId: project.id, songTitle: project.name,
        videoPrompt: String(project.songIdea || project.name || 'Original music video').slice(0, 700),
        storyboard: board, ...(replace ? { replaceIndex: selected } : {}) };
      const data = await (await post(replace ? '/api/music-video/replace' : '/api/generate-synced-video', payload)).json();
      if (!data.jobId) throw new Error('The server did not confirm the video job.');
      remember({ id: data.jobId, replace, soundtrack });
      setStatus(replace ? 'Replacing one scene…' : 'Rendering your music video…');
    });
  }

  function saveResult() {
    return run('save', async () => {
      const old = projectRef.current;
      const date = new Date().toISOString();
      const asset = { id: result.jobId, type: 'video', title: job?.replace ? 'Music video · revised scene' : 'Music video',
        videoUrl: result.videoUrl, createdAt: date, metadata: { role: 'storyboard-release' } };
      const videoStoryboard = { soundtrack, videoUrl: result.videoUrl, board: result.storyboard };
      if (await onSave({ ...old, videoStoryboard, assets: [asset, ...(old.assets || []).filter(item => item.id !== asset.id)],
        songSession: { ...old.songSession, videoSoundtrackUrl: soundtrack },
        mediaUrls: { ...old.mediaUrls, video: result.videoUrl } }) !== true) throw new Error('Video is ready, but the cloud save failed. Retry saving without rendering again.');
      setBoard(result.storyboard);
      setPromo(suggestedPromo(result.storyboard, lyrics));
      setResult(null);
      remember(null);
      setStatus('Video saved to this project.');
    });
  }

  function exportPromo(event) {
    event.preventDefault();
    void run('promo', async () => {
      const response = await post('/api/music-video/promo', { ...promo, videoUrl: video });
      download(await response.blob(), 'vertical-promo.mp4');
      setStatus('Vertical promo downloaded.');
    });
  }

  const active = board?.scenes[selected];
  const start = board?.scenes[selected - 1]?.endFrame || 0;
  const next = board?.scenes[selected + 1];
  const minCut = next ? Math.max(start + FPS, next.endFrame - 6 * FPS) : 0;
  const maxCut = next ? Math.min(start + 6 * FPS, next.endFrame - FPS) : 0;
  const rendered = Boolean(board?.sources?.length);
  const locked = Boolean(busy || job || result);
  const canReplace = !!(savedEdit && rendered);
  return (
    <section className="project-video-storyboard" aria-label="Music video storyboard">
      <div className="project-studio-actions">
        {!opened && !job && <button type="button" className="project-studio-primary" disabled={locked} onClick={preview}>
          <Film size={16} /> {busy === 'preview' ? 'Analyzing master…' : 'Preview storyboard'}
        </button>}
        {video && <button type="button" disabled={Boolean(busy)} onClick={() => run('release', async () => {
          const response = await fetch(video);
          if (!response.ok) throw new Error('Could not download the saved video.');
          download(await response.blob(), 'music-video.mp4');
        })}><Download size={16} /> Landscape MP4</button>}
        {video && <button type="button" disabled={Boolean(busy)} onClick={() => setPromoOpen(value => !value)} aria-expanded={promoOpen}>
          Vertical promo
        </button>}
      </div>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {job && statusPaused && <button type="button" onClick={() => { setError(''); setPollAttempt(n => n + 1); }}>Check render again</button>}
      {result && <div className="project-video-result">
        <video src={result.videoUrl} controls playsInline preload="metadata" aria-label="Preview new video" />
        <button type="button" className="project-studio-primary" disabled={!!busy} onClick={saveResult}>
          {busy === 'save' ? 'Saving…' : 'Save video to project'}
        </button>
      </div>}
      {opened && active && <div className="project-video-board">
        <header>
          <h3>Storyboard <span>{time(board.durationFrames / FPS)}</span></h3>
          <p>{board.timing === 'onsets' ? 'Suggested scene cuts follow hits in your master.' : 'Suggested scene cuts are spaced along your master.'}
            {' '}Section labels are a starting point. {board.limited && 'The storyboard uses the first four minutes.'}</p>
        </header>
        <audio ref={audio} src={playerSrc} preload="metadata" controls aria-label="Preview storyboard soundtrack"
          onTimeUpdate={event => { if (endAt.current && event.currentTarget.currentTime >= endAt.current) {
            endAt.current = 0;
            event.currentTarget.pause();
          } }} />
        <div className="project-video-scenes" role="group" aria-label="Storyboard scenes">
          {board.scenes.map((scene, index) => <button type="button" key={index} aria-pressed={index === selected}
            onClick={() => setSelected(index)}>
            <strong>{scene.label}</strong><span>{time((board.scenes[index - 1]?.endFrame || 0) / FPS)}–{time(scene.endFrame / FPS)}</span>
          </button>)}
        </div>
        <div className="project-video-scene">
          <h4>Scene {selected + 1} of {board.scenes.length}</h4>
          <button type="button" onClick={() => playScene(start, active.endFrame)}><Play size={15} /> Play this part</button>
          <label>Section name<input value={active.label} disabled={locked} maxLength={45}
            onChange={event => editScene(selected, { label: event.target.value })} /></label>
          <label>Framing<select value={active.framing} disabled={locked}
            onChange={event => editScene(selected, { framing: event.target.value })}>
            <option>Wide</option><option>Medium</option><option>Close-up</option>
          </select></label>
          {next && <label>Cut point · {asSeconds(active.endFrame).toFixed(2)}s
            <input aria-label="Cut point in seconds" type="range" min={minCut / FPS} max={maxCut / FPS} step={1 / FPS}
              disabled={locked || minCut === maxCut} value={active.endFrame / FPS}
              onChange={event => editScene(selected, { endFrame: Math.round(Number(event.target.value) * FPS) })} />
          </label>}
          <label>Shot direction<input value={active.direction} disabled={locked} maxLength={280}
            placeholder="What should the camera or artist do?" onChange={event => editScene(selected, { direction: event.target.value })} /></label>
        </div>
        <div className="project-video-look">
          <label>Shared look<input value={board.look || ''} disabled={locked || rendered} maxLength={400}
            placeholder="Wardrobe, lighting, color palette" onChange={event => setBoard({ ...board, look: event.target.value })} /></label>
          <label>Artist reference<select value={board.referenceUrl || ''} disabled={locked || rendered}
            onChange={event => setBoard({ ...board, referenceUrl: event.target.value || null })}>
            <option value="">No artist reference</option>
            {board.referenceUrl && images.every(([url]) => url !== board.referenceUrl) && <option value={board.referenceUrl}>Locked reference</option>}
            {images.map(([url, title]) => <option key={url} value={url}>{title}</option>)}
          </select></label>
          {board.referenceUrl && <img src={board.referenceUrl} alt="Locked artist reference" />}
          <p>{board.referenceUrl ? 'This image anchors the face and wardrobe in every new source shot.'
            : 'Add an image to the project and select it here to anchor the artist’s look.'}</p>
        </div>
        <div className="project-studio-actions">
          {!rendered && <button type="button" className="project-studio-primary" disabled={locked} onClick={() => render(false)}>Render music video · 20 credits</button>}
          {canReplace && <button type="button" className="project-studio-primary" disabled={locked}
            onClick={() => render(true)}>Replace scene {selected + 1} · 15 credits</button>}
          {rendered && <button type="button" disabled={locked} onClick={preview}>Start a new storyboard</button>}
        </div>
        <p>{rendered ? 'Scene replacement generates one shot and keeps the rest of your footage.'
          : 'The first render uses up to two source angles across the edit. Previewing the plan is free.'}</p>
      </div>}
      {video && promoOpen && <form className="project-video-promo" onSubmit={exportPromo}>
        <h3>Vertical promo · 9:16</h3>
        <p>Choose a hook or another moment from the saved edit. Caption lines appear in order across the clip.</p>
        <div className="project-video-form-row">
          <label>Start (seconds)<input type="number" min="0" step="0.01" required value={promo.start}
            onChange={event => setPromo({ ...promo, start: event.target.value })} /></label>
          <label>Length (seconds)<input type="number" min="1" max="30" step="0.01" required value={promo.duration}
            onChange={event => setPromo({ ...promo, duration: event.target.value })} /></label>
        </div>
        <label>Captions · one line per card<textarea rows={4} maxLength={800} value={promo.captions}
          onChange={event => setPromo({ ...promo, captions: event.target.value })} /></label>
        <button type="submit" disabled={!!busy}>{busy === 'promo' ? 'Exporting…' : 'Download vertical MP4'}</button>
      </form>}
    </section>
  );
}
