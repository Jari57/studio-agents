import React, { useEffect, useRef, useState } from 'react';

const FORMATS = [
  ['audio/mp4', 'm4a'],
  ['audio/webm;codecs=opus', 'webm'],
  ['audio/ogg;codecs=opus', 'ogg'],
];

const SILENCE_FLOOR = 0.0001;

async function recordedSound(file, context) {
  if (!context?.decodeAudioData) return null;
  let timeout;
  try {
    const audio = await Promise.race([
      file.arrayBuffer().then(bytes => context.decodeAudioData(bytes)),
      new Promise(resolve => { timeout = setTimeout(() => resolve(null), 2500); }),
    ]);
    if (!audio) return null;
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      let audible = 0;
      for (const sample of samples) if (Math.abs(sample) > SILENCE_FLOOR) audible++;
      if (audible >= samples.length * 0.01 && audible > 0) return true;
    }
    return false;
  } catch {
    return null; // Some browsers can play a recorder format that Web Audio cannot decode.
  } finally {
    clearTimeout(timeout);
  }
}

function release(session) {
  clearInterval(session.meter);
  clearInterval(session.timer);
  clearTimeout(session.limit);
  session.stream?.getTracks().forEach(track => track.stop());
  session.context?.close().catch(() => {});
}

export default function VoiceSampleRecorder({ disabled, hasTake, onFile, onError, onActiveChange, minSeconds = 16, maxSeconds = 30 }) {
  const active = useRef(null);
  const [state, setState] = useState('idle');
  const [peak, setPeak] = useState(null);
  const [inputMuted, setInputMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [inputs, setInputs] = useState([]);
  const [inputId, setInputId] = useState('');
  const [inputLabel, setInputLabel] = useState('');
  const supported = typeof MediaRecorder === 'function' && Boolean(globalThis.navigator?.mediaDevices?.getUserMedia);

  useEffect(() => () => {
    const session = active.current;
    active.current = null;
    if (session) release(session);
  }, []);

  function finish(session) {
    if (!session || active.current !== session) return false;
    active.current = null;
    release(session);
    onActiveChange(false);
    setState('idle');
    return true;
  }

  async function openMicrophone() {
    if (active.current) return;
    const session = {};
    active.current = session;
    onError('');
    onActiveChange(true);
    setState('asking');
    setPeak(null);
    setInputMuted(false);
    setSeconds(0);
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (Context) {
        try {
          session.context = new Context();
          session.context.resume().catch(() => {});
        } catch { /* Device capture can still work without Web Audio. */ }
      }
      // Let the browser use its normal microphone processing and routing.
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: inputId ? { deviceId: { exact: inputId } } : true });
      if (active.current !== session) {
        session.stream.getTracks().forEach(track => track.stop());
        return;
      }
      const mic = session.stream.getAudioTracks()[0];
      if (!mic || mic.readyState !== 'live') {
        if (finish(session)) onError('No active microphone was found. Check your device or upload audio.');
        return;
      }
      setInputLabel(mic.label || '');
      navigator.mediaDevices.enumerateDevices?.().then(devices => {
        if (active.current === session) setInputs(devices.filter(device => device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default'));
      }).catch(() => {});
      setInputMuted(mic.muted || !mic.enabled);
      const checkMute = () => { if (active.current === session) setInputMuted(mic.muted || !mic.enabled); };
      mic.addEventListener('mute', checkMute);
      mic.addEventListener('unmute', checkMute);
      const context = session.context;
      if (context) {
        try {
          const source = context.createMediaStreamSource(session.stream);
          const analyser = context.createAnalyser();
          const silentOutput = context.createGain();
          silentOutput.gain.value = 0;
          source.connect(analyser);
          // Keep metering active without feeding the microphone back to the speakers.
          analyser.connect(silentOutput).connect(context.destination);
          if (context.state === 'suspended') context.resume().catch(() => {});
          const frame = new Float32Array(analyser.fftSize);
          session.meter = setInterval(() => {
            if (context.state !== 'running') { setPeak(null); return; }
            analyser.getFloatTimeDomainData(frame);
            let amplitude = 0;
            for (const sample of frame) {
              amplitude = Math.max(amplitude, Math.abs(sample));
            }
            setPeak(previous => Math.max(Math.min(100, Math.round(amplitude * 100)), Math.round((previous ?? 0) * .78)));
          }, 100);
        } catch { /* Use the original microphone stream if monitoring cannot start. */ }
      }
      for (const track of session.stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (finish(session)) onError('The microphone disconnected. Reconnect it or upload a recording.');
        }, { once: true });
      }
      startRecording(session);
    } catch (error) {
      if (!finish(session)) return;
      if (inputId && ['OverconstrainedError', 'NotFoundError'].includes(error.name)) {
        setInputId('');
        onError('The selected microphone is unavailable. Studio switched back to the default input. Try recording again.');
        return;
      }
      onError(error.name === 'NotAllowedError'
        ? 'Microphone access is blocked. Allow it in your browser or upload a recording.'
        : 'The microphone could not start. Check your input device or upload a recording.');
    }
  }

  function startRecording(session) {
    if (!session || active.current !== session || session.recorder) return;
    try {
      const preferred = FORMATS.find(([mime]) => MediaRecorder.isTypeSupported?.(mime));
      const recorder = new MediaRecorder(session.stream, preferred ? { mimeType: preferred[0] } : undefined);
      session.recorder = recorder;
      const chunks = [];
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onerror = () => {
        if (finish(session)) onError('Recording stopped unexpectedly. Try again or upload a sample.');
      };
      recorder.onstop = async () => {
        if (active.current !== session) return;
        clearInterval(session.meter);
        clearInterval(session.timer);
        clearTimeout(session.limit);
        session.stream.getTracks().forEach(track => track.stop());
        const type = recorder.mimeType || chunks[0]?.type;
        const extension = FORMATS.find(([mime]) => type?.startsWith(mime.split(';')[0]))?.[1];
        if (!chunks.length || !extension) {
          if (finish(session)) onError('No usable recording was captured. Try again or upload an MP3 or WAV.');
          return;
        }
        const file = new File(chunks, `My voice sample.${extension}`, { type });
        const hasSound = await recordedSound(file, session.context);
        if (!finish(session)) return;
        onFile(file, {
          recorded: true, duration: (session.stoppedAt - session.startedAt) / 1000,
          soundUnverified: hasSound === null,
          soundSilent: hasSound === false,
        });
      };
      recorder.start();
      session.startedAt = performance.now();
      setState('recording');
      session.timer = setInterval(() => setSeconds(Math.floor((performance.now() - session.startedAt) / 1000)), 200);
      session.limit = setTimeout(stopRecording, maxSeconds * 1000);
    } catch {
      if (finish(session)) onError('Recording could not start. Try again or upload an MP3 or WAV.');
    }
  }

  function stopRecording() {
    const session = active.current;
    if (session?.recorder?.state !== 'recording') return;
    session.stoppedAt = performance.now();
    session.recorder.stop();
    setState('finishing');
  }

  if (!supported) return <p>Microphone recording is unavailable here. Upload a recording instead.</p>;
  const level = inputMuted ? 'The microphone is muted or paused. Check your input.'
    : peak === null ? (seconds < 2 ? 'Checking microphone sound…' : 'Sound level unavailable. Listen back to check the recording.')
    : peak >= 98 ? 'Too loud. Move a little farther from the mic.'
    : peak >= 1 ? 'Sound detected. Keep going.'
    : 'No sound detected. Speak closer or check your microphone.';
  return <div className="voice-sample-recorder">
    {state === 'idle' && inputs.length > 0 && <label>Microphone
      <select value={inputId} disabled={disabled} onChange={event => setInputId(event.target.value)}>
        <option value="">Browser default</option>
        {inputs.map((input, index) => <option key={input.deviceId} value={input.deviceId}>{input.label || `Microphone ${index + 1}`}</option>)}
      </select>
    </label>}
    {inputLabel && state === 'recording' && <p>Recording from {inputLabel}</p>}
    {inputLabel && state === 'idle' && hasTake && <p>Last recording used {inputLabel}.</p>}
    {state === 'recording' && <p className="voice-mic-feedback" data-overload={inputMuted || (peak !== null && peak >= 98)}>{level}</p>}
    <div className="voice-recorder-actions">
      {state === 'recording' ? <>
        <button type="button" disabled={seconds < minSeconds} onClick={stopRecording}>Stop recording</button>
        <span role="timer" aria-label="Recording duration">{seconds}s · {seconds < minSeconds ? `Record at least ${minSeconds}s` : `Stops at ${maxSeconds}s`}</span>
      </> : <button type="button" className={state === 'idle' && hasTake ? undefined : 'voice-primary'}
        onClick={openMicrophone}
        disabled={disabled || state === 'asking' || state === 'finishing'}>
        {{ idle: hasTake ? 'Redo recording' : 'Record voice sample', asking: 'Waiting for microphone…', finishing: 'Checking the recording…' }[state]}
      </button>}
      {state !== 'idle' && state !== 'finishing' && <button type="button" onClick={() => finish(active.current)}>
        {state === 'recording' ? 'Discard new take' : 'Cancel'}
      </button>}
    </div>
  </div>;
}
