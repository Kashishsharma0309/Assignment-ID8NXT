import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, loadDataset } from './app.js';

const dataFile = process.env.DATA_FILE
  ? resolve(process.env.DATA_FILE)
  : fileURLToPath(new URL('../data/service-usage.json', import.meta.url));
const port = Number(process.env.PORT ?? 3000);

const dataset = await loadDataset(dataFile);
const dropped = dataset.issues.filter((i) => i.severity === 'dropped').length;
const fixed = dataset.issues.filter((i) => i.severity === 'fixed').length;

createServer(createHandler(dataset)).listen(port, () => {
  console.log(`Loaded ${dataset.rows.length} rows from ${dataFile} (${dropped} dropped, ${fixed} fixed).`);
  console.log(`Dashboard: http://localhost:${port}`);
});
