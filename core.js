export const MOODS = { joy: 'happy', sad: 'sad', angry: 'energetic', fear: 'ambient', calm: 'relaxing', excited: 'dance', disgust: 'grunge', love: 'romantic' };
export const LANGUAGES = { English: 'en', Hindi: 'hi', Tamil: 'ta', Telugu: 'te', Malayalam: 'ml', Kannada: 'kn', Korean: 'ko', Spanish: 'es' };
export const SPEEDS = ['', 'verylow', 'low', 'medium', 'high', 'veryhigh'];
export const hasMood = mood => typeof mood === 'string' && Object.hasOwn(MOODS, mood);
export const emptyLibrary = () => ({ favourites: [], recent: [], moods: [], plays: 0, playlists: [] });

// Relative paths let the same library play on root hosts and GitHub Pages.
const recordings = [
  ['afterglow', 'Afterglow', 'joy', 22.83, 'afterglow', ['pop', 'electronic']],
  ['night-tide', 'Night Tide', 'calm', 26.76, 'night-tide', ['ambient']],
  ['redline', 'Redline', 'angry', 15.83, 'redline', ['electronic']],
  ['rain-on-glass', 'Rain on Glass', 'sad', 52.53, 'night-tide', ['ambient']],
  ['low-lantern', 'Low Lantern', 'fear', 58.47, 'night-tide', ['ambient', 'electronic']],
  ['pulse-arcade', 'Pulse Arcade', 'excited', 48.45, 'afterglow', ['electronic', 'pop']],
  ['frayed-signal', 'Frayed Signal', 'disgust', 53.43, 'redline', ['rock', 'electronic']],
  ['velvet-letters', 'Velvet Letters', 'love', 36.29, 'afterglow', ['jazz']]
];
export const starterTracks = recordings.map(([slug, name, mood, duration, sleeve, genres]) => ({
  id:'nextune-' + slug, name, artist:'NexTune Studio', mood, duration, genres,
  audio:'media/' + slug + '.mp3', image:'media/' + sleeve + '.webp'
}));

const studioMoods = {
  happy:['joy','excited','love'], sad:['sad','calm','love'], energetic:['angry','disgust','excited'],
  ambient:['fear','calm','sad'], relaxing:['calm','sad','fear'], dance:['excited','joy','angry'],
  grunge:['disgust','angry','fear'], romantic:['love','sad','joy'], chill:['calm','love','sad'],
  world:['joy','calm','excited'], children:['joy','excited','calm'], retro:['excited','love','joy']
};

export function studioMix(tag, genre = '') {
  const moods = studioMoods[tag];
  const mix = moods ? moods.map(mood => starterTracks.find(song => song.mood === mood)) : starterTracks;
  return mix.filter(song => !genre || song.genres.includes(genre));
}

export function httpsUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 4096 ? url.href : '';
  } catch { return ''; }
}

function identifier(value) {
  if (typeof value === 'string') return value.trim();
  return Number.isSafeInteger(value) ? String(value) : '';
}

export function track(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = identifier(raw.id);
  const bundled = starterTracks.find(song => song.id === id);
  if (bundled) return {...bundled};
  const audio = httpsUrl(raw.audio);
  if (!id || id.length > 100 || !audio || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const artist = [raw.artist_name, raw.artist].find(value => typeof value === 'string' && value.trim());
  return { id, name: raw.name.trim().slice(0, 200), artist: artist?.trim().slice(0, 200) || 'Unknown artist',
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
  if (!data.length || typeof raw?.name !== 'string' || !raw.name.trim()) return null;
  const energy = typeof raw.energy === 'string' || typeof raw.energy === 'number' ? Number(raw.energy) : 0;
  const mood = typeof raw.mood === 'string' ? raw.mood.toLowerCase() : '';
  return { id: identifier(raw.id).slice(0, 100), name: raw.name.trim().slice(0, 40), data,
    revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    mood: hasMood(mood) ? mood : data[0].mood || 'joy',
    language: Object.values(LANGUAGES).includes(raw.language) ? raw.language : '',
    energy: Number.isInteger(energy) && energy >= 1 && energy <= 5 ? energy : 3 };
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

function checkRevision(saved, expected) {
  const revision = saved ? saved.revision ?? 0 : null;
  if (expected !== undefined && expected !== revision) {
    throw Object.assign(Error('This playlist changed in another tab or device. Load its latest version or save your draft as a copy.'), { code: 'playlist_conflict' });
  }
  return revision;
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
    case 'erase-history': state.recent = []; state.moods = []; state.plays = 0; break;
    case 'clear-recent': state.recent = []; break;
    case 'save-playlist': {
      const entry = playlist(op.playlist);
      if (!entry?.id) throw Error('Choose a playable playlist.');
      const saved = state.playlists.find(p => p.id === entry.id);
      const revision = checkRevision(saved, op.expectedRevision);
      entry.revision = (revision ?? 0) + 1;
      const others = state.playlists.filter(p => p.id !== entry.id);
      if (others.length >= 10) throw Error('Remove a saved playlist before adding another.');
      state.playlists = [entry, ...others];
      break;
    }
    case 'delete-playlist':
      checkRevision(state.playlists.find(p => p.id === op.id), op.expectedRevision);
      state.playlists = state.playlists.filter(p => p.id !== op.id);
      break;
    default: throw Error('Unknown library action.');
  }
  return state;
}
