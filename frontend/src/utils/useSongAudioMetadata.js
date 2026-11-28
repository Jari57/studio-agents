import { useEffect, useEffectEvent, useState } from 'react';

export function useSongAudioMetadata(url, onResult) {
  const [result, setResult] = useState(null);
  const report = useEffectEvent(metadata => onResult?.(metadata));
  useEffect(() => {
    if (!url) return;
    const audio = new Audio();
    let finished = false;
    const timeout = setTimeout(() => finish('unavailable'), 12000);
    function finish(status, duration) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      const metadata = { url, status, duration };
      setResult(metadata);
      report(metadata);
    }
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => finish('loaded', audio.duration);
    audio.onerror = () => finish('unavailable');
    audio.src = url;
    return () => {
      finished = true;
      clearTimeout(timeout);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
    };
  }, [url]);
  return url && result?.url === url ? result : null;
}
