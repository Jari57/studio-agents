import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/components/studio/ProjectStudioOverview.jsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/components/studio/ProjectStudio.css', import.meta.url), 'utf8');

test('the canvas puts the master before assets and gives Visuals both media types', () => {
  assert.ok(source.indexOf('aria-label="Play current master"') < source.indexOf('project-studio-sections'));
  assert.match(source, /title="Cover art"[\s\S]*title="Music video"/);
  assert.match(source, /aria-label="Rename project"/);
  assert.match(styles, /grid-template-columns: auto minmax\(0, 1fr\) auto/);
  assert.match(styles, /overflow-wrap: anywhere/);
});

test('the canvas offers meaningful actions to a draft or interrupted production', () => {
  assert.match(source, /needsResume \? 'Resume production'/);
  assert.match(source, /'Continue song' : 'Create song'/);
  assert.match(source, /Add a project file/);
});
