import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/components/StudioView.jsx', import.meta.url), 'utf8');

test('explicit top-level routes do not restore a stale saved agent workspace', () => {
  assert.match(
    source,
    /if \(agent\) return agent;[\s\S]*?return null;[\s\S]*?studio_agent_/
  );
});

test('shared tab navigation clears agent context outside agent-backed screens', () => {
  assert.match(
    source,
    /const setActiveTab = \(tab\) => \{[\s\S]*?if \(tab !== 'agents' && tab !== 'project_canvas'\) \{[\s\S]*?setSelectedAgent\(null\);/
  );
  assert.match(
    source,
    /VALID_TABS\.includes\(tabOrId\)[\s\S]*?tabOrId !== 'agents' && tabOrId !== 'project_canvas'[\s\S]*?setSelectedAgent\(null\)/
  );
});

test('tab and hash navigation dismiss a stale production-pipeline overlay', () => {
  assert.match(
    source,
    /const setActiveTab = \(tab\) => \{[\s\S]*?setShowOrchestrator\(false\);[\s\S]*?if \(tab !== 'agents'/
  );
  assert.match(
    source,
    /VALID_TABS\.includes\(tabOrId\)[\s\S]*?setShowOrchestrator\(false\);/
  );
});

test('resource and More cards share mouse and keyboard-safe navigation', () => {
  assert.match(source, /const openResourceItem = \(item\) => \{[\s\S]*?setSelectedAgent\(null\);/);
  assert.match(source, /onClick=\{\(\) => openResourceItem\(item\)\}/);
  assert.match(source, /event\.key === 'Enter' \|\| event\.key === ' '[\s\S]*?openResourceItem\(item\)/);

  assert.match(source, /const openMoreItem = \(item\) => \{[\s\S]*?setSelectedAgent\(null\);/);
  assert.match(source, /onClick=\{\(\) => openMoreItem\(item\)\}/);
  assert.match(source, /event\.key === 'Enter' \|\| event\.key === ' '[\s\S]*?openMoreItem\(item\)/);
});

test('workspace timers and touch gestures cannot force navigation or reload', () => {
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const boundary = readFileSync(new URL('../src/components/ErrorBoundary.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /useSwipeNavigation|swipeHandlers/);
  assert.match(source, /const setActiveTab = \(tab\) => \{\s*if \(tab === activeTabRef.current\) return;/);
  assert.match(source, /onClick=\{checkStudioConnection\}>Retry connection/);
  assert.equal((app.match(/window\.location\.reload\(/g) || []).length, 1);
  assert.doesNotMatch(boundary.slice(boundary.indexOf('componentDidCatch'), boundary.indexOf('extractCrashLocation =')), /window\.location\.reload/);
});

test('creating a project from an open orchestrator does not change its editor key on save', () => {
  const block = source.slice(source.indexOf('            onCreateProject={project => saveOrchestratorProject'));
  assert.match(block.slice(0, 260), /selectInitial: false/);
});
