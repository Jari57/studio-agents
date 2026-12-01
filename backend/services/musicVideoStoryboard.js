'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { downloadAudio } = require('./safeMediaDownload');
const { analyzeWavFile, ensurePcmWav } = require('./beatDetectionService');
const { getVideoMetadata, planMusicVideoCuts } = require('./videoCompositionService');

const FPS = 30;
const MAX_FRAMES = 240 * FPS;
const MAX_SHOT_FRAMES = 6 * FPS;
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const invalid = message => Object.assign(new Error(message), { status: 400 });

async function withVideoTemp(task) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-video-'));
  try { return await task(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

async function storyboardPreview({ audioUrl, lyrics }, logger) {
  return withVideoTemp(async dir => {
    const audio = path.join(dir, 'master.audio');
    await downloadAudio(audioUrl, audio);
    const meta = await getVideoMetadata(audio);
    if (!meta.audio || !Number.isFinite(meta.duration) || meta.duration < 1) throw invalid('Choose a playable master at least one second long.');
    const duration = Math.min(meta.duration, MAX_FRAMES / FPS);
    let beats = [];
    try {
      const analysis = analyzeWavFile(ensurePcmWav(audio, logger));
      if (analysis.source === 'detected') beats = analysis.beats;
    } catch (error) { logger?.warn('Storyboard will use timed cuts', { error: error.message }); }

    const sections = [...text(lyrics, 20000).matchAll(/^\s*\[(intro|verse(?: \d+)?|pre-chorus|chorus|hook|bridge|outro)[^\]]*\]/gim)]
      .map(match => match[1].replace(/^./, char => char.toUpperCase()));
    const form = sections.length > 1 ? sections : ['Intro', 'Verse', 'Hook', 'Outro'];
    const scenes = planMusicVideoCuts(duration, beats, duration > 6 ? 2 : 1);
    let start = 0;
    return {
      durationFrames: scenes.reduce((total, scene) => total + scene.frames, 0),
      timing: beats.length ? 'onsets' : 'timed',
      limited: meta.duration > duration,
      scenes: scenes.map(scene => {
        const midpoint = (start + scene.frames / 2) / (duration * FPS);
        start += scene.frames;
        const label = form[Math.min(form.length - 1, Math.floor(midpoint * form.length))];
        const framing = /intro|outro/i.test(label) ? 'Wide' : /hook|chorus/i.test(label) ? 'Close-up' : 'Medium';
        return { endFrame: start, label, framing, direction: '', source: scene.source };
      }),
    };
  });
}

function normalizeStoryboard(raw, { original = false } = {}) {
  if (!raw || !Array.isArray(raw.scenes) || raw.scenes.length < 1 || raw.scenes.length > 82
    || !Number.isInteger(raw.durationFrames) || raw.durationFrames < FPS || raw.durationFrames > MAX_FRAMES) {
    throw invalid('Preview the storyboard again before rendering.');
  }
  const sources = original ? [] : raw.sources;
  if (!Array.isArray(sources) || sources.length > 82 || sources.some(url => typeof url !== 'string')) {
    throw invalid('Saved source footage is unavailable.');
  }
  let start = 0;
  const scenes = raw.scenes.map((scene, i) => {
    const { endFrame } = scene || {};
    const frames = endFrame - start;
    if (!Number.isInteger(endFrame) || frames < FPS || frames > MAX_SHOT_FRAMES) throw invalid('Each scene must be one to six seconds long.');
    start = endFrame;
    const source = original ? i % Math.min(2, raw.scenes.length) : scene.source;
    if (!original && (!Number.isInteger(source) || !sources[source])) throw invalid('A source shot is missing.');
    const framing = ['Wide', 'Medium', 'Close-up'].includes(scene.framing) ? scene.framing : 'Medium';
    return { endFrame, frames, source, label: text(scene.label, 45) || 'Scene ' + (i + 1),
      framing, direction: text(scene.direction, 280) };
  });
  if (start !== raw.durationFrames) throw invalid('The storyboard must end with the soundtrack.');
  return { durationFrames: start, scenes, sources, look: text(raw.look, 400), referenceUrl: text(raw.referenceUrl, 4096) || null,
    timing: raw.timing === 'onsets' ? 'onsets' : 'timed', limited: raw.limited === true };
}

function scenePrompt(base, board, scenes) {
  const scene = scenes[0];
  const uses = scenes.map(item => item.label).filter((label, index, all) => all.indexOf(label) === index).join(', ');
  return [board.referenceUrl ? 'Maintain the artist’s face, skin tone, hair and wardrobe from the locked reference image.' : '',
    base, board.look && 'Consistent visual direction: ' + board.look, 'Song sections: ' + uses,
    'Camera framing: ' + scene.framing, scene.direction, 'Cinematic movement. No text, logos or graphics.']
    .filter(Boolean).join(' ').slice(0, 2000);
}

function compactStoryboard(board) {
  const used = [...new Set(board.scenes.map(scene => scene.source))];
  return { ...board, sources: used.map(source => board.sources[source]),
    scenes: board.scenes.map(({ frames, ...scene }) => ({ ...scene, source: used.indexOf(scene.source) })) };
}

function promoSettings(raw) {
  const start = Number(raw.start);
  const duration = Number(raw.duration);
  if (!Number.isFinite(start) || start < 0 || start > 239 || !Number.isFinite(duration) || duration < 1 || duration > 30) {
    throw invalid('Choose a start time and a clip between 1 and 30 seconds.');
  }
  const captions = text(raw.captions, 800).split(/\r?\n/).map(line => text(line, 90)).filter(Boolean).slice(0, 8);
  return { start, duration, captions };
}

module.exports = { withVideoTemp, storyboardPreview, normalizeStoryboard, scenePrompt, compactStoryboard, promoSettings };
