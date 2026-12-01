import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { createApp } from './app.js';
import { connectRiskService } from './risk-client.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const database = process.env.COST_DB_PATH ? resolve(process.env.COST_DB_PATH) : join(root, 'data', 'workbench.sqlite');
mkdirSync(dirname(database), { recursive: true });
const risk = connectRiskService(join(dirname(database), 'risk-service'));
const { app, store } = createApp({ root, database, risk });

const port = Number(process.env.PORT || 4173);
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`造价评估工作台 http://127.0.0.1:${server.address().port}`);
});
function shutdown() {
  server.close(() => {
    store.close();
    risk.close();
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
