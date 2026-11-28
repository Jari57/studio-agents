import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

const FRONTEND_URL = process.env.FRONTEND_URL!;
const BACKEND_URL = process.env.BACKEND_URL!;

test.describe('release smoke checks', () => {
  async function enterStudio(page: Page) {
    await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      localStorage.setItem('studio_guest_mode', 'true');
      localStorage.removeItem('studio_user_id');
      localStorage.setItem('studio_onboarding_v3', 'true');
      localStorage.setItem('studio_onboarding_v4', 'true');
      localStorage.setItem('studio_tour_shown', '1');
      localStorage.setItem('cookie_consent', 'true');
      localStorage.removeItem('studio_cloned_elevenlabs_id');
      localStorage.removeItem('studio_cloned_voice_url');
    });
    await page.goto(`${FRONTEND_URL}/#/studio/agents`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.studio-shell')).toBeVisible();
  }

  test('the isolated frontend loads an application shell', async ({ page }) => {
    await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#root')).not.toBeEmpty();
  });

  test('producer canvas flags a two-second saved master and keeps its download available', async ({ page, browserName }) => {
    await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
    await page.addScriptTag({ type: 'module', url: '/tests/fixtures/legacy-producer-audio.js' });
    const review = page.getByRole('region', { name: 'Mix review' });
    const shortClip = 'This clip is too short to count as a song output.';
    // Windows WebKit may lack a decoder for the fixture. It must still withhold readiness.
    const status = browserName === 'webkit' && process.platform === 'win32'
      ? /^(This clip is too short to count as a song output|Audio could not be verified)\.$/
      : shortClip;
    await expect(review.getByRole('status')).toHaveText(status, { timeout: 16000 });
    await expect(review.getByRole('link', { name: 'Download this mix' })).toBeVisible();
    if (await review.getByRole('status').textContent() === shortClip) {
      await expect.poll(() => review.locator('audio').evaluate(audio => audio.duration)).toBe(2);
    }
  });

  test('the backend exposes a healthy public status', async ({ request }) => {
    const response = await request.get(`${BACKEND_URL}/health`);
    expect(response.status()).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: 'healthy' });
  });

  test('library upload stays busy and surfaces a network failure', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The upload regression is exercised in Chromium.');
    let allowResponse!: () => void;
    const pending = new Promise<void>(resolve => { allowResponse = resolve; });
    await page.route('**/api/upload-asset', async route => {
      await pending;
      await route.abort('failed');
    });
    await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
    await page.addScriptTag({ type: 'module', url: '/tests/fixtures/media-library.js' });
    await page.getByRole('button', { name: 'Audio', exact: true }).click();
    try {
      await page.locator('input[type=file]').first().setInputFiles({ name: 'qa.wav', mimeType: 'audio/wav', buffer: Buffer.from('upload fixture') });
      await expect(page.getByRole('button', { name: 'Uploading...' })).toBeDisabled();
    } finally {
      allowResponse();
    }
    await expect(page.getByText('Upload error', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload', exact: true })).toBeEnabled();
    await expect(page.locator('input[type=file]').first()).toHaveValue('');
  });

  test('producer canvas skips a short preferred master and still allows explicit comparison', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'This regression requires local PCM decoding.');
    await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
    await page.addScriptTag({ type: 'module', url: '/tests/fixtures/legacy-producer-audio.js?comparison' });
    const review = page.getByRole('region', { name: 'Mix review' });
    const selector = review.getByRole('combobox', { name: 'Compare saved mixes' });
    await expect(selector).toHaveValue('full');
    await expect.poll(() => review.locator('audio').evaluate(audio => audio.duration)).toBe(7);
    await selector.selectOption('legacy');
    await expect(review.getByRole('status')).toHaveText('This clip is too short to count as a song output.');
    await expect(selector).toHaveValue('legacy');
  });

  test('saved auditions resume and earlier takes can be auditioned', async ({ page }) => {
    test.setTimeout(30000);
    const audition = { id: 'pending', name: 'Hook.mp3', status: 'needs-listening-review', url: '/fixture/audition.wav', quality: { duration: 25 } };
    const actions: string[] = [];
    const fixture = createServer((request, response) => {
      response.setHeader('Access-Control-Allow-Origin', FRONTEND_URL);
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
      actions.push(`${request.method} ${request.url}`);
      request.resume();
      const result = request.url?.endsWith('/approve') ? { reference: { ...audition, status: 'ready' } } : { references: [audition] };
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    });
    await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
    try {
      const address = fixture.address();
      if (!address || typeof address === 'string') throw new Error('Fixture port unavailable');
      await page.addInitScript(url => Object.assign(window, { studioFixtureBackend: url }), `http://127.0.0.1:${address.port}`);
      await page.route('**/fixture/*.wav', route => route.fulfill({ status: 404 }));
      await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
      await page.addScriptTag({ type: 'module', url: '/tests/fixtures/studio-workflow.js' });
      await page.getByText('Song voice & references', { exact: false }).first().click();
      await page.getByLabel('Performer style').selectOption('rapper-young');
      await page.getByLabel('Vocal identity').selectOption('personal');
      await page.getByLabel('Resume listening review').selectOption('pending');
      await expect(page.getByRole('button', { name: 'Approve & use this singing reference' })).toBeDisabled();
      await page.getByLabel(/I listened/).check();
      await page.getByRole('button', { name: 'Approve & use this singing reference' }).click();
      await expect.poll(() => actions).toEqual(['GET /api/v2/singing-references', 'POST /api/v2/singing-references/pending/approve']);
      await expect(page.getByLabel('Approved singing reference')).toHaveValue('pending');
      await page.getByLabel('Take', { exact: true }).selectOption('earlier');
      await page.getByLabel('Track', { exact: true }).selectOption('vocal');
      await expect(page.getByLabel('Play vocal')).toHaveAttribute('src', '/fixture/vocal.wav');
      await page.getByLabel('Take', { exact: true }).selectOption('current');
      await expect(page.getByLabel('Play master')).toHaveAttribute('src', '/fixture/current.wav');
    } finally {
      fixture.close();
    }
  });

  test('public validation and protected data boundaries respond safely', async ({ request }) => {
    const missingEmail = await request.get(`${BACKEND_URL}/api/investor-access/check`);
    expect(missingEmail.status()).toBe(400);

    const privateProfile = await request.get(`${BACKEND_URL}/api/user/profile`);
    expect(privateProfile.status()).toBe(401);

    const privateProjects = await request.get(`${BACKEND_URL}/api/projects?userId=another-user`);
    expect(privateProjects.status()).toBe(401);

    const unauthorizedSync = await request.post(`${BACKEND_URL}/api/projects/sync`, {
      data: { userId: 'another-user', projects: [{ id: 'private-project' }] },
    });
    expect(unauthorizedSync.status()).toBe(401);

    const unauthorizedSave = await request.post(`${BACKEND_URL}/api/projects`, {
      data: { userId: 'another-user', project: { id: 'private-project' } },
    });
    expect(unauthorizedSave.status()).toBe(401);

    const unauthorizedUpdate = await request.put(`${BACKEND_URL}/api/projects/private-project`, {
      data: { userId: 'another-user', project: { id: 'private-project' } },
    });
    expect(unauthorizedUpdate.status()).toBe(401);

    const unauthorizedDelete = await request.delete(`${BACKEND_URL}/api/projects/private-project`);
    expect(unauthorizedDelete.status()).toBe(401);

    const unauthorizedVideoStatus = await request.get(`${BACKEND_URL}/api/video-status/another-users-operation`);
    expect(unauthorizedVideoStatus.status()).toBe(401);

    const unauthorizedVideoProxy = await request.get(`${BACKEND_URL}/api/video-proxy/private-video`);
    expect(unauthorizedVideoProxy.status()).toBe(401);
  });

  test('a public share URL routes to the share surface rather than the landing page', async ({ page }) => {
    await page.goto(`${FRONTEND_URL}/#/share/12345678-abc`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Share unavailable' })).toBeVisible();
  });

  test('the laptop studio shell uses a compact accessible navigation rail', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await enterStudio(page);

    const sidebar = page.locator('.studio-sidebar');
    const box = await sidebar.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(90);
    await expect(page.getByRole('button', { name: 'My Studio', exact: true })).toHaveAttribute('title', 'My Studio');
    await expect(page.getByRole('button', { name: 'Project Hub', exact: true })).toHaveAttribute('title', 'Project Hub');
  });

  test('agent prompt drafts remain isolated when the user switches agents', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await enterStudio(page);

    await page.getByRole('button', { name: 'Music GPT', exact: true }).first().click({ force: true });
    const guideButton = page.getByRole('button', { name: /Got it, let's go!/i });
    await guideButton.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await guideButton.isVisible().catch(() => false)) await guideButton.click({ force: true });

    const musicPrompt = page.getByRole('textbox', { name: 'Prompt for Music GPT' });
    await musicPrompt.fill('Music-only draft that must not leak');

    await page.getByRole('button', { name: 'Album Artist 2.0', exact: true }).first().click({ force: true });
    await guideButton.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await guideButton.isVisible().catch(() => false)) await guideButton.click({ force: true });

    const artworkPrompt = page.getByRole('textbox', { name: 'Prompt for Album Artist 2.0' });
    await expect(artworkPrompt).toHaveValue('');
    await artworkPrompt.fill('Artwork-only draft that must stay separate');

    await page.getByRole('button', { name: 'Music GPT', exact: true }).first().click({ force: true });
    await expect(page.getByRole('textbox', { name: 'Prompt for Music GPT' })).toHaveValue('Music-only draft that must not leak');
  });

  test('Vocal Lab exposes usable personal voice settings in the main agents workspace', async ({ page }) => {
    await page.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.includes('/api/health')) {
          return Promise.resolve(new Response(JSON.stringify({ status: 'healthy' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }));
        }
        return originalFetch(input, init);
      };
    });
    await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.setItem('studio_user_plan', 'pro'));
    await page.setViewportSize({ width: 1280, height: 900 });
    await enterStudio(page);

    await page.locator('button.agent-sidebar-item[data-name="Vocal Lab"]').click({ force: true });
    const guideButton = page.getByRole('button', { name: /Got it, let's go!/i });
    await guideButton.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await guideButton.isVisible().catch(() => false)) await guideButton.click({ force: true });

    const settingsButton = page.getByRole('button', { name: 'Voice Settings', exact: true });
    await settingsButton.click({ force: true });
    await expect(settingsButton).toHaveAttribute('aria-expanded', 'true');

    const settings = page.getByRole('dialog', { name: 'Personal voice and vocal settings' });
    await expect(settings).toBeVisible();
    await expect(settings).toContainText('Upload a clean 15-30s clip');
    await expect(settings).toContainText('own the voice or have explicit permission');
    await expect(settings.getByLabel('AI Voice Type')).toBeVisible();
    await expect(settings.getByLabel('Language')).toBeVisible();
    await expect(settings.getByLabel('Duration')).toBeVisible();
  });

  test('a provider failure remains visible and offers a safe retry', async ({ page }) => {
    // The local test backend intentionally has no provider credentials. Keep
    // the shell available so this test exercises the mocked generation failure
    // instead of being trapped behind the unrelated maintenance overlay.
    await page.addInitScript(() => {
      const originalFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.includes('/api/health')) {
          return Promise.resolve(new Response(JSON.stringify({ status: 'healthy' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }));
        }
        return originalFetch(input, init);
      };
    });
    await page.route('**/api/generate', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ output: 'Professional 90 BPM boom-bap production brief.' }),
      });
    });
    await page.route('**/api/generate-audio', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'System Maintenance: Out of Credits',
          details: 'The audio provider is unavailable. Your credits were not charged.',
          isSystemCreditIssue: true,
        }),
      });
    });

    await enterStudio(page);
    await page.getByRole('button', { name: 'Music GPT', exact: true }).first().click({ force: true });
    const guideButton = page.getByRole('button', { name: /Got it, let's go!/i });
    await guideButton.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await guideButton.isVisible().catch(() => false)) await guideButton.click({ force: true });
    await page.getByRole('textbox', { name: 'Prompt for Music GPT' }).fill('Release smoke beat');
    await page.getByRole('button', { name: 'Generate', exact: true }).click({ force: true });

    const failure = page.getByRole('alert');
    await expect(failure).toContainText('Your credits were not charged');
    await expect(failure.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('personal voice requests stay explicit and consent-gated', async () => {
    const studioSource = readFileSync(resolve(process.cwd(), 'src/components/StudioView.jsx'), 'utf8');
    const orchestratorSource = readFileSync(resolve(process.cwd(), 'src/components/StudioOrchestratorV2.jsx'), 'utf8');
    const generationInputSource = readFileSync(resolve(process.cwd(), 'src/utils/generationErrors.mjs'), 'utf8');
    const backendSource = readFileSync(resolve(process.cwd(), '../backend/server.js'), 'utf8');

    expect(studioSource).toContain("style: storedSpeakerUrl || storedCloneId ? 'cloned' : 'rapper'");
    expect(studioSource).toContain('isPersonalVoice: personalVoiceSelected');
    expect(studioSource).toContain("preferredProvider: personalVoiceSelected ? 'minimax-music' : null");
    expect(generationInputSource).toContain("preferredProvider: personalVoiceSelected ? 'minimax-music' : null");
    expect(studioSource).not.toContain("preferredProvider: personalVoiceSelected ? 'elevenlabs-clone' : null");
    expect(studioSource).toContain('sourceAssetIds: [uploadResult.assetId]');
    expect(studioSource).toContain("mode: 'strict'");
    expect(studioSource).toContain('disabled={!elevenLabsVoiceId}');
    expect(orchestratorSource).toContain("setVoiceSource('personal');");
    expect(orchestratorSource).toContain('disabled={!clonedVoiceId}');
    expect(orchestratorSource).toContain('Voice sample saved. Choose Create My Voice to activate it before generation.');
    expect(orchestratorSource).not.toContain('Model set to "Cloned Voice"');
    expect(backendSource).toContain("const wantProvider = isPersonalVoice");
    expect(backendSource).toContain("? (strictMusicalQuality ? 'minimax-music' : 'elevenlabs-clone')");
    expect(backendSource).toContain("if (!ownedVoice || ownedVoice.consent?.confirmed !== true)");
  });

  test('public product copy does not present invented beta economics or usage totals', async () => {
    const landingSource = readFileSync(resolve(process.cwd(), 'src/components/LandingPage.jsx'), 'utf8');
    const whitepaperSource = readFileSync(resolve(process.cwd(), 'src/data/agentWhitepapers.js'), 'utf8');
    const vocalResourceSource = readFileSync(resolve(process.cwd(), 'src/components/VocalsResourcePage.jsx'), 'utf8');
    const constantsSource = readFileSync(resolve(process.cwd(), 'src/constants.js'), 'utf8');
    const multiAgentDemoSource = readFileSync(resolve(process.cwd(), 'src/components/MultiAgentDemo.jsx'), 'utf8');
    const studioSource = readFileSync(resolve(process.cwd(), 'src/components/StudioView.jsx'), 'utf8');
    const dashboardSource = readFileSync(resolve(process.cwd(), 'src/components/studio/DashboardView.jsx'), 'utf8');
    const backendSource = readFileSync(resolve(process.cwd(), '../backend/server.js'), 'utf8');

    expect(landingSource).toContain("{ metric: 'Gross margin', value: 'Not measured'");
    expect(landingSource).not.toContain("{ value: '94%', label: 'Gross Margin' }");
    expect(whitepaperSource).not.toMatch(/12M\+ lyrics|4\.8M patterns|2\.1M covers|340K videos|1\.8M tracks|890K reports|2\.3M posts|12K\+ collaborations|45K releases/);
    expect(vocalResourceSource).not.toMatch(/use forever|voice cloning in 60 seconds|broadcast-quality/i);
    expect(constantsSource).not.toMatch(/world\\?'s most powerful|Udio-style structure|Riffusion-style|deterministic generation|mathematical dna|global creator database|professional vocals/i);
    expect(multiAgentDemoSource).not.toContain('Live Demo');
    expect(landingSource).not.toMatch(/fine-tuned on millions|more artists = more data = better ai/i);
    expect(landingSource).toContain('Paid checkout is not active');
    expect(dashboardSource).toContain('Web billing is not active');
    expect(dashboardSource).toContain('shouldUseNativeIAP() ?');
    expect(dashboardSource).not.toContain("typeof window !== 'undefined' && window.Capacitor ?");
    expect(studioSource).toContain("'Authorization': `Bearer ${token}`");
    expect(studioSource).toContain('auth.currentUser.getIdToken();');
    expect(studioSource).toContain('if (response.status === 401 && auth?.currentUser)');
    expect(studioSource).toContain('auth.currentUser.getIdToken(true);');
    expect(studioSource).toContain('agentPromptDrafts[targetAgentSnapshot.id]');
    expect(studioSource).not.toContain("querySelectorAll('.studio-textarea')");
    expect(dashboardSource).toContain("const creditDisplay = isAdmin ? 'Unlimited' : userCredits;");
    expect(backendSource).toContain('unlimited: true');
    expect(backendSource).not.toMatch(/const avgCostPerGen = 0\.042|const cac = 2\.50|grossMargin: parseFloat/);
    expect(backendSource).toContain("measurementStatus: 'not_measured'");
  });

  test('specialized agents keep their promised output type and mastering accepts playable audio', async () => {
    const studioSource = readFileSync(resolve(process.cwd(), 'src/components/StudioView.jsx'), 'utf8');

    expect(studioSource).toContain('TEXT_AGENT_OUTPUT_CONTRACTS');
    expect(studioSource).toContain('Collaboration Goal, Roles Needed, Candidate Criteria');
    expect(studioSource).toContain('Release Goal, Timeline, Asset Checklist');
    expect(studioSource).not.toContain("'trends', 'social', 'collab', 'release'");
    expect(studioSource).toContain('(isAudioAgent || isSpeechAgent || isMasterAgent)');
    expect(studioSource).toContain('metadata: { projectId: targetProjectSnapshot?.id || null, featureType, agentId }');
    expect(studioSource).toContain('finalBody = { ...finalBody, agentId: finalBody.agentId || agentId }');
    expect(studioSource).toContain('requestedDuration > 30');
  });

  test('account deletion uses the fail-closed App Store route', async () => {
    const studioSource = readFileSync(resolve(process.cwd(), 'src/components/StudioView.jsx'), 'utf8');

    expect(studioSource).toContain("window.prompt('To confirm permanent deletion, type DELETE exactly:')");
    expect(studioSource).toContain("fetch(`${BACKEND_URL}/api/user/account`");
    expect(studioSource).toContain("method: 'DELETE'");
    expect(studioSource).toContain('body: JSON.stringify({ confirmation: typedConfirmation })');
    expect(studioSource).not.toContain('`${BACKEND_URL}/api/user/delete-account`');
    expect(studioSource).toContain('mailto:support@studioagentsai.com?subject=Support Request');
  });

  test('public App Store support resources are present and consistently branded', async () => {
    const landingSource = readFileSync(resolve(process.cwd(), 'src/components/LandingPage.jsx'), 'utf8');
    const supportSource = readFileSync(resolve(process.cwd(), 'public/support.html'), 'utf8');

    expect(landingSource).toContain('href="/support.html"');
    expect(supportSource).toContain('support@studioagentsai.com');
    expect(supportSource).toContain('href="/privacy.html"');
    expect(supportSource).toContain('href="/terms.html"');
    expect(supportSource).toContain('href="/account-deletion.html"');
  });
});
