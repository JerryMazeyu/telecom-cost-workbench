import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AUDIT_ROUNDS_PER_BATCH, MODEL_STAGES, PARAMETERS } from '../src/domain.js';
import { createApp } from '../src/server/app.js';
import { createModelClient, ModelError, parseObject } from '../src/server/models.js';
import { statementText } from '../src/server/model-stream.js';
import { openStore } from '../src/server/store.js';
import { initialSnapshot } from '../src/server/workflow.js';

function streamingResponse(frames) {
  const bytes = new TextEncoder().encode(frames.map((frame) =>
    'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\r\n\r\n').join(''));
  const body = new ReadableStream({ start(controller) {
    for (let pos = 0; pos < bytes.length; pos += 7) controller.enqueue(bytes.slice(pos, pos + 7));
    controller.close();
  } });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

test('reads fragmented UTF-8 streams from both model protocols and publishes only answer text', async () => {
  for (const protocol of ['chat', 'responses']) {
    const chunks = ['{"statement":"甲', '乙 secret', '-test-key', '","rows":[]}'];
    const frames = protocol === 'chat' ? [
      { choices: [{ delta: { reasoning_content: 'private' } }] },
      ...chunks.map((content) => ({ id: 'request', choices: [{ delta: { content } }] })),
      { choices: [{ finish_reason: 'stop' }] }, '[DONE]',
    ] : [
      { type: 'response.created', response: { id: 'request' } },
      { type: 'response.reasoning_summary_text.delta', delta: 'private' },
      ...chunks.map((delta) => ({ type: 'response.output_text.delta', delta })),
      { type: 'response.completed', response: { id: 'request', status: 'completed' } },
    ];
    const client = createModelClient({ [protocol]: 'secret-test-key' }, async (_url, init) => {
      assert.equal(JSON.parse(init.body).stream, true);
      return streamingResponse(frames);
    });
    const emitted = [];
    const result = await client.complete({ protocol, model: 'test' }, '', '', { onDelta: (text) => emitted.push(text) });
    assert.equal(result.requestId, 'request');
    assert.equal(result.content, '{"statement":"甲乙 [已隐藏]","rows":[]}');
    assert.equal(emitted.join(''), result.content);
    assert.ok(emitted.length > 1);
  }
  assert.equal(statementText('{"statement":"字段\\n名称\\u4e'), '字段\n名称');
  assert.equal(statementText('{"statement":"字段\\n名称\\u4e00\\"'), '字段\n名称一"');
});

test('accepts a complete model object with stray closing punctuation and rejects ambiguous or incomplete results', () => {
  const answer = { statement: '核对字段 "{工单}"', findings: [{ id: 'A1', detail: '复核 } 字段' }] };
  const json = JSON.stringify(answer);
  assert.deepEqual(parseObject(json + '"}'), answer);
  assert.deepEqual(parseObject('```json\n' + json + '\n```'), answer);
  assert.throws(() => parseObject(json.slice(0, -1)), ModelError);
  assert.throws(() => parseObject(json + '{"verdict":"pass"}'), ModelError);
  assert.throws(() => parseObject('[' + json + ']'), ModelError);
});

test('a truncated provider stream never becomes a completed model turn', async () => {
  const client = createModelClient({ responses: 'fake-key' }, async () => streamingResponse([
    { type: 'response.output_text.delta', delta: '{"statement":"片段"}' },
  ]));
  await assert.rejects(client.complete({ protocol: 'responses', model: 'test' }, '', '', { onDelta() {} }), /提前结束/);
});

const local = {
  credentials: { responses: 'fake' }, catalog: {},
  defaults: {
    agents: Object.fromEntries(MODEL_STAGES.map(({ id }) => [id, { model: id, protocol: 'responses' }])),
    parameters: Object.fromEntries(PARAMETERS.map(({ id, initial }) => [id, initial])),
    defaultMode: 'live', parameterBasis: '',
  },
};
const row = { name: '新增工单', module: '工单', type: 'EI', sourceIds: ['R1'], reason: '录入工单' };
const scope = { summary: '工单应用', inclusions: ['录入工单'], exclusions: [], questions: [] };

async function serve(t, client) {
  const { app, store } = createApp({ root: process.cwd(), database: ':memory:', local, client });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); store.close(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/runs';
  return { base, post: (body) => fetch(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) };
}
const eventsFrom = (raw) => raw.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));

