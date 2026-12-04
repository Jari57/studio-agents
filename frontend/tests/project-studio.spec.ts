import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { unzipSync, zipSync } from 'fflate';

function testTone() {
  const rate = 8000, samples = rate * 2;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(3000 * Math.sin(i * Math.PI * 440 / rate)), 44 + i * 2);
  return buffer;
}

test('reopened projects lead with playback, group visuals and export the selected master', async ({ page }) => {
  await page.goto('/');
  const exportRequests: Record<string, string>[] = [];
  await page.route('**/api/export-stems-zip', async route => {
    const body = route.request().postDataJSON();
    exportRequests.push(body);
    const archive = zipSync({ [body.projectName + ' - Master Mix.wav']: testTone() });
    await route.fulfill({ contentType: 'application/zip', body: Buffer.from(archive),
      headers: { 'Access-Control-Expose-Headers': 'X-Studio-Stem-Alignment',
        'X-Studio-Stem-Alignment': body.beatUrl ? 'already-aligned' : 'not-checked' } });
  });
  await page.route('**/project-media/**', route => {
    const mime = route.request().url().endsWith('.wav') ? 'audio/wav'
      : route.request().url().endsWith('.png') ? 'image/png' : 'video/mp4';
    return route.fulfill({ contentType: mime, body: mime === 'audio/wav' ? testTone() : 'test media bytes' });
  });
  const mount = () => page.addScriptTag({ type: 'module', url: '/tests/fixtures/project-studio.jsx' });
  await mount();
  const master = page.getByLabel('Play current master');
  await expect(master).toBeInViewport();
  await expect(master).toHaveAttribute('src', /current\.wav$/);
  await master.evaluate((audio: HTMLAudioElement) => audio.play());
  await expect.poll(() => master.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Mix', exact: true })).toHaveCount(1);
  const visuals = page.getByRole('region', { name: 'Visuals' });
  await visuals.locator('summary').filter({ hasText: 'Cover art' }).press('Enter');
  await expect(visuals.getByRole('img', { name: 'Project cover art' })).toBeVisible();
  await visuals.locator('summary').filter({ hasText: 'Music video' }).press('Enter');
  await expect(visuals.getByLabel('Play music video')).toBeVisible();
  await page.getByText('Vocal', { exact: true }).first().click();
  await page.getByText('Compare takes').click();
  await page.getByLabel('Take', { exact: true }).selectOption('alternate');
  await expect(master).toHaveAttribute('src', /current\.wav$/);
  await page.getByRole('button', { name: 'Use this take' }).click();
  await expect(master).toHaveAttribute('src', /alternate-master\.wav$/);
  await expect(page.getByLabel('Take', { exact: true }).locator('option')).toHaveCount(2);

  await page.reload();
  await mount();
  await expect(master).toHaveAttribute('src', /alternate-master\.wav$/);
  await expect(visuals.getByRole('img', { name: 'Project cover art' })).toBeVisible();
  await page.getByRole('button', { name: 'Try a new vocal take' }).click();
  await expect(page.getByText('Before spending, show revision: voice')).toBeVisible();
  await page.getByRole('button', { name: 'Mix', exact: true }).click();
  const balance = page.getByRole('region', { name: 'Live balance preview' });
  await balance.getByRole('button', { name: 'Play 15-second preview' }).click();
  await expect(balance.getByRole('button', { name: 'Stop preview' })).toBeVisible();
  await balance.getByRole('button', { name: 'Stop preview' }).click();
  await page.getByRole('button', { name: 'Back to project', exact: true }).click();
  await page.getByText('Export', { exact: true }).click();
  const masterDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Master WAV' }).click();
  expect((await masterDownload).suggestedFilename()).toMatch(/Master\.wav$/);
  const stemsDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'DAW stems (WAV)' }).click();
  expect((await stemsDownload).suggestedFilename()).toMatch(/Stems Pack\.zip$/);
  await expect(page.getByText('DAW stems are aligned to this master. Import them at the same start point.')).toBeVisible();
  expect(exportRequests[0].masterUrl).toMatch(/alternate-master\.wav$/);
  expect(exportRequests[1]).toMatchObject({ masterUrl: expect.stringMatching(/alternate-master\.wav$/),
    beatUrl: expect.stringMatching(/alternate-beat\.wav$/), vocalsUrl: expect.stringMatching(/alternate-vocal\.wav$/) });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Full package' }).click();
  const artifact = await download;
  expect(artifact.suggestedFilename()).toMatch(/Full Package\.zip$/);
  const files = Object.keys(unzipSync(readFileSync((await artifact.path())!)));
  expect(files.some(file => file.endsWith('Master Mix.wav'))).toBe(true);
  expect(files).toContain('manifest.json');
});

