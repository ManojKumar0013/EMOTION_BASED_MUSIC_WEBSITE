import { readFile } from 'node:fs/promises';

// A SQLite transaction owns its connection until all statements have completed.
// Queue unrelated commands outside it, including those arriving from another request.
export function sqliteStore(native) {
  let tail = Promise.resolve();
  function exclusive(action) {
    const next = tail.then(action);
    tail = next.catch(() => {});
    return next;
  }
  const direct = {
    postgres: false, lock: '',
    one: (sql,...args) => native.prepare(sql).get(...args),
    all: (sql,...args) => native.prepare(sql).all(...args),
    run: (sql,...args) => native.prepare(sql).run(...args)
  };
  return {
    postgres: false, lock: '',
    one: (...args) => exclusive(() => direct.one(...args)),
    all: (...args) => exclusive(() => direct.all(...args)),
    run: (...args) => exclusive(() => direct.run(...args)),
    tx: action => exclusive(async () => {
      native.exec('BEGIN IMMEDIATE');
      try { const result = await action(direct); native.exec('COMMIT'); return result; }
      catch (e) { native.exec('ROLLBACK'); throw e; }
    }),
    close: () => exclusive(() => native.close())
  };
}

function postgresQueries(client) {
  // Application SQL uses question marks only for bind parameters.
  async function query(sql,args) {
    let i = 0;
    return client.query(sql.replace(/\?/g,() => '$' + ++i),args);
  }
  return {
    postgres: true, lock: ' FOR UPDATE',
    one: async (sql,...args) => (await query(sql,args)).rows[0],
    all: async (sql,...args) => (await query(sql,args)).rows,
    run: async (sql,...args) => ({ changes:(await query(sql,args)).rowCount })
  };
}

export async function postgresStore(connectionString) {
  const {Pool,types} = await import('pg');
  // bigint columns hold millisecond timestamps. Account/song IDs use int4.
  const parsers = { getTypeParser: (oid,format) => oid === 20 && format !== 'binary'
    ? Number : types.getTypeParser(oid,format) };
  const pool = new Pool({connectionString,types:parsers,max:3,idleTimeoutMillis:10000,
    connectionTimeoutMillis:8000,allowExitOnIdle:true});
  pool.on('error',() => console.error('Idle PostgreSQL connection closed.'));
  const store = {
    ...postgresQueries(pool),
    async tx(action) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await action(postgresQueries(client));
        await client.query('COMMIT');
        return result;
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
    },
    close: () => pool.end()
  };
  return store;
}

export async function initializePostgres(url) {
  const db = await postgresStore(url);
  try {
    const sql = await readFile(new URL('./deploy/neon.sql',import.meta.url),'utf8');
    await db.tx(async tx => {
      await tx.one('SELECT pg_advisory_xact_lock(71420931)');
      await tx.run(sql);
    });
  } finally { await db.close(); }
}
