import express from 'express';
import multer from 'multer';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { canContinueAudit, hasPassedAudit, KNOWLEDGE_KINDS, MAX_FILES, MAX_FILE_SIZE, MODEL_STAGES, REFERENCE_LAYERS, WORKFLOWS } from '../domain.js';
import { InputError, parameterBasis, readLocalModels, stringField, validateAgent, validateConfig } from './config.js';
import { VECTOR_MODEL } from './embeddings.js';
import { exportMarkdown } from './export.js';
import { answerQuestion, questionQuery, searchKnowledge } from './knowledge-query.js';
import { createModelClient, ModelError } from './models.js';
import { createReferences, MAX_REFERENCE_SIZE, referencePageLabel, referenceUpload } from './references.js';
import { openStore } from './store.js';
import { describeUpload } from './uploads.js';
import { executeRun, executeStrictAudit, initialSnapshot } from './workflow.js';
import { streamRun } from './run-stream.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES, fields: 5, fieldSize: 62000 },
});
const originalUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_REFERENCE_SIZE, files: 1, fields: 1, fieldSize: 200 * 1024 },
});

function contentDisposition(kind, name) {
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return `${kind}; filename*=UTF-8''${encoded}`;
}

function checkedKnowledge(body, hasFile = false) {
  if (!KNOWLEDGE_KINDS.includes(body?.kind)) throw new InputError('请选择知识类别。');
  if (typeof body.enabled !== 'boolean') throw new InputError('请设置资料启用状态。');
  return {
    title: stringField(body.title, '资料名称', 100, true),
    kind: body.kind,
    source: stringField(body.source ?? '', '来源', 500),
    locator: stringField(body.locator ?? '', '出处定位', 200),
    content: stringField(body.content ?? '', '知识正文', 45000, !hasFile),
    enabled: body.enabled,
  };
}

