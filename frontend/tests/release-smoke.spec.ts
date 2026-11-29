import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

const FRONTEND_URL = process.env.FRONTEND_URL!;
const BACKEND_URL = process.env.BACKEND_URL!;

test.describe('release smoke checks', () => {
  async function enterStudio(page: Page) {
    await page.addInitScript(() => {
      localStorage.setItem('studio_guest_mode', 'true');
      localStorage.removeItem('studio_user_id');
      localStorage.setItem('cookie_consent', 'true');
      localStorage.removeItem('studio_cloned_elevenlabs_id');
      localStorage.removeItem('studio_cloned_voice_url');
    });
    await page.goto(`${FRONTEND_URL}/#/studio/agents`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.studio-shell')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Studio Onboarding' })).toHaveCount(0);
  }

  function agentButton(page: Page, name: string) {
    return page.locator('.agents-sidebar').getByRole('button', { name, exact: true });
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

  for (const shortVoiceSongs of [false, true]) test(shortVoiceSongs
    ? 'My Voice saves a short recording in one confirmation and selects it for a song'
    : 'saved auditions resume, recordings stay local until preparation, and earlier takes can be auditioned', async ({ page, browserName }) => {
    test.setTimeout(55000);
    const audition = { id: 'pending', name: 'Hook.mp3', status: 'needs-listening-review', url: '/fixture/audition.wav', quality: { duration: 25 } };
    const actions: string[] = [];
    let preparationAttempts = 0;
    let uploadAttempts = 0;
    let uploadPayload: Record<string, unknown> = {};
    let recordingOptions: Record<string, unknown> = {};
    let playbackWav: Buffer | undefined;
    const preparedRecording = shortVoiceSongs ? { ...audition, id: 'recorded', sourceKind: 'short-voice', status: 'ready' }
      : { ...audition, id: 'recorded' };
    const fixture = createServer((request, response) => {
      response.setHeader('Access-Control-Allow-Origin', FRONTEND_URL);
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
      actions.push(`${request.method} ${request.url}`);
      if (request.url?.endsWith('/audio') && playbackWav) {
        response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(playbackWav);
        return;
      }
      if (request.url?.endsWith('/upload-asset')) {
        const attempt = ++uploadAttempts;
        let body = '';
        request.on('data', chunk => body += String(chunk));
        request.on('end', () => {
          uploadPayload = JSON.parse(body);
          if (shortVoiceSongs && attempt === 1) {
            response.writeHead(413, { 'Content-Type': 'text/html' }).end('Too large');
          } else {
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ url: '/fixture/recorded.webm', assetId: 'recording' }));
          }
        });
        return;
      }
      if (request.url?.endsWith('/prepare')) {
        let body = '';
        request.on('data', chunk => body += String(chunk));
        request.on('end', () => { recordingOptions = JSON.parse(body); });
      } else request.resume();
      if (request.url?.endsWith('/prepare') && ++preparationAttempts === 1) {
        response.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Temporary preparation failure' }));
        return;
      }
      const result = request.method === 'DELETE' ? { removed: true }
        : request.url?.endsWith('/approve') ? { reference: { ...audition, status: 'ready' } }
        : request.url?.endsWith('/prepare') ? { reference: preparedRecording }
        : { references: [audition], shortVoiceSongs };
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    });
    await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
    try {
      const address = fixture.address();
      if (!address || typeof address === 'string') throw new Error('Fixture port unavailable');
      await page.addInitScript(url => Object.assign(window, { studioFixtureBackend: url }), `http://127.0.0.1:${address.port}`);
      if (browserName === 'chromium' && shortVoiceSongs) {
        await page.addInitScript(() => {
          let attempt = 0;
          navigator.mediaDevices.enumerateDevices = async () => [{
            kind: 'audioinput', deviceId: 'backup-mic', label: 'Backup microphone', groupId: 'test',
            toJSON() { return {}; },
          }];
          navigator.mediaDevices.getUserMedia = async constraints => {
            attempt++;
            const exactId = typeof constraints?.audio === 'object' && typeof constraints.audio.deviceId === 'object' && constraints.audio.deviceId.exact;
            if (attempt < 3 && constraints?.audio !== true || attempt === 3 && exactId !== 'backup-mic') throw new Error('Wrong microphone selection');
            if (attempt === 1) throw new DOMException('Permission denied', 'NotAllowedError');
            if (attempt === 3) {
              AudioContext.prototype.decodeAudioData = async () => { throw new DOMException('Unsupported decoder', 'EncodingError'); };
            }
            const context = new AudioContext();
            await context.resume();
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            const output = context.createMediaStreamDestination();
            gain.gain.value = attempt === 2 ? 0 : 0.15;
            oscillator.connect(gain).connect(output);
            oscillator.start();
            return output.stream;
          };
        });
      }
      await page.route('**/fixture/*.wav', route => route.fulfill({ status: 404 }));
      await page.route('**/fixture/generated.wav', route => playbackWav
        ? route.fulfill({ contentType: 'audio/wav', body: playbackWav })
        : route.fulfill({ status: 404 }));
      await page.goto(FRONTEND_URL, { waitUntil: 'domcontentloaded' });
      await page.addScriptTag({ type: 'module', url: '/tests/fixtures/studio-workflow.js' });
      const vocals = page.getByRole('region', { name: 'Vocals', exact: true });
      await expect(vocals.getByRole('button', { name: 'Studio performer' })).toHaveAttribute('aria-pressed', 'true');
      await vocals.getByLabel('Performer style').selectOption('rapper-young');
      await vocals.getByRole('button', { name: 'My voice' }).click();
      if (shortVoiceSongs) {
        await expect(vocals.getByText('My Voice can create a short sung or rapped take.', { exact: false })).toHaveCount(0);
      } else {
        await expect(vocals.getByText('My Voice can create a short sung or rapped take.', { exact: false })).toBeVisible();
      }
      await vocals.getByRole('button', { name: 'Review sample' }).click();
      await expect(vocals.getByRole('button', { name: 'Save and use sample' })).toBeDisabled();
      await vocals.getByLabel(/I listened/).check();
      await vocals.getByRole('button', { name: 'Save and use sample' }).click();
      await expect.poll(() => actions).toEqual(['GET /api/v2/singing-references', 'POST /api/v2/singing-references/pending/approve']);
      await expect(vocals.getByRole('heading', { name: 'Voice ready for this song' })).toBeVisible();
      await expect(vocals.getByLabel('Lyrics for this take')).toHaveCount(0);
      await vocals.getByRole('button', { name: 'Add a new sample' }).click();
      await expect(vocals.getByRole('region', { name: 'Make a voice sample' })).toBeVisible();
      await expect(vocals.getByText(/Saved voice samples \(/)).toHaveCount(0);
      if (browserName === 'chromium' && shortVoiceSongs) {
        await vocals.getByRole('button', { name: 'Record voice sample' }).click();
        await expect(vocals.getByRole('alert')).toContainText('Microphone access is blocked');
        await expect(vocals.getByRole('button', { name: 'Upload audio' })).toBeVisible();
        await vocals.getByRole('button', { name: 'Record voice sample' }).click();
        await expect(vocals.getByRole('timer')).toBeVisible();
        await expect(vocals.getByText(/No sound detected/)).toBeVisible();
        await expect(vocals.getByRole('button', { name: 'Stop recording' })).toBeEnabled({ timeout: 11000 });
        await vocals.getByRole('button', { name: 'Stop recording' }).click();
        await expect(vocals.getByRole('alert')).toContainText('The microphone recorded silence');
        await expect(vocals.getByLabel('Listen to your recording')).toHaveAttribute('src', /^blob:/);
        await expect(vocals.getByRole('button', { name: 'Save and use sample' })).toHaveCount(0);
        await vocals.getByRole('combobox', { name: 'Microphone' }).selectOption('backup-mic');
        await vocals.getByRole('button', { name: 'Redo recording' }).click();
        await expect(vocals.getByText('Sound detected. Keep going.')).toBeVisible();
        await expect(vocals.getByRole('button', { name: 'Stop recording' })).toBeEnabled({ timeout: 11000 });
        await vocals.getByRole('button', { name: 'Stop recording' }).click();
        const recording = vocals.getByLabel('Listen to your recording');
        await expect(recording).toHaveAttribute('src', /^blob:/);
        await expect.poll(() => recording.evaluate((audio: HTMLAudioElement) => audio.readyState)).toBeGreaterThan(0);
        await expect(vocals.getByText(/couldn’t check the sound automatically/)).toBeVisible();
        await vocals.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(vocals.getByRole('heading', { name: 'Voice ready for this song' })).toBeVisible();
        await vocals.getByRole('button', { name: 'Add a new sample' }).click();
      }
      await vocals.getByRole('button', { name: 'Back to saved samples' }).click();
      await expect(vocals.getByRole('heading', { name: 'Voice ready for this song' })).toBeVisible();
      expect(actions).toHaveLength(2);
      await vocals.getByRole('button', { name: 'Add a new sample' }).click();
      await expect(vocals.getByRole('button', { name: 'Upload audio' })).toBeVisible();
      const samples = 16000 * (shortVoiceSongs ? 10 : 20);
      const audio = Buffer.alloc(44 + 2 * samples);
      audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
      audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
      audio.writeUInt32LE(16000, 24); audio.writeUInt32LE(32000, 28); audio.writeUInt16LE(2, 32);
      audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(samples * 2, 40);
      for (let i = 0; i < samples; i++) audio.writeInt16LE(Math.round(4000 * Math.sin(i * Math.PI * 440 / 8000)), 44 + i * 2);
      await vocals.getByLabel('Audio file').setInputFiles({ name: 'empty.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(0) });
      await expect(vocals.getByRole('alert')).toContainText('This file is empty');
      await vocals.getByLabel('Audio file').setInputFiles({ name: 'recorded.wav', mimeType: 'application/octet-stream', buffer: audio });
      await expect(vocals.getByLabel('Listen to your recording')).toHaveAttribute('src', /^blob:/);
      const save = page.getByRole('button', { name: shortVoiceSongs ? 'Save and use sample' : 'Make playable preview' });
      await expect(save).toBeDisabled();
      expect(actions).toHaveLength(2);
      await page.getByLabel(shortVoiceSongs ? /I listened back/ : /This is my voice/).check();
      await save.click();
      if (shortVoiceSongs) {
        await expect(vocals.getByRole('alert')).toContainText('Upload failed. The server rejected the file size.');
        await expect(vocals.getByLabel('Listen to your recording')).toHaveAttribute('src', /^blob:/);
        await save.click();
      }
      await expect(page.getByRole('alert')).toHaveText('Temporary preparation failure');
      await save.click();
      if (shortVoiceSongs) {
        await expect(vocals.getByText('Hook.mp3 · Full-song voice', { exact: true })).toBeVisible();
        await expect(page.getByLabel('Lyrics for this take')).toHaveCount(0);
        await expect.poll(() => recordingOptions).toMatchObject({ sourceKind: 'short-voice', consentConfirmed: true, listenedAndApproved: true });
      } else await expect(page.getByLabel('Listen to the prepared voice sample')).toBeVisible();
      expect(actions.filter(action => action === 'POST /api/upload-asset')).toHaveLength(shortVoiceSongs ? 2 : 1);
      expect(uploadPayload).toMatchObject({ mimeType: 'audio/wav' });
      expect(uploadPayload.data).toMatch(/^data:audio\/wav;base64,/);
      expect(actions.filter(action => action === 'POST /api/v2/singing-references/prepare')).toHaveLength(2);
      if (shortVoiceSongs) {
        playbackWav = audio;
        const generated = vocals.getByRole('region', { name: 'Generated vocal take' });
        await generated.getByRole('button', { name: 'Retry vocal playback' }).click();
        await expect.poll(() => generated.getByLabel('Play generated vocal').evaluate((element: HTMLAudioElement) => element.currentTime)).toBeGreaterThan(0);
        const selectedPlayer = vocals.getByLabel('Play selected voice sample');
        await selectedPlayer.evaluate((element: HTMLAudioElement) => element.play().catch(() => {}));
        await expect(selectedPlayer).toHaveAttribute('src', /^blob:/);
        await selectedPlayer.evaluate((element: HTMLAudioElement) => element.play());
        await expect.poll(() => selectedPlayer.evaluate((element: HTMLAudioElement) => element.currentTime)).toBeGreaterThan(0);
        expect(actions).toContain('GET /api/v2/singing-references/recorded/audio');
      }
      await page.getByLabel('Take', { exact: true }).selectOption('earlier');
      await page.getByLabel('Track', { exact: true }).selectOption('vocal');
      await expect(page.getByLabel('Play vocal')).toHaveAttribute('src', '/fixture/vocal.wav');
      await page.getByLabel('Take', { exact: true }).selectOption('current');
      await expect(page.getByLabel('Play master')).toHaveAttribute('src', '/fixture/current.wav');
      const takeReview = page.getByRole('region', { name: 'Listen to your takes' });
      await expect(takeReview.getByRole('button', { name: 'Remove take' })).toHaveCount(0);
      await takeReview.getByLabel('Take', { exact: true }).selectOption('earlier');
      await takeReview.getByRole('button', { name: 'Remove take' }).click();
      await takeReview.getByRole('button', { name: 'Confirm removal' }).click();
      await expect(takeReview.getByLabel('Take', { exact: true })).toHaveValue('current');
      await expect(takeReview.getByRole('option', { name: 'Earlier take 1' })).toHaveCount(0);
      if (shortVoiceSongs) {
        await vocals.getByText('Saved voice samples (2)', { exact: true }).click();
        const selectedSample = vocals.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Selected', exact: true }) });
        await selectedSample.getByRole('button', { name: /Remove .* from library/ }).click();
        await selectedSample.getByRole('button', { name: 'Remove sample', exact: true }).click();
        await expect(vocals.getByText('Saved voice samples (1)', { exact: true })).toBeVisible();
        await expect(vocals.getByRole('heading', { name: 'Voice ready for this song' })).toHaveCount(0);
        await expect.poll(() => actions.at(-1)).toBe('DELETE /api/v2/singing-references/recorded');
      }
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
    await enterStudio(page);

    await agentButton(page, 'Music GPT').click();

    const musicPrompt = page.getByRole('textbox', { name: 'Prompt for Music GPT' });
    await musicPrompt.fill('Music-only draft that must not leak');

    await agentButton(page, 'Album Artist 2.0').click();

    const artworkPrompt = page.getByRole('textbox', { name: 'Prompt for Album Artist 2.0' });
    await expect(artworkPrompt).toHaveValue('');
    await artworkPrompt.fill('Artwork-only draft that must stay separate');

    await agentButton(page, 'Music GPT').click();
    await expect(page.getByRole('textbox', { name: 'Prompt for Music GPT' })).toHaveValue('Music-only draft that must not leak');
    await agentButton(page, 'Album Artist 2.0').click();
    await expect(artworkPrompt).toHaveValue('Artwork-only draft that must stay separate');
  });

  test('Vocal Lab asks a guest to sign in before opening personal voice tools', async ({ page }) => {
    await enterStudio(page);
    await agentButton(page, 'Vocal Lab').click();
    await expect(page.getByText('Sign in to access your studio.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Voice Settings', exact: true })).not.toBeVisible();
  });

  test('a provider failure remains visible and offers a safe retry', async ({ page }) => {
    const brief = 'Professional 90 BPM boom-bap production brief.';
    // Stub only the provider calls at the browser boundary. Windows WebKit can
    // send cross-origin fetches to the local backend despite Playwright routes.
    await page.addInitScript(brief => {
      const realFetch = window.fetch.bind(window);
      const beatPrompts: string[] = [];
      Object.assign(window, { studioTestBeatPrompts: beatPrompts });
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
        if (url.pathname === '/api/health') return Response.json({ services: { capabilities: { audio: { status: 'configured' } } } });
        if (url.pathname === '/api/generate') return Response.json({ output: brief });
        if (url.pathname === '/api/generate-audio') {
          beatPrompts.push(JSON.parse(String(init?.body)).prompt);
          const needsSupport = beatPrompts.length > 2;
          return Response.json({
            error: needsSupport ? 'Provider account needs attention' : 'Provider temporarily unavailable',
            details: needsSupport ? 'The provider account needs attention. Your studio credits were refunded.'
              : 'The audio provider is temporarily unavailable. Your credits were not charged.',
            isSystemCreditIssue: needsSupport,
          }, { status: 503 });
        }
        return realFetch(input, init);
      };
    }, brief);

    await enterStudio(page);
    await agentButton(page, 'Music GPT').click();
    const prompt = page.getByRole('textbox', { name: 'Prompt for Music GPT' });
    await prompt.fill('Release smoke beat');
    await page.getByRole('button', { name: 'Generate', exact: true }).click();

    const failure = page.getByRole('alert').filter({ hasText: 'Music GPT could not finish.' });
    await expect(failure).toContainText('Your credits were not charged');
    const beatPrompts = () => page.evaluate(() => (window as Window & { studioTestBeatPrompts: string[] }).studioTestBeatPrompts);
    expect(await beatPrompts()).toEqual([brief]);
    await expect(prompt).toHaveValue('Release smoke beat');
    await failure.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(beatPrompts).toEqual([brief, brief]);
    await expect(failure).toContainText('Your credits were not charged');
    await failure.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(beatPrompts).toEqual([brief, brief, brief]);
    await expect(failure).toContainText('The provider account needs attention');
    await expect(failure.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await failure.getByRole('button', { name: 'Open support' }).click();
    await expect(page).toHaveURL(/#\/studio\/support$/);
  });

  test('personal voice requests stay explicit and consent-gated', async () => {
    const studioSource = readFileSync(resolve(process.cwd(), 'src/components/StudioView.jsx'), 'utf8');
    const orchestratorSource = readFileSync(resolve(process.cwd(), 'src/components/StudioOrchestratorV2.jsx'), 'utf8');
    const generationInputSource = readFileSync(resolve(process.cwd(), 'src/utils/generationErrors.mjs'), 'utf8');
    const backendSource = readFileSync(resolve(process.cwd(), '../backend/server.js'), 'utf8');

    expect(studioSource).toContain("style: storedSpeakerUrl || storedCloneId ? 'cloned' : 'rapper'");
    expect(studioSource).toContain('...selectedVoiceInputs({ personalVoiceSelected, elevenLabsVoiceId, voiceSampleUrl');
    expect(generationInputSource).toContain("preferredProvider: personalVoiceSelected ? 'minimax-music' : null");
    expect(studioSource).not.toContain("preferredProvider: personalVoiceSelected ? 'elevenlabs-clone' : null");
    expect(studioSource).toContain('sourceAssetIds: [uploadResult.assetId]');
    expect(studioSource).toContain("mode: 'strict'");
    expect(studioSource).toContain('disabled={!elevenLabsVoiceId}');
    expect(orchestratorSource).toContain("setVoiceSource('personal');");
    expect(orchestratorSource).toContain('value="cloned" disabled={!personalVoiceStatus.available}');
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

    expect(landingSource).toContain('Gross margin must be calculated from real provider charges and billing records.');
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
    expect(studioSource).toContain('if (response.status === 401 && stillSameUser())');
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
    expect(studioSource).toContain('finalBody = beatGenerationRequest({');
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
