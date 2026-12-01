import { requestApi } from './api.js';
import { MOODS, LANGUAGES, SPEEDS, emptyLibrary, change, restore, tracks, playlist, starterTracks, studioMix } from './core.js';
import { DEFAULT_CLIENT_ID, discoverTracks, findTracks, refreshTrack } from './catalog.js';

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const catalogAudio = $('audioEl');
const customAudio = new Audio();
let audio = catalogAudio;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const presets = { Happy: 'happy', Workout: 'energetic', Chill: 'chill', Party: 'dance', Travel: 'world', Wedding: 'romantic', Kids: 'children', Retro: 'retro' };
const guestKey = 'nextune.guest.v2';
let user = null;
let onlineAccounts = false;
let clientId = DEFAULT_CLIENT_ID;
let library = emptyLibrary();
let libraryVersion = 0;
let customCursor = null;
let customTracks = [];
let providerTracks = [];
let customGeneration = 0;
let page = 'home';
let mutations = Promise.resolve();
let ephemeral = false;
const accountEvents = typeof BroadcastChannel === 'function' ? new BroadcastChannel('nextune.account') : null;
accountEvents?.addEventListener('message', () => location.reload());

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function button(text, label, action, className = 'btn btn-sm') {
  const el = node('button', className, text);
  el.type = 'button';
  el.setAttribute('aria-label', label);
  el.addEventListener('click', action);
  return el;
}
function art(song, className) {
  if (!song.image) return node('span', className);
  const img = node('img', className);
  img.alt = '';
  img.loading = 'lazy';
  img.addEventListener('error', () => img.replaceWith(node('span', className)), { once: true });
  img.src = song.image;
  return img;
}
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3500);
}
let reloading = false;
function reloadAccount() {
  if (reloading) return;
  reloading = true;
  $('app').hidden = true;
  $('profileDrop').classList.remove('open');
  location.reload();
}
async function api(path, body) {
  try {
    return await requestApi(path, body, user?.id);
  } catch (error) {
    if (user && (error.status === 401 || error.code === 'session_changed' || (error.status === 403 && path.startsWith('admin/')))) reloadAccount();
    throw error;
  }
}
function localRead(key) {
  const value = localStorage.getItem(key);
  try { return JSON.parse(value); } catch { return null; }
}
function readGuest() {
  const raw = localStorage.getItem(guestKey);
  if (raw === null) return emptyLibrary();
  const data = JSON.parse(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Unreadable guest library.');
  return restore(data);
}
function useTemporaryLibrary() {
  ephemeral = true;
  $('pdEmail').textContent = $('sidebarUserEmail').textContent = 'Temporary library · this tab only';
  toast('Browser storage is unavailable or unreadable. Changes will last for this tab only.');
}
async function loadLibrary() {
  const result = await api('library');
  library = restore(result.library);
  libraryVersion = result.version;
}
async function saveChange(op) {
  const body = {...op,userId:user.id,knownVersion:libraryVersion,requestId:crypto.randomUUID()};
  let result;
  try { result = await api('library',body); }
  catch (error) {
    if (error.status || reloading) throw error;
    result = await api('library',body);
  }
  if (result.library) library = restore(result.library);
  else {
    change(library,op);
    if (result.moodEvent) library.moods[library.moods.length-1] = result.moodEvent;
  }
  libraryVersion = result.version;
}
function mutate(op) {
  const pending = mutations.then(async () => {
    if (op.type === 'favourite' && pendingFavourites.get(op.song.id) !== op) return library;
    try {
      if (user) await saveChange(op);
      else await updateGuest(op);
    } catch (e) {
      if (e.code === 'playlist_conflict') {
        try {
          if (user) await loadLibrary();
          else if (!ephemeral) library = readGuest();
          refreshLibrary();
        } catch { /* Keep the draft recovery action available if refreshing also fails. */ }
      }
      throw e;
    }
    refreshLibrary();
    return library;
  });
  mutations = pending.catch(e => toast(e.message));
  return pending;
}

async function updateGuest(op) {
  const update = () => {
    let state;
    if (!ephemeral) {
      try { state = readGuest(); } catch { useTemporaryLibrary(); }
    }
    state ??= structuredClone(library);
    change(state, op);
    if (!ephemeral) {
      try { localStorage.setItem(guestKey, JSON.stringify(state)); }
      catch { useTemporaryLibrary(); }
    }
    library = state;
  };
  if (!ephemeral && navigator.locks) await navigator.locks.request(guestKey, update);
  else update();
}
window.addEventListener('storage', e => {
  if (!user && !ephemeral && (e.key === guestKey || e.key === null)) {
    try { library = readGuest(); refreshLibrary(); }
    catch { useTemporaryLibrary(); }
  }
});
const pendingFavourites = new Map();
const isFav = id => pendingFavourites.get(id)?.on ?? library.favourites.some(s => s.id === id);
async function favourite(song) {
  const op = {type:'favourite', song, on:!isFav(song.id)};
  pendingFavourites.set(song.id,op);
  refreshHearts();
  try { await mutate(op); }
  catch { /* The mutation queue reports the save error. */ }
  finally {
    if (pendingFavourites.get(song.id) === op) {
      pendingFavourites.delete(song.id);
      refreshHearts();
    }
  }
}

function closeSidebar() {
  const wasOpen = !$('sidebar').inert;
  $('sidebar').inert = true;
  for (const id of ['sidebar','menuBtn','sidebarOverlay']) $(id).classList.remove('open');
  $('menuBtn').setAttribute('aria-expanded', 'false');
  if (wasOpen) $('menuBtn').focus();
}
function toggleSidebar() {
  if (!$('sidebar').inert) return closeSidebar();
  closeProfile();
  $('sidebar').inert = false;
  for (const id of ['sidebar','menuBtn','sidebarOverlay']) $(id).classList.add('open');
  $('menuBtn').setAttribute('aria-expanded', 'true');
  $('snav-home').focus();
}
function closeProfile() {
  $('profileDrop').classList.remove('open');
  $('avatarBtn').setAttribute('aria-expanded', 'false');
}
function toggleProfile() {
  const open = $('profileDrop').classList.toggle('open');
  $('avatarBtn').setAttribute('aria-expanded', String(open));
  if (open) $('profileDrop').querySelector('button').focus();
}
function navTo(next, resetScroll = true) {
  if (!$('page-' + next) || (next === 'admin' && !user?.isAdmin)) return;
  page = next;
  feed.autoplayAt = null;
  closeSidebar();
  closeProfile();
  closeSearch();
  all('.page').forEach(el => el.classList.toggle('active', el.id === 'page-' + page));
  all('.sidebar-item').forEach(el => el.classList.toggle('active', el.id === 'snav-' + page));
  if (resetScroll) document.querySelector('.page-scroll').scrollTop = 0;
  refreshLibrary();
  if (page === 'favorites' && user) checkIdentity();
  if (page === 'admin') refreshAdmin();
}
async function signOut() {
  if (!user) return;
  await mutations;
  await api('logout', {});
  accountEvents?.postMessage('changed');
  location.reload();
}

const feed = { tag: null, mood: '', songs: [], cursor: null, match: 'exact', controller: null };
function selectFeed(key, preset = false) {
  navTo('home',false);
  feed.tag = key ? (preset ? presets[key] : MOODS[key]) : '';
  if (!key) $('genreFilter').value = '';
  feed.mood = preset ? '' : key;
  for (const btn of all('button[data-mood]')) {
    const active = btn.dataset.mood === feed.mood;
    btn.classList.toggle('on', active);
    btn.setAttribute('aria-pressed', active);
  }
  if (preset) {
    all('.sidebar-item').forEach(el => el.classList.toggle('active', el.dataset.preset === key));
    applyMoodBackground('');
  } else {
    applyMoodBackground(key);
    if (key) mutate({ type: 'mood', mood: key }).catch(() => {});
  }
  $('songSectionTitle').textContent = preset ? key + ' playlist' : key ? 'Songs for ' + moodName(key) : 'All music';
  $('songsSection').hidden = false;
  fetchFeed(false,Boolean(key && $('moodAutoplay').checked));
  $('songsSection').scrollIntoView({block:'start',behavior:'instant'});
}
async function customPage(generation) {
  const button = $('moreCustom');
  button.disabled = true;
  try {
    const page = await api('songs?mood='+encodeURIComponent(feed.mood)+(customCursor ? '&before='+customCursor : ''));
    if (customGeneration !== generation) return;
    customTracks = mergeSongs([...customTracks,...tracks(page.items)]);
    customCursor = page.next;
    button.textContent = 'More custom tracks';
    button.hidden = !customCursor;
    renderFeed();
  } catch (error) {
    if (customGeneration !== generation) return;
    button.textContent = 'Retry custom tracks';
    button.hidden = false;
  } finally { if (customGeneration === generation) button.disabled = false; }
}
async function fetchFeed(append, autoplay = false) {
  if (feed.tag === null || (append && (!feed.cursor || feed.controller))) return;
  feed.controller?.abort();
  const task = new AbortController();
  feed.controller = task;
  if (!append) {
    feed.autoplayAt = autoplay ? selection : null;
    customGeneration++;
    customCursor = null;
    $('moreCustom').hidden = true;
    customTracks = [];
    providerTracks = [];
    feed.cursor = null;
    feed.match = 'exact';
    feed.studio = studioMix(feed.tag,$('genreFilter').value);
    if (onlineAccounts && feed.mood && !$('genreFilter').value) customPage(customGeneration);
  }
  $('clearGenre').hidden = true;
  $('browseCatalogue').hidden = true;
  $('feedStatus').textContent = feed.studio.length ? 'Studio tracks ready. Finding more music…' : 'Finding music…';
  $('loadMore').hidden = true;
  renderFeed();
  try {
    const result = await discoverTracks({tag:feed.tag,genre:$('genreFilter').value,cursor:feed.cursor},
      {signal:AbortSignal.any([task.signal,AbortSignal.timeout(10000)]),clientId});
    if (task.signal.aborted) return;
    providerTracks = mergeSongs([...providerTracks,...result.songs]);
    feed.cursor = result.next;
    if (result.songs.length) feed.match = result.match;
    $('browseCatalogue').hidden = !!providerTracks.length || !feed.tag;
    $('clearGenre').hidden = !!providerTracks.length || !$('genreFilter').value;
    const noMatches = feed.studio.length ? 'Your Studio mix is ready.' : 'No Jamendo matches for this filter.';
    $('feedStatus').textContent = !providerTracks.length ? noMatches
      : feed.match === 'genre' ? 'More from Jamendo in your selected genre.'
      : feed.match === 'tempo' ? 'More from Jamendo at a similar tempo.'
      : feed.match === 'related' ? 'More from Jamendo with related music tags.' : '';
  } catch (error) {
    if (task.signal.aborted) return;
    $('clearGenre').hidden = !!providerTracks.length || !$('genreFilter').value;
    $('feedStatus').replaceChildren(error.status === 429 ? error.message+' ' : 'Jamendo is unavailable. ',
      button('Retry','Retry loading tracks',() => fetchFeed(append)));
  } finally {
    if (feed.controller === task) {
      feed.controller = null;
      $('loadMore').hidden = !feed.cursor;
      renderFeed();
    }
  }
}
let searchTimer, searchController;
function closeSearch() {
  clearTimeout(searchTimer);
  searchController?.abort();
  $('searchResults').classList.remove('open');
}
function search() {
  closeSearch();
  const query = $('searchInput').value.trim();
  if (!query) return;
  const controller = new AbortController();
  searchController = controller;
  const drop = $('searchResults');
  const needle = query.toLowerCase();
  const matches = starterTracks.filter(song => (song.name+' '+song.artist).toLowerCase().includes(needle));
  const status = node('p','sr-empty','Searching Jamendo…');
  function searchItem(song,i) {
    const item = button('', 'Play '+song.name+' by '+song.artist, () => {
      play(matches,i);
      $('searchInput').focus();
      closeSearch();
    }, 'sr-item');
    item.append(art(song,'sr-art'),node('span','sr-title',song.name),node('span','sr-artist',song.artist));
    return item;
  }
  drop.replaceChildren(...matches.map(searchItem));
  drop.classList.add('open');
  if (matches.length >= 8) return;
  drop.append(status);
  searchTimer = setTimeout(async () => {
    try {
      const {songs} = await findTracks({ search:query, limit:8-matches.length },
        {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]),clientId});
      if (controller.signal.aborted) return;
      status.remove();
      for (const song of songs) {
        if (matches.some(match => match.id === song.id)) continue;
        matches.push(song);
        drop.append(searchItem(song,matches.length-1));
      }
      if (!matches.length) drop.append(node('p','sr-empty','No matching tracks.'));
    } catch {
      if (controller.signal.aborted) return;
      status.replaceChildren('Jamendo search is unavailable. ',button('Retry','Retry search',search));
    }
  }, 300);
}

