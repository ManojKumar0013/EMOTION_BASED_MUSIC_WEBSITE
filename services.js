import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';

export const fail = (status, message) => Object.assign(Error(message), {status});
export const digest = value => createHash('sha256').update(value).digest('hex');
export const emailPattern = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;
export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function migrate(db) {
  transaction(db, () => {
    const columns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
    if (!columns.includes('verified')) db.exec('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0');
    if (!columns.includes('version')) db.exec('ALTER TABLE users ADD COLUMN version INTEGER NOT NULL DEFAULT 0');
    if (!db.prepare('PRAGMA table_info(songs)').all().some(c => c.name === 'revision')) db.exec('ALTER TABLE songs ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
    db.exec(`CREATE TABLE IF NOT EXISTS mail_tokens(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, purpose TEXT NOT NULL, expires INTEGER NOT NULL, UNIQUE(user_id,purpose));
      CREATE TABLE IF NOT EXISTS rate_limits(key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS account_sequence(singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL);
      INSERT OR IGNORE INTO account_sequence SELECT 1,coalesce(max(id),0) FROM users;
      CREATE INDEX IF NOT EXISTS rate_expiry ON rate_limits(expires);
      CREATE TABLE IF NOT EXISTS receipts(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL, fingerprint TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(user_id,id));
      CREATE INDEX IF NOT EXISTS receipt_expiry ON receipts(expires);
      CREATE INDEX IF NOT EXISTS song_mood ON songs(json_extract(data,'$.mood'));`);
  });
}

export function configuredMailer(env = process.env) {
  const { NEXTUNE_SENDMAIL: command, NEXTUNE_MAIL_FROM: sender, NEXTUNE_PUBLIC_ORIGIN: origin } = env;
  if (!command && !sender && !origin) return null;
  if (!command || !isAbsolute(command) || !emailPattern.test(sender || '') || !origin || new URL(origin).origin !== origin || !origin.startsWith('https://')) throw Error('Configure an absolute sendmail path, sender and HTTPS public origin.');
  return { origin, deliver: ({email,purpose,link}) => new Promise((resolve,reject) => {
    const proc = spawn(command, ['-i','-t'], {stdio:['pipe','ignore','ignore'],timeout:10000,killSignal:'SIGKILL'});
    proc.once('error',reject); proc.stdin.once('error',reject);
    proc.once('close',code => code === 0 ? resolve() : reject(Error('Mail handoff failed.')));
    const subject = purpose === 'verify' ? 'Verify your NexTune email' : 'Reset your NexTune password';
    proc.stdin.end(['From: '+sender,'To: '+email,'Subject: '+subject,'Content-Type: text/plain; charset=UTF-8','',subject+' within 20 minutes:',link,'','If you did not request this, ignore this message.'].join('\n'));
  })};
}

export function clientAddress(req,trusted) {
  const peer = req.socket.remoteAddress?.replace(/^::ffff:/,'') || '';
  const supplied = req.headers['x-real-ip'];
  return trusted.has(peer) && typeof supplied === 'string' && isIP(supplied) ? supplied : peer;
}
export function rateLimit(db,key,cap,now = Date.now()) {
  const hashed = digest(key);
  transaction(db,() => {
    const row = db.prepare('SELECT count,expires FROM rate_limits WHERE key=?').get(hashed);
    let wait = 0;
    if (row && row.expires > now) {
      if (row.count >= cap) wait = row.expires-now;
      else db.prepare('UPDATE rate_limits SET count=count+1 WHERE key=?').run(hashed);
    } else {
      db.prepare('DELETE FROM rate_limits WHERE expires<=?').run(now);
      if (db.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n >= 10000) wait=60000;
      else db.prepare('INSERT INTO rate_limits VALUES(?,1,?)').run(hashed,now+600000);
    }
    if (wait) throw Object.assign(fail(429,'Too many attempts.'),{retryAfter:Math.ceil(wait/1000)});
  });
}

export function accountServices(db, mailer, passwordHash) {
  let pending = 0;
  function issue(account,purpose) {
    if (!mailer) throw fail(503,'Email delivery is unavailable.');
    if (pending >= 32) throw fail(503,'Email delivery is busy.');
    if (!account || !emailPattern.test(account.email) || (purpose === 'reset' && !account.verified) || (purpose === 'verify' && account.verified)) return;
    const secret = randomBytes(32).toString('hex');
    const hash = digest(secret);
    db.prepare('INSERT OR REPLACE INTO mail_tokens VALUES(?,?,?,?)').run(hash,account.id,purpose,Date.now()+1200000);
    const link = new URL('manage.html',mailer.origin);
    link.hash = new URLSearchParams({purpose,token:secret});
    pending++;
    Promise.resolve().then(() => mailer.deliver({email:account.email,purpose,link:link.href})).catch(() => {
      db.prepare('DELETE FROM mail_tokens WHERE token=?').run(hash);
      console.warn('NexTune mail handoff failed; request a fresh link.');
    }).finally(() => pending--);
  }
  function lookup(token,purpose) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw fail(400,'Invalid or expired link.');
    const row = db.prepare('SELECT user_id FROM mail_tokens WHERE token=? AND purpose=? AND expires>?').get(digest(token),purpose,Date.now());
    if (!row) throw fail(400,'Invalid or expired link.');
    return row.user_id;
  }
  function verify(token,user) {
    transaction(db,() => {
      if (lookup(token,'verify') !== user.id) throw fail(403,'Sign in to the account that requested verification.');
      db.prepare('UPDATE users SET verified=1 WHERE id=?').run(user.id);
      db.prepare('DELETE FROM mail_tokens WHERE token=?').run(digest(token));
    });
  }
  async function reset(token,password) {
    lookup(token,'reset');
    if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw fail(400,'Use a password of 12 to 256 characters.');
    const salt = randomBytes(16).toString('hex');
    const hash = (await passwordHash(password,salt)).toString('hex');
    transaction(db,() => {
      const id=lookup(token,'reset');
      db.prepare('UPDATE users SET hash=?,salt=? WHERE id=?').run(hash,salt,id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      db.prepare('DELETE FROM mail_tokens WHERE user_id=?').run(id);
    });
  }
  async function remove(user,key,body) {
    if (body.confirmation !== 'DELETE' || typeof body.password !== 'string' || body.password.length > 256) throw fail(400,'Confirm deletion and enter your current password.');
    const record = db.prepare('SELECT salt,hash FROM users WHERE id=?').get(user.id);
    if (!timingSafeEqual(await passwordHash(body.password,record.salt),Buffer.from(record.hash,'hex'))) throw fail(400,'Password confirmation failed.');
    transaction(db,() => {
      if (!db.prepare('SELECT 1 FROM sessions JOIN users ON user_id=id WHERE token=? AND user_id=? AND expires>? AND hash=?').get(key,user.id,Date.now(),record.hash)) throw fail(401,'Sign in again.');
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
      db.prepare('DELETE FROM users WHERE id=?').run(user.id);
    });
  }
  return {issue,verify,reset,remove};
}
