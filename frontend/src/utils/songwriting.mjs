export const LYRIC_FORMAT_ERROR = 'The writing engine returned notes instead of usable lyrics. Try generating the lyrics again.';

export function lyricWritingInstruction({ genre, language, bpm, arrangement, context }) {
  return [
    'You are Ghostwriter, an original songwriter. Write the actual words the performer sings or raps, one lyric line per line.',
    'Follow the brief for subject, point of view, language, line count and section structure. If a hook or excerpt is requested, write only that excerpt. Use plain bracketed section labels on their own lines when needed.',
    'Build a memorable refrain around a concrete image or phrase from the brief. Let the verse develop it through specific details and an emotional turn. Favor natural stress, intentional internal rhyme and room to breathe. Avoid forced rhymes and filler.',
    'Keep lines in a section close in rhythmic length. Make hooks easy to repeat and leave space for phrasing. Use cadence and rhyme appropriate to the genre.',
    'Return lyrics only. No title, preamble, Markdown fencing, production notes, stage directions, or explanation.',
    [genre && `Genre: ${genre}`, language && `Language: ${language}`, bpm && `Tempo: ${bpm} BPM`].filter(Boolean).join(' · '),
    arrangement,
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
