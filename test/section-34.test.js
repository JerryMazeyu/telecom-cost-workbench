import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/server/app.js';
import { selectHistory } from '../src/server/evidence.js';
import { createRiskService } from '../src/server/risk-service.js';
import { describeUpload } from '../src/server/uploads.js';

async function listen(app, t) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const vectorStub = async (items) => items.map(() => {
  const vector = new Float32Array(384);
  vector[0] = 1;
  return new Uint8Array(vector.buffer);
});

test('knowledge answers require verbatim citations and use graph evidence when following up', async (t) => {
  const { app, store } = createApp({
    root: process.cwd(), database: ':memory:', embed: vectorStub,
    local: { credentials: { responses: 'test' }, defaults: { agents: { scope: { protocol: 'responses' } } } },
    client: { complete: async (_agent, _instructions, input) => {
      const { sources } = JSON.parse(input);
      const citation = sources.find(({ text }) => text.includes('NESMA 使用 高层功能点'));
      return { content: JSON.stringify({ conclusions: [
        { text: '该方法使用高层功能点。', sourceId: citation.id, quote: 'NESMA 使用 高层功能点' },
        { text: '这个结论无依据。', sourceId: citation.id, quote: '模型编造的文字' },
      ] }) };
    } },
  });
  t.after(() => store.close());
  const base = await listen(app, t);
  const form = new FormData();
  form.set('entry', JSON.stringify({ title: '验收原文', kind: '项目知识', enabled: true }));
  form.set('file', new Blob(['NESMA 使用 高层功能点。\n高层功能点 包含 外部查询。详细计数以同一方法的完整准则为依据。']), 'nesma.txt');
  const { id } = await (await fetch(base + '/api/knowledge', { method: 'POST', body: form })).json();
  const { results } = await (await fetch(base + `/api/knowledge/${id}/index`, { method: 'POST' })).json();
  assert.equal(results[0].vectors, 1);
  const original = await fetch(base + '/api/knowledge/ask', json({ question: 'NESMA 如何使用高层功能点？', mode: 'live' }));
  assert.equal(original.status, 200);
  const answer = await original.json();
  assert.equal(answer.conclusions.length, 1);
  assert.equal(answer.hits.find((hit) => hit.id === answer.conclusions[0].sourceId).page, 1);
  const followUp = await (await fetch(base + '/api/knowledge/ask', json({
    question: '那如何换算？', earlier: ['NESMA 方法'], mode: 'local',
  }))).json();
  assert.ok(followUp.relations.some((edge) => edge.depth === 2 && edge.object === '外部查询'));
  assert.ok(followUp.conclusions.some(({ quote }) => quote.includes('NESMA')));
});

test('current requirements match individual earlier excerpts, and table rows preserve their column names', async () => {
  const earlier = await selectHistory('调度员补录装维工单', [{
    id: 'maintenance', sources: [{ kind: '需求', text: '装维工单可记录现场操作', locator: '原始需求' },
      { kind: '附件正文', text: '采购打印墨盒', locator: '第 2 页' }],
  }]);
  assert.equal(earlier.length, 1);
  assert.equal(earlier[0].sources.length, 1);
  assert.equal(earlier[0].sources[0].locator, '原始需求');
  const csv = await describeUpload({ originalname: 'rate.csv', buffer: Buffer.from('类型,标准,备注\r\n人工,1200,"折扣,另计"') });
  assert.deepEqual(csv.sections[1].table, {
    name: 'CSV 表格', row: 2, columns: ['类型', '标准', '备注'], cells: ['人工', '1200', '折扣,另计'],
  });
  assert.match(csv.sections[1].content, /标准：1200/u);
});

test('risk service streams history, trains independently, rejects invalid inputs and survives reopening', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'telecost-risk-test-'));
  const app = await createRiskService({ directory, token: 'test' });
  const base = await listen(app, t);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const headers = { Authorization: 'Bearer test' };
  const csv = ['projectId,functionPoints,plannedDays,plannedCost,actualCost',
    ...Array.from({ length: 300 }, (_, i) => `test-${i},${10 + i % 23},${10 + i % 37},50000,${i % 2 ? 60000 : 40000}`)].join('\n');
  const importResponse = await fetch(base + '/import', { method: 'POST', headers: { ...headers, 'Content-Type': 'text/csv' }, body: csv });
  assert.equal(importResponse.status, 202);
  const lookup = async () => (await fetch(base + '/status', { headers })).json();
  let state = await lookup();
  for (let i = 0; i < 100 && state.importJob.state === 'training'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    state = await lookup();
  }
  assert.equal(state.importJob.state, 'completed', state.importJob.error);
  assert.deepEqual(state.model.counts, [150, 150]);
  assert.ok(state.model.validation.count > 0);
  const predict = (url, plannedDays) => fetch(url + '/predict', {
    ...json({ functionPoints: 20, plannedDays, plannedCost: 50000 }),
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
  const reopened = await listen(await createRiskService({ directory, token: 'test' }), t);
  const responses = await Promise.all(Array.from({ length: 16 }, () => predict(reopened, 20).then((response) => response.json())));
  assert.ok(responses.every((item) => item.modelId === state.model.id && item.probability > 0 && item.probability < 1));
  assert.equal((await (await predict(reopened, 1000)).json()).probability, null);
  assert.equal((await predict(reopened, -1)).status, 400);
});
