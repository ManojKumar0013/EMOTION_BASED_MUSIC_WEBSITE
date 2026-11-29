import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { backupDatabase } from '../backup.js';
import { sqliteStore } from '../storage.js';
import { clientAddress, rateLimit, configuredMailer, digest } from '../services.js';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../server.js';

async function fixture(t, options = {}) {
  const server = await createServer({database:':memory:',mailer:null,...options});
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

test('bundled audio supports seeking and rejects unsatisfiable ranges', async t => {
  const req = await fixture(t);
  const path = '/media/afterglow.mp3';
  const full = await req(path);
  assert.equal(full.headers.get('content-type'), 'audio/mpeg');
  const bytes = Buffer.from(await full.arrayBuffer());
  const range = value => req(path, undefined, undefined, { Range: value });
  const partial = await range('bytes=256-511');
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 256-511/${bytes.length}`);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(256,512));
  const suffix = await range('bytes=-16');
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), bytes.subarray(-16));
  assert.equal((await range(`bytes=${bytes.length}-`)).status, 416);
});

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

async function diskFixture(t,options={}) {
  const dir = await mkdtemp(join(tmpdir(),'nextune-upgrade-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const database = join(dir,'source.sqlite');
  const req = await fixture(t,{...options,database});
  const db = new DatabaseSync(database);
  t.after(() => db.close());
  return {req,db,database,dir};
}
test('verification and reset handle ownership, failed delivery, replacement, expiry and simultaneous use',async t => {
  const messages = [];
  let rejectDelivery = true;
  const mailer = {origin:'https://music.example',deliver(message) {
    if (rejectDelivery) throw Error('Local adapter failure');
    messages.push(message);
  }};
  const {req,db} = await diskFixture(t,{mailer});
  const cookie = getCookie(await req('/api/signup',details));
  const other = getCookie(await req('/api/signup',{...details,email:'second@example.org'}));
  const issue = () => req('/api/verification',{},cookie);
  const recover = email => req('/api/recovery',{email});
  const secret = () => new URLSearchParams(new URL(messages.at(-1).link).hash.slice(1)).get('token');
  assert.deepEqual(await (await recover(details.email)).json(),await (await recover('absent@example.org')).json());
  assert.equal(messages.length,0);
  assert.equal((await issue()).status,503);
  assert.equal(db.prepare('SELECT count(*) AS n FROM mail_tokens').get().n,0);
  rejectDelivery = false;
  await issue(); const first = secret();
  await issue(); const current = secret();
  assert.notEqual(first,current);
  assert.equal(db.prepare('SELECT token FROM mail_tokens').get().token,digest(current));
  assert.equal((await req('/api/verify',{token:first},cookie)).status,400);
  assert.equal((await req('/api/verify',{token:current},other)).status,403);
  assert.equal((await req('/api/verify',{token:current},cookie)).status,200);
  assert.equal((await req('/api/verify',{token:current},cookie)).status,400);
  await recover(details.email);
  const expired = secret();
  db.prepare('UPDATE mail_tokens SET expires=0').run();
  const password = 'different long password';
  assert.equal((await req('/api/reset',{token:expired,password})).status,400);
  await recover(details.email);
  const token = secret();
  const resets = await Promise.all([req('/api/reset',{token,password}),req('/api/reset',{token,password})]);
  assert.deepEqual(resets.map(r => r.status).sort(),[200,400]);
  assert.equal((await req('/api/export',undefined,cookie)).status,401);
  assert.equal((await req('/api/login',details)).status,401);
  assert.equal((await req('/api/login',{...details,password})).status,200);
  assert.equal((await req('/api/export',undefined,other)).status,200);
});
test('exports, erasure and deletion isolate listeners and roll back an interrupted deletion',async t => {
  const {req,db} = await diskFixture(t);
  const join = async email => {
    const response = await req('/api/signup',{...details,email});
    return {cookie:getCookie(response),id:(await response.json()).user.id};
  };
  const other = await join('other@example.org'), me = await join(details.email);
  const song = {id:'1',name:'First song',audio:'https://media.example/1'};
  const write = (u,op) => req('/api/library',{userId:u.id,...op},u.cookie);
  const read = async u => (await req('/api/export',undefined,u.cookie)).json();
  for (const u of [other,me]) await write(u,{type:'played',song});
  await write(me,{type:'favourite',on:true,song});
  await write(me,{type:'mood',mood:'joy'});
  assert.equal((await read(other)).library.favourites.length,0);
  await write(me,{type:'erase-history'});
  const erased = (await read(me)).library;
  assert.deepEqual([erased.plays,erased.recent.length,erased.moods.length,erased.favourites.length],[0,0,0,1]);
  const remove = body => req('/api/delete-account',body,me.cookie);
  assert.equal((await remove({password:details.password})).status,400);
  const confirm = {password:details.password,confirmation:'DELETE'};
  assert.equal((await remove({...confirm,password:'wrong'})).status,400);
  db.exec("CREATE TRIGGER interrupt_delete BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.equal((await remove(confirm)).status,500);
  assert.equal((await read(me)).user.id,me.id);
  db.exec('DROP TRIGGER interrupt_delete');
  await req('/api/contact',{name:'Visitor',email:details.email,message:'Shared feedback'});
  assert.equal((await remove(confirm)).status,200);
  assert.equal((await req('/api/export',undefined,me.cookie)).status,401);
  assert.equal((await read(other)).library.plays,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n,1);
  const replacement = await join(details.email);
  assert.ok(replacement.id > me.id);
});
test('catalogue growth, revision conflicts, compact responses and retry receipts', async t => {
  const {req,db} = await diskFixture(t);
  const signup = await req('/api/signup',details);
  const cookie = getCookie(signup), userId = (await signup.json()).user.id;
  const song = i => ({id:String(i),name:'Recording '+i,artist:'Demo',mood:'joy',audio:'https://media.example/'+i,image:'https://images.example/'+i});
  const seeded = {favourites:Array.from({length:500},(_,i) => song(i)),recent:[],moods:Array.from({length:2000},(_,i) => ({mood:'joy',ts:i})),plays:0,playlists:[]};
  db.prepare('UPDATE users SET library=?,admin=1 WHERE id=?').run(JSON.stringify(seeded),userId);
  const insert = db.prepare('INSERT INTO songs(id,data) VALUES(?,?)');
  for (let i=0;i<500;i++) insert.run(String(i),JSON.stringify(song(i)));
  const compact = {'X-Nextune-Format':'compact'};
  const measure = async (path,body,headers) => {
    const start = performance.now();
    const response = await req(path,body,cookie,headers);
    assert.ok(response.ok);
    const data = await response.text();
    return {bytes:Buffer.byteLength(data),ms:Number((performance.now()-start).toFixed(2))};
  };
  const legacy = await measure('/api/session'), small = await measure('/api/session',undefined,compact);
  const write = (body,headers=compact) => req('/api/library',{userId,...body},cookie,headers);
  const op = {userId,type:'played',song:song(1),knownVersion:0,requestId:randomUUID()};
  const mutation = await measure('/api/library',op,compact);
  console.log('Fixture: 500 favourites, 2000 moods, 500 custom songs',JSON.stringify({legacySession:legacy,compactSession:small,compactWrite:mutation}));
  assert.ok(small.bytes*50 < legacy.bytes && mutation.bytes < 256);
  const replay = await (await write(op)).json();
  assert.equal(replay.library.plays,1);
  assert.equal((await write({...op,type:'mood',mood:'joy'})).status,409);
  const mood = {type:'mood',mood:'calm',requestId:randomUUID(),knownVersion:1};
  await Promise.all([write(mood),write(mood)]);
  assert.equal((await (await req('/api/library',undefined,cookie)).json()).version,2);
  db.prepare('UPDATE receipts SET expires=0 WHERE id=?').run(op.requestId);
  assert.equal((await (await write(op)).json()).library.plays,2);
  const overview = await (await req('/api/admin/overview',undefined,cookie)).json();
  assert.equal(overview.totals.songs,500);
  assert.equal(overview.songs.length,50);
  const track = overview.songs.at(-1);
  const update = name => req('/api/admin/song',{...track,name,expectedRevision:track.revision},cookie);
  const edits = await Promise.all([update('First'),update('Second')]);
  assert.deepEqual(edits.map(r => r.status).sort(),[200,409]);
  assert.equal((await req('/api/admin/delete',{id:track.id,expectedRevision:0},cookie)).status,409);
  const next = await (await req('/api/songs?mood=joy&before='+overview.next.songs)).json();
  assert.equal(next.items.length,50);
  assert.equal(new Set([...overview.songs,...next.items].map(s=>s.id)).size,100);
  assert.equal((await req('/api/admin/delete',{id:track.id,expectedRevision:1},cookie)).status,200);
  assert.equal((await update('Old draft')).status,404);
});
test('trusted peer selection, retry timing, DB permissions and consistent online backup',async t => {
  const {req,db,database,dir} = await diskFixture(t,{trustedProxies:['127.0.0.1']});
  const peer = {socket:{remoteAddress:'::ffff:127.0.0.1'},headers:{'x-real-ip':'192.0.2.5'}};
  assert.equal(clientAddress(peer,new Set()),'127.0.0.1');
  assert.equal(clientAddress(peer,new Set(['127.0.0.1'])),'192.0.2.5');
  assert.throws(() => configuredMailer({NEXTUNE_MAIL_FROM:'partial@example.org'}));
  const signup = await req('/api/signup',details);
  const cookie = getCookie(signup);
  const target = 'auth-account:'+details.email+':192.0.2.5';
  const store = sqliteStore(db);
  for (let i=0;i<24;i++) await rateLimit(store,target,24);
  const headers = {'x-real-ip':'192.0.2.5'};
  const limited = await req('/api/login',details,undefined,headers);
  assert.equal(limited.status,429);
  assert.ok(Number(limited.headers.get('retry-after'))>0);
  assert.equal((await req('/api/signup',{...details,email:'shared@example.org'},undefined,headers)).status,200);
  const copy = join(dir,'snapshot.sqlite');
  await backupDatabase(database,copy);
  await assert.rejects(backupDatabase(database,copy),{code:'EEXIST'});
  for (const p of [database,copy]) assert.equal((await stat(p)).mode & 0o777,0o600);
  const restored = await fixture(t,{database:copy,trustedProxies:['127.0.0.1']});
  assert.equal((await restored('/api/login',details,undefined,headers)).status,429);
  assert.equal((await (await restored('/api/export',undefined,cookie)).json()).user.email,details.email);
});

test('opening a prior SQLite database preserves accounts and their existing libraries',async t => {
  const dir = await mkdtemp(join(tmpdir(),'nextune-migration-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const database = join(dir,'old.sqlite');
  const old = new DatabaseSync(database);
  const state = {favourites:[],recent:[],plays:9,moods:[],playlists:[]};
  try {
    old.exec('CREATE TABLE users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,name TEXT,salt TEXT,hash TEXT,langs TEXT,admin INTEGER DEFAULT 0,library TEXT); CREATE TABLE songs(id TEXT PRIMARY KEY,data TEXT); CREATE TABLE sessions(token TEXT PRIMARY KEY,user_id INTEGER REFERENCES users(id),expires INTEGER)');
    old.prepare('INSERT INTO users VALUES(4,?,?,?,?,?,?,?)').run(details.email,'Legacy','old-salt','old-digest','[]',0,JSON.stringify(state));
    old.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest('local-migration-fixture'),4,Date.now()+60000);
  } finally { old.close(); }
  const req = await fixture(t,{database});
  const result = await (await req('/api/export',undefined,'nextune=local-migration-fixture')).json();
  assert.equal(result.user.id,4);
  assert.equal(result.user.verified,false);
  assert.deepEqual(result.library,state);
  assert.equal((await req('/api/verification',{},'nextune=local-migration-fixture')).status,503);
});