let queue = [], index = -1, selection = 0, counted = false;
let context, analyser, bars = [], frame, frequencies;
function stopVisualizer() {
  cancelAnimationFrame(frame);
  frame = null;
  $('visualizerWrap').classList.remove('on');
}
function visualize() {
  if (audio.paused || document.hidden || reduceMotion.matches || !analyser || audio !== catalogAudio) {
    stopVisualizer();
    return;
  }
  cancelAnimationFrame(frame);
  $('visualizerWrap').classList.add('on');
  analyser.getByteFrequencyData(frequencies);
  bars.forEach((bar,i) => { bar.style.height = Math.max(4, frequencies[i] / 255 * 80) + 'px'; });
  frame = requestAnimationFrame(visualize);
}
function setupVisualizer() {
  if (audio !== catalogAudio || reduceMotion.matches || context || !window.AudioContext) return;
  try {
    context = new AudioContext();
    analyser = context.createAnalyser();
    analyser.fftSize = 128;
    const source = context.createMediaElementSource(audio);
    source.connect(analyser);
    analyser.connect(context.destination);
    frequencies = new Uint8Array(analyser.frequencyBinCount);
    bars = Array.from({ length: 48 }, () => node('div','vis-bar'));
    $('visualizerWrap').replaceChildren(...bars);
  } catch { analyser = null; }
}
function cardQueue() {
  if (queue.length) return queue;
  return feed.songs.length ? feed.songs : starterTracks;
}
function cardSong() { return cardQueue()[Math.max(index,0)]; }

