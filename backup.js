import { DatabaseSync, backup } from 'node:sqlite';
import { open, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export async function backupDatabase(source, destination) {
  const db = new DatabaseSync(source,{readOnly:true});
  try {
    const file = await open(destination,'wx',0o600);
    await file.close();
    try {
      await backup(db,destination);
      const copy = new DatabaseSync(destination,{readOnly:true});
      try {
        if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Backup integrity check failed.');
      } finally { copy.close(); }
    } catch (error) {
      await rm(destination,{force:true});
      throw error;
    }
  } finally { db.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.env.NEXTUNE_DB || !process.argv[2]) throw Error('Set NEXTUNE_DB and provide a new destination filename.');
  await backupDatabase(process.env.NEXTUNE_DB,process.argv[2]);
  console.log('SQLite backup verified.');
}
