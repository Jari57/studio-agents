export const LYRIC_FORMAT_ERROR = 'The writing engine returned notes instead of usable lyrics. Try generating the lyrics again.';

export function lyricWritingInstruction({ genre, language, bpm, arrangement, context, performance, previousLyrics }) {
  return [
    'You are Ghostwriter, an original songwriter. Write the actual words the performer sings or raps, one lyric line per line.',
    'Follow the brief for subject, point of view, language, line count and section structure. If a hook or excerpt is requested, write only that excerpt. Use plain bracketed section labels on their own lines when needed.',
    'Build a memorable refrain around a concrete image or phrase from the brief. Let the verse develop it through specific details and an emotional turn. Favor natural stress, intentional internal rhyme and room to breathe. Avoid forced rhymes and filler.',
    'Keep lines in a section close in rhythmic length. Make hooks easy to repeat and leave space for phrasing. Use cadence and rhyme appropriate to the genre.',
    'Match the lyrical stresses to the groove and reserve a stronger melodic or rhythmic shape for the hook. Choose details rooted in this story and avoid stock phrases or generic scene-setting.',
    performance && 'Phrasing for this take, secondary to the artist brief: ' + performance,
    'Return lyrics only. No title, preamble, Markdown fencing, production notes, stage directions, or explanation.',
    [genre && `Genre: ${genre}`, language && `Language: ${language}`, bpm && `Tempo: ${bpm} BPM`].filter(Boolean).join(' · '),
    arrangement,
    previousLyrics && `Previous draft to avoid repeating. Keep the premise, write a new refrain and verse phrasing:\n${String(previousLyrics).slice(0, 800)}`,
    context && `Existing lyrics for continuity, when relevant to the brief:\n${String(context).slice(0, 1500)}`,
  ].filter(Boolean).join('\n');
}

export function readGeneratedLyrics(output) {
  if (typeof output !== 'string') return null;
  const lyrics = output.trim().replace(/^```[^\r\n]*\r?\n|\r?\n```$/g, '').trim();
  const lines = lyrics.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const performed = lines.filter(line => !/^\[[^\]]+\]$/.test(line));
  if (!performed.length || performed.some(line =>
    /^(?:#{1,6}\s|[-*]\s|(?:\*\*)?(?:title|vocals?|instrumentation|production notes?|tempo|lyrical core|style)\s*:|here(?:'s| are)\b.*\b(?:lyrics|hook|verse)|this (?:\d+-line )?(?:hook|song|verse|chorus) (?:evokes|describes|explores|captures)\b)/i.test(line)
  )) return null;
  if (performed.length === 1 && performed[0].split(/\s+/).length > 18) return null;
  return lyrics;
}

const performancePlans = [
  {
    id: 'pickup',
    lyrics: 'Open on a physical detail in motion. Use short pickup phrases and clear rests, then open the hook up with longer words and vowels.',
    music: 'Warm, close lead. Start phrases before the downbeat, then leave space after each line. Drums answer the gaps with short fills; hold the bass under the longer hook.',
  },
  {
    id: 'back-pocket',
    lyrics: 'Build the verse around two concrete details from the setting. Use compact lines with internal rhyme and an open space after each pair. Give the hook a clear emotional turn.',
    music: 'Low, relaxed tone slightly behind the beat. Keep the verse sparse and grounded. Let the bass and snare mark the pocket; lift the hook with a brighter melody and fuller chords.',
  },
  {
    id: 'contrast',
    lyrics: 'Build the verse around a tension specific to the story. Alternate a short line and a longer reply. Give the hook a concise refrain whose meaning changes as the song develops.',
    music: 'Alternate clipped entries with long, flowing phrase endings. Let the groove thin under the longer reply. Widen the hook with fuller chords and an answering instrumental motif.',
  },
  {
    id: 'syncopation',
    lyrics: 'Choose an unusual but natural phrase as the hook. Place the strongest words at different points in the verse and leave a beat of space before each refrain.',
    music: 'Bright, lightly syncopated lead. Accent unexpected syllables, resolve the hook on firm beats, and make percussion answer the phrasing. Use short stops at transitions.',
  },
  {
    id: 'slow-build',
    lyrics: 'Begin with a specific scene, then change the emotional stakes in the second verse. Use conversational first lines and longer endings as the hook approaches.',
    music: 'Start restrained with breath and space. Build vocal intensity section by section. Keep the first verse beat lean, add percussion and moving bass later, then strip back for the final hook entry.',
  },
  {
    id: 'two-part',
    lyrics: 'Set up small call-and-answer pairs in the verse. Use a tight repeating hook and change the reply line as the story progresses.',
    music: 'Use two different phrase lengths in call-and-answer. Give the lead a focused, resonant tone; let a rhythmic instrumental reply carry the response and keep the drums clear of the lyric.',
  },
];

export function songPerformancePlan(key, { savedId, previousId } = {}) {
  const saved = performancePlans.find(plan => plan.id === savedId);
  if (saved) return saved;
  let hash = 0;
  for (const character of String(key)) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  const index = hash % performancePlans.length;
  return performancePlans[index].id === previousId ? performancePlans[(index + 1) % performancePlans.length] : performancePlans[index];
}

export function songsRepeatLyrics(lyrics, previousLyrics) {
  const tokens = text => String(text || '').toLowerCase().replace(/^\s*\[[^\]\r\n]+\]\s*$/gm, ' ')
    .match(/[\p{L}\p{N}]+/gu)?.join(' ');
  return Boolean(previousLyrics && tokens(lyrics) && tokens(lyrics) === tokens(previousLyrics));
}