function renderQueue() {
  if (!$('queuePanel').open) return;
  const list = $('queueList');
  const focused = [...list.children].findIndex(row => row.contains(document.activeElement));
  const songs = cardQueue();
  list.replaceChildren(...songs.map((song,i) => {
    const row = node('li');
    const pick = button(song.name + ' · ' + song.artist,'Play ' + song.name + ' from queue',() => play(songs,i),'queue-track');
    if (i === index) pick.setAttribute('aria-current','true');
    row.append(pick);
    return row;
  }));
  if (focused >= 0) list.children[focused]?.firstChild.focus({preventScroll:true});
}

function showCardMetadata(song) {
  $('cardTitle').textContent = song.name;
  $('cardArtist').textContent = song.artist;
  $('cardSource').href = /^\d+$/.test(song.id) ? 'https://www.jamendo.com/track/'+song.id : song.audio;
  const cover = $('cardArt');
  if (song.image && (cover.getAttribute('src') !== song.image || cover.hidden)) {
    const image = new Image();
    image.id = 'cardArt';
    image.alt = '';
    image.addEventListener('error',() => { image.hidden = true; },{once:true});
    image.src = song.image;
    cover.replaceWith(image);
  } else if (!song.image) {
    cover.removeAttribute('src');
    cover.hidden = true;
  }
  const total = cardQueue().length;
  $('cardPosition').textContent = (index < 0 ? 1 : index+1)+' / '+total;
  $('cardPrev').disabled = index <= 0;
  $('cardNext').disabled = Math.max(index,0) >= total-1;
  document.querySelector('[data-action="prevSong"]').disabled = index <= 0;
  document.querySelector('[data-action="nextSong"]').disabled = index < 0 || index >= total-1;
  renderQueue();
}

function describeTrack(song) {
  showCardMetadata(song);
  $('playerTitle').textContent = song.name;
  $('playerArtist').textContent = song.artist;
  $('playerArt').hidden = !song.image;
  if (song.image) $('playerArt').src = song.image;
}
function useAudio(nextAudio) {
  if (nextAudio !== audio) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    nextAudio.muted = audio.muted;
    audio = nextAudio;
  }
  audio.volume = Number($('volSlider').value);
}
function play(songs, at) {
  if (!songs[at]) return;
  queue = [...songs];
  index = at;
  const song = queue[index];
  const generation = ++selection;
  counted = false;
  // Custom media may stream without CORS. Give it a plain audio element path.
  useAudio(/^\d+$/.test(song.id) ? catalogAudio : customAudio);
  audio.src = song.audio;
  describeTrack(song);
  $('playerBar').inert = false;
  $('playerBar').classList.add('open');
  updateTime();
  refreshPlayer();
  setupVisualizer();
  if (context?.state === 'suspended') context.resume().catch(() => {});
  audio.play().catch(error => {
    if (generation !== selection || error.name === 'AbortError') return;
    toast(error.name === 'NotAllowedError' ? 'Press Play to start listening.' : 'Unable to play this stream. Retry or choose another track.');
  });
}
function togglePlay() {
  feed.autoplayAt = null;
  if (!queue[index]) return;
  if (audio.error) { play(queue,index); return; }
  if (audio.paused) {
    if (context?.state === 'suspended') context.resume().catch(() => {});
    audio.play().catch(() => toast('Unable to play this stream.'));
  } else audio.pause();
}
function stopAudio() {
  selection++;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  index = -1;
  queue = [];
  stopVisualizer();
  $('playerBar').classList.remove('open');
  $('playerBar').inert = true;
  showCardMetadata(cardSong());
  updateTime();
  refreshPlayer();
}
function time(s) { return Number.isFinite(s) ? Math.floor(s/60) + ':' + String(Math.floor(s%60)).padStart(2,'0') : '0:00'; }
function updateTime() {
  const duration = Number.isFinite(audio.duration) && queue[index] ? audio.duration : 0;
  const elapsed = duration ? audio.currentTime : 0;
  $('seekCurrent').textContent = $('cardElapsed').textContent = time(elapsed);
  $('seekTotal').textContent = time(duration);
  const cardDuration = duration || cardSong().duration;
  $('cardDuration').textContent = cardDuration ? time(cardDuration) : '–:––';
  for (const slider of [$('seekBar'),$('cardSeek')]) {
    slider.disabled = duration <= 0;
    slider.value = duration ? 100*elapsed/duration : 0;
    slider.setAttribute('aria-valuetext',time(elapsed)+' of '+time(duration));
  }
}
function refreshPlayer() {
  const playing = !!queue[index] && !audio.paused && !audio.ended;
  $('cardPlay').classList.toggle('is-playing',playing);
  $('cardPlay').setAttribute('aria-label',playing ? 'Pause track' : 'Play track');
  const saved = isFav(cardSong().id);
  $('cardFavourite').setAttribute('aria-pressed',String(saved));
  $('cardFavourite').setAttribute('aria-label',saved ? 'Remove from favourites' : 'Add to favourites');
  $('playBtn').textContent = audio.paused ? '▶' : '⏸';
  $('playBtn').setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  setFavButton($('playerFavBtn'), queue[index]?.id);
  all('[data-track]').forEach(el => el.classList.toggle('playing', el.dataset.track === queue[index]?.id));
}
function setFavButton(btn, id) {
  const active = isFav(id);
  btn.textContent = active ? '♥' : '♡';
  btn.setAttribute('aria-label', active ? 'Remove from favourites' : 'Add to favourites');
  btn.setAttribute('aria-pressed', active);
  btn.classList.toggle('active', active);
}
function trackRow(song, onPlay, compact, onRemove) {
  const row = node('article', compact ? 'recent-row' : 'song-card');
  row.setAttribute('role','listitem');
  row.dataset.track = song.id;
  const info = node('div', compact ? 'recent-info' : 'song-info');
  info.append(node('span',compact ? 'recent-name' : 'song-name',song.name), node('span', compact ? 'recent-artist' : 'song-artist',song.artist));
  const actions = node('div', compact ? 'recent-actions' : 'song-actions');
  const fav = button('', '', () => favourite(song),'song-fav-btn');
  setFavButton(fav,song.id);
  actions.append(button('▶','Play ' + song.name,onPlay,'song-play-btn'), fav);
  if (onRemove) actions.append(button('×','Remove ' + song.name, onRemove,'vpb-icon-btn'));
  row.classList.toggle('playing', song.id === queue[index]?.id);
  row.append(art(song,compact ? 'recent-art' : 'song-art'), info, actions);
  return row;
}
function renderRows(container, songs, compact = false, remove) {
  container.replaceChildren(...songs.map((song,i) => {
    const onRemove = remove ? () => remove(i) : undefined;
    return trackRow(song,() => play(songs,i),compact,onRemove);
  }));
}
function mergeSongs(songs) {
  const unique = new Map();
  for (const song of songs) if (!unique.has(song.id)) unique.set(song.id,song);
  return [...unique.values()];
}
function renderFeed() {
  feed.songs = mergeSongs([...feed.studio,...customTracks,...providerTracks]);
  const grid = $('songGrid');
  // A listener can focus or play a Studio track while the provider request is in flight.
  for (const [i,song] of feed.songs.entries()) {
    const current = grid.children[i];
    if (current?.trackRecord === song) continue;
    const row = trackRow(song,() => play(feed.songs,i),false);
    row.trackRecord = song;
    if (current) current.replaceWith(row);
    else grid.append(row);
  }
  while (grid.children.length > feed.songs.length) grid.lastChild.remove();
  $('feedTransport').hidden = !feed.songs.length;
  $('shuffleFeed').disabled = feed.songs.length < 2;
  $('streamLabel').hidden = !providerTracks.length;
  if (feed.autoplayAt === selection && feed.songs.length) {
    feed.autoplayAt = null;
    play(feed.songs,0);
  } else if (!queue.length) {
    showCardMetadata(cardSong());
    updateTime();
    refreshPlayer();
  }
}

