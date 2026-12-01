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
