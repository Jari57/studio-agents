import { useEffect, useRef, useState } from 'react';

export default function useBalancePreview(tracks) {
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');
  const active = useRef(null);
  const latestTracks = useRef(tracks);
  latestTracks.current = tracks;
  const pair = tracks.filter(track => ['vocal', 'beat'].includes(track.role) && track.url);
  const key = JSON.stringify(pair.map(({ id, url, offset, trimStart, trimEnd }) => [id, url, offset, trimStart, trimEnd]));

  function closePreview() {
    const preview = active.current;
    active.current = null;
    if (!preview) return;
    preview.abort.abort();
    clearTimeout(preview.timer);
    void preview.context.close().catch(() => {});
  }

  function stop() {
    closePreview();
    setState('idle');
  }

  useEffect(() => {
    setState('idle');
    return closePreview;
  }, [key]);

  useEffect(() => {
    if (!active.current?.gains.length) return;
    const solo = tracks.some(track => track.solo && !track.muted);
    for (const { id, gain } of active.current.gains) {
      const track = tracks.find(item => item.id === id);
      gain.gain.setTargetAtTime(track && !track.muted && (!solo || track.solo)
        ? Math.max(0, Math.min(1.5, track.volume ?? 0.8)) : 0, active.current.context.currentTime, 0.02);
    }
  }, [tracks, state]);

  async function play() {
    if (active.current || !pair.length) return;
    setError('');
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) {
      setError('Balance preview is unavailable in this browser.');
      return;
    }
    try {
      const preview = { context: new AudioContext(), abort: new AbortController(), gains: [], timer: null };
      active.current = preview;
      setState('loading');
      await preview.context.resume();
      const decoded = await Promise.all(pair.map(async track => {
        const response = await fetch(track.url, { signal: preview.abort.signal });
        if (!response.ok) throw new Error('The source could not be opened.');
        return preview.context.decodeAudioData(await response.arrayBuffer());
      }));
      if (active.current !== preview) return;
      const at = preview.context.currentTime + 0.04;
      const currentTracks = latestTracks.current;
      const solo = currentTracks.some(track => track.solo && !track.muted);
      let duration = 0;
      for (const [index, track] of pair.entries()) {
        const audio = decoded[index];
        const start = Math.max(0, Number(track.trimStart) || 0);
        const delay = Math.max(0, Number(track.offset) || 0);
        const seconds = Math.min(audio.duration, Number(track.trimEnd) || audio.duration, start + 15 - delay) - start;
        if (seconds <= 0) continue;
        const gain = preview.context.createGain();
        const source = preview.context.createBufferSource();
        const live = currentTracks.find(item => item.id === track.id) || track;
        gain.gain.value = live.muted || (solo && !live.solo) ? 0 : (live.volume ?? 0.8);
        source.buffer = audio;
        source.connect(gain);
        gain.connect(preview.context.destination);
        source.start(at + delay, start, seconds);
        duration = Math.max(duration, delay + seconds);
        preview.gains.push({ id: track.id, gain });
      }
      if (!duration) throw new Error('There is no audio in the first 15 seconds.');
      preview.timer = window.setTimeout(stop, Math.ceil((duration + 0.08) * 1000));
      setState('playing');
    } catch (cause) {
      if (cause.name === 'AbortError') return;
      stop();
      setError('Balance preview could not open. You can still play the saved mix.');
    }
  }

  return { state, error, play, stop, available: pair.length > 0 };
}
