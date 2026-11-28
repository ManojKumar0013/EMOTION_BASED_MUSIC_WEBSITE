import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.js';

async function fixture(t, options = {}) {
  const server = await createServer({database:':memory:',...options});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(done => server.close(done)));
  const base = 'http://127.0.0.1:' + server.address().port;
  return (route,body,cookie) => fetch(base + route,{
    method:body === undefined ? 'GET' : 'POST',
    headers:{ 'Content-Type':'application/json','X-Nextune':'1',cookie:cookie || '' },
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
  const cookie = getCookie(candidate);
  const admin = '/api/admin/overview';
  assert.equal((await req(admin,undefined,cookie)).status,403);
  assert.equal((await req('/api/admin/song',{},cookie)).status,403);
  assert.equal((await req('/api/contact',{name:'Guest',email:'a@example.org',message:'Great music'})).status,201);
  execFileSync(process.execPath,['server.js','grant-admin','admin@nextune.com'],{env:{...process.env,NEXTUNE_DB:database}});
  const overview = await (await req(admin,undefined,cookie)).json();
  assert.equal(overview.messages[0].message,'Great music');
  const song = {name:'Theme',artist:'Test',audio:'https://example.org/t.mp3',mood:'calm'};
  const added = await (await req('/api/admin/song',song,cookie)).json();
  assert.equal(added.songs.length,1);
  const id = added.songs[0].id;
  assert.equal((await req('/api/admin/song',{...song,id,name:'Edited'},cookie)).status,200);
  assert.equal((await (await req('/api/session')).json()).songs[0].name,'Edited');
  assert.equal((await req('/api/admin/song',{...song,audio:'localfile'},cookie)).status,400);
  await req('/api/admin/delete',{id},cookie);
  assert.equal((await (await req('/api/session')).json()).songs.length,0);
  for (const url of ['/data/nextune.sqlite','/server.js','/.git/config']) assert.equal((await req(url)).status,404);
  assert.match((await req('/')).headers.get('content-security-policy'),/script-src 'self'/);
});
