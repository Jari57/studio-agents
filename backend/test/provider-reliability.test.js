'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const {
  isTransientProviderError,
  providerStatus,
  runWithProviderRetry,
} = require('../services/providerReliability');

test('text route reports upstream billing as a service outage without retry or private details', async () => {
  const source = readFileSync(join(__dirname, '..', 'server.js'), 'utf8');
  const start = source.indexOf("app.post('/api/generate',");
  const end = source.indexOf("app.post('/api/orchestrate',", start);
  let handler;
  let calls = 0;
  runInNewContext(source.slice(start, end), {
    app: { post: (...args) => { handler = args.at(-1); } },
    verifyFirebaseToken() {}, requireAuthOrFreeLimit() {}, generationLimiter() {}, checkCreditsFor: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
    sanitizeInput: value => value, validatePromptSafety: () => ({ safe: true }),
    TEXT_AGENT_SYSTEM_INSTRUCTIONS: {}, GEMINI_SAFETY_SETTINGS: [], DEPRECATED_MODEL_MAP: {},
    process: { env: {} }, apiKey: 'fixture', providerStatus, isTransientProviderError, runWithProviderRetry,
    genAI: { getGenerativeModel: () => ({ generateContent: async () => {
      calls++;
      throw Object.assign(new Error('Private upstream billing details'), { status: 402 });
    } }) },
  });
  let status;
  let payload;
  await handler({ body: { prompt: 'Write an original chorus' } }, {
    status(value) { status = value; return this; },
    json(value) { payload = value; },
  });
  assert.equal(calls, 1);
  assert.equal(status, 503);
  assert.equal(payload.code, 'TEXT_PROVIDER_BILLING_UNAVAILABLE');
  assert.equal(payload.isSystemCreditIssue, true);
  assert.doesNotMatch(JSON.stringify(payload), /Private upstream billing details/);
});

test('provider retries honor Retry-After and recover from HTTP 429', async () => {
  let calls = 0;
  const delays = [];
  const result = await runWithProviderRetry(async () => {
    calls += 1;
    if (calls < 3) {
      const error = new Error('Gemini returned 429 resource exhausted');
      error.status = 429;
      error.response = { headers: { get: () => '2' } };
      throw error;
    }
    return 'generated asset';
  }, {
    sleep: async (delayMs) => delays.push(delayMs),
  });

  assert.equal(result, 'generated asset');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [2000, 2000]);
});

test('provider retries transient network failures with exponential backoff', async () => {
  let calls = 0;
  const delays = [];
  await runWithProviderRetry(async () => {
    calls += 1;
    if (calls === 1) {
      const error = new Error('fetch failed');
      error.code = 'ECONNRESET';
      throw error;
    }
    return true;
  }, {
    baseDelayMs: 500,
    random: () => 0.5,
    sleep: async (delayMs) => delays.push(delayMs),
  });

  assert.equal(calls, 2);
  assert.deepEqual(delays, [500]);
});

test('provider retries overloaded and timeout responses', () => {
  assert.equal(isTransientProviderError({ status: 503 }), true);
  assert.equal(isTransientProviderError(new Error('Model is temporarily overloaded, try again')), true);
  assert.equal(isTransientProviderError({ code: 'ETIMEDOUT' }), true);
});

test('provider fails fast for permanent request errors', async () => {
  let calls = 0;
  await assert.rejects(
    runWithProviderRetry(async () => {
      calls += 1;
      const error = new Error('Invalid prompt');
      error.status = 400;
      throw error;
    }, { sleep: async () => assert.fail('should not sleep') }),
    /Invalid prompt/
  );
  assert.equal(calls, 1);
});
