import { publicAssets } from './public-assets.js';
import { isIP } from 'node:net';
import { sqliteStore, postgresStore } from './storage.js';
import { migrate, configuredMailer, fail, emailPattern, digest, clientAddress, rateLimit, accountServices } from './services.js';
import { writeLibrary } from './library-sync.js';
import http from 'node:http';
import { DEFAULT_CLIENT_ID } from './catalog.js';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scrypt, timingSafeEqual, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, mkdir, open, chmod } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { emptyLibrary, hasMood, httpsUrl, track, LANGUAGES } from './core.js';

const root = dirname(fileURLToPath(import.meta.url));
const derive = promisify(scrypt);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', mp3:'audio/mpeg', webp:'image/webp' };
const assets = new Set(publicAssets);
const sessionAge = 604800;
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https:; media-src 'self' https:; connect-src 'self' https://api.jamendo.com; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
function field(body, key, length) {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim() || value.length > length) throw fail(400, 'Check the ' + key + ' field.');
  return value.trim();
}
async function readBody(req, secure) {
  if (req.headers['x-nextune'] !== '1' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fail(403, 'Same-origin JSON request required.');
  if (req.headers.origin) {
    const expected = new URL((secure ? 'https://' : 'http://') + req.headers.host).origin;
    if (req.headers.origin !== expected) throw fail(403, 'Same-origin request required.');
  }
  if (req.body !== undefined) {
    const serialized = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(serialized) > 320000) throw fail(413,'Request too large.');
    try {
      const parsed = JSON.parse(serialized);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
    throw fail(400,'Invalid JSON object.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 320000) throw fail(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    const obj = JSON.parse(Buffer.concat(chunks).toString());
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch {}
  throw fail(400, 'Invalid JSON object.');
}

async function openSqlite(database) {
  if (database !== ':memory:') {
    await mkdir(dirname(database), { recursive: true, mode: 0o700 });
    await (await open(database, 'a', 0o600)).close();
    await chmod(database, 0o600);
  }
  const db = new DatabaseSync(database);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, salt TEXT, hash TEXT, langs TEXT, admin INTEGER DEFAULT 0, library TEXT);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id), expires INTEGER);
    CREATE TABLE IF NOT EXISTS songs(id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, name TEXT, email TEXT, message TEXT, created INTEGER);`);
  migrate(db);
  return sqliteStore(db);
}

export async function createApplication({ connectionString, serverless = false, deferMail, database = process.env.NEXTUNE_DB || resolve(root, 'data/nextune.sqlite'),
  mailer = configuredMailer(), trustedProxies = (process.env.NEXTUNE_TRUSTED_PROXIES || '').split(',').map(s => s.trim()).filter(Boolean),
  secure = process.env.NODE_ENV === 'production', clientId = process.env.JAMENDO_CLIENT_ID || DEFAULT_CLIENT_ID } = {}) {
  const db = connectionString ? await postgresStore(connectionString) : await openSqlite(database);
  const trusted = new Set(trustedProxies);
  const limit = (key, cap) => rateLimit(db,key,cap);
  const accounts = accountServices(db,mailer,passwordHash,deferMail);
  async function cleanup() {
    for (const table of ['receipts','rate_limits','mail_tokens','sessions']) {
      await db.run('DELETE FROM '+table+' WHERE expires<=?',Date.now());
    }
  }
  let lastCleanup = 0;
  const sweep = serverless ? null : setInterval(() => cleanup().catch(() => console.error('Session cleanup failed.')),600000).unref();
  async function adminPage(kind, before = Number.MAX_SAFE_INTEGER) {
    const query = kind === 'users'
      ? 'SELECT id,name,email,admin FROM users WHERE id < CAST(? AS BIGINT) ORDER BY id DESC LIMIT 51'
      : 'SELECT id,name,email,message,created FROM messages WHERE id < CAST(? AS BIGINT) ORDER BY id DESC LIMIT 51';
    const rows = await db.all(query,before);
    const items = rows.slice(0, 50);
    return { items, next: rows.length > items.length ? items.at(-1).id : null };
  }
  const profile = u => ({ id: u.id, email: u.email, name: u.name, langs: JSON.parse(u.langs), isAdmin: !!u.admin, verified: !!u.verified });
  const dummySalt = randomBytes(16).toString('hex');
  let hashing = 0;
  async function passwordHash(password, salt) {
    if (hashing >= 2) throw fail(503, 'Sign-in is busy. Please retry.');
    hashing++;
    try { return await derive(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 }); }
    finally { hashing--; }
  }
  const cookieName = secure ? '__Host-nextune' : 'nextune';
  function cookie(token, age) {
    return cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age + (secure ? '; Secure' : '');
  }
  async function handle(req,res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Cache-Control', 'no-store');
    function send(data, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    }
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/api/')) {
        if (['GET', 'HEAD'].includes(req.method) && ['/login', '/signup'].includes(path)) {
          res.writeHead(302, { Location: path.slice(1) + '.html' });
          return res.end();
        }
        const file = path === '/' ? 'index.html' : path.slice(1);
        if (!['GET', 'HEAD'].includes(req.method) || !assets.has(file)) throw fail(404, 'Page not found.');
        const content = await readFile(resolve(root, file));
        const mime = types[file.split('.').pop()];
        res.setHeader('Content-Type',mime.startsWith('text/') ? mime+'; charset=utf-8' : mime);
        if (mime === 'audio/mpeg') {
          res.setHeader('Accept-Ranges','bytes');
          const range = req.headers.range;
          if (range) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range);
            const start = match?.[1] ? Number(match[1]) : Math.max(0,content.length-Number(match?.[2]));
            const end = match?.[1] && match[2] ? Math.min(content.length-1,Number(match[2])) : content.length-1;
            if (!match || (!match[1] && !match[2]) || start>end) {
              res.writeHead(416,{'Content-Range':'bytes */'+content.length});
              return res.end();
            }
            res.writeHead(206,{'Content-Range':'bytes '+start+'-'+end+'/'+content.length,'Content-Length':end-start+1});
            return res.end(req.method === 'HEAD' ? undefined : content.subarray(start,end+1));
          }
        }
        res.writeHead(200,{'Content-Length':content.length});
        return res.end(req.method === 'HEAD' ? undefined : content);
      }
      if (serverless && Date.now()-lastCleanup > 600000) {
        lastCleanup = Date.now();
        await cleanup();
      }
      const route = req.method + ' ' + path;
      const body = req.method === 'POST' ? await readBody(req, secure) : {};
      const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(cookieName + '='))?.slice(cookieName.length + 1) || '';
      const key = digest(token);
      const user = await db.one('SELECT users.id, email, name, langs, admin, verified, version, expires FROM users JOIN sessions ON users.id=sessions.user_id WHERE token=? AND expires>?',key, Date.now());
      const compact = req.headers['x-nextune-format'] === 'compact';
      async function songPage(mood = '') {
        const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
        if (!Number.isSafeInteger(before) || before < 1 || (mood && !hasMood(mood))) throw fail(400,'Invalid catalogue page.');
        const moodFilter = db.postgres ? "data::jsonb->>'mood'=?" : "json_extract(data,'$.mood')=?";
        const filter = mood ? " AND "+moodFilter : "";
        const rows = await db.all('SELECT rowid AS cursor,data,revision FROM songs WHERE rowid<CAST(? AS BIGINT)'+filter+' ORDER BY rowid DESC LIMIT 51',...(mood ? [before,mood] : [before]));
        const page = rows.slice(0,50);
        return {items:page.map(row => ({...JSON.parse(row.data),revision:row.revision})),next:rows.length>50 ? page.at(-1).cursor : null};
      }
      if (req.headers['x-nextune-user'] && req.headers['x-nextune-user'] !== String(user?.id)) {
        throw Object.assign(fail(409, 'Account changed. Reload this tab.'), { code: 'session_changed' });
      }
      if (route === 'GET /api/identity') return send({ id: user?.id ?? null, libraryVersion:user?.version ?? null, admin: !!user?.admin, mailEnabled: !!mailer, verified: !!user?.verified });
      if (route === 'GET /api/songs') return send(await songPage(url.searchParams.get('mood') || ''));
      if (route === 'GET /api/session') {
        if (compact) return send({ user:user ? profile(user) : null, compact:true, expiresInMs:user ? user.expires-Date.now() : null, clientId });
        const library = user ? JSON.parse((await db.one('SELECT library FROM users WHERE id=?',user.id)).library) : null;
        return send({ user: user ? profile(user) : null, library, expiresInMs: user ? Math.max(0, user.expires - Date.now()) : null, songs: (await db.all('SELECT data FROM songs ORDER BY rowid DESC')).map(row => JSON.parse(row.data)), clientId });
      }
      const edgeIP = req.headers['x-vercel-forwarded-for'];
      const ip = serverless && typeof edgeIP === 'string' && isIP(edgeIP) ? edgeIP : clientAddress(req,trusted);
      if (route === 'POST /api/signup' || route === 'POST /api/login') {
        await limit('auth:' + ip, 300);
        const email = field(body, 'email', 254).toLowerCase();
        if (!emailPattern.test(email) || typeof body.password !== 'string' || !body.password || body.password.length > 256) throw fail(400, 'Enter a valid email and password.');
        await limit('auth-account:' + email + ':' + ip, 24);
        let account = await db.one('SELECT * FROM users WHERE email=?',email);
        if (path === '/api/signup') {
          if (body.password.length < 12) throw fail(400, 'Use a password of at least 12 characters.');
          const name = field(body, 'name', 80);
          const langs = Object.keys(LANGUAGES).filter(l => Array.isArray(body.langs) && body.langs.includes(l));
          const salt = randomBytes(16).toString('hex');
          const hash = (await passwordHash(body.password, salt)).toString('hex');
          account = await db.tx(async db => {
            let sql = 'INSERT INTO users(email,name,salt,hash,langs,library) VALUES(?,?,?,?,?,?)';
            const values = [email,name,salt,hash,JSON.stringify(langs),JSON.stringify(emptyLibrary())];
            if (!db.postgres) {
              const sequence = await db.one('UPDATE account_sequence SET last_id=max(last_id,(SELECT coalesce(max(id),0) FROM users))+1 WHERE singleton=1 RETURNING last_id');
              sql = 'INSERT INTO users(id,email,name,salt,hash,langs,library) VALUES(?,?,?,?,?,?,?)';
              values.unshift(sequence.last_id);
            }
            const saved = await db.one(sql+' ON CONFLICT(email) DO NOTHING RETURNING *',...values);
            if (!saved) throw fail(409,'Unable to create an account with those details.');
            return saved;
          });
        } else {
          const hash = await passwordHash(body.password, account?.salt || dummySalt);
          if (!account || !timingSafeEqual(Buffer.from(account.hash, 'hex'), hash)) throw fail(401, 'Incorrect email or password.');
        }
        const freshToken = randomBytes(32).toString('hex');
        await db.tx(async db => {
          if (!await db.one('SELECT 1 FROM users WHERE id=? AND hash=?'+db.lock,account.id,account.hash)) throw fail(401,'Sign in again.');
          await db.run('DELETE FROM sessions WHERE token=?',key);
          await db.run('INSERT INTO sessions VALUES(?,?,?)',digest(freshToken),account.id,Date.now()+sessionAge*1000);
        });
        res.setHeader('Set-Cookie', cookie(freshToken, sessionAge));
        return send({ user: profile(account), mailEnabled: !!mailer });
      }
      if (route === 'POST /api/logout') {
        await db.run('DELETE FROM sessions WHERE token=?',key);
        res.setHeader('Set-Cookie', cookie('', 0));
        return send({ ok: true });
      }
      if (route === 'POST /api/contact') {
        await limit('contact:' + ip, 8);
        const email = field(body, 'email', 254);
        if (!emailPattern.test(email)) throw fail(400, 'Enter a valid email.');
        await db.run('INSERT INTO messages(name,email,message,created) VALUES(?,?,?,?)',field(body,'name',80), email, field(body,'message',4000), Date.now());
        return send({ ok: true }, 201);
      }
      if (route === 'POST /api/recovery') {
        await limit('recovery:'+ip,60);
        const email = field(body,'email',254).toLowerCase();
        await limit('mail:'+ip+':'+email,6);
        await accounts.issue(await db.one('SELECT id,email,verified FROM users WHERE email=?',email),'reset');
        return send({ok:true},202);
      }
      if (route === 'POST /api/reset') {
        await limit('reset:'+ip,60);
        await accounts.reset(body.token,body.password);
        return send({ok:true});
      }
      if (!user) throw fail(401, 'Sign in to continue.');
      if (route === 'POST /api/verification') {
        await limit('verify:'+user.id,6);
        await accounts.issue(user,'verify');
        return send({ok:true},202);
      }
      if (route === 'POST /api/verify') { await accounts.verify(body.token,user); return send({ok:true}); }
      if (route === 'GET /api/export') {
        res.setHeader('Content-Disposition','attachment; filename="nextune-account.json"');
        return send({ exportedAt:new Date().toISOString(), user:profile(user), library:JSON.parse((await db.one('SELECT library FROM users WHERE id=?',user.id)).library) });
      }
      if (route === 'POST /api/delete-account') {
        await limit('delete:'+user.id,12);
        await accounts.remove(user,key,body);
        res.setHeader('Set-Cookie',cookie('',0));
        return send({ok:true});
      }
      if (route === 'GET /api/library') {
        const record = await db.one('SELECT library,version FROM users WHERE id=?',user.id);
        return send({library:JSON.parse(record.library),version:record.version});
      }
      if (route === 'POST /api/library') {
        if (body.userId !== user.id) throw fail(409, 'Account changed. Reload this tab.');
        return send(await writeLibrary(db,user.id,body,compact));
      }
      if (!path.startsWith('/api/admin/')) throw fail(404, 'Unknown endpoint.');
      if (!user.admin) throw fail(403, 'Administrator access required.');
      if (route === 'GET /api/admin/overview') {
        const users = await adminPage('users');
        const messages = await adminPage('messages');
        const page = await songPage();
        return send({ songs: page.items, users: users.items, messages: messages.items,
          next: { songs:page.next, users: users.next, messages: messages.next },
          totals: await db.one('SELECT (SELECT count(*) FROM songs) AS songs, (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM messages) AS messages') });
      }
      if (route === 'GET /api/admin/songs') return send(await songPage());
      if (route === 'GET /api/admin/users' || route === 'GET /api/admin/messages') {
        const cursor = Number(url.searchParams.get('before'));
        if (!Number.isSafeInteger(cursor) || cursor <= 0) throw fail(400, 'Invalid page cursor.');
        return send(await adminPage(path.endsWith('/users') ? 'users' : 'messages', cursor));
      }
      if (route === 'POST /api/admin/song') {
        const id = body.id ? field(body, 'id', 100) : 'custom_' + randomUUID();
        if (body.id && !await db.one('SELECT id FROM songs WHERE id=?',id)) throw fail(404, 'Track no longer exists.');
        const song = track({ ...body, id, name: field(body,'name',200), artist: field(body,'artist',200) });
        if (!song || !hasMood(body.mood) || (body.image && !httpsUrl(body.image))) throw fail(400, 'Choose a mood and valid HTTPS media URLs.');
        if (body.id) {
          if (!Number.isSafeInteger(body.expectedRevision)) throw fail(409,'Reload the catalogue before editing this track.');
          if (!(await db.run('UPDATE songs SET data=?,revision=revision+1 WHERE id=? AND revision=?',JSON.stringify(song),id,body.expectedRevision)).changes) throw fail(409,'Track changed. Reload the catalogue.');
        } else await db.run('INSERT INTO songs(id,data) VALUES(?,?)',id,JSON.stringify(song));
        return send(compact ? {ok:true} : {songs:(await songPage()).items});
      }
      if (route === 'POST /api/admin/delete') {
        const id = field(body,'id',100);
        if (!Number.isSafeInteger(body.expectedRevision) || !(await db.run('DELETE FROM songs WHERE id=? AND revision=?',id,body.expectedRevision)).changes) throw fail(409,'Track changed. Reload the catalogue.');
        return send(compact ? {ok:true} : {songs:(await songPage()).items});
      }
      throw fail(404, 'Unknown endpoint.');
    } catch (e) {
      if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
      if (!e.status) console.error('NexTune server request failed.');
      send({ error: e.status ? e.message : 'Something went wrong on the server.', code: e.status ? e.code : undefined }, e.status || 500);
    }
  }
  return {handle,close:() => { clearInterval(sweep); return db.close(); }};
}

export async function createServer(options) {
  const app = await createApplication(options);
  const server = http.createServer(app.handle);
  server.on('close',app.close);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const database = process.env.NEXTUNE_DB || resolve(root, 'data/nextune.sqlite');
  if (['grant-admin', 'revoke-admin'].includes(process.argv[2])) {
    const admin = Number(process.argv[2] === 'grant-admin');
    const db = process.env.DATABASE_URL ? await postgresStore(process.env.DATABASE_URL) : sqliteStore(new DatabaseSync(database));
    try {
      await db.tx(async tx => {
        const account = await tx.one('SELECT id,admin FROM users WHERE email=?'+tx.lock,(process.argv[3] || '').trim().toLowerCase());
        if (!account) throw Error('Register the intended account first.');
        if (account.admin !== admin) {
          await tx.run('UPDATE users SET admin=? WHERE id=?',admin,account.id);
          await tx.run('DELETE FROM sessions WHERE user_id=?',account.id);
        }
      });
      console.log(admin ? 'Administrator role enabled.' : 'Administrator role removed.');
    } finally { await db.close(); }
  } else {
    const server = await createServer({ database, connectionString:process.env.DATABASE_URL });
    const host = process.env.HOST || '127.0.0.1';
    const port = Number(process.env.PORT || 8000);
    server.listen(port, host, () => console.log('NexTune listening on http://' + host + ':' + port));
  }
}
