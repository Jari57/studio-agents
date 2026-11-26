import { useEffect, useState } from 'react';

export function useSongAudioMetadata(url) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!url) return;
    const audio = new Audio();
    let finished = false;
    function finish(status, duration) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      setResult({ url, status, duration });
    }
    const timeout = setTimeout(() => finish('unavailable'), 12000);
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
