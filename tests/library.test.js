import test from 'node:test';
import assert from 'node:assert/strict';
import { change, emptyLibrary, playlist, restore, tracks } from '../core.js';
import { findTracks } from '../catalog.js';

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
