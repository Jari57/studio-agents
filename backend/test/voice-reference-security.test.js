const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { mkdtemp, readFile, unlink, rmdir } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { ownedAudioAsset, readOwnedAudio, prepareReferenceAudio, pcmQuality, approvedSingingReference, personalLyricsError } = require('../services/voiceReferences');
const { mountSingingReferenceRoutes } = require('../services/singingReferenceRoutes');
const { decodeStorageDataUrl } = require('../services/storageDataUrl');

function fixture() {
  const documents = new Map(); let counter = 0;
  const ref = key => ({
    id: key.split('/').at(-1), collection: name => collection(`${key}/${name}`),
    get: async () => ({ id: key.split('/').at(-1), exists: documents.has(key), data: () => documents.get(key) }),
    set: async data => documents.set(key, data), update: async data => documents.set(key, { ...documents.get(key), ...data }),
    delete: async () => documents.delete(key),
  });
  const collection = key => ({ doc: id => ref(`${key}/${id}`),
    add: async data => { const created = ref(`${key}/new-${++counter}`); await created.set(data); return created; },
    where: (field, _op, value) => ({ limit: () => ({ get: async () => ({ docs: [...documents.keys()].filter(k => k.startsWith(`${key}/`) && documents.get(k)[field] === value).map(k => ({ id: k.split('/').at(-1), data: () => documents.get(k) })) }) }) }),
    orderBy: () => {
      const query = after => ({ limit: count => ({ get: async () => {
        const rows = [...documents.keys()].filter(k => k.startsWith(`${key}/`))
          .sort((a, b) => documents.get(b).createdAt.localeCompare(documents.get(a).createdAt) || b.localeCompare(a));
        const start = after ? rows.findIndex(k => k.split('/').at(-1) === after.id) + 1 : 0;
        return { docs: rows.slice(start, start + count).map(k => ({ id: k.split('/').at(-1), data: () => documents.get(k) })) };
      } }), startAfter: query });
      return query();
    },
  });
  const pcm = Buffer.alloc(44100 * 20 * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(i * 440 * 2 * Math.PI / 44100)), i * 2);
  const header = Buffer.alloc(44); header.write('RIFF'); header.writeUInt32LE(pcm.length + 36, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(44100, 24); header.writeUInt32LE(88200, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  const wav = Buffer.concat([header, pcm]);
  documents.set('users/alice/assets/source', { assetType: 'audio', storagePath: 'users/alice/assets/recording.wav', url: 'https://example.test/owned.wav', mimeType: 'audio/wav' });
  const bucket = { file: () => ({ getMetadata: async () => [{ size: wav.length }], createReadStream: () => Readable.from([wav]) }) };
  return { documents, db: { collection }, bucket, wav, pcm };
}

test('source reads use the exact owner storage path and hash its actual bytes', async () => {
  const f = fixture(); const result = await readOwnedAudio(f.db, f.bucket, 'alice', { assetId: 'source' });
  assert.equal(result.sha256, createHash('sha256').update(f.wav).digest('hex'));
  await assert.rejects(readOwnedAudio(f.db, f.bucket, 'bob', { assetId: 'source' }), { status: 403 });
  await assert.rejects(ownedAudioAsset(f.db, f.bucket, 'alice', { url: 'https://example.test/unowned.wav' }), { status: 403 });
  f.documents.set('users/alice/assets/source', { assetType: 'audio', storagePath: 'users/bob/assets/secret.wav' });
  await assert.rejects(readOwnedAudio(f.db, f.bucket, 'alice', { assetId: 'source' }), { status: 403 });
});

test('real FFmpeg decodes an explicit excerpt; rejects short, silent, clipped and malformed audio', async () => {
  const f = fixture(); const result = await prepareReferenceAudio(f.wav, { startSeconds: 1, durationSeconds: 16 });
  assert.equal(result.wav.toString('ascii', 0, 4), 'RIFF'); assert.equal(result.quality.duration, 16); assert.equal(result.excerpt.startSeconds, 1);
  assert.equal(result.quality.identity, 'requires artist listening approval');
  assert.throws(() => pcmQuality(Buffer.alloc(f.pcm.length)), /silent|quiet/);
  const clipped = Buffer.alloc(f.pcm.length); for (let i = 0; i < clipped.length; i += 2) clipped.writeInt16LE(32767, i);
  assert.throws(() => pcmQuality(clipped), /clipped/);
  await assert.rejects(prepareReferenceAudio(f.wav, { startSeconds: 19, durationSeconds: 16 }), /more than 15/);
  await assert.rejects(prepareReferenceAudio(Buffer.from('not audio')), /decoded/);
  await assert.rejects(prepareReferenceAudio(Buffer.from('[playlist]\nFile1=file:///etc/passwd')), /decoded/);
});

test('browser WebM with codec parameters and non-fast-start M4A both prepare playable WAVs', async () => {
  const ffmpeg = require('ffmpeg-static');
  const dir = await mkdtemp(join(tmpdir(), 'studio-voice-format-test-'));
  const m4a = join(dir, 'capture.m4a');
  try {
    const source = ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '17'];
    execFileSync(ffmpeg, [...source, '-c:a', 'aac', m4a]);
    const bytes = await readFile(m4a);
    assert.ok(bytes.indexOf('moov') > bytes.indexOf('mdat'));
    const fromM4a = await prepareReferenceAudio(bytes, { durationSeconds: 16 });
    assert.equal(fromM4a.quality.duration, 16);
    const webm = execFileSync(ffmpeg, [...source, '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
    const fromBrowser = decodeStorageDataUrl(`data:audio/webm;codecs=opus;base64,${webm.toString('base64')}`);
    assert.deepEqual(fromBrowser, webm);
    const fromWebm = await prepareReferenceAudio(fromBrowser, { durationSeconds: 16 });
    assert.ok(Math.abs(fromWebm.quality.duration - 16) < 0.025, 'allow WebM decoder preroll');
    assert.throws(() => decodeStorageDataUrl('data:audio/webm;base64,'), /Invalid/);
  } finally {
    await unlink(m4a).catch(() => {});
    await rmdir(dir);
  }
});

test('legacy profile or voice record cannot approve a singing identity; cross-account and altered assets fail closed', async () => {
  const f = fixture(); f.documents.set('users/alice/voices/ref', { consent: { confirmed: true }, url: 'https://example.test/owned.wav' });
  await assert.rejects(approvedSingingReference(f.db, f.bucket, 'alice', 'ref'), { status: 403 });
  const reference = { ownerUid: 'alice', status: 'ready', consent: { version: 1, confirmed: true }, review: { approved: true }, preparedAssetId: 'source', preparedSha256: 'correct' };
  f.documents.set('users/alice/singingReferences/ref', reference);
  await assert.rejects(approvedSingingReference(f.db, f.bucket, 'alice', 'ref'), { status: 409 });
  f.documents.get('users/alice/assets/source').sha256 = 'correct';
  assert.equal((await approvedSingingReference(f.db, f.bucket, 'alice', 'ref')).id, 'ref');
  await assert.rejects(approvedSingingReference(f.db, f.bucket, 'bob', 'ref'), { status: 403 });
});

test('personal lyric limits never silently cut or repeat text', () => {
  assert.equal(personalLyricsError('My original hook'), null); assert.equal(personalLyricsError('a'.repeat(400)), null);
  assert.match(personalLyricsError('a'.repeat(401)), /no verses will be cut or repeated/); assert.ok(personalLyricsError(''));
});

test('actual prepare/approve routes preserve source, separate song vocals and require listening approval', async () => {
  const f = fixture(); const routes = {}; let isolated = 0; let shortEnabled = false;
  const register = (path, ...args) => { routes[path] = args.at(-1); };
  mountSingingReferenceRoutes({ get: register, post: register, delete: register }, {
    auth() {}, requireAuth() {}, limiter() {}, getDb: () => f.db, getBucket: () => f.bucket,
    upload: async bytes => ({ url: 'https://example.test/prepared.wav', path: 'users/alice/assets/prepared.wav', size: bytes.length }),
    isolate: async () => { isolated++; return 'https://example.test/isolated.wav'; }, readProviderAudio: async () => f.wav,
    shortVoiceEnabled: () => shortEnabled,
  });
  async function invoke(path, body, params = {}, uid = 'alice') { let status = 200; let value; await routes[path]({ user: { uid }, body, params }, { status: n => { status = n; return { json: result => value = result }; }, json: result => value = result }); return { status, value }; }
  assert.equal((await invoke('/api/v2/singing-references/prepare', { assetId: 'source', sourceKind: 'song', consentConfirmed: false })).status, 400);
  const prepared = await invoke('/api/v2/singing-references/prepare', { assetId: 'source', sourceKind: 'song', consentConfirmed: true, durationSeconds: 16 });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.value)); assert.equal(isolated, 1); assert.equal(prepared.value.reference.status, 'needs-listening-review');
  const id = prepared.value.reference.id;
  assert.equal((await invoke('/api/v2/singing-references/:id/approve', { listenedAndApproved: false }, { id })).status, 400);
  assert.equal((await invoke('/api/v2/singing-references/:id/approve', { listenedAndApproved: true }, { id })).value.reference.status, 'ready');
  assert.ok(f.documents.has('users/alice/assets/source'));
  const path = '/api/v2/singing-references/prepare';
  const clip = { assetId: 'source', sourceKind: 'short-voice', consentConfirmed: true };
  assert.equal((await invoke(path, { ...clip, listenedAndApproved: true })).status, 503);
  shortEnabled = true;
  assert.equal((await invoke(path, clip)).status, 400);
  const short = await invoke(path, { ...clip, listenedAndApproved: true, genre: '  R&B  / Soul  ' });
  assert.equal(short.status, 200, JSON.stringify(short.value));
  assert.equal(short.value.reference.sourceKind, 'short-voice');
  assert.equal(short.value.reference.status, 'ready');
  assert.equal(short.value.reference.genre, 'R&B / Soul');
  assert.equal(short.value.reference.quality.duration, 12);
  assert.equal((await approvedSingingReference(f.db, f.bucket, 'alice', short.value.reference.id)).id, short.value.reference.id);
  const preview = await invoke(path, { ...clip, reviewBeforeSave: true });
  assert.equal(preview.value.reference.status, 'needs-listening-review');
  await assert.rejects(approvedSingingReference(f.db, f.bucket, 'alice', preview.value.reference.id), { status: 403 });
  assert.equal((await invoke('/api/v2/singing-references/:id/approve', { listenedAndApproved: true }, { id: preview.value.reference.id })).value.reference.status, 'ready');
  await assert.rejects(approvedSingingReference(f.db, f.bucket, 'bob', short.value.reference.id), { status: 403 });
  const removalRoute = '/api/v2/singing-references/:id';
  const removalParams = { id: short.value.reference.id };
  assert.equal((await invoke(removalRoute, undefined, removalParams, 'bob')).status, 404);
  assert.deepEqual((await invoke(removalRoute, undefined, removalParams)).value, { removed: true });
  await assert.rejects(approvedSingingReference(f.db, f.bucket, 'alice', removalParams.id), { status: 403 });
  assert.ok(f.documents.has('users/alice/assets/source'));
  assert.equal(isolated, 1);
});