function shuffle(items) {
  for (let i=items.length-1; i>0; i--) {
    const j = Math.floor(Math.random()*(i+1));
    [items[i],items[j]] = [items[j],items[i]];
  }
  return items;
}
function refreshHearts() {
  for (const el of all('[data-track]')) {
    const btn = el.querySelector('.song-fav-btn');
    if (btn) setFavButton(btn,el.dataset.track);
  }
  refreshPlayer();
}
function refreshLibrary() {
  $('favBadge').textContent = library.favourites.length;
  refreshHearts();
  if (page === 'favorites') {
    $('favEmpty').hidden = !!library.favourites.length;
    renderRows($('favoritesGrid'), library.favourites);
  } else if (page === 'recent') {
    $('recentEmpty').hidden = !!library.recent.length;
    renderRows($('recentList'),library.recent,true);
  } else if (page === 'dashboard' || page === 'analytics') renderStats();
  else if (page === 'playlist-builder') renderSaved();
}
function moodName(key) { return key === 'fear' ? 'Anxious' : key.charAt(0).toUpperCase() + key.slice(1); }
function renderStats() {
  const dash = page === 'dashboard';
  const prefix = dash ? 'ds' : 'an';
  $(prefix + 'Songs').textContent = library.plays;
  $(prefix + 'Favs').textContent = library.favourites.length;
  $(prefix + 'Moods').textContent = library.moods.length;
  const counts = new Map(Object.keys(MOODS).map(mood => [mood,0]));
  const cutoff = Date.now() - 7 * 86400000;
  for (const m of library.moods) if (dash || m.ts >= cutoff) counts.set(m.mood, counts.get(m.mood) + 1);
  const ranked = [...counts].filter(([,n]) => n).sort((a,b) => b[1]-a[1]);
  if (dash) {
    $('dashWelcome').textContent = 'Welcome back, ' + (user?.name || 'listener');
    $('dashMoodChips').replaceChildren(...ranked.map(([m,n]) => node('span','mood-chip',moodName(m) + ' ×' + n)));
    if (!ranked.length) $('dashMoodChips').textContent = 'Choose a mood to start your history.';
    $('dashRecPlaylists').replaceChildren(...['Happy','Chill','Workout','Party'].map(m => button(m, m + ' playlist', () => selectFeed(m,true),'rec-card')));
    renderRows($('dashRecent'), library.recent.slice(0,5),true);
    if (!library.recent.length) $('dashRecent').textContent = 'Your recently played tracks will appear here.';
  } else {
    const max = ranked[0]?.[1] || 1;
    $('moodBarChart').replaceChildren(...[...counts].map(([m,n]) => {
      const col = node('div','chart-col');
      const bar = node('div','chart-bar');
      bar.style.height = Math.max(5, n/max * 140) + 'px';
      bar.style.background = EMO_COLORS[m][0];
      col.append(node('span','chart-count',n), bar, node('span','chart-name',moodName(m)));
      return col;
    }));
    $('moodTimeline').replaceChildren(...library.moods.slice(-10).reverse().map(m => node('p','mood-entry',moodName(m.mood) + ' · ' + new Date(m.ts).toLocaleString())));
    if (!library.moods.length) $('moodTimeline').textContent = 'No mood sessions yet.';
    $('insightText').textContent = ranked.length ? 'Your most selected mood in the past seven days is ' + moodName(ranked[0][0]) + '.' : 'Choose a mood to see your weekly listening pattern.';
  }
}

