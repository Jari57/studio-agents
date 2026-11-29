import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/components/studio/DashboardView.jsx', import.meta.url), 'utf8');
const studioSource = readFileSync(new URL('../src/components/StudioView.jsx', import.meta.url), 'utf8');
const orchestratorSource = readFileSync(new URL('../src/components/StudioOrchestratorV2.jsx', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');

test('My Studio has one primary song launcher and keeps the manual project path', () => {
  assert.equal((source.match(/onClick=\{onCreateSong\}/g) || []).length, 1);
  assert.match(source, />\s*Create a song\s*<\/button>/);
  assert.match(source, /label: 'New Project'/);
  assert.match(studioSource, /onCreateSong=\{openFreshOrchestrator\}/);
});

test('Studio and Orchestrator skip automatic prompts and the tour stays available on demand', () => {
  assert.doesNotMatch(studioSource + orchestratorSource, /<StudioOnboarding|setShowOnboarding/);
  assert.equal((appSource.match(/setStartTour\(true\)/g) || []).length, 1);
  assert.match(appSource, /const handleStartTour = \(\) => \{[\s\S]*?setStartTour\(true\)/);
  assert.match(source, /onClick=\{onOpenTour\}/);
});
