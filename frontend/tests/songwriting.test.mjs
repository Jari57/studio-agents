import assert from 'node:assert/strict';
import test from 'node:test';
import { lyricWritingInstruction, readGeneratedLyrics } from '../src/utils/songwriting.mjs';

test('Ghostwriter asks for performed words and follows a short excerpt request', () => {
  const instruction = lyricWritingInstruction({ genre: 'hip-hop', language: 'English', bpm: 92 });
  assert.match(instruction, /actual words the performer sings or raps/);
  assert.match(instruction, /line count/);
  assert.match(instruction, /92 BPM/);
});

test('rejects the production-note response and keeps lyric formatting', () => {
  assert.equal(readGeneratedLyrics('This 4-line hook evokes urban dawn. Vocals: a gravelly baritone. Instrumentation: Rhodes pads.'), null);
  assert.equal(readGeneratedLyrics('[Hook]\nVocals: a close-mic singer\nInstrumentation: bass and drums'), null);
  assert.equal(readGeneratedLyrics('[Hook]'), null);
  const hook = '[Hook]\nDay breaks over the BQE\nFerry horn calling me\nKeys in my hand, feet on the street\nFirst light keeping time with me';
  assert.equal(readGeneratedLyrics(hook), hook);
  assert.equal(readGeneratedLyrics('Si amanece, canto'), 'Si amanece, canto');
});
