import { newestProjectAssets, restoreProjectOutputs } from './projectRestore.mjs';

export function projectTakes(project) {
  if (!project) return [];
  const { media } = restoreProjectOutputs(project);
  const { performance } = project.songSession || {};
  const current = {
    id: 'current', label: 'Current project audio',
    vocal: media.vocals || media.lyricsVocal,
    accompaniment: media.audio,
    master: media.mixedAudio,
  };
  if (performance?.id && current.vocal && current.accompaniment && current.master && performance.vocalUrl === current.vocal &&
      performance.instrumentalUrl === current.accompaniment && performance.masterUrl === current.master) {
    current.label = 'Current matched take';
  }
  const groups = new Map();
  for (const asset of newestProjectAssets(project.assets)) {
    const id = asset.metadata?.performanceId;
    if (!id || !asset.audioUrl) continue;
    const role = asset.metadata.role || asset.type;
    const field = { vocal: 'vocal', beat: 'accompaniment', master: 'master' }[role];
    if (!field) continue;
    const take = groups.get(id) || { id, label: asset.title, createdAt: asset.createdAt };
    take[field] ||= field === 'vocal' ? asset.vocalUrl || asset.audioUrl : asset.audioUrl;
    groups.set(id, take);
  }
  const currentExists = current.vocal || current.accompaniment || current.master;
  const history = [...groups.values()].filter(take => take.vocal && take.accompaniment && take.master &&
    !(take.vocal === current.vocal && take.accompaniment === current.accompaniment && take.master === current.master));
  return currentExists ? [current, ...history] : history;
}
