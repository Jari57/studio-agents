const extensions = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };

export function exportExtension(blob, url) {
  const mime = String(blob.type || '').split(';')[0].toLowerCase();
  if (extensions[mime]) return extensions[mime];
  const suffix = String(url || '').split(/[?#]/)[0].match(/\.(mp3|wav|flac|ogg|m4a|png|jpg|jpeg|webp|mp4|webm)$/i)?.[1];
  return suffix?.toLowerCase() || 'bin';
}

export async function readExportMedia(url, fetcher = fetch) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  if (!blob.size) throw new Error('Empty file');
  if (/^(text\/|application\/json)/i.test(blob.type)) throw new Error('The URL did not return media');
  return blob;
}

export async function downloadVerifiedMedia(url, baseName) {
  const blob = await readExportMedia(url);
  const name = `${String(baseName).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 140)}.${exportExtension(blob, url)}`;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = objectUrl; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return name;
}

export async function collectProjectExport(media, baseName, fetcher = fetch) {
  const requested = Object.entries(media).filter(([, url]) => Boolean(url));
  const results = await Promise.all(requested.map(async ([role, url]) => {
    try {
      const blob = await readExportMedia(url, fetcher);
      return { role, name: `${baseName} - ${role}.${exportExtension(blob, url)}`, blob, status: 'exported' };
    } catch (error) {
      return { role, status: 'failed', error: error.message };
    }
  }));
  const failed = results.filter(item => item.status === 'failed');
  if (failed.length) {
    const error = new Error(`Export stopped: ${failed.map(item => item.role).join(', ')} could not be retrieved. No partial ZIP was downloaded.`);
    error.failedFiles = failed;
    throw error;
  }
  return {
    assets: results,
    manifest: { version: 1, exportedAt: new Date().toISOString(), status: 'complete',
      files: results.map(({ blob, ...item }) => ({ ...item, mimeType: blob.type || 'unknown', bytes: blob.size })),
      fidelity: 'Original downloaded formats retained. Compressed sources are not lossless originals.',
      timing: 'Source timing retained; alignment must be auditioned.' },
  };
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadStudioProject(kind, { backendUrl, headers, projectName, bpm, masterUrl, beatUrl, vocalsUrl, cover, video, lyrics }) {
  const name = String(projectName || '').replace(/[^a-zA-Z0-9 ._-]/g, '_').trim().slice(0, 60) || 'Studio Project';
  if (kind === 'master' || kind === 'stems') {
    const response = await fetch(backendUrl + '/api/export-stems-zip', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectName: name, bpm, masterUrl, ...(kind === 'stems' ? { beatUrl, vocalsUrl } : {}) }),
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || 'Audio export failed (' + response.status + ').');
    }
    const archive = await response.blob();
    if (!archive.size || !/application\/zip/i.test(archive.type)) throw new Error('The audio export did not return a valid archive.');
    if (kind === 'master') {
      const { unzipSync } = await import('fflate');
      const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
      const wav = entries[name + ' - Master Mix.wav'];
      if (!wav?.length) throw new Error('The exported archive is missing the master WAV.');
      downloadBlob(new Blob([wav], { type: 'audio/wav' }), name + ' - Master.wav');
    } else {
      downloadBlob(archive, name + ' - Stems Pack.zip');
    }
    return response.headers.get('X-Studio-Stem-Alignment');
  }

  const bundle = await collectProjectExport({
    'Master Mix': masterUrl, Accompaniment: beatUrl, Vocals: vocalsUrl, 'Cover Art': cover, 'Music Video': video,
  }, name);
  const { zipSync, strToU8 } = await import('fflate');
  const entries = {};
  for (const { name: filename, blob } of bundle.assets) {
    entries[filename] = new Uint8Array(await blob.arrayBuffer());
  }
  if (lyrics) {
    const filename = name + ' - Lyrics.txt';
    entries[filename] = strToU8(lyrics);
    bundle.manifest.files.push({ name: filename, mimeType: 'text/plain', bytes: entries[filename].length, status: 'exported' });
  }
  entries['manifest.json'] = strToU8(JSON.stringify({ ...bundle.manifest, project: projectName || name, bpm }, null, 2));
  downloadBlob(new Blob([zipSync(entries, { level: 0 })], { type: 'application/zip' }), name + ' - Full Package.zip');
  return null;
}
