import { parentPort, workerData } from 'node:worker_threads';
import { trainOverrun } from './risk-model.js';

try {
  const model = await trainOverrun(workerData.file, workerData.index);
  parentPort.postMessage({ model });
} catch (error) {
  parentPort.postMessage({ error: error.code?.startsWith('CSV_') ? 'CSV 格式无效，请检查列名、列数和引号。' : error.message });
}