const EMO_COLORS = {
  joy     : ['#FFD700','#FF8C00','#FFA500'],
  sad     : ['#1a237e','#0d47a1','#546e7a'],
  angry   : ['#b71c1c','#e64a19','#ff6f00'],
  fear    : ['#4a148c','#1a237e','#212121'],
  calm    : ['#00695c','#006064','#00796b'],
  excited : ['#e040fb','#7b1fa2','#ff4081'],
  disgust : ['#2e7d32','#388e3c','#1b5e20'],
  love    : ['#c2185b','#e91e63','#ad1457'],
};
function buildStars() {
  const layer = document.getElementById('starLayer');
  if (!layer) return;
  layer.innerHTML = '';
  for (let i = 0; i < 90; i++) {
    const s = document.createElement('div');
    s.className = 'star';
    s.style.cssText = `
      left:${Math.random()*100}%;
      top:${Math.random()*100}%;
      width:${1 + Math.random()*2.5}px;
      height:${1 + Math.random()*2.5}px;
      animation-delay:${Math.random()*4}s;
      animation-duration:${2 + Math.random()*3}s;
    `;
    layer.appendChild(s);
  }
}

function buildRain() {
  const layer = document.getElementById('rainLayer');
  if (!layer) return;
  layer.innerHTML = '';
  for (let i = 0; i < 100; i++) {
    const d = document.createElement('div');
    d.className = 'rain-drop';
    d.style.cssText = `
      left:${Math.random()*100}%;
      top:-${10 + Math.random()*20}px;
      animation-delay:-${Math.random()*2}s;
      animation-duration:${0.5 + Math.random()*0.6}s;
      height:${14 + Math.random()*22}px;
    `;
    layer.appendChild(d);
  }
}


function buildFire() {
  const layer = document.getElementById('fireLayer');
  if (!layer) return;
  layer.innerHTML = '';
  const fireColors = [
    'radial-gradient(circle, #fff700, #ff8c00)',
    'radial-gradient(circle, #ff8c00, #ff4500)',
    'radial-gradient(circle, #ff4500, #8b0000)',
    'radial-gradient(circle, #ffaa00, #ff6000)',
    'radial-gradient(circle, #fff, #ffcc00)',
  ];
  for (let i = 0; i < 70; i++) {
    const e = document.createElement('div');
    e.className = 'fire-particle';
    const size = 6 + Math.random() * 14;
    e.style.cssText = `
      left:${Math.random() * 100}%;
      bottom:${Math.random() * 15}%;
      width:${size}px;
      height:${size * (1.2 + Math.random())}px;
      background:${fireColors[Math.floor(Math.random()*fireColors.length)]};
      animation-delay:-${Math.random() * 3}s;
      animation-duration:${1.2 + Math.random() * 2}s;
      filter:blur(${Math.random()*2}px);
    `;
    layer.appendChild(e);
  }
}

function buildHearts() {
  const layer = document.getElementById('heartLayer');
  if (!layer) return;
  layer.innerHTML = '';
  const hearts = ['❤️','💕','💖','💗','💓'];
  for (let i = 0; i < 30; i++) {
    const h = document.createElement('div');
    h.className = 'heart';                          
    h.textContent = hearts[Math.floor(Math.random() * hearts.length)];
    h.style.cssText = `
      left:${Math.random() * 100}%;
      animation-delay:${Math.random() * 5}s;
      animation-duration:${4 + Math.random() * 4}s;
      font-size:${14 + Math.random() * 24}px;
    `;
    layer.appendChild(h);
  }
}
function applyMoodBackground(mood) {
  const colors = EMO_COLORS[mood] || ['#51428a','#30315b','#402641'];
  colors.forEach((color,i) => { $('orb'+(i+1)).style.background = color; });
  const layers = { sad: 'rainLayer', angry: 'fireLayer', calm: 'breatheLayer', love: 'heartLayer' };
  const builders = { sad: buildRain, angry: buildFire, love: buildHearts };
  for (const [key,id] of Object.entries(layers)) {
    const active = !reduceMotion.matches && key === mood;
    if (active && !$(id).childElementCount) builders[key]?.();
    $(id).classList.toggle('on', active);
  }
  document.body.dataset.mood = mood;
}

let draft = null, buildTask;
function builderSettings() {
  const mood = $('builderMood').value;
  return { name: $('builderName').value.trim() || 'My ' + moodName(mood) + ' mix', mood,
    energy: Number($('builderEnergy').value), language: $('builderLang').value };
}
function renderDraft() {
  $('draftPanel').hidden = !draft?.data.length;
  if (!draft) return;
  $('draftTitle').textContent = draft.name;
  renderRows($('draftList'),draft.data,true,i => {
    draft.data.splice(i,1);
    renderDraft();
  });
}
function invalidateBuild() {
  buildTask?.abort();
  buildTask = null;
  $('buildMix').disabled = false;
  $('builderStatus').textContent = '';
}
async function buildMix() {
  invalidateBuild();
  const task = new AbortController();
  buildTask = task;
  const settings = builderSettings();
  const count = Number($('builderCount').value);
  if (!Number.isInteger(count) || count < 5 || count > 30) return;
  $('buildMix').disabled = true;
  $('builderStatus').textContent = 'Finding tracks…';
  try {
    const params = { speed: SPEEDS[settings.energy] };
    if (settings.language) params.lang = settings.language;
    const { songs,match } = await discoverTracks({tag:MOODS[settings.mood],limit:count,filters:params},
      {clientId,signal:AbortSignal.any([task.signal,AbortSignal.timeout(12000)])});
    if (task.signal.aborted) return;
    if (!songs.length) {
      $('builderStatus').textContent = draft?.data.length
        ? 'No matches. Your current draft is still available to edit or save.'
        : 'No matches. Try another language or energy level.';
      return;
    }
    draft = { ...settings, data:songs, id:crypto.randomUUID(), revision:null };
    $('builderStatus').textContent = songs.length + (match === 'tempo' ? ' tracks at your selected energy level.' : match === 'related' ? ' related tracks in your mix.' : ' tracks in your mix.');
    $('copyMix').hidden = true;
    renderDraft();
  } catch {
    if (!task.signal.aborted) $('builderStatus').textContent = 'Could not build your mix. Try again.';
  } finally {
    if (buildTask === task) { $('buildMix').disabled = false; buildTask = null; }
  }
}
function renderSaved() {
  $('savedList').replaceChildren(...library.playlists.map(entry => {
    const row = node('div','vpb-saved-row');
    const info = node('div','vpb-saved-info');
    info.append(node('strong','vpb-saved-name',entry.name),node('span','vpb-saved-meta',entry.data.length + ' tracks · ' + moodName(entry.mood)));
    const actions = node('div','vpb-saved-actions');
    actions.append(button('Load','Load ' + entry.name, () => {
      invalidateBuild();
      draft = structuredClone(entry);
      draft.revision ??= 0;
      $('copyMix').hidden = true;
      $('builderName').value = entry.name;
      $('builderMood').value = entry.mood;
      $('builderLang').value = entry.language;
      $('builderEnergy').value = entry.energy;
      $('builderCount').value = Math.max(5,entry.data.length);
      renderDraft();
    }), button('Delete','Delete ' + entry.name, () => {
      if (confirm('Delete this saved playlist?')) mutate({ type:'delete-playlist',id:entry.id,expectedRevision:entry.revision ?? 0 }).catch(() => {});
    }));
    row.append(info,actions);
    return row;
  }));
  if (!library.playlists.length) $('savedList').textContent = 'Your saved playlists will appear here.';
}
async function saveDraft(asCopy = false) {
  if (!draft?.data.length || $('saveMix').disabled) return;
  const original = draft;
  const originalName = draft.name;
  const entry = structuredClone(draft);
  if (asCopy) {
    entry.id = crypto.randomUUID();
    entry.name = entry.name.slice(0, 33) + ' (copy)';
    entry.revision = null;
  }
  $('saveMix').disabled = $('copyMix').disabled = true;
  try {
    const updated = await mutate({ type: 'save-playlist', playlist: entry, expectedRevision: entry.revision });
    if (draft === original) {
      const saved = updated.playlists.find(p => p.id === entry.id);
      draft.id = saved.id;
      draft.revision = saved.revision;
      if (asCopy && draft.name === originalName) {
        draft.name = saved.name;
        $('builderName').value = saved.name;
        renderDraft();
      }
      $('copyMix').hidden = true;
      $('builderStatus').textContent = 'Playlist saved.';
    }
  } catch (e) {
    if (draft === original) {
      $('builderStatus').textContent = e.message;
      if (e.code === 'playlist_conflict') $('copyMix').hidden = false;
    }
  } finally { $('saveMix').disabled = $('copyMix').disabled = false; }
}

