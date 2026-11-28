import { tracks } from './core.js';

export const DEFAULT_CLIENT_ID = '69a97c71';

export async function findTracks(params, { signal, clientId = DEFAULT_CLIENT_ID } = {}) {
  const url = new URL('https://api.jamendo.com/v3.0/tracks/');
  url.search = new URLSearchParams({ client_id: clientId, format: 'json', audioformat: 'mp32', ...params });
  const response = await fetch(url, { signal });
  if (response.status === 429) {
    const delay = response.headers.get('Retry-After');
    const timing = delay && /^\d{1,6}$/.test(delay) ? ' Try again in '+delay+' seconds.' : ' Try again later.';
    throw Object.assign(Error('Music catalogue request limit reached.'+timing),{status:429});
  }
  if (!response.ok) throw Error('The music catalogue is unavailable. Try again.');
  const body = await response.json();
  if (body.headers?.status !== 'success' || !Array.isArray(body.results)) throw Error('The music catalogue could not complete this request.');
  return { songs: tracks(body.results), count: body.results.length };
}

export async function refreshTrack(song, options) {
  const {songs} = await findTracks({id:song.id,limit:1},options);
  const refreshed = songs.find(item => item.id === song.id);
  if (!refreshed) throw Error('This track is no longer available.');
  return refreshed;
}
