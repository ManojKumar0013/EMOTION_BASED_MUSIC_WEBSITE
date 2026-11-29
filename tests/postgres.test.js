import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { initializePostgres, postgresStore } from '../storage.js';
import { starterTracks } from '../core.js';
import dispatch from '../api/dispatch.js';

test('Vercel handler with PostgreSQL persists identity and library across sessions', {skip:!process.env.NEXTUNE_TEST_POSTGRES}, async t => {
  const url = process.env.NEXTUNE_TEST_POSTGRES;
  await initializePostgres(url);
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  t.after(() => { if (before === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=before; });
  const mailConfig = {RESEND_API_KEY:'fixture-key',NEXTUNE_MAIL_FROM:'hello@example.org',NEXTUNE_PUBLIC_ORIGIN:'https://music.example.org',NEXTUNE_SENDMAIL:''};
  for (const [name,value] of Object.entries(mailConfig)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const inbox = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(url,options) => {
    if (url !== 'https://api.resend.com/emails') return realFetch(url,options);
    assert.equal(options.headers.Authorization,'Bearer fixture-key');
    assert.equal(options.redirect,'error');
    const message = JSON.parse(options.body);
    assert.equal(message.from,'hello@example.org');
    inbox.push(message);
    return Promise.resolve(Response.json({id:randomUUID()}));
  });
  const server = http.createServer(dispatch);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  function request(route,body,cookie) {
    return fetch(base+'/api/dispatch?nextune_route='+encodeURIComponent(route),{
      method:body?'POST':'GET',body:body && JSON.stringify(body),
      headers:{'content-type':'application/json','x-nextune':'1',cookie:cookie || ''}
    });
  }
  const email = 'listener-'+randomUUID()+'@example.org';
  const details = {email,name:'Test listener',password:'a long test password'};
  const created = await request('signup',details);
  assert.equal(created.status,200);
  const {user} = await created.json();
  const cookie = created.headers.get('set-cookie').split(';')[0];
  assert.match(created.headers.get('set-cookie'),/__Host-nextune=.*HttpOnly.*Secure/);
  assert.equal((await request('signup',details)).status,409);
  assert.equal((await request('login',{...details,password:'incorrect'})).status,401);
  assert.equal((await (await request('identity',undefined,cookie)).json()).id,user.id);
  const save={userId:user.id,type:'mood',mood:'joy',requestId:randomUUID()};
  const results=await Promise.all([request('library',save,cookie),request('library',save,cookie)]);
  assert.ok(results.every(r=>r.ok));
  assert.equal((await request('library',{userId:user.id,type:'favourite',on:true,song:starterTracks[0]},cookie)).status,200);
  await request('logout',{},cookie);
  assert.equal((await request('export',undefined,cookie)).status,401);
  const login = await request('login',details);
  let fresh = login.headers.get('set-cookie').split(';')[0];
  const profile = await (await request('session',undefined,fresh)).json();
  assert.equal(profile.library.moods.length,1);
  assert.equal(profile.library.favourites[0].audio,starterTracks[0].audio);
  const identity = await (await request('identity',undefined,fresh)).json();
  assert.equal(identity.libraryVersion,2);
  assert.equal(identity.mailEnabled,true);
  const tokenFrom = (index,purpose) => {
    const message = inbox[index];
    assert.deepEqual(message.to,[email]);
    const link = new URL(message.text.split('\n')[1]);
    assert.equal(link.origin,mailConfig.NEXTUNE_PUBLIC_ORIGIN);
    const fragment = new URLSearchParams(link.hash.slice(1));
    assert.equal(fragment.get('purpose'),purpose);
    return fragment.get('token');
  };
  assert.equal((await request('verification',{},fresh)).status,202);
  assert.equal((await request('verify',{token:tokenFrom(0,'verify')},fresh)).status,200);
  assert.equal((await request('recovery',{email})).status,202);
  const password = 'replacement fixture password';
  const token = tokenFrom(1,'reset');
  assert.equal((await request('reset',{password,token})).status,200);
  assert.equal((await request('reset',{password,token})).status,400);
  assert.equal((await request('export',undefined,fresh)).status,401);
  assert.equal((await request('login',details)).status,401);
  details.password = password;
  fresh = (await request('login',details)).headers.get('set-cookie').split(';')[0];
  const db = await postgresStore(url);
  try { await db.run('UPDATE users SET admin=1 WHERE id=?',user.id); } finally { await db.close(); }
  assert.equal((await request('admin/overview',undefined,fresh)).status,200);
  assert.equal((await request('delete-account',{confirmation:'DELETE',password:details.password},fresh)).status,200);
  assert.equal((await request('login',details)).status,401);
});
