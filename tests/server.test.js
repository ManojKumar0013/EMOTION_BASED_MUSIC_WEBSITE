import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../server.js';

async function fixture(t, options = {}) {
  const server = await createServer({database:':memory:',...options});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(done => server.close(done)));
  const base = 'http://127.0.0.1:' + server.address().port;
  return (route,body,cookie,headers = {}) => fetch(base + route,{
    method:body === undefined ? 'GET' : 'POST',
    headers:{ 'Content-Type':'application/json','X-Nextune':'1',cookie:cookie || '', ...headers },
    body:body === undefined ? undefined : JSON.stringify(body)
  });
}
const details = {name:'Listener',email:'listener@example.org',password:'a long test password'};
const getCookie = r => r.headers.get('set-cookie').split(';')[0];

test('account creation, password login, private libraries, concurrent saves and invalidation',async t => {
  const req = await fixture(t);
  const signup = await req('/api/signup',details);
  assert.equal(signup.status,200);
  assert.match(signup.headers.get('set-cookie'),/HttpOnly/);
  const me = (await signup.json()).user;
  const cookie = getCookie(signup);
  assert.equal((await req('/api/signup',details)).status,409);
  assert.equal((await req('/api/login',{...details,password:'wrong'})).status,401);
  const changes = await Promise.all(['calm','joy'].map(mood => req('/api/library',{type:'mood',mood,userId:me.id},cookie)));
  assert.ok(changes.every(r => r.ok));
  const read = async c => (await req('/api/session',undefined,c)).json();
  assert.equal((await read(cookie)).library.moods.length,2);
  const second = getCookie(await req('/api/signup',{...details,email:'other@example.org'}));
  assert.equal((await read(second)).library.moods.length,0);
  assert.equal((await req('/api/library',{type:'clear-favourites',userId:me.id},second)).status,409);
  await req('/api/logout',{},cookie);
  assert.equal((await read(cookie)).user,null);
  const again = getCookie(await req('/api/login',details));
  assert.equal((await read(again)).library.moods.length,2);
});
test('operator-managed roles, inbox, custom tracks, and private server files',async t => {
  const dir = await mkdtemp(join(tmpdir(),'nextune-'));
  const database = join(dir,'test.sqlite');
  t.after(() => rm(dir,{recursive:true,force:true}));
  const req = await fixture(t,{database,secure:true});
  const candidate = await req('/api/signup',{...details,email:'admin@nextune.com',isAdmin:true});
  assert.match(candidate.headers.get('set-cookie'),/__Host-nextune=.*; Secure/);
  let cookie = getCookie(candidate);
  const admin = '/api/admin/overview';
  assert.equal((await req(admin,undefined,cookie)).status,403);
  assert.equal((await req('/api/admin/song',{},cookie)).status,403);
  assert.equal((await req('/api/contact',{name:'Guest',email:'a@example.org',message:'Great music'})).status,201);
  execFileSync(process.execPath,['server.js','grant-admin','admin@nextune.com'],{env:{...process.env,NEXTUNE_DB:database}});
  assert.equal((await req(admin,undefined,cookie)).status,401);
  cookie = getCookie(await req('/api/login',{...details,email:'admin@nextune.com'}));
  const overview = await (await req(admin,undefined,cookie)).json();
  assert.equal(overview.messages[0].message,'Great music');
  const song = {name:'Theme',artist:'Test',audio:'https://example.org/t.mp3',mood:'calm'};
  const added = await (await req('/api/admin/song',song,cookie)).json();
  assert.equal(added.songs.length,1);
  const id = added.songs[0].id;
  assert.equal((await req('/api/admin/song',{...song,id,expectedRevision:0,name:'Edited'},cookie)).status,200);
  assert.equal((await (await req('/api/session')).json()).songs[0].name,'Edited');
  assert.equal((await req('/api/admin/song',{...song,audio:'localfile'},cookie)).status,400);
  await req('/api/admin/delete',{id,expectedRevision:1},cookie);
  assert.equal((await (await req('/api/session')).json()).songs.length,0);
  // Exercise page boundaries on an existing database without sending repeated contact submissions.
  const seed = new DatabaseSync(database);
  try {
    const message = seed.prepare('INSERT INTO messages(name,email,message,created) VALUES(?,?,?,?)');
    const member = seed.prepare('INSERT INTO users(name,email,admin) VALUES(?,?,0)');
    for (let i = 0; i < 53; i++) {
      message.run('Listener','guest@example.org','Feedback ' + i, Date.now());
      member.run('Listener', 'member' + i + '@example.org');
    }
  } finally { seed.close(); }
  const first = await (await req(admin,undefined,cookie)).json();
  for (const kind of ['users','messages']) {
    assert.equal(first[kind].length,50);
    assert.equal(first.totals[kind],54);
    const path = '/api/admin/' + kind + '?before=' + first.next[kind];
    const second = await (await req(path,undefined,cookie)).json();
    assert.equal(second.items.length,4);
    assert.equal(second.next,null);
    const ids = [...first[kind],...second.items].map(v => v.id);
    assert.equal(new Set(ids).size,54);
    assert.equal((await req(path)).status,401);
  }
  execFileSync(process.execPath,['server.js','revoke-admin','admin@nextune.com'],{env:{...process.env,NEXTUNE_DB:database}});
  assert.equal((await req(admin,undefined,cookie)).status,401);
  const ordinary = getCookie(await req('/api/login',{...details,email:'admin@nextune.com'}));
  assert.equal((await req(admin,undefined,ordinary)).status,403);
  for (const url of ['/data/nextune.sqlite','/server.js','/.git/config']) assert.equal((await req(url)).status,404);
  assert.match((await req('/')).headers.get('content-security-policy'),/script-src 'self'/);
});

test('playlist conflicts preserve the saved version and report a recoverable conflict', async t => {
  const req = await fixture(t);
  const signup = await req('/api/signup', details);
  const cookie = getCookie(signup);
  const userId = (await signup.json()).user.id;
  const mix = { id: 'evening', name: 'Evening', data: [{ id: '1', name: 'Track', audio: 'https://example.org/track' }] };
  const save = (name, expectedRevision) => req('/api/library', { type: 'save-playlist', playlist: { ...mix, name }, userId, expectedRevision }, cookie);
  assert.equal((await (await save('Original', null)).json()).playlists[0].revision, 1);
  const edits = await Promise.all([save('First edit', 1), save('Second edit', 1)]);
  assert.deepEqual(edits.map(r => r.status).sort(), [200, 409]);
  assert.equal((await edits.find(r => r.status === 409).json()).code, 'playlist_conflict');
  const staleDelete = await req('/api/library', { type: 'delete-playlist', id: mix.id, userId, expectedRevision: 1 }, cookie);
  assert.equal(staleDelete.status, 409);
  const result = await (await req('/api/session', undefined, cookie)).json();
  assert.equal(result.library.playlists[0].revision, 2);
  assert.ok(result.expiresInMs > 0);
  const mismatch = await req('/api/logout', {}, cookie, { 'X-Nextune-User': String(userId + 1) });
  assert.equal(mismatch.status, 409);
  assert.equal((await (await req('/api/identity', undefined, cookie)).json()).id, userId);
});
