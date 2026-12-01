import express from 'express';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { predictOverrun } from './risk-model.js';

const maxBytes = 128 * 1024 * 1024;

function train(workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./risk-worker.js', import.meta.url), { workerData });
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`训练进程结束（${code}）。`)));
    worker.once('message', ({ model, error }) => model ? resolve(model) : reject(new Error(error)));
  });
}

export async function createRiskService({ directory, token }) {
  const app = express();
  app.disable('x-powered-by');
  await mkdir(directory, { recursive: true });
  const modelFile = join(directory, 'model.json');
  let model = await readFile(modelFile, 'utf8').then(JSON.parse).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  let importJob = null;
  let active = false;

  app.use((req, res, next) => {
    if (req.get('Authorization') !== 'Bearer ' + token) return res.status(403).json({ error: '风险服务仅接受工作台访问。' });
    next();
  });
  app.get('/status', (_req, res) => {
    const overview = model && { id: model.id, trainedAt: model.trainedAt, range: { min: model.min, max: model.max },
      counts: model.groups.map(({ count }) => count), validation: model.validation };
    res.json({ model: overview, importJob });
  });
  app.post('/predict', express.json({ limit: '8kb' }), (req, res) => {
    if (!model) return res.status(409).json({ error: '请先导入历史项目数据并训练模型。' });
    try {
      res.json(predictOverrun(model, req.body));
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });
  app.post('/import', async (req, res) => {
    if (active) return res.status(409).json({ error: '已有历史项目导入任务在运行。' });
    if (!req.is('text/csv')) return res.status(415).json({ error: '请上传 UTF-8 CSV。' });
    active = true;
    const id = randomUUID();
    const directoryForJob = join(directory, 'import-' + id);
    const file = join(directoryForJob, 'history.csv');
    const index = join(directoryForJob, 'unique.sqlite');
    importJob = { id, state: 'receiving' };
    const cleanup = async () => {
      await Promise.allSettled([unlink(file), unlink(index), unlink(join(directoryForJob, 'model.json'))]);
      await rmdir(directoryForJob).catch(() => {});
      active = false;
    };
    try {
      await mkdir(directoryForJob);
      let received = 0;
      const output = createWriteStream(file, { flags: 'wx' });
      await pipeline(req, new Transform({
        transform(chunk, _, callback) {
          received += chunk.length;
          callback(received > maxBytes ? new Error('CSV 超过 128 MB。') : null, chunk);
        },
      }), output);
      importJob.state = 'training';
      res.status(202).json(importJob);
      void train({ file, index }).then(async (next) => {
        const pending = join(directoryForJob, 'model.json');
        await writeFile(pending, JSON.stringify(next), { flag: 'wx' });
        await rename(pending, modelFile);
        model = next;
        importJob.state = 'completed';
      }).catch((error) => {
        importJob = { id, state: 'failed', error: error.code ? '未能保存预测模型。' : error.message };
      }).finally(cleanup);
    } catch (error) {
      importJob = { id, state: 'failed', error: error.code ? '历史数据接收中断。' : error.message };
      await cleanup();
      if (!res.destroyed) res.status(400).json(importJob);
    }
  });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: '风险服务无法读取请求。' }));
  return app;
}

if (process.send && process.argv.includes('--workbench-worker')) {
  const app = await createRiskService({ directory: process.env.COST_RISK_DIRECTORY, token: process.env.COST_RISK_TOKEN });
  const server = app.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
  process.on('disconnect', () => server.close());
}