async function submitContact() {
  const btn = document.querySelector('[data-action=submitContact]');
  btn.disabled = true;
  $('contactSuccess').hidden = true;
  try {
    await api('contact', { name: $('cName').value.trim(),email:$('cEmail').value.trim(),message:$('cMsg').value.trim() });
    $('contactSuccess').hidden = false;
    $('cMsg').value = '';
  } finally { btn.disabled = false; }
}
let editingSong = null;
function songForm(song) {
  editingSong = song || null;
  $('addSongForm').hidden = !song && !$('addSongForm').hidden;
  for (const [el,key] of Object.entries({ asSongTitle:'name',asSongArtist:'artist',asSongUrl:'audio',asSongArt:'image',asSongEmo:'mood' })) $(el).value = song?.[key] || (key === 'mood' ? 'joy' : '');
}
async function editCatalog(remove) {
  if (!user?.isAdmin) return;
  if (remove) await api('admin/delete', {id:remove.id, expectedRevision:remove.revision});
  else await api('admin/song', {
    id: editingSong?.id, expectedRevision:editingSong?.revision, name:$('asSongTitle').value, artist:$('asSongArtist').value, mood:$('asSongEmo').value,
    audio:$('asSongUrl').value, image:$('asSongArt').value });
  $('addSongForm').hidden = true;
  editingSong = null;
  await refreshAdmin();
  if (feed.tag) fetchFeed(false);
}
let adminPages;
const adminLists = {
  songs: {list:'adminSongList',more:'moreSongs',empty:'No custom tracks yet.',row:song => {
    const row = node('div','admin-row');
    const edit = button('Edit','Edit '+song.name,() => songForm(song));
    const remove = button('Delete','Delete '+song.name,() => {
      if (confirm('Delete this track?')) editCatalog(song).catch(e => toast(e.message));
    });
    row.append(node('span','admin-row-info',song.name+' — '+song.artist),edit,remove);
    return row;
  }},
  users: { list: 'adminUserList', more: 'moreUsers', empty: 'No users.', row: u => node('p','admin-row',u.name + ' · ' + u.email + (u.admin ? ' · Admin' : '')) },
  messages: { list: 'adminInbox', more: 'moreMessages', empty: 'No messages yet.', row: m => node('p','card-text',m.name + ' · ' + m.email + '\n' + m.message) }
};
function renderAdminPage(kind, items, next, append = false) {
  const { list, more, empty, row } = adminLists[kind];
  if (!append) $(list).replaceChildren();
  $(list).append(...items.map(row));
  if (!$(list).childElementCount) $(list).textContent = empty;
  adminPages[kind] = next;
  $(more).hidden = !next;
  $(more).disabled = false;
}
async function moreAdmin(kind) {
  const view = adminPages;
  const cursor = view?.[kind];
  const btn = $(adminLists[kind].more);
  if (!cursor || btn.disabled) return;
  btn.disabled = true;
  try {
    const data = await api('admin/' + kind + '?before=' + cursor);
    if (view === adminPages) renderAdminPage(kind, data.items, data.next, true);
  } catch (e) { toast(e.message); }
  finally { if (view === adminPages) btn.disabled = false; }
}
async function refreshAdmin() {
  if (!user?.isAdmin) return;
  const view = adminPages = {};
  for (const { more } of Object.values(adminLists)) $(more).hidden = true;
  try {
    const data = await api('admin/overview');
    if (view !== adminPages) return;
    for (const kind of Object.keys(adminLists)) renderAdminPage(kind, data[kind], data.next[kind]);
    $('adminSiteStats').textContent = data.totals.users + ' users · ' + data.totals.songs + ' custom tracks · ' + data.totals.messages + ' messages';
  } catch (e) { toast(e.message); }
}
const actions = {
  toggleSidebar, closeSidebar, toggleProfile, doLogout: signOut, loadMoreSongs: () => fetchFeed(true),
  clearFavorites: () => confirm('Clear all favourites?') && mutate({type:'clear-favourites'}),
  clearRecent: () => confirm('Clear recently played?') && mutate({type:'clear-recent'}),
  submitContact, toggleAddSong: () => songForm(), addAdminSong: () => editCatalog(),
  togglePlay, stopAudio, prevSong: () => play(queue,index-1), nextSong: () => play(queue,index+1),
  toggleFavPlayer: () => queue[index] && favourite(queue[index])
};
document.addEventListener('click', e => {
  const el = e.target.closest('button, a, [data-action]');
  if (!e.target.closest('.profile-drop, #avatarBtn')) closeProfile();
  if (!e.target.closest('.search-wrap')) closeSearch();
  if (!el) return;
  if (el.matches('a[data-guest-links], [data-guest-links] a, #settingsLink') && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    mutations.then(() => location.assign(el.href));
    return;
  }
  const d = el.dataset;
  if (d.page) { e.preventDefault(); navTo(d.page); }
  else if (d.mood) selectFeed(d.mood);
  else if (d.preset) selectFeed(d.preset,true);
  else if (d.action) Promise.resolve(actions[d.action]?.()).catch(err => toast(err.message));
  else if (d.adminTab) {
    all('.admin-tab').forEach(b => b.setAttribute('aria-pressed',b.classList.toggle('active',b === el)));
    all('.admin-panel').forEach(panel => panel.classList.toggle('active',panel.id === 'adminTab-' + d.adminTab));
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if ($('profileDrop').classList.contains('open')) { closeProfile(); $('avatarBtn').focus(); }
    else if (!$('sidebar').inert) closeSidebar();
    else closeSearch();
    return;
  }
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !queue[index] || e.target.closest('input,textarea,select,button,a,[contenteditable]')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  if (e.key === 'ArrowRight') { e.preventDefault(); actions.nextSong(); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); actions.prevSong(); }
  if (e.code === 'KeyM') { audio.muted = !audio.muted; toast(audio.muted ? 'Muted' : 'Sound on'); }
});
function bindAudio(el) {
  el.addEventListener('playing', () => {
    if (el !== audio || !queue[index] || el.paused) return;
    if (!counted) { counted = true; mutate({ type:'played',song:queue[index] }).catch(() => {}); }
    refreshPlayer();
    visualize();
  });
  el.addEventListener('pause', () => { if (el === audio) { refreshPlayer(); stopVisualizer(); } });
  el.addEventListener('ended', () => {
    if (el !== audio || !el.ended || !queue[index]) return;
    const mode = $('repeatMode').value;
    if (mode === 'track') play(queue,index);
    else if (index + 1 < queue.length) actions.nextSong();
    else if (mode === 'queue') play(queue,0);
    else refreshPlayer();
  });
  el.addEventListener('error', () => { if (el === audio && queue[index]) recoverStream(); });
  for (const event of ['timeupdate','loadedmetadata','durationchange']) el.addEventListener(event,() => { if (el === audio) updateTime(); });
}
let retried = -1;
async function recoverStream() {
  const song = queue[index];
  const generation = selection;
  if (retried === generation || !/^\d+$/.test(song.id)) { toast('This stream is unavailable. Choose another track.'); return; }
  retried = generation;
  try {
    const refreshed = await refreshTrack(song,{clientId,signal:AbortSignal.timeout(8000)});
    if (generation !== selection) return;
    queue[index] = refreshed;
    describeTrack(refreshed);
    // A CDN can allow ordinary media playback without allowing Web Audio analysis.
    useAudio(customAudio);
    audio.src = refreshed.audio;
    await audio.play();
  } catch { if (generation === selection) toast('This stream is unavailable. Choose another track.'); }
}
function showGreeting() {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  $('timeLabel').textContent = greeting;
  $('greetingText').textContent = greeting;
  $('helloName').textContent = user ? 'Hey ' + user.name.split(' ')[0] : 'What are you in the mood for?';
}
function legacyData() {
  const list = key => { const value = localRead(key); return Array.isArray(value) ? value : []; };
  const recent = tracks(list('mt_recent'));
  const saved = list('vpb_saved').map(p => playlist({ ...p,id:crypto.randomUUID() })).filter(Boolean);
  const ids = new Set(list('mt_favs').map(String));
  const known = tracks([...recent,...saved.flatMap(p => p.data),...tracks(list('mt_asongs'))]);
  return { recent, playlists:saved, favourites:known.filter(s => ids.has(s.id)), moods:list('mt_moods'),
    plays:Number(localRead('mt_played')) || 0, missing:[...ids].filter(id => /^\d+$/.test(id) && !known.some(s => s.id === id)) };
}
async function offerImport() {
  // Old releases kept one device-wide collection and had no reliable owner.
  // Only a guest can explicitly merge these records into this browser.
  if (user || ephemeral || library.legacyImported || !['mt_recent','mt_favs','mt_moods','mt_played','vpb_saved'].some(k => localStorage.getItem(k))) return;
  const btn = button('Import earlier listening history','Import earlier listening history',async () => {
    if (!confirm('Import this browser’s shared listening history, favourites and saved playlists into the guest library? Anyone using this browser can see them.')) return;
    btn.disabled = true;
    try {
      const old = legacyData();
      for (let i=0; i<old.missing.length && i<500; i+=40) {
        const result = await findTracks({id:old.missing.slice(i,i+40).join(' '),limit:40},{clientId,signal:AbortSignal.timeout(12000)});
        old.favourites.push(...result.songs);
      }
      const importState = () => {
        const current = readGuest();
        if (current.legacyImported) throw Error('This browser has already imported its earlier library.');
        const earlier = restore(old);
        const state = restore({
          favourites: [...current.favourites, ...earlier.favourites],
          recent: [...current.recent, ...earlier.recent],
          moods: [...earlier.moods, ...current.moods].sort((a, b) => a.ts - b.ts),
          plays: current.plays + earlier.plays,
          playlists: [...current.playlists, ...earlier.playlists],
          legacyImported: true
        });
        localStorage.setItem(guestKey,JSON.stringify(state));
        library = state;
      };
      if (navigator.locks) await navigator.locks.request(guestKey,importState);
      else importState();
      refreshLibrary();
      btn.remove();
      toast('Imported available listening history and tracks.');
    } catch (e) { btn.disabled = false; toast(e.message); }
  },'btn btn-outline mt-12');
  $('page-dashboard').prepend(btn);
}
function serviceChoice() {
  const status = $('startup');
  status.replaceChildren('Unable to reach your account. Guest listening uses this browser’s separate library. ');
  return new Promise(resolve => {
    status.append(button('Retry', 'Retry account connection', () => resolve('retry')),
      button('Continue as guest', 'Continue as guest', () => resolve('guest')));
  });
}
let checkingIdentity = false;
async function checkIdentity() {
  if (document.hidden || !onlineAccounts || checkingIdentity || reloading) return;
  checkingIdentity = true;
  try {
    const identity = await api('identity');
    if (identity.id !== (user?.id ?? null) || identity.admin !== !!user?.isAdmin) {
      reloadAccount();
      return;
    }
    if (user && identity.libraryVersion > libraryVersion) {
      // Keep snapshots and writes in order, even if focus returns during a save.
      const refresh = mutations.then(async () => {
        if (identity.libraryVersion <= libraryVersion) return;
        await loadLibrary();
        refreshLibrary();
      });
      mutations = refresh.catch(() => {});
      await refresh;
    }
  } catch { /* The next visit retries. The current library remains usable. */ }
  finally { checkingIdentity = false; }
}
async function init() {
  let expiresInMs;
  while (true) {
    try {
      const session = await api('session');
      if (!session || !Object.hasOwn(session, 'user') || !session.compact) throw Error('Unexpected session response.');
      user = session.user;
      clientId = session.clientId;
      expiresInMs = session.expiresInMs;
      if (user) await loadLibrary();
      onlineAccounts = true;
      break;
    } catch (e) {
      user = null;
      if (e.status === 404 || e.status === 405 || await serviceChoice() === 'guest') break;
      $('startup').textContent = 'Opening NexTune…';
    }
  }
  if (onlineAccounts) {
    document.addEventListener('visibilitychange', checkIdentity);
    window.addEventListener('focus', checkIdentity);
    window.addEventListener('pageshow', event => { if (event.persisted) checkIdentity(); });
    if (user && Number.isFinite(expiresInMs)) setTimeout(reloadAccount, expiresInMs);
  }
  if (!user) {
    try {
      library = readGuest();
      localStorage.setItem('nextune.storage-probe','1');
      localStorage.removeItem('nextune.storage-probe');
      await offerImport();
    }
    catch { useTemporaryLibrary(); }
  }
  $('webFonts').media = 'all';
  $('startup').hidden = true;
  $('app').hidden = false;
  $('settingsLink').hidden = !user;
  $('pdName').textContent = user?.name || 'Guest listener';
  $('pdEmail').textContent = $('sidebarUserEmail').textContent = user?.email || (ephemeral ? 'Temporary library · this tab only' : 'Library on this browser');
  $('avatarBtn').textContent = $('pdAvatar').textContent = user?.name.slice(0,1).toUpperCase() || '♫';
  for (const id of ['adminMenuItem','snav-admin','sidebarAdminLbl']) $(id).hidden = !user?.isAdmin;
  all('[data-action=doLogout]').forEach(el => { el.hidden = !user; });
  all('[data-guest-links]').forEach(el => { el.hidden = !!user; });
  if (!onlineAccounts) {
    const contact = document.querySelector('[data-action=submitContact]').parentElement;
    contact.replaceChildren(node('h3','card-title','Project feedback'),node('p','card-text','Use the GitHub repository link to contact the project team.'));
  }
  for (const [name, description] of [['Happy','Bright and upbeat'],['Chill','Slow things down'],['Workout','Keep moving'],['Party','Fill the dance floor']]) {
    const item = button('',name + ' playlist',() => selectFeed(name,true),'preset-card');
    item.append(node('strong','',name),node('span','',description));
    $('homePresets').append(item);
  }
  $('searchInput').addEventListener('input',search);
  $('searchInput').addEventListener('focus',search);
  $('genreFilter').addEventListener('change',() => fetchFeed(false));
  $('volSlider').addEventListener('input',e => { audio.volume = Number(e.target.value); });
  for (const slider of [$('seekBar'),$('cardSeek')]) {
    slider.addEventListener('input',() => {
      if (queue[index] && Number.isFinite(audio.duration)) {
        audio.currentTime = Number(slider.value)*audio.duration/100;
        updateTime();
      }
    });
  }
  $('cardPlay').addEventListener('click',() => queue[index] ? togglePlay() : play(cardQueue(),0));
  $('cardPrev').addEventListener('click',() => play(queue,index-1));
  $('cardNext').addEventListener('click',() => queue[index] ? play(queue,index+1) : play(cardQueue(),1));
  $('queuePanel').addEventListener('toggle',renderQueue);
  try { $('moodAutoplay').checked = localStorage.getItem('nextune.autoplayMood') === 'true'; }
  catch { /* The control still works for this visit. */ }
  $('moodAutoplay').addEventListener('change',() => {
    feed.autoplayAt = null;
    try { localStorage.setItem('nextune.autoplayMood',String($('moodAutoplay').checked)); }
    catch { /* Keep the current tab setting. */ }
  });
  $('clearGenre').addEventListener('click',() => {
    $('genreFilter').value = '';
    fetchFeed(false);
    $('genreFilter').focus();
  });
  $('cardFavourite').addEventListener('click',() => favourite(cardSong()));
  $('cardArt').addEventListener('error',event => { event.target.hidden = true; });
  showCardMetadata(cardSong());
  updateTime();
  refreshPlayer();
  $('playerArt').addEventListener('error',() => { $('playerArt').hidden = true; });
  for (const key of Object.keys(MOODS)) $('builderMood').add(new Option(moodName(key),key));
  for (const [name,code] of Object.entries(LANGUAGES)) $('builderLang').add(new Option(name,code));
  $('builderLang').value = LANGUAGES[user?.langs?.[0]] || '';
  $('builderForm').addEventListener('input',invalidateBuild);
  $('builderName').addEventListener('input',() => { if (draft) { draft.name = $('builderName').value.trim() || 'My ' + moodName(draft.mood) + ' mix'; renderDraft(); } });
  $('builderForm').addEventListener('submit',e => { e.preventDefault(); buildMix(); });
  $('saveMix').addEventListener('click', () => saveDraft());
  $('copyMix').addEventListener('click', () => saveDraft(true));
  $('moreCustom').addEventListener('click',() => customPage(customGeneration));
  for (const [kind, { more }] of Object.entries(adminLists)) $(more).addEventListener('click', () => moreAdmin(kind));
  $('browseCatalogue').addEventListener('click',() => selectFeed(''));
  $('playFeed').addEventListener('click',() => play(feed.songs,0));
  $('shuffleFeed').addEventListener('click',() => play(shuffle([...feed.songs]),0));
  $('shuffleMix').addEventListener('click',() => {
    shuffle(draft.data);
    renderDraft();
  });
  $('clearMix').addEventListener('click',() => { invalidateBuild(); draft = null; renderDraft(); });
  bindAudio(audio);
  bindAudio(customAudio);
  audio.volume = Number($('volSlider').value);
  document.addEventListener('visibilitychange',visualize);
  reduceMotion.addEventListener('change',() => { applyMoodBackground(feed.mood); visualize(); });
  if (!reduceMotion.matches) buildStars();
  showGreeting();
  setInterval(showGreeting,60000);
  navTo('home');
}
init().catch(e => {
  $('app').hidden = true;
  $('startup').hidden = false;
  $('startup').replaceChildren('NexTune could not start. ', button('Reload', 'Reload NexTune', () => location.reload()));
  console.error(e);
});
