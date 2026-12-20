// Shared by the Vercel functions in this folder (files starting with "_" are
// not deployed as routes). On Vercel the page in public/ is served as static
// files and each /api/* path is its own function; locally, `npm start` runs
// the same handler as one server.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanUsage } from '../src/clean.js';
import { createHandler } from '../src/app.js';

let handler;

export default function vercelHandler(req, res) {
  if (!handler) {
    // vercel.json includes data/ in every function bundle.
    const file = join(process.cwd(), 'data', 'service-usage.json');
    handler = createHandler(cleanUsage(JSON.parse(readFileSync(file, 'utf8'))));
  }
  return handler(req, res);
}
