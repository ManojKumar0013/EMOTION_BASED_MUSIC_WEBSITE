export async function requestApi(path, body, expectedUserId) {
  const headers = { 'X-Nextune-Format':'compact' };
  if (expectedUserId != null) headers['X-Nextune-User'] = String(expectedUserId);
  const options = { cache: 'no-store', headers, signal: AbortSignal.timeout(body === undefined ? 8000 : 12000) };
  if (body !== undefined) {
    Object.assign(headers, { 'Content-Type': 'application/json', 'X-Nextune': '1' });
    Object.assign(options, { method: 'POST', body: JSON.stringify(body) });
  }
  const response = await fetch('api/' + path, options);
  const json = response.headers.get('content-type')?.includes('application/json');
  const result = json ? await response.json() : null;
  if (!response.ok || !json) {
    throw Object.assign(Error(response.status === 429 && response.headers.get('Retry-After') ? 'Too many attempts. Try again in ' + response.headers.get('Retry-After') + ' seconds.' : result?.error || 'The account service is unavailable.'), { status: response.status, code: result?.code });
  }
  return result;
}
