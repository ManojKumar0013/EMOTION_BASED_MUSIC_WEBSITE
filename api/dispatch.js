import { waitUntil } from '@vercel/functions';
import { createApplication } from '../server.js';

let app;
export default async function dispatch(req,res) {
  const url = new URL(req.url,'http://localhost');
  const route = url.searchParams.get('nextune_route') ?? url.pathname.slice(5);
  if (!/^[a-z-]+(?:\/[a-z-]+)?$/.test(route)) {
    res.writeHead(404).end();
    return;
  }
  url.searchParams.delete('nextune_route');
  req.url = '/api/'+route+url.search;
  try {
    if (!process.env.DATABASE_URL) throw Error('Database configuration required.');
    app ??= createApplication({connectionString:process.env.DATABASE_URL,secure:true,serverless:true,deferMail:waitUntil});
    const {handle} = await app;
    await handle(req,res);
  } catch {
    app = undefined;
    res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({error:'The account service is temporarily unavailable.'}));
  }
}
