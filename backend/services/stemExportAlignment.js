const SAMPLE_RATE = 44100;
const FRAME_BYTES = 6; // Stereo, signed 24-bit PCM.
const MAX_LAG = Math.round(SAMPLE_RATE * 0.075);
const WINDOW_COUNT = 5;

function readPcm(wav) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return null;
  let hasFormat = false;
  for (let chunk = 12; chunk + 8 <= wav.length;) {
    const name = wav.toString('ascii', chunk, chunk + 4);
    const size = wav.readUInt32LE(chunk + 4);
    const start = chunk + 8;
    if (start + size > wav.length) return null;
    if (name === 'fmt ' && size >= 16) {
      const format = wav.readUInt16LE(start);
      const isPcm = format === 1 || (format === 0xfffe && size >= 40 && wav.readUInt16LE(start + 24) === 1);
      hasFormat = isPcm && wav.readUInt16LE(start + 2) === 2 &&
        wav.readUInt32LE(start + 4) === SAMPLE_RATE && wav.readUInt16LE(start + 12) === FRAME_BYTES &&
        wav.readUInt16LE(start + 14) === 24;
    }
    if (name === 'data') {
      return hasFormat && size % FRAME_BYTES === 0 ? { wav, start, frames: size / FRAME_BYTES } : null;
    }
    chunk = start + size + (size % 2);
  }
  return null;
}

function monoSample({ wav, start }, frame) {
  const offset = start + frame * FRAME_BYTES;
  return (wav.readIntLE(offset, 3) + wav.readIntLE(offset + 3, 3)) / 16777216;
}

function windowLag(master, beat, vocal, start, frames, emphasizeTransients = false) {
  const sample = emphasizeTransients
    ? (pcm, frame) => monoSample(pcm, frame) - monoSample(pcm, frame - 4)
    : monoSample;
  // Compare a sparse waveform from the master to every possible sample delay.
  // The search is bounded, even when the source audio is several minutes long.
  const stride = emphasizeTransients ? 11 : Math.floor(frames / 384);
  const reference = new Float32Array(Math.ceil(frames / stride));
  const mixture = new Float32Array(frames + 2 * MAX_LAG);
  let referencePower = 0;
  for (let i = 0; i < reference.length; i++) {
    const value = sample(master, start + i * stride);
    reference[i] = value;
    referencePower += value * value;
  }
  if (referencePower / reference.length < (emphasizeTransients ? 0.0000001 : 0.00001)) return null;
  for (let i = 0; i < mixture.length; i++) {
    const frame = start - MAX_LAG + i;
    mixture[i] = sample(beat, frame) + sample(vocal, frame);
  }

  const scores = new Float32Array(2 * MAX_LAG + 1);
  let best = -1;
  let bestIndex = MAX_LAG;
  for (let index = 0; index < scores.length; index++) {
    let power = 0;
    let cross = 0;
    for (let i = 0, sample = index; i < reference.length; i++, sample += stride) {
      const value = mixture[sample];
      power += value * value;
      cross += reference[i] * value;
    }
    const score = power ? cross / Math.sqrt(referencePower * power) : 0;
    scores[index] = score;
    if (score > best) {
      best = score;
      bestIndex = index;
    }
  }

  if (best < (emphasizeTransients ? 0.82 : 0.9)) return null;
  // A repeating tone or loop can match at multiple delays. Require a distinct
  // peak rather than trimming according to whichever candidate won by noise.
  for (let index = 0; index < scores.length; index++) {
    if (Math.abs(index - bestIndex) > 48 && scores[index] > best - (emphasizeTransients ? 0.12 : 0.035)) return null;
  }
  return bestIndex - MAX_LAG;
}

function hasQuietLeadIn({ wav, start }, frames) {
  // Leave meaningful audio intact if the samples we would trim contain a sound.
  for (let offset = start; offset < start + frames * FRAME_BYTES; offset += 3) {
    if (Math.abs(wav.readIntLE(offset, 3)) > 83886) return false;
  }
  return true;
}

function shiftWave({ wav, start, frames }, lag) {
  const end = start + frames * FRAME_BYTES;
  const prefix = Buffer.from(wav.subarray(0, start));
  const dataBytes = (frames - lag) * FRAME_BYTES;
  prefix.writeUInt32LE(wav.length - lag * FRAME_BYTES - 8, 4);
  prefix.writeUInt32LE(dataBytes, start - 4);
  const audio = lag > 0 ? [wav.subarray(start + lag * FRAME_BYTES, end)] :
    [Buffer.alloc(-lag * FRAME_BYTES), wav.subarray(start, end)];
  return Buffer.concat([prefix, ...audio, wav.subarray(end)]);
}

function sharedLag(master, beat, vocal, emphasizeTransients = false) {
  // Older rendered masters can have different levels or EQ. Their sharp
  // waveform features still provide timing evidence when the full waveform
  // is inconclusive. Require more independent windows for this fallback.
  const windowCount = emphasizeTransients ? 11 : WINDOW_COUNT;
  const preRoll = emphasizeTransients ? 4 : 0;
  const usable = Math.min(master.frames, beat.frames, vocal.frames) - 2 * MAX_LAG - preRoll;
  const frames = Math.min(Math.floor(SAMPLE_RATE * (emphasizeTransients ? 0.35 : 0.75)), Math.floor(usable / windowCount));
  if (frames < SAMPLE_RATE / 5) return null;
  const delays = [];
  for (let i = 0; i < windowCount; i++) {
    const portion = (i + (emphasizeTransients ? 0.5 : 0)) / (emphasizeTransients ? windowCount : windowCount - 1);
    const start = MAX_LAG + preRoll + Math.floor(portion * (usable - frames));
    const lag = windowLag(master, beat, vocal, start, frames, emphasizeTransients);
    if (lag !== null) delays.push(lag);
  }
  if (delays.length < (emphasizeTransients ? 8 : 2)) return null;
  delays.sort((a, b) => a - b);
  const lag = delays[Math.floor(delays.length / 2)];
  if (delays.at(-1) - delays[0] > 8) return null;
  if (emphasizeTransients && Math.abs(lag) > Math.round(SAMPLE_RATE * 0.020)) return null;
  return lag;
}

function alignStemsForExport(masterWav, beatWav, vocalWav) {
  const unchanged = { status: 'unverified', beat: beatWav, vocal: vocalWav };
  const [master, beat, vocal] = [masterWav, beatWav, vocalWav].map(readPcm);
  if (!master || !beat || !vocal) return unchanged;
  const lag = sharedLag(master, beat, vocal) ?? sharedLag(master, beat, vocal, true);
  if (lag === null) return unchanged;
  if (Math.abs(lag) <= 2) return { ...unchanged, status: 'already-aligned' };
  if (lag > 0 && (!hasQuietLeadIn(beat, lag) || !hasQuietLeadIn(vocal, lag))) return unchanged;
  return {
    status: 'corrected',
    stemDelaySamples: lag,
    stemDelayMs: Math.round(lag * 100000 / SAMPLE_RATE) / 100,
    beat: shiftWave(beat, lag),
    vocal: shiftWave(vocal, lag),
  };
}

module.exports = { alignStemsForExport };
