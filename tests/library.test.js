import test from 'node:test';
import assert from 'node:assert/strict';
import { change, emptyLibrary, MOODS, playlist, restore, studioMix, tracks } from '../core.js';
import { discoverTracks, findTracks, refreshTrack } from '../catalog.js';

const sample = { id:1, name:'Before dawn', artist:'NexTune', audio:'https://example.org/song.mp3' };
test('favourites keep playable metadata, deduplicate ids and survive reload', () => {
  const lib = emptyLibrary();
  change(lib, {type:'favourite',song:sample,on:true});
  change(lib, {type:'favourite',song:{...sample,id:'1'},on:true});
  assert.equal(restore(JSON.parse(JSON.stringify(lib))).favourites[0].audio,sample.audio);
  assert.equal(lib.favourites.length,1);
  change(lib,{type:'played',song:sample});
  change(lib,{type:'clear-recent'});
  assert.equal(lib.favourites.length,1);
  assert.equal(lib.plays,1);
});
test('restores valid historical playlist entries and skips malformed media', () => {
  assert.deepEqual(tracks([null,{...sample,audio:'file:///tmp/file'}]),[]);
  assert.deepEqual(restore({ playlists:[null,{data:1}], favourites:'bad',moods:[{}] }),emptyLibrary());
  assert.equal(playlist({name:'Old list',data:[sample],mood:'Joy'}).mood,'joy');
  assert.equal(tracks([{...sample,image:'data:image/png,invalid'}])[0].image,'');
  assert.throws(() => change(emptyLibrary(),{type:'mood',mood:'constructor'}));
});
test('saving an existing mix updates it, including when all ten slots are in use', () => {
  const state = emptyLibrary();
  const save = id => change(state,{type:'save-playlist',playlist:{id,name:'Mix',data:[sample]}});
  for (let i=1;i<=10;i++) save(String(i));
  assert.throws(() => save('extra'));
  save('3');
  assert.equal(state.playlists.length,10);
  change(state,{type:'delete-playlist',id:'3'});
  assert.equal(state.playlists.length,9);
});
test('catalogue preserves raw pagination count after filtering unavailable tracks', async t => {
  t.mock.method(globalThis,'fetch', async url => {
    assert.equal(url.searchParams.get('tags'),'happy pop');
    return Response.json({headers:{status:'success'},results:[sample,sample,null]});
  });
  const data = await findTracks({tags:'happy pop'});
  assert.equal(data.count,3);
  assert.equal(data.songs.length,1);
});
test('catalogue distinguishes upstream failure from an empty page',async t => {
  t.mock.method(globalThis,'fetch',async () => Response.json({headers:{status:'failed'},results:[]}));
  await assert.rejects(findTracks({search:'jazz'}));
});

test('legacy playlist revisions start at zero and a deleted mix stays deleted after a stale save', () => {
  const old = {id:'old',name:'Earlier mix',data:[sample]};
  const state = restore({playlists:[old]});
  assert.equal(state.playlists[0].revision,0);
  change(state,{type:'save-playlist',playlist:old,expectedRevision:0});
  change(state,{type:'delete-playlist',id:old.id,expectedRevision:1});
  assert.throws(() => change(state,{type:'save-playlist',playlist:old,expectedRevision:1}), {code:'playlist_conflict'});
  assert.deepEqual(state.playlists,[]);
});

test('restoration accepts numeric IDs and drops malformed scalar values without losing valid tracks', () => {
  const state = restore({ recent:[{...sample,id:{}},sample], moods:[{mood:['joy'],ts:1}], playlists:[
    {id:'older',name:'Mix',data:[sample],energy:'3'}, {id:'other',name:'Other',data:[sample],energy:'length'}
  ]});
  assert.deepEqual(state.recent.map(s => s.id),['1']);
  assert.deepEqual(state.moods,[]);
  assert.deepEqual(state.playlists.map(p => p.energy),[3,3]);
});

