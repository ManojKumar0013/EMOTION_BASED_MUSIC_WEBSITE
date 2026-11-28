import { initializePostgres } from '../storage.js';
if (!process.env.DATABASE_URL) throw Error('Set DATABASE_URL to your target PostgreSQL database.');
await initializePostgres(process.env.DATABASE_URL);
console.log('NexTune PostgreSQL schema is ready.');
