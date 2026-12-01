import { tracks } from './core.js';

export const DEFAULT_CLIENT_ID = '69a97c71';

export async function findTracks(params, { signal, clientId = DEFAULT_CLIENT_ID } = {}) {
  const url = new URL('https://api.jamendo.com/v3.0/tracks/');
  url.search = new URLSearchParams({ client_id: clientId, format: 'json', audioformat: 'mp32', type:'single albumtrack', ...params });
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

// The primary tags are shared with saved mixes. These alternatives only run after
// a successful response with no playable streams.
const relatedTags = {
  happy:'pop funk upbeat', sad:'piano acoustic melancholy', energetic:'rock metal punk',
  ambient:'ambient atmospheric downtempo', relaxing:'ambient lounge relaxation',
  dance:'dance electronic disco', grunge:'alternative rock punk', romantic:'acoustic soul ballad',
  chill:'lounge ambient downtempo', world:'world folk acoustic', children:'acoustic pop playful',
  retro:'disco funk synthpop'
};

// Tempo metadata remains available when the provider's tag index has no hits.
const moodTempo = {
  happy:'high', sad:'low', energetic:'high', ambient:'verylow', relaxing:'low',
  dance:'veryhigh', grunge:'high', romantic:'low', chill:'low', retro:'medium'
};

export async function discoverTracks({tag, genre = '', filters = {}, limit = 20, cursor}, options = {}) {
  const candidates = tag ? [
    {params:{tags:[tag,genre].filter(Boolean).join(' ')}, match:'exact'},
    genre ? {params:{tags:genre}, match:'genre'}
      : {params:{fuzzytags:relatedTags[tag] || tag}, match:'related'}
  ] : [{params:genre ? {tags:genre} : {},match:'exact'}];
  if (!genre && moodTempo[tag]) {
    candidates.push({params:{speed:filters.speed || moodTempo[tag]}, match:'tempo'});
  }
  const start = cursor?.stage ?? 0;
  for (let stage = start; stage < candidates.length; stage++) {
    const {params,match} = candidates[stage];
    let offset = stage === start ? cursor?.offset ?? 0 : 0;
    // Raw rows may have no stream URL. Read one extra page before broadening.
    for (let page = 0; page < 2; page++) {
      const {songs,count} = await findTracks({...filters,...params,limit,offset},options);
      offset += count;
      const next = count === limit ? {stage,offset} : null;
      if (songs.length || (page === 1 && next && (cursor || stage === candidates.length-1))) {
        return {songs,match,next};
      }
      if (!next) break;
    }
    // Load more always continues the result set the listener already sees.
    if (cursor) break;
  }
  return {songs:[],match:candidates[start].match,next:null};
}
