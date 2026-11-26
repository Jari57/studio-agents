export function songAudioIssue(metadata, { minDuration = 3 } = {}) {
  if (!metadata || metadata.status === 'checking') return 'Checking audio…';
  if (metadata.status === 'unavailable' || !Number.isFinite(metadata.duration)) return 'Audio could not be verified.';
  if (metadata.duration < minDuration) return 'This clip is too short to count as a song output.';
  return '';
}

export function deliveryReadiness(outputs = {}, media = {}, selectedAgents = {}, includeVocals = false, audioReview = {}) {
  const selected = ['lyrics', 'audio', 'visual', 'video'].filter(key => selectedAgents[key]);
  if (includeVocals && selectedAgents.lyrics) selected.push('vocals');
  if (includeVocals && selectedAgents.lyrics && selectedAgents.audio) selected.push('master');
  const ready = { lyrics: Boolean(outputs.lyrics?.trim()), audio: Boolean(media.audio), visual: Boolean(media.image), video: Boolean(media.video),
    vocals: Boolean(media.vocals || media.lyricsVocal) && !audioReview.vocalIssue,
    master: Boolean(media.mixedAudio) && !audioReview.masterIssue };
  const completed = selected.filter(key => ready[key]).length;
  return { selected, ready, completed, complete: selected.length > 0 && completed === selected.length };
}
