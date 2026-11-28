import { change } from './core.js';
import { digest, fail, transaction } from './services.js';

// Preserve property order independence for a retried JSON request.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k,canonical(value[k])]));
  return value;
}

export function writeLibrary(db,userId,body,compact) {
  const { requestId, knownVersion, ...op } = body;
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId))) throw fail(400,'Invalid request identifier.');
  return transaction(db,() => {
    const record = db.prepare('SELECT library, version FROM users WHERE id=?').get(userId);
    const state = JSON.parse(record.library);
    let version = record.version;
    if (requestId) {
      const now = Date.now();
      const fingerprint = digest(JSON.stringify(canonical(op)));
      db.prepare('DELETE FROM receipts WHERE expires<=?').run(now);
      const seen = db.prepare('SELECT fingerprint FROM receipts WHERE user_id=? AND id=?').get(userId,requestId);
      if (seen) {
        if (seen.fingerprint !== fingerprint) throw fail(409,'Request identifier was used for another change.');
        return compact ? {version,library:state} : state;
      }
      db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(userId,requestId,fingerprint,now+86400000);
    }
    try { change(state,op); }
    catch (e) { throw Object.assign(fail(e.code === 'playlist_conflict' ? 409 : 400,e.message),{code:e.code}); }
    db.prepare('UPDATE users SET library=?,version=? WHERE id=?').run(JSON.stringify(state),++version,userId);
    if (!compact) return state;
    if (knownVersion !== record.version) return {version,library:state};
    // The same reducer runs in the browser. The server supplies its clock for mood events.
    return {version,applied:true,moodEvent:op.type === 'mood' ? state.moods.at(-1) : undefined};
  });
}
