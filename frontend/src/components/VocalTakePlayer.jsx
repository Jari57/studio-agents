import { useRef, useState } from 'react';

export default function VocalTakePlayer({ src, label, autoPlay = false, onPlay }) {
  const audioRef = useRef(null);
  const [failed, setFailed] = useState(false);

  function retry() {
    const audio = audioRef.current;
    if (!audio) return;
    setFailed(false);
    audio.load();
    audio.play().catch(error => {
      if (error.name !== 'AbortError') setFailed(true);
    });
  }

  return <div>
    <audio ref={audioRef} src={src} controls preload="metadata" autoPlay={autoPlay} aria-label={label} onPlay={onPlay}
      onError={() => setFailed(true)} onPlaying={() => setFailed(false)} style={{ display: 'block', width: '100%' }} />
    {failed && <div>
      <p role="status">This vocal could not play. Retry playback or open another saved take.</p>
      <button type="button" className="btn-pill glass" onClick={retry}>Retry vocal playback</button>
    </div>}
  </div>;
}
