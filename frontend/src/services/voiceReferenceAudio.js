export async function readVoiceReferenceAudio({ backendUrl, getHeaders, currentUid, accountId, id, signal }) {
  if (!accountId || currentUid() !== accountId) throw new Error('Sign in to play your voice sample.');
  const headers = await getHeaders();
  if (!headers.Authorization || currentUid() !== accountId) throw new Error('Your account changed.');
  const response = await fetch(backendUrl + '/api/v2/singing-references/' + encodeURIComponent(id) + '/audio', {
    headers, signal: typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : signal,
    cache: 'no-store',
  });
  if (!response.ok || currentUid() !== accountId) throw new Error('Your voice sample could not be opened.');
  const blob = await response.blob();
  if (!blob.size || currentUid() !== accountId) throw new Error('Your voice sample is unavailable.');
  return blob;
}
