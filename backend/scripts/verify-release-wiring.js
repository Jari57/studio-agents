'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const server = readFileSync(join(__dirname, '..', 'server.js'), 'utf8');
const required = [
  "require('./services/creditReservation')",
  'createCreditReservationService({',
  '...reservationMetadataFor(req)',
  "settleDetachedReservation(op, 'refund'",
  "settleDetachedReservation(job, 'refund'",
  "settleDetachedReservation(op, 'consume'",
  "settleDetachedReservation(completedJob, 'consume'",
  "refundPendingVideoOp(op, 'video polling failed repeatedly'",
  "require('./services/accountDeletion')",
  'registerAccountDeletionRoute(app, {',
  'hasActiveUserWork:',
];

const missing = required.filter(marker => !server.includes(marker));
if (missing.length) throw new Error(`Backend release wiring is missing: ${missing.join(', ')}`);
if (server.includes('const checkCreditsFor = (featureType) => {')) {
  throw new Error('Backend still contains the legacy credit deduction middleware.');
}

console.log('Backend release wiring verified.');
