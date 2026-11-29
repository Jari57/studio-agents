import { keptProjectAssets, newestProjectAssets, restoreProjectOutputs } from './projectRestore.mjs';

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
  for (const asset of newestProjectAssets(keptProjectAssets(project))) {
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

export function removeEarlierProjectTake(project, id) {
  const takes = projectTakes(project);
  const take = id !== 'current' && !Object.hasOwn(Object.prototype, id) && takes.find(item => item.id === id);
  if (!take) throw new Error('This take is no longer available to remove.');
  const { media } = restoreProjectOutputs(project);
  const assets = project.assets.filter(asset => asset?.metadata?.performanceId === id);
  const tracks = Array.isArray(project.sessionState?.tracks) ? project.sessionState.tracks : [];
  const currentUrls = new Set([media.audio, media.vocals, media.lyricsVocal, media.mixedAudio,
    project.sessionState?.vocal?.audioUrl, project.sessionState?.audio?.audioUrl,
    ...tracks.map(track => track?.url)].filter(Boolean));
  const mixerAssetIds = new Set(tracks.map(track => track?.assetId).filter(Boolean));
  if (project.songSession?.performance?.id === id ||
      assets.some(asset => currentUrls.has(asset.audioUrl) || currentUrls.has(asset.vocalUrl) || mixerAssetIds.has(asset.id))) {
    throw new Error('This take is in use in the current song or mixer. Remove it from the mix first.');
  }
  const updated = { ...project, removedTakeIds: { ...project.removedTakeIds, [id]: true } };
  return { ...updated, assets: keptProjectAssets(updated) };
}
