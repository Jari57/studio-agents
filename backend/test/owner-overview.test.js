'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createOwnerOverviewHandler } = require('../services/ownerOverview');

const owner = { uid: 'fixture-admin', email: 'owner@example.test', email_verified: true };
const log = { warn() {} };

function response() {
  return {
    code: 200, headers: {},
    set(key, value) { this.headers[key.toLowerCase()] = value; },
    vary(value) { this.headers.vary = value; },
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

function handler(overrides = {}) {
  return createOwnerOverviewHandler({
    getDb() { throw new Error('Data access should not happen'); },
    async verifyIdToken() { return owner; },
    adminEmails: [owner.email],
    logger: log,
    ...overrides,
  });
}

test('owner reporting checks revocation and denies guests or unverified and ordinary accounts before reading', async () => {
  let reads = 0;
  const getDb = () => { reads++; return null; };
  const cases = [
    [undefined, async () => owner, 401],
    ['Bearer fake', async (token, revoke) => {
      assert.equal(token, 'fake');
      assert.equal(revoke, true);
      throw Object.assign(new Error('revoked'), { code: 'auth/id-token-revoked' });
    }, 401],
    ['Bearer fake', async () => ({ ...owner, email_verified: false }), 403],
    ['Bearer fake', async () => ({ ...owner, email: 'artist@example.test' }), 403],
  ];
  for (const [authorization, verifyIdToken, expected] of cases) {
    const res = response();
    await handler({ getDb, verifyIdToken })({ headers: { authorization } }, res);
    assert.equal(res.code, expected);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.vary, 'Authorization');
  }
  assert.equal(reads, 0);
});

function fakeDb(docs, count = 7) {
  return {
    collection(name) {
      if (name === 'users') return { count: () => ({ get: async () => ({ data: () => ({ count }) }) }) };
      assert.equal(name, 'video_ops');
      return { where(field, operator, value) {
        assert.deepEqual([field, operator, value], ['status', '==', 'processing']);
        return { count: () => ({ get: async () => ({ data: () => ({ count: 3 }) }) }) };
      } };
    },
    collectionGroup(name) {
      assert.equal(name, 'productionJobs');
      return {
        select(...fields) {
          assert.deepEqual(fields, ['status']);
          return {
            limit(size) {
              assert.equal(size, 251);
              return { get: async () => ({ size: docs.length, docs }) };
            },
          };
        },
      };
    },
  };
}

function job(status, path = 'users/fixture-user/productionJobs/fixture-job') {
  return { ref: { path }, data: () => ({ status, prompt: 'fixture-private-prompt', snapshot: { mediaUrls: { audio: 'https://fixture.invalid' } } }) };
}

test('owner sees state and account counts without IDs or project and asset contents', async () => {
  const docs = [
    job('completed'), job('needs_attention'), job('queued'), job('running'), job('cancelled'),
    job('unrecognized'), job('completed', 'archives/demo/productionJobs/ignore'),
  ];
  const res = response();
  await handler({ getDb: () => fakeDb(docs) })({ headers: { authorization: 'Bearer fixture' } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.payload.accountProfiles, 7);
  assert.equal(res.payload.videoOperations, 3);
  assert.deepEqual(res.payload.productionJobs, {
    observed: 6, limited: false,
    statuses: { queued: 1, running: 1, needs_attention: 1, completed: 1, cancelled: 1, other: 1 },
  });
  assert.doesNotMatch(JSON.stringify(res.payload), /fixture-user|fixture-job|fixture-private-prompt|fixture\.invalid/);
});

test('bounded job coverage is explicit and query failures do not replace counts with zero', async () => {
  const res = response();
  await handler({ getDb: () => fakeDb(Array.from({ length: 251 }, () => job('completed')), 0) })({ headers: { authorization: 'Bearer fixture' } }, res);
  assert.equal(res.payload.accountProfiles, 0);
  assert.equal(res.payload.productionJobs.limited, true);
  assert.equal(res.payload.productionJobs.statuses.completed, 250);

  const partial = response();
  const db = fakeDb([]);
  db.collectionGroup = () => { throw new Error('fixture failure'); };
  await handler({ getDb: () => db })({ headers: { authorization: 'Bearer fixture' } }, partial);
  assert.equal(partial.payload.productionJobs, null);
  assert.equal(partial.payload.accountProfiles, 7);
});
