import { expect, test } from '@playwright/test';

test('owner report displays job coverage and clears values after authorization is denied', async ({ page }) => {
  await page.goto('/');
  await page.addScriptTag({ type: 'module', url: '/tests/fixtures/owner-center.jsx' });
  await expect(page.getByRole('heading', { name: 'Owner Control Center' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Accounts' }).getByText('27', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Video operations' }).getByText('3', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Orchestrator jobs' }).getByText('245', { exact: true })).toBeVisible();
  await expect(page.getByText('Status counts cover 250 saved jobs. More jobs exist.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

  await page.evaluate(() => { (window as Window & { ownerFixtureDenied?: boolean }).ownerFixtureDenied = true; });
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('alert')).toHaveText('The Owner Center requires StudioAgentsAI admin access.');
  await expect(page.getByText('27', { exact: true })).toHaveCount(0);
});

test('guest direct link opens the Studio owner access screen without requesting counts', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/admin/owner-overview', route => {
    requests++;
    return route.fulfill({ status: 401 });
  });
  await page.addInitScript(() => localStorage.setItem('studio_guest_mode', 'true'));
  await page.goto('/#/studio/owner');
  await expect(page.getByRole('heading', { name: 'Owner Control Center' })).toBeVisible();
  await expect(page.getByText('Sign in with your StudioAgentsAI admin account.')).toBeVisible();
  expect(requests).toBe(0);
  await page.getByRole('button', { name: 'Back to Studio' }).click();
  await expect(page).toHaveURL(/#\/studio\/mystudio$/);
});