test('reopens a legacy assessment and terminates an interrupted stream without losing partial output', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'telecost-recovery-'));
  const filename = join(folder, 'history.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm']) rmSync(filename + suffix, { force: true });
    rmdirSync(folder);
  });
  let db = openStore(filename, local.defaults);
  const seed = (snapshot) => db.beginRun({ projectId: '', title: '测试', prompt: '需求', mode: 'demo', attachments: [], snapshot });
  const old = initialSnapshot(local.defaults, '模拟');
  delete old.workflow;
  const legacy = seed(old);
  const interrupted = initialSnapshot(local.defaults, '模拟', 'debate');
  const running = seed(interrupted);
  const stage = interrupted.stages.find((s) => s.id === 'sizing');
  stage.status = 'running';
  db.saveRun(running.id, 'running', interrupted, { type: 'stage', stage });
  db.appendText(running.id, stage.id, '部分提案');
  const cursor = db.getRun(running.id).cursor;
  db.close();
  const raw = new DatabaseSync(filename);
  raw.prepare("UPDATE runs SET status='completed' WHERE id=?").run(legacy.id);
  raw.close();
  db = openStore(filename, local.defaults);
  try {
    assert.equal(db.getRun(legacy.id).workflow, 'serial');
    assert.equal(db.getRun(legacy.id).cursor, 0);
    const result = db.getRun(running.id);
    assert.equal(result.status, 'interrupted');
    assert.equal(result.stages.find((s) => s.id === 'sizing').output, '部分提案');
    assert.equal(result.stages.find((s) => s.id === 'sizing').status, 'interrupted');
    assert.deepEqual(db.eventsAfter(running.id, cursor).map((e) => [e.type, e.status]), [['finish','interrupted']]);
  } finally { db.close(); }
});

test('debate keeps separate auditor turns, revises the grounded draft and resumes by event cursor', async (t) => {
  const inputs = [];
  const answers = [
    { statement: '范围交接', ...scope },
    { statement: '两项提案', rows: [row, { ...row, name: '查询工单', type: 'EQ' }] },
    { statement: '请确认查询依据', verdict: 'revise', checks: [], findings: [
      { problem: '查询缺少依据', required: '提供依据或移出清单', rowIds: ['F2'], sourceIds: ['R1'] },
    ] },
    { statement: '移除待确认查询', scope, responses: [{ id: 'A1-1', action: 'revise', detail: '移除查询功能' }],
      rows: [row, { ...row, name: '缺证', sourceIds: ['K1'] }] },
    { statement: '复查通过', verdict: 'pass', findings: [], checks: [
      { id: 'A1-1', resolved: true, reason: '当前清单只计有需求依据的录入功能' },
    ] },
  ];
  const client = { async complete(agent, _skill, json, { onDelta }) {
    inputs.push({ model: agent.model, input: JSON.parse(json) });
    const content = JSON.stringify(answers[inputs.length - 1]);
    onDelta(content);
    return { content, requestId: 'test-' + inputs.length };
  } };
  const { base, post } = await serve(t, client);
  assert.equal((await post({ prompt: '需求', workflow: 'invalid' })).status, 400);
  assert.equal((await post({ prompt: '需求', workflow: 'debate', mode: 'demo' })).status, 400);
  const start = await (await post({ prompt: '用户录入工单。', workflow: 'debate' })).json();
  const url = base + '/' + start.id;
  const events = eventsFrom(await (await fetch(url + '/events')).text());
  const result = await (await fetch(url)).json();
  assert.equal(result.status, 'completed', result.audit.notice);
  assert.deepEqual(inputs.map(({ model }) => model), ['scope','sizing','review','sizing','review']);
  assert.equal(inputs[2].input.proposal.rows.length, 2);
  assert.equal(inputs[3].input.openIssues[0].id, 'A1-1');
  assert.equal(inputs[4].input.previousRound.revision.statement, '移除待确认查询');
  assert.equal(inputs[4].input.proposal.rows.length, 1);
  assert.equal(result.report.cost.points, 4);
  assert.equal(result.report.cost.base, 6000);
  assert.equal(result.audit.rounds[0].draft.cost.base, 12000);
  assert.equal(result.audit.approved, true);
  const audits = result.turns.filter((turn) => turn.id === 'challenge');
  assert.deepEqual(audits.map((turn) => turn.round), [1, 2]);
  assert.match(audits[0].output, /请确认查询依据/);
  assert.doesNotMatch(audits[0].output, /复查通过/);
  assert.match(audits[1].output, /复查通过/);
  assert.ok(audits.every((turn) => JSON.parse(turn.structuredOutput).statement));
  assert.match(result.report.warnings.join(''), /缺少需求证据/);
  assert.equal((await (await fetch(base)).json())[0].workflow, 'debate');
  assert.match(await (await fetch(url + '/export')).text(), /移除待确认查询/);
  const cut = events.find((e) => e.type === 'delta' && e.stageId === 'challenge').seq;
  const resumed = await fetch(url + '/events?after=0', { headers: { 'Last-Event-ID': String(cut) } });
  assert.deepEqual(eventsFrom(await resumed.text()), events.filter((e) => e.seq > cut));
});

