import { setTimeout as delay } from 'node:timers/promises';
import { AUDIT_ROUNDS_PER_BATCH, stagesFor } from '../domain.js';
import { runDebate } from './debate.js';
import { addImageEvidence, buildEvidence, retrieveKnowledge } from './evidence.js';
import { demoSizing, normalizeRows, price, riskList, short, strings } from './estimate.js';
import { ModelError, parseObject } from './models.js';
import { publicStatement, skills } from './skills.js';
import { statementText } from './model-stream.js';

export function initialSnapshot(config, parameterBasis, workflow = 'serial') {
  return {
    workflow,
    ...(workflow === 'debate' ? { audit: { approved: false, rounds: [], phase: null, notice: '', contextWarnings: [] } } : {}),
    stages: stagesFor(workflow).map(({ id, actor = id, model }) => ({
      id, status: 'pending', ...(model ? { agent: config.agents[actor] } : {}),
    })),
    sources: [],
    report: { scope: null, rows: [], cost: null, review: null, warnings: [] },
    parameters: config.parameters, parameterBasis,
    memory: { enabled: true, priorTurns: 0, notesUsed: false },
  };
}

function requireShape(condition, message) {
  if (!condition) throw new ModelError(`模型输出缺少${message}，请重试或切换该环节的模型。`);
}

function stageRunner(record, snapshot, store, live) {
  const { stages, audit } = snapshot;
  function save(status, stage) {
    const event = stage && { type: 'stage', stage: { ...stage } };
    if (audit && event && ['challenge', 'rebuttal'].includes(stage.id)) {
      event.audit = { phase: audit.phase, round: stage.status === 'running' ? null : audit.rounds.at(-1) };
    }
    store.saveRun(record.id, status, snapshot, event);
  }
  const published = new Set();

  function append(stage, text, structured) {
    store.appendText(record.id, stage.id, text, structured);
    if (text) published.add(stage.id);
  }

  async function deliver(stage, lines) {
    const visible = lines.filter(Boolean);
    const lineDelay = Math.min(230, 1400 / Math.max(1, visible.length));
    for (const line of visible) {
      append(stage, (published.has(stage.id) ? '\n' : '') + line);
      if (!live) await delay(lineDelay);
    }
  }

  async function step(id, work) {
    const stage = stages.find((item) => item.id === id);
    published.delete(id);
    delete stage.summary;
    delete stage.elapsedMs;
    stage.status = 'running';
    stage.requestId = null;
    stage.startedAt = new Date().toISOString();
    const start = Date.now();
    save('running', stage);
    try {
      stage.summary = await work(stage);
      if (!published.has(id)) await deliver(stage, [stage.summary]);
      stage.status = 'completed';
    } catch (error) {
      stage.status = 'failed';
      stage.summary = error instanceof ModelError ? error.message : '此环节发生内部错误。';
      throw error;
    } finally {
      stage.elapsedMs = Date.now() - start;
      save('running', stage);
    }
  }

  function skip(id, summary) {
    const stage = stages.find((item) => item.id === id);
    stage.status = 'skipped';
    stage.summary = summary;
    save('running', stage);
  }

  return { append, deliver, save, skip, step };
}

