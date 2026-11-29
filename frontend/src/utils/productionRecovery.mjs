// Account authorization belongs to the API. Within that account, a job may
// restore only into its linked project or the project created using that job's ID.
export function productionJobMatchesProject(job, projectId) {
  if (!job || typeof job !== 'object') return false;
  if (job.projectId) return job.projectId === projectId;
  return !projectId || job.id === projectId;
}

export function recoveredProductionSummary(steps = []) {
  return {
    completed: steps.filter(step => step.status === 'done').length,
    waiting: steps.filter(step => ['pending', 'active'].includes(step.status)).length,
    failures: steps.filter(step => step.status === 'error'),
  };
}

export function packageSoundtrack(media, requiresFinalMix) {
  return media.mixedAudio || (requiresFinalMix ? null : media.audio) || null;
}

export function restoreProductionSteps(steps = [], media = {}) {
  const available = {
    'beat-audio': media.audio, image: media.image, vocals: media.vocals || media.lyricsVocal,
    video: media.video, mux: media.video, final: media.mixedAudio,
  };
  return steps.map(step => step.status === 'done' && Object.hasOwn(available, step.id) && !available[step.id]
    ? { ...step, status: 'pending', startTime: null, endTime: null }
    : step);
}
