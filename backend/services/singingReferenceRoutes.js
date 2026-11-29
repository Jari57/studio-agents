const { createHash } = require('node:crypto');
const { readOwnedAudio, prepareReferenceAudio, ownedAudioAsset, referenceError } = require('./voiceReferences');

const PAGE_SIZE = 50;
const REFERENCE_ID = /^[\w-]{1,200}$/;

function mountSingingReferenceRoutes(app, { auth, requireAuth, limiter, getDb, getBucket, upload, isolate, readProviderAudio, shortVoiceEnabled = () => false }) {
  const library = (db, uid) => db.collection('users').doc(uid).collection('singingReferences');
  const replyError = (res, error) => res.status(error.status || 503).json({ error: error.status ? error.message : 'Voice preparation did not finish. Your original recording is unchanged; retry preparation.' });
  async function ownedReference(db, uid, id) {
    if (typeof id !== 'string' || !REFERENCE_ID.test(id)) throw referenceError('Invalid reference', 400);
    if (!db) throw referenceError('Voice library unavailable', 503);
    const doc = library(db, uid).doc(id);
    const snapshot = await doc.get();
    const record = snapshot.exists && snapshot.data();
    if (!record || record.ownerUid !== uid || record.consent?.confirmed !== true) throw referenceError('Reference not found in your account', 404);
    return { doc, record };
  }
  app.get('/api/v2/singing-references', auth, requireAuth, async (req, res) => {
    try {
      const db = getDb();
      if (!db) throw referenceError('Voice library unavailable', 503);
      const entries = library(db, req.user.uid);
      let page = entries.orderBy('createdAt', 'desc');
      const after = req.query?.after;
      if (after !== undefined) {
        if (typeof after !== 'string' || !REFERENCE_ID.test(after)) throw referenceError('Invalid library page', 400);
        const cursor = await entries.doc(after).get();
        if (!cursor.exists) throw referenceError('This library page is unavailable. Reopen your saved samples.', 404);
        page = page.startAfter(cursor);
      }
      const result = await page.limit(PAGE_SIZE + 1).get();
      const docs = result.docs.slice(0, PAGE_SIZE);
      res.set('Cache-Control', 'private, no-store');
      res.json({
        shortVoiceSongs: shortVoiceEnabled(req.user.uid),
        references: docs.map(doc => ({ ...doc.data(), id: doc.id })),
        nextCursor: result.docs.length > PAGE_SIZE ? docs.at(-1).id : null,
      });
    } catch (error) { replyError(res, error); }
  });

  app.get('/api/v2/singing-references/:id/audio', auth, requireAuth, async (req, res) => {
    try {
      const db = getDb();
      const { record } = await ownedReference(db, req.user.uid, req.params.id);
      const audio = await readOwnedAudio(db, getBucket(), req.user.uid, { assetId: record.preparedAssetId });
      if (audio.sha256 !== record.preparedSha256) throw referenceError('This voice sample changed. Prepare it again', 409);
      res.set('Cache-Control', 'private, no-store');
      res.type('audio/wav').send(audio.bytes);
    } catch (error) {
      res.status(error.status || 503).json({ error: error.status ? error.message : 'The saved voice sample is temporarily unavailable.' });
    }
  });

  app.post('/api/v2/singing-references/prepare', auth, requireAuth, limiter, async (req, res) => {
    try {
      const { assetId, sourceKind, consentConfirmed, listenedAndApproved, reviewBeforeSave, startSeconds, durationSeconds, name, genre } = req.body || {};
      const genreLabel = typeof genre === 'string' ? genre.trim().replace(/\s+/g, ' ') : '';
      if (genreLabel.length > 64) throw referenceError('Genre must be 64 characters or fewer', 400);
      if (consentConfirmed !== true) throw referenceError('Confirm that you own this voice or have the singer’s explicit permission to clone it', 400);
      const shortVoice = sourceKind === 'short-voice';
      if (!['isolated-vocal', 'song', 'short-voice'].includes(sourceKind)) throw referenceError('Select a vocal-only recording or a song containing one singer', 400);
      if (shortVoice && !shortVoiceEnabled(req.user.uid)) throw referenceError('Short-sample song generation is unavailable', 503);
      if (shortVoice && reviewBeforeSave !== true && listenedAndApproved !== true) throw referenceError('Listen to your clip and confirm this is the authorized voice', 400);
      const approved = shortVoice && reviewBeforeSave !== true && listenedAndApproved === true;
      const db = getDb(); const bucket = getBucket(); const uid = req.user.uid;
      const source = await readOwnedAudio(db, bucket, uid, { assetId });
      let prepared = await prepareReferenceAudio(source.bytes, shortVoice
        ? { startSeconds: 0, durationSeconds: 12, shortVoice: true }
        : { startSeconds, durationSeconds });
      let processing = 'decoded-vocal-excerpt';
      if (sourceKind === 'song') {
        // Isolate only the explicitly selected excerpt, never a whole song on every retry.
        const excerpt = await upload(prepared.wav, uid, 'reference-excerpt.wav', 'audio/wav');
        const isolated = await isolate(excerpt.url);
        prepared = { ...await prepareReferenceAudio(await readProviderAudio(isolated), { durationSeconds: prepared.quality.duration }), excerpt: prepared.excerpt };
        processing = 'separated-vocal-excerpt';
      }
      const stored = await upload(prepared.wav, uid, 'singing-reference.wav', 'audio/wav');
      const hash = createHash('sha256').update(prepared.wav).digest('hex');
      const createdAt = new Date().toISOString();
      const asset = await db.collection('users').doc(uid).collection('assets').add({
        assetType: 'audio', mimeType: 'audio/wav', url: stored.url, storagePath: stored.path,
        size: stored.size, name: 'Prepared singing reference', sha256: hash, createdAt,
      });
      const record = {
        ownerUid: uid, name: typeof name === 'string' ? name.trim().slice(0, 120) || 'My singing reference' : 'My singing reference',
        ...(genreLabel ? { genre: genreLabel } : {}),
        sourceAssetId: source.asset.id, sourceSha256: source.sha256, sourceKind,
        preparedAssetId: asset.id, preparedSha256: hash, url: stored.url,
        excerpt: prepared.excerpt, quality: prepared.quality, processing,
        consent: { confirmed: true, version: 1, recordedAt: createdAt },
        status: approved ? 'ready' : 'needs-listening-review',
        review: approved ? { approved: true, reviewedAt: createdAt, reviewerUid: uid } : { approved: false },
        createdAt,
      };
      const doc = await library(db, uid).add(record);
      res.json({ reference: { ...record, id: doc.id } });
    } catch (error) { replyError(res, error); }
  });

  app.post('/api/v2/singing-references/:id/approve', auth, requireAuth, async (req, res) => {
    try {
      if (req.body?.listenedAndApproved !== true) throw referenceError('Listen to the prepared excerpt and confirm that it contains only the permitted singer', 400);
      const db = getDb();
      const { doc, record: data } = await ownedReference(db, req.user.uid, req.params.id);
      const asset = await ownedAudioAsset(db, getBucket(), req.user.uid, { assetId: data.preparedAssetId });
      if (asset.sha256 !== data.preparedSha256) throw referenceError('This reference changed; prepare it again', 409);
      const review = { approved: true, reviewedAt: new Date().toISOString(), reviewerUid: req.user.uid };
      await doc.update({ status: 'ready', review });
      res.json({ reference: { ...data, id: doc.id, status: 'ready', review } });
    } catch (error) { replyError(res, error); }
  });

  app.delete('/api/v2/singing-references/:id', auth, requireAuth, async (req, res) => {
    try {
      const { doc } = await ownedReference(getDb(), req.user.uid, req.params.id);
      await doc.delete();
      res.json({ removed: true });
    } catch (error) { replyError(res, error); }
  });
}

module.exports = { mountSingingReferenceRoutes };