function modelInference(client, append, publishStatement = true) {
  return async function infer(stage, input, options = {}) {
    let buffer = '';
    let sent = 0;
    let dataSent = 0;
    let lastWrite = 0;
    function flush() {
      const data = buffer.trimStart().replace(/^```(?:json)?\s*/i, '');
      if (!data.startsWith('{')) return;
      const text = publishStatement ? statementText(data) : '';
      const structured = data.slice(dataSent);
      if (text.length <= sent && !structured) return;
      append(stage, text.slice(sent), structured);
      sent = text.length;
      dataSent = data.length;
      lastWrite = Date.now();
    }
    try {
      const result = await client.complete(stage.agent, skills[stage.id] + '\n' + publicStatement, JSON.stringify(input), {
        ...options, onDelta(delta) {
          buffer += delta;
          if (Date.now() - lastWrite >= 70) flush();
        },
      });
      stage.requestId = result.requestId;
      buffer = result.content;
      return parseObject(result.content);
    } finally {
      flush();
    }
  };
}

export async function executeStrictAudit({ record, snapshot, prompt, store, client }) {
  const { audit } = snapshot;
  const { append, save, step, deliver, skip } = stageRunner(record, snapshot, store, true);
  const compute = modelInference(client, append, false);
  audit.notice = '';
  audit.phase = null;
  try {
    const passed = await runDebate({
      snapshot, prompt, step, deliver, skip,
      infer: (stage, input, maxTokens) => compute(stage, input, { maxTokens }),
    });
    if (passed) {
      audit.approved = true;
      save('completed');
      return;
    }
    audit.notice = `本次已进行 ${AUDIT_ROUNDS_PER_BATCH} 轮审计，仍有问题待关闭。可从当前草案继续审计。`;
  } catch (error) {
    if (!(error instanceof ModelError)) console.error('Audit failed', record.id, error.name);
    audit.notice = error instanceof ModelError ? error.message : '审计暂未完成，可从当前草案继续。';
  }
  audit.phase = null;
  save('audit_pending');
}

export async function executeRun({ record, snapshot, prompt, mode, files, project, history, knowledge, store, client, searchVectors }) {
  const live = mode === 'live';
  const { stages, report } = snapshot;
  const memoryEnabled = project?.useMemory ?? true;
  const prior = memoryEnabled ? history : [];
  const notes = memoryEnabled ? project?.notes || '' : '';
  snapshot.memory = { enabled: memoryEnabled, priorTurns: prior.length, notesUsed: Boolean(notes) };
  const { sources, warnings } = buildEvidence(record.id, prompt, files, notes, prior);
  snapshot.sources = sources;
  report.warnings.push(...warnings);
  const images = files.filter(({ mime }) => mime.startsWith('image/'));
  const { append, deliver, save, skip, step } = stageRunner(record, snapshot, store, live);

  const infer = modelInference(client, append);

  try {
    if (live && images.length) {
      await step('vision', async (stage) => {
        const output = await infer(stage, { prompt, files: images.map(({ id, name }) => ({ id, name })) }, {
          images: images.map(({ id, mime, data }) => ({ id, dataUrl: `data:${mime};base64,${data.toString('base64')}` })),
          maxTokens: 4600,
        });
        requireShape(Array.isArray(output.images), '图片描述列表');
        const descriptions = output.images.map((item) => ({ id: short(item?.id, 64), text: short(item?.text, 2500) }));
        const before = sources.length;
        addImageEvidence(sources, images, descriptions, record.id);
        const count = sources.length - before;
        requireShape(count > 0, '与附件对应的图片描述');
        if (count < images.length) report.warnings.push(`有 ${images.length - count} 张图未抽取到可关联的描述。`);
        return `已提取 ${count} 张图的可见内容。原图与解析文字已保存。`;
      });
    } else {
      skip('vision', images.length ? '离线演示跳过图片识别。切换到智谱 API 可解析上传的图片。' : '本轮没有上传图片。');
      if (images.length) report.warnings.push('离线演示已保存原图，估算未使用图像内容。');
    }

    await step('scope', async (stage) => {
      if (live) {
        const output = await infer(stage, { latestRequest: prompt, evidence: sources, previousAssessment: prior[0]?.report?.scope || null });
        const summary = short(output.summary, 1500);
        requireShape(summary, '范围摘要');
        report.scope = {
          summary, inclusions: strings(output.inclusions), exclusions: strings(output.exclusions),
          questions: strings(output.questions),
        };
      } else {
        const requirements = sources.filter(({ kind }) => ['需求', '附件正文'].includes(kind));
        const exclusions = requirements.filter(({ text }) => /^(排除|不含|不包含|本次不)/.test(text));
        report.scope = {
          summary: short(prompt.split('\n')[0], 200) || '按这轮附件正文进行初步估算。',
          inclusions: requirements.filter((source) => !exclusions.includes(source)).slice(0, 9).map(({ text }) => text),
          exclusions: exclusions.map(({ text }) => text),
          questions: ['请确认应用边界、改造范围以及外部系统分工。'],
        };
        await deliver(stage, [report.scope.summary, ...report.scope.exclusions, ...report.scope.questions]);
      }
      return report.scope.summary;
    });

    await step('retrieval', async (stage) => {
      const query = [
        '软件开发 成本度量 电信 规模 工作量 生产率 NESMA FP 功能点',
        report.scope.summary, ...report.scope.inclusions, ...sources.slice(0, 30).map(({ text }) => text),
      ].join(' ');
      const lexical = retrieveKnowledge(query, knowledge, { includeDemo: !live });
      let pages = [];
      try {
        pages = await searchVectors(query, !live);
      } catch {
        report.warnings.push('本地向量检索暂不可用，本轮使用文字检索。');
      }
      const results = pages.length ? [...pages.slice(0, 3), ...lexical.slice(0, 3)]
        .map((result, index) => ({ ...result, id: `K${index + 1}` })) : lexical;
      sources.push(...results);
      await deliver(stage, results.map((source) => `[${source.id}] ${source.title} · ${source.locator}`));
      if (pages.length) return `向量检索命中 ${Math.min(3, pages.length)} 个原页片段，另有 ${Math.min(3, lexical.length)} 条文字资料命中。`;
      return results.length ? `命中 ${results.length} 条资料，已保存对应片段和出处。` : '当前启用的资料中无相关片段。';
    });

    await step('sizing', async (stage) => {
      const output = live
        ? await infer(stage, { scope: report.scope, latestRequest: prompt, evidence: sources }, { maxTokens: 6500 })
        : demoSizing(prompt, sources);
      requireShape(Array.isArray(output.rows), '功能点明细');
      const proposal = { ...normalizeRows(output, sources), statement: short(output.statement, 2000) };
      proposal.statement ||= `整理出 ${proposal.rows.length} 项带需求依据的功能。`;
      if (!live) await deliver(stage, [proposal.statement, ...proposal.rows.slice(0, 8).map((row) =>
        `${row.name} · ${row.type} · ${row.points} FP [${row.basisIds.join('、')}]`)]);
      if (snapshot.audit) snapshot.audit.contextWarnings = [...report.warnings];
      report.rows = proposal.rows;
      report.warnings.push(...proposal.warnings);
      return proposal.statement;
    });

    await step('pricing', async (stage) => {
      report.cost = price(report.rows, snapshot.parameters);
      if (report.cost) {
        const cost = report.cost;
        await deliver(stage, [
          `${cost.points} FP × ${snapshot.parameters.hoursPerFp} 人时/FP × ${snapshot.parameters.effortFactor} = ${Number(cost.hours.toFixed(2))} 人时`,
          `${Number(cost.days.toFixed(2))} 人天 · 基准成本 ¥${cost.base.toLocaleString('zh-CN')}`,
        ]);
      }
      return report.cost
        ? `汇总 ${report.cost.points} FP，按本轮参数生成${snapshot.audit ? '待审计的' : ''}基准值及上下限场景。`
        : '待补充需求后测算工作量和成本。';
    });

    if (snapshot.audit) {
      await executeStrictAudit({ record, snapshot, prompt, store, client });
      return;
    }

    await step('review', async (stage) => {
      if (live) {
        const { scope, rows, cost } = report;
        const output = await infer(stage, {
          scope, rows, cost, parameters: snapshot.parameters, parameterBasis: snapshot.parameterBasis,
          evidence: sources.filter(({ id }) => id.startsWith('K') || rows.some((row) => row.basisIds.includes(id))),
          warnings: report.warnings,
        });
        const summary = short(output.summary, 1500);
        requireShape(summary, '复核结论');
        report.review = { summary, risks: riskList(output.risks), questions: strings(output.questions) };
      } else {
        report.review = {
          summary: report.cost ? '已完成离线演示测算。功能分类、外部接口和参数需结合实际项目核对。' : '请提供可识别的用户事务、维护的数据或依赖的外部数据。',
          risks: [
            { title: '应用边界', detail: '确认对接系统由哪一方维护，单列其他系统改造的工作量。', level: '中' },
            { title: '测算参数', detail: '用同一计数口径的历史项目校准单位工作量和人天费率。', level: '中' },
          ],
          questions: ['本次评估是否包含数据迁移或接口联调？', '是否已有可采用的历史工时与人力费率？'],
        };
        await deliver(stage, [report.review.summary, ...report.review.questions]);
      }
      return `已给出结论，包含 ${report.review.risks.length} 项复核风险。`;
    });
    save('completed');
  } catch (error) {
    if (!(error instanceof ModelError)) console.error('Workflow failed', record.id, error.name);
    const failed = stages.find(({ status }) => status === 'failed');
    snapshot.error = failed?.summary || '评估未能完成，请重试。';
    save('failed');
  }
}