test('voice sample paging preserves legacy records and rejects a cursor from another account', async () => {
  const f = fixture();
  for (let i = 0; i < 51; i++) f.documents.set(`users/alice/singingReferences/take-${i}`, {
    ...(i > 0 ? { genre: 'Bachata' } : {}), createdAt: new Date(1000 * i).toISOString(),
  });
  f.documents.set('users/bob/singingReferences/other', { createdAt: new Date().toISOString(), genre: 'Trap' });
  let list;
  mountSingingReferenceRoutes({ get: (path, ...args) => { if (path === '/api/v2/singing-references') list = args.at(-1); }, post() {}, delete() {} }, {
    getDb: () => f.db,
  });
  async function page(after) {
    let status = 200; let value; const headers = {};
    await list({ user: { uid: 'alice' }, query: after ? { after } : {} }, {
      set: (key, value) => { headers[key] = value; },
      status: code => { status = code; return { json: data => { value = data; } }; },
      json: data => { value = data; },
    });
    return { status, value, headers };
  }
  const first = await page();
  assert.equal(first.value.references.length, 50);
  assert.equal(first.value.nextCursor, 'take-1');
  assert.equal(first.headers['Cache-Control'], 'private, no-store');
  const second = await page(first.value.nextCursor);
  assert.deepEqual(second.value.references.map(row => row.id), ['take-0']);
  assert.equal(second.value.references[0].genre, undefined);
  assert.equal(second.value.nextCursor, null);
  assert.equal((await page('other')).status, 404);
  assert.equal((await page('../other')).status, 400);
});

