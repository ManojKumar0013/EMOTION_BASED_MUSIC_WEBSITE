import { initializePostgres } from '../storage.js';
import { configuredMailer } from '../services.js';
configuredMailer();
if (!process.env.DATABASE_URL) throw Error('Set DATABASE_URL to your target PostgreSQL database.');
try {
  await initializePostgres(process.env.DATABASE_URL);
  console.log('NexTune PostgreSQL schema is ready.');
} catch (error) {
  // Driver errors may contain connection information. Log only a diagnostic code.
  const code = /^[A-Z0-9_]+$/.test(error.code || '') ? ' ('+error.code+')' : '';
  console.error('PostgreSQL setup failed'+code+'. Check DATABASE_URL, network access and schema permissions.');
  process.exitCode = 1;
}
