import React from 'react';
import { createRoot } from 'react-dom/client';
import ProducerCanvas from '../../src/components/studio/ProducerCanvas.jsx';

// A decoded two-second PCM file exercises actual browser media metadata.
function makeAudio(duration) {
  const rate = 8000;
  const bytes = new ArrayBuffer(44 + rate * 2 * duration);
  const wav = new DataView(bytes);
  const label = (offset, value) => {
    [...value].forEach((char, index) => wav.setUint8(offset + index, char.charCodeAt(0)));
  };
  label(0, 'RIFF');
  wav.setUint32(4, bytes.byteLength - 8, true);
  label(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  label(36, 'data');
  wav.setUint32(40, bytes.byteLength - 44, true);
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
}

{
  const audioUrl = makeAudio(2);
  const assets = [{ id: 'legacy', type: 'master', title: 'Legacy master', audioUrl }];
  if (new URL(import.meta.url).searchParams.has('comparison')) {
    assets.push({ id: 'full', type: 'master', title: 'Longer master', audioUrl: makeAudio(7) });
  }
  const mount = document.createElement('div');
  document.body.append(mount);
  createRoot(mount).render(React.createElement(ProducerCanvas, {
    project: { assets, mediaUrls: { mixedAudio: audioUrl } },
    session: { tracks: [] }, onPlayingChange() {},
  }));
}