test('retrying a failed project save reuses the uploaded file', async ({ page }) => {
  await page.goto('/');
  await page.addScriptTag({ type: 'module', url: '/tests/fixtures/project-studio.jsx' });
  await page.getByLabel('More project actions').click();
  await page.getByLabel('Add a project file').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from('test') });
  await expect(page.getByRole('alert')).toHaveText('The file uploaded but the project save failed.');
  await page.getByRole('button', { name: 'Retry save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('uploads'))).toBe('1');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('project-studio-fixture')!).assets
    .some((asset: { id: string }) => asset.id === 'uploaded'))).toBe(true);
});

test('studio swipes do not dismiss an open song brief', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('studio_guest_mode', 'true');
    localStorage.setItem('cookie_consent', 'true');
    localStorage.removeItem('studio_user_id');
  });
  await page.goto('/#/studio/mystudio');
  await page.getByRole('button', { name: 'Create a song', exact: true }).click();
  const brief = page.getByRole('textbox', { name: 'Describe your song' });
  await brief.fill('Keep this draft on screen');
  await brief.evaluate(target => {
    for (const [type, x, y] of [['touchstart', 320, 220], ['touchmove', 100, 224], ['touchend', 100, 224]] as const) {
      const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y });
      target.dispatchEvent(new TouchEvent(type, { bubbles: true, targetTouches: type === 'touchend' ? [] : [touch] }));
    }
  });
  await expect(page).toHaveURL(/#\/studio\/mystudio$/);
  await expect(brief).toHaveValue('Keep this draft on screen');
});

test('starting another song resets an unassigned orchestrator session', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('studio_guest_mode', 'true');
    localStorage.setItem('cookie_consent', 'true');
  });
  await page.goto('/#/studio/mystudio');
  const createSong = page.getByRole('button', { name: 'Create a song', exact: true });
  await createSong.click();
  const brief = page.getByRole('textbox', { name: 'Describe your song' });
  await brief.fill('Draft from the previous song');
  await page.getByRole('button', { name: 'Close orchestrator', exact: true }).click();
  await createSong.click();
  await expect(brief).toBeEmpty();
});

test('storyboard queues an edit, replaces only the chosen scene, and exports captions', async ({ page }) => {
  const initialBoard = {
    durationFrames: 300, timing: 'onsets',
    scenes: [
      { endFrame: 120, source: 0, label: 'Intro', framing: 'Wide', direction: '' },
      { endFrame: 240, source: 1, label: 'Hook', framing: 'Close-up', direction: '' },
      { endFrame: 300, source: 0, label: 'Outro', framing: 'Wide', direction: '' },
    ],
  };
  const requests: Array<{ endpoint: string; body: any }> = [];
  let pending: { jobId: string; storyboard: any; videoUrl: string } | undefined;
  await page.route('**/project-media/**', route => route.fulfill({
    body: route.request().url().endsWith('.wav') ? testTone() : Buffer.from('fixture'),
    contentType: route.request().url().endsWith('.wav') ? 'audio/wav' : 'video/mp4',
  }));
  await page.route('**/api/music-video/storyboard', route => route.fulfill({ json: { storyboard: initialBoard } }));
  await page.route(/\/api\/(generate-synced-video|music-video\/replace)$/, async route => {
    const endpoint = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    requests.push({ endpoint, body });
    const replace = endpoint.endsWith('/replace');
    const jobId = replace ? 'replace-1' : 'release-1';
    const sources = ['https://media.test/wide.mp4', 'https://media.test/close.mp4'];
    const scenes = body.storyboard.scenes.map((scene: any, i: number) => !replace || i !== body.replaceIndex
      ? scene : { ...scene, source: sources.length });
    pending = { jobId, storyboard: { ...body.storyboard, scenes,
      sources: replace ? [...sources, 'https://media.test/new.mp4'] : sources },
      videoUrl: new URL('/project-media/', page.url()).href + jobId + '.mp4' };
    await route.fulfill({ status: 202, json: { jobId } });
  });
  await page.route('**/api/video-job-status/*', route => route.fulfill({ json: { ...pending, status: 'completed' } }));
  await page.route('**/api/music-video/promo', async route => {
    requests.push({ endpoint: 'promo', body: route.request().postDataJSON() });
    await route.fulfill({ contentType: 'video/mp4', body: 'promo bytes' });
  });
  await page.goto('/');
  const mount = () => page.addScriptTag({ type: 'module', url: '/tests/fixtures/project-studio.jsx' });
  await mount();
  await page.locator('summary').filter({ hasText: 'Music video' }).click();
  await page.getByRole('button', { name: 'Preview storyboard' }).click();
  await expect(page.getByRole('heading', { name: 'Storyboard 0:10' })).toBeVisible();
  await page.getByLabel('Shared look').fill('Blue hour, amber highlights');
  await page.getByLabel('Framing').selectOption('Medium');
  await page.getByLabel('Cut point in seconds').focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: /Render music video/ }).click();
  await page.getByRole('button', { name: 'Save video to project' }).click();
  await expect(page.getByText('Video saved to this project.')).toBeVisible();
  expect(requests[0].body.storyboard).toMatchObject({ look: 'Blue hour, amber highlights',
    scenes: [{ endFrame: 121, framing: 'Medium' }, { endFrame: 240 }, { endFrame: 300 }] });

  await page.reload();
  await mount();
  await page.getByRole('button', { name: /^Hook/ }).click();
  await page.getByLabel('Shot direction').fill('Camera circles the singer.');
  await page.getByRole('button', { name: /Replace scene 2/ }).click();
  await page.getByRole('button', { name: 'Save video to project' }).click();
  await expect(page.getByText('Video saved to this project.')).toBeVisible();
  expect(requests[1]).toMatchObject({ endpoint: '/api/music-video/replace',
    body: { replaceIndex: 1, storyboard: { scenes: [{ endFrame: 121 }, { direction: 'Camera circles the singer.' }, { endFrame: 300 }] } } });

  await page.getByRole('button', { name: 'Vertical promo', exact: true }).click();
  await page.getByLabel('Start (seconds)').fill('2');
  await page.getByLabel('Length (seconds)').fill('5');
  await page.getByLabel('Captions').fill('Edited caption');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download vertical MP4' }).click();
  expect((await download).suggestedFilename()).toBe('vertical-promo.mp4');
  expect(requests[2]).toMatchObject({ endpoint: 'promo', body: { start: '2', duration: '5', captions: 'Edited caption' } });
});

