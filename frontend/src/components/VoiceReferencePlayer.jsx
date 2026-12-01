import React, { useEffect, useRef, useState } from 'react';

export default function VoiceReferencePlayer({ reference, label, loadAudio, onPlay }) {
  const [fallbackUrl, setFallbackUrl] = useState('');
  const [status, setStatus] = useState(reference.url ? 'direct' : 'unavailable');
  const load = useRef(null);
  const backup = useRef('');
  useEffect(() => () => {
    load.current?.abort();
    if (backup.current) URL.revokeObjectURL(backup.current);
  }, []);
  async function recover() {
    if (load.current) return;
    const controller = new AbortController();
    load.current = controller;
    setStatus('loading');
    try {
      const blob = await loadAudio(reference.id, controller.signal);
      if (controller.signal.aborted) return;
      if (backup.current) URL.revokeObjectURL(backup.current);
      backup.current = URL.createObjectURL(blob);
      setFallbackUrl(backup.current);
      setStatus('ready');
    } catch {
      if (!controller.signal.aborted) setStatus('unavailable');
    } finally {
      load.current = null;
    }
  }
  return <div className="voice-reference-player">
    {(fallbackUrl || reference.url) && <audio controls src={fallbackUrl || reference.url} preload="none" onPlay={onPlay} aria-label={label}
      onError={() => { if (status === 'direct') void recover(); else if (status === 'ready') setStatus('unavailable'); }} />}
    {status === 'loading' && <p role="status">Recovering playback…</p>}
    {status === 'ready' && <p role="status">Playback recovered. Press Play.</p>}
    {status === 'unavailable' && <><p role="status">Playback could not open. Retry the saved audio.</p>
      <button type="button" onClick={recover}>Retry playback</button></>}
  </div>;
}
