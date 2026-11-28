export const MOODS = { joy: 'happy', sad: 'sad', angry: 'energetic', fear: 'ambient', calm: 'relaxing', excited: 'dance', disgust: 'grunge', love: 'romantic' };
export const LANGUAGES = { English: 'en', Hindi: 'hi', Tamil: 'ta', Telugu: 'te', Malayalam: 'ml', Kannada: 'kn', Korean: 'ko', Spanish: 'es' };
export const SPEEDS = ['', 'verylow', 'low', 'medium', 'high', 'veryhigh'];
export const hasMood = mood => Object.hasOwn(MOODS, mood);
export const emptyLibrary = () => ({ favourites: [], recent: [], moods: [], plays: 0, playlists: [] });

export function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 4096 ? url.href : '';
  } catch { return ''; }
}

export function track(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? '');
  const audio = httpsUrl(raw.audio);
  if (!id || id.length > 100 || !audio || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  return { id, name: raw.name.trim().slice(0, 200), artist: String(raw.artist_name || raw.artist || 'Unknown artist').slice(0, 200),
    image: httpsUrl(raw.image), audio, mood: hasMood(raw.mood) ? raw.mood : '' };
}

export function tracks(items) {
  const seen = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const song = track(item);
    if (song && !seen.has(song.id)) seen.set(song.id, song);
  }
  return [...seen.values()];
}

export function playlist(raw) {
  const data = tracks(raw?.data).slice(0, 30);
  if (!data.length || !raw?.name || typeof raw.name !== 'string') return null;
  const mood = typeof raw.mood === 'string' ? raw.mood.toLowerCase() : '';
  return { id: String(raw.id || '').slice(0, 100), name: raw.name.slice(0, 40), data,
    mood: hasMood(mood) ? mood : data[0].mood || 'joy',
    language: Object.values(LANGUAGES).includes(raw.language) ? raw.language : '',
    energy: SPEEDS[raw.energy] ? Number(raw.energy) : 3 };
}

export function restore(raw) {
  const state = emptyLibrary();
  if (raw?.legacyImported === true) state.legacyImported = true;
  state.favourites = tracks(raw?.favourites).slice(0, 500);
  state.recent = tracks(raw?.recent).slice(0, 30);
  if (Array.isArray(raw?.moods)) state.moods = raw.moods.filter(m => m && hasMood(m.mood) && Number.isFinite(m.ts)).slice(-2000);
  if (Number.isSafeInteger(raw?.plays) && raw.plays >= 0) state.plays = raw.plays;
  if (Array.isArray(raw?.playlists)) state.playlists = raw.playlists.map(playlist).filter(p => p?.id).slice(0, 10);
  return state;
}

// Apply one intention to the latest stored library so independent tabs can add tracks safely.
export function change(state, op) {
  if (!op || typeof op !== 'object') throw Error('Invalid library change.');
  switch (op.type) {
    case 'favourite':
    case 'played': {
      const song = track(op.song);
      if (!song) throw Error('A playable track is required.');
      if (op.type === 'played') {
        state.recent = [song, ...state.recent.filter(s => s.id !== song.id)].slice(0, 30);
        state.plays++;
      } else {
        if (op.on !== true && op.on !== false) throw Error('Choose a favourite state.');
        const remaining = state.favourites.filter(s => s.id !== song.id);
        if (op.on && remaining.length >= 500) throw Error('Your library holds up to 500 favourites.');
        state.favourites = op.on ? [song, ...remaining] : remaining;
      }
      break;
    }
    case 'mood':
      if (!hasMood(op.mood)) throw Error('Choose a valid mood.');
      state.moods = [...state.moods, { mood: op.mood, ts: Date.now() }].slice(-2000);
      break;
    case 'clear-favourites': state.favourites = []; break;
    case 'clear-recent': state.recent = []; break;
    case 'save-playlist': {
      const entry = playlist(op.playlist);
      if (!entry?.id) throw Error('Choose a playable playlist.');
      const others = state.playlists.filter(p => p.id !== entry.id);
      if (others.length >= 10) throw Error('Remove a saved playlist before adding another.');
      state.playlists = [entry, ...others];
      break;
    }
    case 'delete-playlist': state.playlists = state.playlists.filter(p => p.id !== op.id); break;
    default: throw Error('Unknown library action.');
  }
  return state;
}
