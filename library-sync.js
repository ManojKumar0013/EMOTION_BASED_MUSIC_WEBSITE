import { change } from './core.js';
import { digest, fail } from './services.js';

// Preserve property order independence for a retried JSON request.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k,canonical(value[k])]));
  return value;
}

export function writeLibrary(db,userId,body,compact) {
  const { requestId, knownVersion, ...op } = body;
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId))) throw fail(400,'Invalid request identifier.');
  return db.tx(async db => {
    const record = await db.one('SELECT library, version FROM users WHERE id=?'+db.lock,userId);
    const state = JSON.parse(record.library);
    let version = record.version;
    if (requestId) {
      const now = Date.now();
      const fingerprint = digest(JSON.stringify(canonical(op)));
      await db.run('DELETE FROM receipts WHERE expires<=?',now);
      const seen = await db.one('SELECT fingerprint FROM receipts WHERE user_id=? AND id=?',userId,requestId);
      if (seen) {
        if (seen.fingerprint !== fingerprint) throw fail(409,'Request identifier was used for another change.');
        return compact ? {version,library:state} : state;
      }
      await db.run('INSERT INTO receipts VALUES(?,?,?,?)',userId,requestId,fingerprint,now+86400000);
    }
    try { change(state,op); }
    catch (e) { throw Object.assign(fail(e.code === 'playlist_conflict' ? 409 : 400,e.message),{code:e.code}); }
    await db.run('UPDATE users SET library=?,version=? WHERE id=?',JSON.stringify(state),++version,userId);
    if (!compact) return state;
    if (knownVersion !== record.version) return {version,library:state};
    // The same reducer runs in the browser. The server supplies its clock for mood events.
    return {version,applied:true,moodEvent:op.type === 'mood' ? state.moods.at(-1) : undefined};
  });
}
