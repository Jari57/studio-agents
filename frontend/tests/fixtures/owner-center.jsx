import React from 'react';
import { createRoot } from 'react-dom/client';
import OwnerControlCenter from '../../src/components/studio/OwnerControlCenter.jsx';
import '../../src/studio-theme.css';

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (!String(input).endsWith('/api/admin/owner-overview')) return originalFetch(input, init);
  if (init?.headers?.Authorization !== 'Bearer fixture-token' || globalThis.ownerFixtureDenied) {
    return new Response(null, { status: 403 });
  }
  return Response.json({
    accountProfiles: 27,
    videoOperations: 3,
    productionJobs: { observed: 250, limited: true, statuses: { completed: 245, needs_attention: 2, running: 1, queued: 0, cancelled: 2, other: 0 } },
    asOf: '2026-12-06T19:00:00.000Z',
  });
};

const target = document.createElement('div');
target.className = 'dark-theme';
document.body.replaceChildren(target);

createRoot(target).render(
  <OwnerControlCenter
    user={{ uid: 'fixture-owner', getIdToken: async () => 'fixture-token' }}
    onBack={() => { location.hash = '#/studio/mystudio'; }}
  />
);