test('Jamendo rate limits, empty results, cancellation and refreshed stream identity',async t => {
  let result = new Response(null,{status:429,headers:{'Retry-After':'45'}});
  t.mock.method(globalThis,'fetch',async (url,options) => {
    options.signal?.throwIfAborted();
    return result.clone();
  });
  await assert.rejects(findTracks({tags:'happy rock'}),{status:429,message:/45 seconds/});
  const success = results => Response.json({headers:{status:'success'},results});
  result = success([]);
  assert.deepEqual(await findTracks({lang:'hi',speed:'high'}),{songs:[],count:0});
  const selected = {...sample,id:'1'};
  await assert.rejects(refreshTrack(selected),/no longer available/);
  result = success([{...selected,id:'2'}]);
  await assert.rejects(refreshTrack(selected),/no longer available/);
  result = success([{...selected,name:'Restored stream',audio:'https://example.org/new',image:'file:///old'}]);
  const fresh = await refreshTrack(selected);
  assert.deepEqual([fresh.id,fresh.name,fresh.audio,fresh.image],['1','Restored stream','https://example.org/new','']);
  await assert.rejects(findTracks({search:'piano'},{signal:AbortSignal.abort()}),{name:'AbortError'});
});

test('mood discovery skips unplayable pages and continues the successful related query',async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async url => {
    const p = Object.fromEntries(url.searchParams);
    calls.push(p);
    const results = p.tags ? [] : p.offset === '0' ? [{...sample,audio:''}] : [sample];
    return Response.json({headers:{status:'success'},results});
  });
  const filters = {lang:'ta',speed:'high'};
  const result = await discoverTracks({tag:'energetic',filters,limit:1});
  assert.deepEqual(result.next,{stage:1,offset:2});
  assert.equal(result.match,'related');
  assert.equal(result.songs[0].id,'1');
  await discoverTracks({tag:'energetic',filters,limit:1,cursor:result.next});
  assert.deepEqual(calls.map(p=>[p.tags || p.fuzzytags,p.offset]),[
    ['energetic','0'],['rock metal punk','0'],['rock metal punk','1'],['rock metal punk','2']
  ]);
  assert.ok(calls.every(p=>p.lang==='ta' && p.speed==='high' && p.type==='single albumtrack'));
});

test('genre fallback keeps the genre and throttling stops further searches',async t => {
  let throttled = false;
  const calls = [];
  t.mock.method(globalThis,'fetch',async url => {
    const tag = url.searchParams.get('tags');
    calls.push(tag);
    if (throttled) return new Response(null,{status:429});
    return Response.json({headers:{status:'success'},results:tag==='jazz' ? [sample] : []});
  });
  const request = () => discoverTracks({tag:'energetic',genre:'jazz'});
  const found = await request();
  assert.equal(found.match,'genre');
  assert.equal(found.next,null);
  throttled = true;
  await assert.rejects(request(),{status:429});
  assert.deepEqual(calls,['energetic jazz','jazz','energetic jazz']);
});

test('every mood has a distinct Studio opener that survives library restoration', () => {
  for (const [mood,tag] of Object.entries(MOODS)) {
    const mix = studioMix(tag);
    assert.equal(mix.length,3);
    assert.equal(mix[0].mood,mood);
    assert.deepEqual(restore({favourites:mix}).favourites,mix);
    assert.ok(studioMix(tag,'rock').every(s => s.genres.includes('rock')));
  }
  for (const tag of ['happy','energetic','chill','dance','world','romantic','children','retro']) {
    assert.equal(studioMix(tag).length,3);
  }
  assert.deepEqual(studioMix('energetic','classical'),[]);
});

test('tempo discovery keeps language, explicit energy and raw page offsets', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async url => {
    const params = Object.fromEntries(url.searchParams);
    calls.push(params);
    const results = params.tags || params.fuzzytags ? [] : [sample];
    return Response.json({headers:{status:'success'},results});
  });
  const mix = {tag:'energetic',limit:1,filters:{lang:'te',speed:'medium'}};
  const result = await discoverTracks(mix);
  assert.equal(result.match,'tempo');
  assert.deepEqual(result.next,{stage:2,offset:1});
  await discoverTracks({...mix,cursor:result.next});
  assert.ok(calls.every(p => p.lang === 'te' && p.speed === 'medium'));
  assert.deepEqual(calls.map(p => p.offset),['0','0','0','1']);
  await discoverTracks({tag:'energetic'});
  assert.equal(calls.at(-1).speed,'high');
});
