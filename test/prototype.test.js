import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEMO, PARAMETERS } from '../src/domain.js';
import { createApp } from '../src/server/app.js';
import { normalizeRows, price } from '../src/server/estimate.js';
import { retrieveKnowledge } from '../src/server/evidence.js';

const parameters = Object.fromEntries(PARAMETERS.map(({ id, initial }) => [id, initial]));

test('counts grounded unique functions and varies only labor cost', () => {
  const raw = { module: '工单', name: '新增工单', type: 'EI', reason: '创建记录', sourceIds: ['R1', 'K1'] };
  const { rows, warnings } = normalizeRows({
    rows: [raw, raw, { ...raw, name: '未经确认', sourceIds: ['K1', 'R2'] }],
  }, [{ id: 'R1' }, { id: 'K1' }]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].basisIds, ['R1']);
  assert.match(warnings[0], /排除 2 项/);
  const result = price(rows, { ...parameters, directCost: 2000 });
  assert.deepEqual(result, { points: 4, hours: 40, days: 5, labor: 6000, direct: 2000, base: 8000, low: 6800, high: 9200 });
  assert.equal(price([], parameters), null);
});

test('retrieval excludes disabled and simulated evidence from live assessments', () => {
  const entry = { kind: '项目知识', title: '光路台账', content: '光路台账系统维护连接关系。', enabled: true };
  const results = retrieveKnowledge('光路台账', [
    { ...entry, id: 'good' },
    { ...entry, id: 'disabled', enabled: false },
    { ...entry, id: 'simulated', kind: '模拟案例' },
  ]);
  assert.deepEqual(results.map(({ knowledgeId }) => knowledgeId), ['good']);
});

test('runs the sample through HTTP and preserves history and evidence after knowledge edits', async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { app, store } = createApp({
    root, database: ':memory:',
    local: { credentials: {}, catalog: {}, defaults: { agents: {}, parameters, defaultMode: 'demo', parameterBasis: '' } },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });

  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (path, method = 'GET', body) => {
    const multipart = body instanceof FormData;
    const response = await fetch(base + path, {
      method,
      body: multipart ? body : JSON.stringify(body),
      headers: multipart || body === undefined ? {} : { 'Content-Type': 'application/json' },
    });
    assert.ok(response.ok, `${method} ${path} → ${response.status}`);
    if (response.status === 204) return;
    return path.endsWith('/export') ? response.text() : response.json();
  };

  async function complete(id) {
    const response = await fetch(base + '/runs/' + id + '/events', { signal: AbortSignal.timeout(30000) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /"type":"finish","status":"completed"/);
    return call('/runs/' + id);
  }

  const sample = new FormData();
  sample.set('title', DEMO.title);
  sample.set('mode', 'demo');
  sample.set('prompt', DEMO.prompt.replaceAll('\n', '\r\n'));
  const start = await call('/runs', 'POST', sample);
  const first = await complete(start.id);
  assert.equal(first.report.cost.points, 33);
  assert.equal(first.report.cost.base, 49500);
  assert.equal(first.report.rows[0].name, '装维工单台账');
  assert.deepEqual(first.stages.map(({ status }) => status), ['skipped', ...Array(5).fill('completed')]);

  const source = first.sources.find(({ id }) => id.startsWith('K'));
  await call('/knowledge/' + source.knowledgeId, 'DELETE');
  const afterEdit = await call('/runs/' + first.id);
  assert.deepEqual(afterEdit.sources, first.sources);
  assert.match(await call('/runs/' + first.id + '/export'), /49,500/);

  await call('/projects/' + start.projectId, 'PATCH', { notes: '已确认装维应用的计数边界。', useMemory: true });
  const form = new FormData();
  form.set('projectId', start.projectId);
  form.set('mode', 'demo');
  form.set('files', new Blob(['调度员查询现场回单详情。'], { type: 'text/plain' }), '补充说明.txt');
  const second = await complete((await call('/runs', 'POST', form)).id);
  assert.equal(second.attachments[0].name, '补充说明.txt');
  assert.equal(second.report.cost.points, 4);
  assert.equal(second.memory.priorTurns, 1);
  assert.ok(second.sources.some(({ kind }) => kind === '项目记忆'));
  assert.ok(second.sources.some(({ kind }) => kind === '历史需求'));
});
