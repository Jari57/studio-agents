import React, { useEffect, useRef, useState } from 'react';

const MAX_SECONDS = 30;
const MIN_SECONDS = 16;
const FORMATS = [
  ['audio/mp4', 'm4a'],
  ['audio/webm;codecs=opus', 'webm'],
  ['audio/ogg;codecs=opus', 'ogg'],
];

function release(session) {
  clearInterval(session.timer);
  clearTimeout(session.limit);
  session.stream?.getTracks().forEach(track => track.stop());
}

export default function VoiceSampleRecorder({ disabled, onFile, onError, onActiveChange, minSeconds = MIN_SECONDS, maxSeconds = MAX_SECONDS }) {
  const active = useRef(null);
  const [state, setState] = useState('idle');
  const [seconds, setSeconds] = useState(0);
  const supported = typeof MediaRecorder === 'function' && Boolean(navigator.mediaDevices?.getUserMedia);

  useEffect(() => () => {
    const session = active.current;
    active.current = null;
    if (session) release(session);
  }, []);

  function cancel() {
    const session = active.current;
    active.current = null;
    if (session) release(session);
    onActiveChange(false);
    setState('idle');
  }

  async function record() {
    if (active.current) return;
    const session = {};
    active.current = session;
    onActiveChange(true);
    setState('asking');
    setSeconds(0);
    const finish = () => {
      if (active.current !== session) return false;
      active.current = null;
      release(session);
      onActiveChange(false);
      setState('idle');
      return true;
    };
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (active.current !== session) {
        release(session);
        return;
      }
      const preferred = FORMATS.find(([mime]) => MediaRecorder.isTypeSupported?.(mime));
      const recorder = new MediaRecorder(session.stream, preferred ? { mimeType: preferred[0] } : undefined);
      session.recorder = recorder;
      const chunks = [];
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onerror = () => {
        if (finish()) onError('Recording stopped unexpectedly. Try again or upload a sample.');
      };
      recorder.onstop = () => {
        if (!finish()) return;
        const type = recorder.mimeType || chunks[0]?.type;
        const extension = FORMATS.find(([mime]) => type?.startsWith(mime.split(';')[0]))?.[1];
        if (!chunks.length || !extension) {
          onError('No usable recording was captured. Try again or upload an MP3 or WAV.');
          return;
        }
        onFile(new File(chunks, `My voice sample.${extension}`, { type }));
      };
      recorder.start();
      const started = performance.now();
      setState('recording');
      session.timer = setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 250);
      session.limit = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, maxSeconds * 1000);
    } catch (error) {
      if (!finish()) return;
      onError(error.name === 'NotAllowedError'
        ? 'Microphone access is blocked. Allow it in your browser or upload a sample.'
        : 'The microphone could not start. Check your input device or upload a sample.');
    }
  }

  if (!supported) return <p>Microphone recording is unavailable here. Upload a recording instead.</p>;
  return <div className="voice-sample-recorder">
    {state === 'recording'
      ? <button type="button" disabled={seconds < minSeconds} onClick={() => {
          if (active.current?.recorder?.state === 'recording') active.current.recorder.stop();
        }}>Stop recording</button>
      : <button type="button" onClick={record} disabled={disabled || state === 'asking'}>
          {state === 'asking' ? 'Waiting for microphone…' : 'Record sample'}
        </button>}
    {state === 'recording' && <span role="timer" aria-label="Recording duration">{seconds} / {maxSeconds} sec</span>}
    {state !== 'idle' && <button type="button" onClick={cancel}>Cancel recording</button>}
  </div>;
}