test('private WAV playback reads the prepared bytes for the owning account and checks their hash', async () => {
  const f = fixture();
  const key = 'users/alice/singingReferences/my-take';
  const hash = createHash('sha256').update(f.wav).digest('hex');
  f.documents.set(key, { ownerUid: 'alice', consent: { confirmed: true }, preparedAssetId: 'source', preparedSha256: hash });
  let handler;
  mountSingingReferenceRoutes({
    get(path, ...args) { if (path === '/api/v2/singing-references/:id/audio') handler = args.at(-1); }, post() {}, delete() {},
  }, { getDb: () => f.db, getBucket: () => f.bucket });
  async function playback(uid) {
    const result = { status: 200 };
    const res = {
      status(code) { result.status = code; return this; }, json(value) { result.body = value; },
      set(key, value) { result[key] = value; return this; }, type(value) { result.mime = value; return this; },
      send(bytes) { result.body = bytes; },
    };
    await handler({ user: { uid }, params: { id: 'my-take' } }, res);
    return result;
  }
  const result = await playback('alice');
  assert.equal(result.status, 200);
  assert.equal(result.mime, 'audio/wav');
  assert.equal(result['Cache-Control'], 'private, no-store');
  assert.deepEqual(result.body, f.wav);
  assert.equal((await playback('bob')).status, 404);
  f.documents.get(key).preparedSha256 = 'incorrect';
  assert.equal((await playback('alice')).status, 409);
});