export function createApp({ root, database, local = readLocalModels(root), client = createModelClient(local.credentials), embed, risk }) {
  const app = express();
  const store = openStore(database, local.defaults);
  const references = createReferences({ root, store, client, embed });
  const dist = join(root, 'dist');
  let running = 0;
  let checking = false;
  let answering = 0;
  const retrieve = (query, includeDemo = false) => searchKnowledge(query, { store, references, includeDemo });
  const assessmentLimit = Math.min(16, Math.max(2, Number.parseInt(process.env.COST_ASSESSMENT_CONCURRENCY, 10) || 2));
  async function riskResponse(path, options) {
    if (!risk) throw new InputError('历史风险服务暂不可用。', 503);
    const response = await risk.call(path, options);
    return { status: response.status, data: await response.json() };
  }
  const predictOptions = (input) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const predictRisk = risk && (async ({ points, days, base }) => {
    const result = await riskResponse('predict', predictOptions({ functionPoints: points, plannedDays: days, plannedCost: base }));
    return result.status === 200 ? result.data : null;
  });

  function startAssessment(res, record, execute) {
    running += 1;
    res.status(202).json(record);
    void execute().catch((error) => console.error('Unable to save assessment', record.id, error.name))
      .finally(() => { running -= 1; });
  }

  const sendConfig = (res) => {
    const config = store.config();
    res.json({
      ...config,
      parameterSource: parameterBasis(config),
      catalog: local.catalog,
      available: {
        responses: Boolean(local.credentials.responses),
        chat: Boolean(local.credentials.chat),
      },
    });
  };
  const requireProject = (id) => {
    const project = store.project(id);
    if (!project) throw new InputError('项目不存在。', 404);
    return project;
  };
  const requireRun = (id) => {
    const run = store.getRun(id);
    if (!run) throw new InputError('评估记录不存在。', 404);
    return run;
  };
  const requireKnowledge = (id) => {
    const entry = store.knowledgeEntry(id);
    if (!entry) throw new InputError('资料不存在。', 404);
    return entry;
  };
  const requireMaterial = (req) => references.asset(requireKnowledge(req.params.id), req.params.material);

  async function saveKnowledge(req, id) {
    let body = req.body;
    if (typeof body?.entry === 'string') {
      try {
        body = JSON.parse(body.entry);
      } catch {
        throw new InputError('无法读取资料表单。');
      }
    }
    const file = req.file ? await referenceUpload(req.file) : null;
    const hasFile = file || (id && store.knowledgeFiles(id).length > 0);
    return store.saveKnowledge(id, checkedKnowledge(body, hasFile), file);
  }

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const host = req.get('host') || '';
    const origin = req.get('origin');
    const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host);
    const localOrigin = !origin || /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin);
    if (!loopback || !localOrigin) return res.status(403).json({ error: '工作台仅接受本机访问。' });
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/risk/status', async (_req, res) => {
    const { status, data } = await riskResponse('status');
    res.status(status).json(data);
  });
  app.post('/api/risk/predict', async (req, res) => {
    const { status, data } = await riskResponse('predict', predictOptions(req.body));
    res.status(status).json(data);
  });
  app.post('/api/risk/import', async (req, res) => {
    if (!req.is('text/csv')) throw new InputError('请上传 UTF-8 CSV。', 415);
    if (Number(req.get('content-length')) > 128 * 1024 * 1024) throw new InputError('历史项目 CSV 超过 128 MB。', 413);
    const { status, data } = await riskResponse('import', {
      method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: req, duplex: 'half',
    });
    res.status(status).json(data);
  });
  app.get('/api/config', (_req, res) => sendConfig(res));
  app.put('/api/config', (req, res) => {
    store.saveConfig(validateConfig(req.body));
    sendConfig(res);
  });
  app.post('/api/config/check', async (req, res) => {
    const stage = req.body?.stage;
    if (!MODEL_STAGES.some(({ id }) => id === stage)) throw new InputError('请选择需要测试的 Agent。');
    const agent = validateAgent(req.body?.agent);
    if (checking || running) throw new InputError('当前有评估或连接测试正在运行，请稍候。', 409);
    checking = true;
    try {
      res.json(await client.check(stage, agent));
    } finally {
      checking = false;
    }
  });

  app.get('/api/projects', (_req, res) => res.json(store.projects()));
  app.get('/api/projects/:id', (req, res) => res.json(requireProject(req.params.id)));
  app.patch('/api/projects/:id', (req, res) => {
    const next = {};
    if (req.body?.title !== undefined) next.title = stringField(req.body.title, '项目名称', 70, true);
    if (req.body?.notes !== undefined) next.notes = stringField(req.body.notes, '项目记忆', 4000);
    if (req.body?.useMemory !== undefined) {
      if (typeof req.body.useMemory !== 'boolean') throw new InputError('请设置是否使用记忆。');
      next.useMemory = req.body.useMemory;
    }
    store.updateProject(req.params.id, next);
    res.json(requireProject(req.params.id));
  });
  app.delete('/api/projects/:id', (req, res) => {
    store.deleteProject(req.params.id);
    res.status(204).end();
  });

  app.get('/api/runs', (_req, res) => res.json(store.listRuns()));
  app.get('/api/runs/:id', (req, res) => res.json(requireRun(req.params.id)));
  app.get('/api/runs/:id/events', (req, res) => streamRun(req, res, store));
  app.get('/api/runs/:id/export', (req, res) => {
    const run = requireRun(req.params.id);
    if (run.status === 'running') throw new InputError('请等待本轮评估结束。', 409);
    if (run.audit && !hasPassedAudit(run)) throw new InputError('严格模式须审计通过后才能下载正式报告。', 409);
    const title = requireProject(run.projectId).title;
    res.set('Content-Disposition', contentDisposition('attachment', `${title}-造价评估.md`));
    res.type('text/markdown').send(exportMarkdown(run, title));
  });
  app.get('/api/runs/:id/files/:fileId', (req, res) => {
    const file = store.file(req.params.id, req.params.fileId);
    if (!file) throw new InputError('附件不存在。', 404);
    const kind = file.mime.startsWith('image/') ? 'inline' : 'attachment';
    res.set('Content-Disposition', contentDisposition(kind, file.name));
    res.set('Content-Type', file.mime).send(Buffer.from(file.data));
  });
  app.post('/api/runs/:id/continue-audit', (req, res) => {
    if (running >= assessmentLimit || checking) throw new InputError('当前评估队列已满或正在测试连接，请稍候。', 409);
    const run = requireRun(req.params.id);
    if (!canContinueAudit(run)) throw new InputError('当前记录无法继续审计。', 409);
    const agents = run.stages.filter(({ id }) => ['challenge', 'rebuttal'].includes(id));
    if (agents.some(({ agent }) => !local.credentials[agent?.protocol])) throw new InputError('继续审计所需的造价评估大模型接口密钥不可用。');
    const resumed = store.resumeAudit(run.id);
    startAssessment(res, resumed.record, () => executeStrictAudit({ ...resumed, store, client, predictRisk }));
  });
  app.post('/api/runs', upload.array('files', MAX_FILES), async (req, res) => {
    if (running >= assessmentLimit || checking) throw new InputError('当前评估队列已满或正在测试连接，请稍候。', 409);
    const body = req.body || {};
    const config = store.config();
    const projectId = stringField(body.projectId ?? '', '项目编号', 40);
    const prompt = stringField(body.prompt ?? '', '需求描述', 12000);
    const title = stringField(body.title ?? '', '项目名称', 70)
      || (prompt ? prompt.split(/[\n。！？]/u)[0].slice(0, 28) : req.files?.[0] ? '附件评估' : '新建评估');
    const mode = body.mode || config.defaultMode;
    const workflow = body.workflow ?? 'serial';
    if (typeof workflow !== 'string' || !Object.hasOwn(WORKFLOWS, workflow)) throw new InputError('请选择有效的协作模式。');
    if (!['live', 'demo'].includes(mode)) throw new InputError('请选择有效的运行模式。');
    if (workflow === 'debate' && mode !== 'live') throw new InputError('严格模式需要使用造价评估大模型，才能由两位 Agent 审计和修订。');
    if (!prompt && !req.files?.length) throw new InputError('请填写需求或上传附件。');
    const cacheRoot = join(root, 'data', 'knowledge-cache');
    const files = await Promise.all((req.files || []).map((file) =>
      describeUpload(file, { cacheRoot, includeVisual: mode === 'live' })));
    if (mode === 'live') {
      const necessary = MODEL_STAGES.filter(({ id }) => id !== 'vision'
        || files.some(({ mime, visualPages }) => mime.startsWith('image/') || visualPages?.length));
      if (necessary.some(({ id }) => !local.credentials[config.agents[id].protocol])) {
        throw new InputError('本轮使用的接口缺少服务端密钥。可完成配置后重试，或选择离线演示。');
      }
    }
    if (running >= assessmentLimit || checking) throw new InputError('当前评估队列已满或正在测试连接，请稍候。', 409);
    const project = projectId ? requireProject(projectId) : null;
    const history = project?.useMemory ? store.history(projectId) : [];
    const snapshot = initialSnapshot(config, parameterBasis(config), workflow);
    const record = store.beginRun({ projectId, title, prompt, mode, snapshot, attachments: files });
    startAssessment(res, record, () => executeRun({
      record, snapshot, prompt, mode, files, project, history, store, client, retrieveKnowledge: retrieve, predictRisk,
    }));
  });

  app.get('/api/knowledge', (_req, res) => res.json(store.knowledge().map((entry) => ({
    ...entry, indexedChunks: store.indexedChunkCount(entry.id),
  }))));
  app.get('/api/vector-index', (req, res) => {
    const knowledgeId = stringField(req.query.knowledgeId ?? '', '资料编号', 100);
    const layer = stringField(req.query.layer ?? '', '提取方式', 16);
    const page = Number(stringField(req.query.page ?? '1', '页码', 16, true));
    if (layer && !Object.hasOwn(REFERENCE_LAYERS, layer)) throw new InputError('请选择有效的提取方式。');
    if (!Number.isSafeInteger(page) || page < 1) throw new InputError('请输入有效的页码。');
    const index = store.browseKnowledgeIndex({ knowledgeId, layer, page });
    res.json({ ...index, fragments: index.fragments.map((item) => ({
      ...item, pageLabel: referencePageLabel(item.format, item.page),
    })) });
  });
  app.post('/api/knowledge/extract', upload.single('file'), async (req, res) => {
    if (!req.file) throw new InputError('请选择要导入的资料。');
    const file = await describeUpload(req.file, { textOnly: true });
    res.json({
      title: file.name.replace(/\.[^.]+$/, '').slice(0, 100), source: file.name,
      content: file.sections.map((section) => section.locator === '正文' ? section.content : `[${section.locator}]\n${section.content}`).join('\n\n'),
    });
  });
  app.post('/api/knowledge/search', async (req, res) => {
    const query = stringField(req.body?.query, '检索问题', 640, true);
    res.json({ model: VECTOR_MODEL, ...await retrieve(query) });
  });
  app.post('/api/knowledge/ask', async (req, res) => {
    const question = stringField(req.body?.question, '问题', 640, true);
    const earlier = req.body?.earlier ?? [];
    if (!Array.isArray(earlier) || earlier.length > 5) throw new InputError('最多可提交五轮前文。');
    const history = earlier.map((value) => ({
      question: stringField(typeof value === 'string' ? value : value?.question, '前文问题', 640, true),
      summary: stringField(value?.summary ?? '', '前文摘要', 900),
    }));
    const mode = req.body?.mode ?? 'local';
    if (!['local', 'live'].includes(mode)) throw new InputError('请选择有效的问答模式。');
    const agent = mode === 'live' ? store.config().agents.scope : null;
    if (mode === 'live' && !local.credentials[agent?.protocol]) throw new InputError('请配置需求分析 Agent 的模型接口。', 409);
    if (answering >= 4) throw new InputError('当前问答请求较多，请稍后重试。', 429);
    answering += 1;
    try {
      const query = questionQuery(question, history);
      const retrieval = await retrieve(query);
      const conclusions = await answerQuestion({ question, query, earlier: history, retrieval, client, agent });
      res.json({ ...retrieval, conclusions });
    } finally {
      answering -= 1;
    }
  });
  app.get('/api/knowledge/:id', async (req, res) => {
    const entry = requireKnowledge(req.params.id);
    res.json({ ...entry, materials: await references.list(entry) });
  });
  app.get('/api/knowledge/:id/materials/:material/file', async (req, res) => {
    const file = await requireMaterial(req);
    res.set('Content-Type', file.mime).set('Content-Disposition', contentDisposition('attachment', file.name)).send(file.data);
  });
  app.get('/api/knowledge/:id/materials/:material/pages/:page', async (req, res) => {
    res.json(await references.page(await requireMaterial(req), Number(req.params.page)));
  });
  app.get('/api/knowledge/:id/materials/:material/pages/:page/image', async (req, res) => {
    const result = await references.pageImage(await requireMaterial(req), Number(req.params.page));
    res.set('Content-Type', result.mime).send(result.data);
  });
  app.post('/api/knowledge/:id/materials/:material/index', async (req, res) => {
    res.json(await references.index(await requireMaterial(req)));
  });
  app.post('/api/knowledge/:id/index', async (req, res) => {
    const entry = requireKnowledge(req.params.id);
    const results = [];
    for (const material of await references.list(entry)) {
      try {
        const result = await references.index(await references.asset(entry, material.id));
        results.push({ id: material.id, name: material.name, ...result });
      } catch (error) {
        results.push({ id: material.id, name: material.name, error: error instanceof InputError ? error.message : '建立索引失败。' });
      }
    }
    res.json({ results });
  });
  app.post('/api/knowledge/:id/materials/:material/pages/:page/analyze', async (req, res) => {
    const agent = store.config().agents.vision;
    if (!agent || !local.credentials[agent.protocol]) throw new InputError('请先为图像解析 Agent 配置可用的造价评估大模型接口。', 409);
    res.json(await references.analyze(await requireMaterial(req), Number(req.params.page), agent));
  });
  app.post('/api/knowledge', originalUpload.single('file'), async (req, res) => {
    res.status(201).json({ id: await saveKnowledge(req, null) });
  });
  app.put('/api/knowledge/:id', originalUpload.single('file'), async (req, res) => {
    res.json({ id: await saveKnowledge(req, req.params.id) });
  });
  app.delete('/api/knowledge/:id', (req, res) => {
    store.deleteKnowledge(req.params.id);
    res.status(204).end();
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在。' }));
  app.use(express.static(dist));
  app.get('/', (_req, res) => {
    const index = join(dist, 'index.html');
    if (!existsSync(index)) {
      res.status(503).type('text/plain').send('请在工作区运行 npm run build，或启动 Vite 开发服务。');
      return;
    }
    res.sendFile(index);
  });

  app.use((error, req, res, _next) => {
    if (error instanceof InputError) return res.status(error.status).json({ error: error.message });
    if (error instanceof ModelError) return res.status(502).json({ error: error.message });
    if (error instanceof multer.MulterError) {
      const reference = req.path.startsWith('/api/knowledge') && req.path !== '/api/knowledge/extract';
      const message = reference ? '每次可上传 1 个资料原件，最大 40 MB。'
        : error.code === 'LIMIT_FILE_SIZE' ? '每份附件最多 5 MB。' : '最多上传 4 份附件，且表单不能超出长度上限。';
      return res.status(400).json({ error: message });
    }
    if (error.status === 413) return res.status(413).json({ error: '请求正文过大。' });
    if (error.status === 400) return res.status(400).json({ error: '无法读取请求正文。' });
    console.error('Request failed', error.name);
    return res.status(500).json({ error: '服务暂时无法处理请求，请重试。' });
  });

  return { app, store };
}