test('strict assessment keeps unclosed findings as a draft and reuses them on continuation', async (t) => {
  const issue = 'A1-1';
  let reviews = 0;
  const client = { async complete(agent, _skill, input) {
    const request = JSON.parse(input);
    const answers = {
      scope: { statement: '范围交接', ...scope },
      sizing: { statement: '提案', rows: [row] },
    };
    let output = answers[agent.model];
    if (agent.model === 'sizing' && request.openIssues) {
      assert.equal(request.openIssues[0].id, issue);
      output = { statement: '提交答辩', scope, rows: [row], responses: [
        { id: issue, action: 'defend', detail: '回查工单录入需求。' },
      ] };
    }
    if (agent.model === 'review') {
      reviews += 1;
      const resolved = reviews > AUDIT_ROUNDS_PER_BATCH;
      if (reviews === 1) {
        output = { statement: '需要确认边界', verdict: 'revise', checks: [], findings: [
          { problem: '边界待复查', required: '明确工单录入的范围', rowIds: ['F1'], sourceIds: ['R1'] },
        ] };
      } else {
        assert.equal(request.previousRound.openIssues[0].id, issue);
        output = { statement: '审计通过', verdict: 'pass', findings: [], checks: [
          { id: issue, resolved, reason: resolved ? '已核对现有录入范围。' : '边界仍待确认。' },
        ] };
      }
    }
    return { content: JSON.stringify(output), requestId: 'test-' + reviews };
  } };
  const { base, post } = await serve(t, client);
  const response = await post({ prompt: '用户录入工单。', workflow: 'debate' });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  const url = base + '/' + id;
  const stream = () => fetch(url + '/events', { signal: AbortSignal.timeout(15000) });
  const firstStream = eventsFrom(await (await stream()).text());
  assert.equal(firstStream.at(-1).status, 'audit_pending');
  const draft = await (await fetch(url)).json();
  assert.equal(draft.status, 'audit_pending');
  assert.equal(draft.audit.approved, false);
  assert.equal(draft.audit.rounds.length, AUDIT_ROUNDS_PER_BATCH);
  assert.equal(draft.audit.rounds.at(-1).review.openIssues[0].id, issue);
  assert.notEqual(draft.audit.rounds.at(-1).review.statement, '审计通过');
  assert.equal(draft.report.cost.base, 6000);
  assert.equal((await fetch(url + '/export')).status, 409);

  const resume = () => fetch(url + '/continue-audit', { method: 'POST' });
  assert.equal((await resume()).status, 202);
  const replay = eventsFrom(await (await stream()).text());
  assert.deepEqual(replay.filter(({ type }) => type === 'finish').map(({ status }) => status), ['completed']);
  assert.equal(replay.filter(({ type }) => type === 'resume').length, 1);
  const final = await (await fetch(url)).json();
  assert.equal(final.audit.approved, true);
  assert.equal(final.audit.rounds.length, AUDIT_ROUNDS_PER_BATCH + 1);
  assert.equal(final.audit.rounds.at(-1).review.checks[0].resolved, true);
  assert.equal((await fetch(url + '/export')).status, 200);
  assert.equal((await resume()).status, 409);
});

test('serial clients receive partial text before the model returns and retain it on failure', async (t) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const { base, post } = await serve(t, { async complete(_agent, _skill, _input, { onDelta }) {
    onDelta('{"statement":"已接收需求');
    await gate.promise;
    throw new ModelError('合成中断');
  } });
  const start = await (await post({ prompt: '工单需求' })).json();
  const url = base + '/' + start.id;
  const first = await (await fetch(url)).json();
  assert.equal(first.workflow, 'serial');
  assert.equal(first.status, 'running');
  assert.equal(first.stages.find((s) => s.id === 'scope').output, '已接收需求');
  assert.equal(first.stages.find((s) => s.id === 'scope').structuredOutput, '{"statement":"已接收需求');
  const response = await fetch(url + '/events?after=' + first.cursor);
  gate.resolve();
  const events = eventsFrom(await response.text());
  assert.deepEqual(events.map((e) => e.type), ['stage', 'finish']);
  const failed = await (await fetch(url)).json();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.report.cost, null);
  assert.equal(failed.stages.find((s) => s.id === 'scope').output, '已接收需求');
});