test('mobile workspace keeps newly added portrait media above navigation', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Mobile workspace layout');
  await page.addInitScript(() => {
    localStorage.setItem('studio_guest_mode', 'true');
    localStorage.setItem('cookie_consent', 'true');
  });
  await page.goto('/#/studio/mystudio');
  await expect(page.getByRole('button', { name: 'Create a song', exact: true })).toBeVisible();
  const workspace = page.locator('.studio-workspace');
  const initialBox = await workspace.boundingBox();
  await workspace.evaluate(element => {
    const media = document.createElement('img');
    media.alt = 'Generated portrait fixture';
    media.width = 240;
    media.height = 420;
    media.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="420"><rect width="240" height="420" fill="navy"/><rect y="385" width="240" height="35" fill="orange"/></svg>');
    media.style.cssText = 'display:block;max-width:100%;object-fit:contain';
    const action = document.createElement('button');
    action.textContent = 'Last generated asset action';
    action.style.minHeight = '44px';
    const input = document.createElement('input');
    input.setAttribute('aria-label', 'Generated asset caption');
    element.append(media, action, input);
  });
  const action = page.getByRole('button', { name: 'Last generated asset action', exact: true });
  await action.evaluate(element => element.scrollIntoView({ block: 'end', behavior: 'instant' }));
  const layout = await action.evaluate(element => {
    const box = element.getBoundingClientRect();
    const nav = document.querySelector('.bottom-nav')!.getBoundingClientRect();
    const workspace = document.querySelector('.studio-workspace')!;
    const main = document.querySelector('.studio-main')!;
    return {
      workspaceHeight: workspace.getBoundingClientRect().height,
      workspaceEnd: workspace.getBoundingClientRect().bottom,
      navStart: nav.top,
      mainScroll: main.scrollTop,
      workspaceScroll: workspace.scrollTop,
      hit: element.contains(document.elementFromPoint(box.left + 8, box.top + 8)),
    };
  });
  expect(layout.workspaceHeight).toBeCloseTo(initialBox!.height, 0);
  expect(layout.workspaceEnd).toBeLessThanOrEqual(layout.navStart + 1);
  expect(layout.mainScroll).toBe(0);
  expect(layout.workspaceScroll).toBeGreaterThan(0);
  expect(layout.hit).toBe(true);

  const shell = page.locator('.studio-shell');
  const mockKeyboard = () => page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 400 });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await mockKeyboard();
  await expect.poll(() => shell.evaluate(el => (el as HTMLElement).style.getPropertyValue('--studio-editing-height'))).toBe('');
  const caption = page.getByRole('textbox', { name: 'Generated asset caption' });
  await caption.focus();
  await mockKeyboard();
  await expect.poll(() => shell.evaluate(el => Math.round(el.getBoundingClientRect().height))).toBe(400);
  await expect.poll(() => caption.evaluate(el => Math.round(el.getBoundingClientRect().bottom))).toBeLessThan(400);
  await caption.blur();
  await expect.poll(() => shell.evaluate(el => (el as HTMLElement).style.getPropertyValue('--studio-editing-height'))).toBe('');
});
