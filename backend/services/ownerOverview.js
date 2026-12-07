'use strict';

const { isVerifiedAdmin } = require('./adminIdentity');

const JOB_LIMIT = 250;
const AUTH_FAILURES = new Set([
  'auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired',
  'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found',
]);

async function readSource(read, source, logger) {
  try {
    return await read();
  } catch (error) {
    logger.warn('Studio owner metric unavailable', { source, code: error?.code ?? 'unknown' });
    return null;
  }
}

async function readProductionJobs(db) {
  const snapshot = await db.collectionGroup('productionJobs').select('status').limit(JOB_LIMIT + 1).get();
  // The group name is reserved for jobs, but only the production account path belongs in this report.
  const candidates = snapshot.docs.filter(doc => /^users\/[^/]+\/productionJobs\/[^/]+$/.test(doc.ref.path));
  const statuses = { queued: 0, running: 0, needs_attention: 0, completed: 0, cancelled: 0, other: 0 };
  const jobs = candidates.slice(0, JOB_LIMIT);
  for (const doc of jobs) {
    const status = doc.data().status;
    statuses[Object.hasOwn(statuses, status) ? status : 'other']++;
  }
  return { observed: jobs.length, limited: snapshot.size > JOB_LIMIT, statuses };
}

function createOwnerOverviewHandler({ getDb, verifyIdToken, adminEmails, logger = console }) {
  return async function ownerOverview(req, res) {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Authorization');
    const header = req.headers.authorization;
    const token = typeof header === 'string' ? /^Bearer (\S+)$/.exec(header)?.[1] : null;
    if (!token) return res.status(401).json({ error: 'Sign in to open the Owner Center.' });

    let identity;
    try {
      const decoded = await verifyIdToken(token, true);
      identity = { uid: decoded.uid, email: decoded.email, emailVerified: decoded.email_verified === true };
    } catch (error) {
      if (AUTH_FAILURES.has(error?.code)) {
        return res.status(401).json({ error: 'Sign in again to open the Owner Center.' });
      }
      return res.status(503).json({ error: 'Owner authentication is temporarily unavailable.' });
    }
    if (!isVerifiedAdmin(identity, adminEmails)) {
      return res.status(403).json({ error: 'The Owner Center requires StudioAgentsAI admin access.' });
    }

    const db = await readSource(getDb, 'database', logger);
    if (!db) return res.status(503).json({ error: 'Studio reporting is temporarily unavailable.' });

    const [accountProfiles, productionJobs, videoOperations] = await Promise.all([
      readSource(async () => (await db.collection('users').count().get()).data().count, 'account profiles', logger),
      readSource(() => readProductionJobs(db), 'production jobs', logger),
      readSource(async () => (await db.collection('video_ops').where('status', '==', 'processing').count().get()).data().count, 'video operations', logger),
    ]);
    if (accountProfiles === null && productionJobs === null && videoOperations === null) {
      return res.status(503).json({ error: 'Studio reporting is temporarily unavailable.' });
    }
    return res.json({ asOf: new Date().toISOString(), accountProfiles, productionJobs, videoOperations });
  };
}

module.exports = { createOwnerOverviewHandler };
