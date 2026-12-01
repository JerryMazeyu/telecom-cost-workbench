import { ACTORS, modeLabel, PARAMETERS, runWorkflowLabel, stagesForRun, STATUS, TYPES } from '../domain.js';

const num = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const cell = (text) => String(text).replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
const list = (items) => items.map((item) => `- ${item}`);

export function exportMarkdown(run, title) {
  const { report, parameters, parameterBasis } = run;
  const out = [
    `# ${cell(title)}`, '', `软件开发造价评估 · ${runWorkflowLabel(run)} · ${modeLabel(run.mode)} · ${STATUS[run.status]}`,
    '', `评估编号 ${run.id}`, '', date.format(new Date(run.createdAt)), '',
  ];
  if (run.error) out.push(run.error, '');
  if (report.cost) {
    const c = report.cost;
    out.push('## 测算结果', '', `基准成本 ¥${num.format(c.base)}，场景区间 ¥${num.format(c.low)} 至 ¥${num.format(c.high)}。`,
      `软件规模 ${c.points} FP，工作量 ${num.format(c.hours)} 人时（${num.format(c.days)} 人天）。`,
      `人力费用 ¥${num.format(c.labor)}，直接非人力费 ¥${num.format(c.direct)}。`, '');
  } else {
    out.push('## 测算结果', '', '本轮未生成金额。', '');
  }
  out.push('## 方法与参数', '', '采用 NESMA 高层功能点估算，ILF、EIF、EI、EO、EQ 的权重分别为 7、5、4、5、4。',
    '人时 = 功能点 × 单位工作量 × 工作量系数。人天 = 人时 ÷ 人天工时。成本 = 人天 × 人天费率 + 直接非人力费。',
    '场景区间按设定比例上下浮动人力费用，直接非人力费固定。', '', `参数依据 · ${parameterBasis}`, '',
    ...list(PARAMETERS.map(({ id, label, unit }) => `${label} ${num.format(parameters[id])} ${unit}`)), '');
  if (report.scope) {
    out.push('## 评估范围', '', report.scope.summary, '',
      ...list(report.scope.inclusions.map((item) => `纳入 · ${item}`)),
      ...list(report.scope.exclusions.map((item) => `排除 · ${item}`)),
      ...list(report.scope.questions.map((item) => `待确认 · ${item}`)), '');
  }
  if (report.rows.length) {
    out.push('## 功能点清单', '', '| 模块 | 功能项 | 类型 | FP | 依据 | 需求证据 |', '| --- | --- | --- | ---: | --- | --- |',
      ...report.rows.map((row) => `| ${[row.module, row.name, `${row.type} ${TYPES[row.type].label}`, row.points,
        row.reason, row.basisIds.join('、')].map(cell).join(' | ')} |`), '');
  }
  if (report.review) {
    out.push('## 复核意见', '', report.review.summary, '',
      ...list(report.review.risks.map(({ title, detail, level }) => `[${level}] ${title} · ${detail}`)),
      ...list(report.review.questions.map((question) => `待确认 · ${question}`)), '');
  }
  if (report.riskForecast) {
    const { probability, modelId, sampleCount } = report.riskForecast;
    const estimate = probability === null ? '超出训练范围，无法估计。' : `估计超支概率 ${num.format(probability * 100)}%。`;
    out.push('## 历史超支预测', '', estimate, `依据 ${sampleCount} 个历史项目，模型 ${modelId}。`, '');
  }
  if (report.warnings.length) out.push('## 已记录的限制', '', ...list(report.warnings), '');
  if (report.debate) {
    const debate = report.debate;
    out.push('## Debate 裁定', '', debate.statement, '',
      `初始提案 ${debate.proposal.rows.length} 项，答辩清单 ${debate.rebuttal.rows.length} 项。采用${debate.choice === 'original' ? '原提案' : '答辩清单'}测算。`, '');
  }
  if (run.audit?.approved) {
    out.push('## 严格审计记录', '', `经 ${run.audit.rounds.length} 轮审计，最终审计员确认全部问题已关闭。`, '');
    for (const { number, draft, review, revision } of run.audit.rounds) {
      out.push(`### 第 ${number} 轮 · ${review.passed ? '通过' : '需要修订'}`, '',
        `送审草案 · ${draft.rows.length} 项功能${draft.cost ? ` · ${draft.cost.points} FP · ¥${num.format(draft.cost.base)}` : ''}`, '',
        `审计 Agent · ${review.model}${review.requestId ? ` · 请求 ${review.requestId}` : ''}`, review.statement, '');
      for (const item of review.findings) {
        const basis = [...item.rowIds, ...item.basisIds].join('、');
        out.push(`- ${item.id} · ${item.problem}${basis ? `（${basis}）` : ''}。修正条件 · ${item.required}`);
      }
      for (const check of review.checks) out.push(`- ${check.id} · ${check.resolved ? '已关闭' : '仍待修订'}。复查依据 · ${check.reason}`);
      if (revision) {
        out.push('', `方案 Agent · ${revision.model}${revision.requestId ? ` · 请求 ${revision.requestId}` : ''}`, revision.statement, '');
        for (const reply of revision.responses) out.push(`- ${reply.id} · ${reply.detail}`);
        if (revision.cost) out.push('', `修订草案 · ${revision.cost.points} FP · ¥${num.format(revision.cost.base)}`);
      }
      out.push('');
    }
  }
  out.push('## 执行记录', '');
  const specs = stagesForRun(run);
  for (const stage of run.stages) {
    const spec = specs.find(({ id }) => id === stage.id);
    const engine = stage.agent ? (run.mode === 'live' ? stage.agent.model : '离线规则') : '本地程序';
    const trace = stage.requestId ? ` · 请求 ${stage.requestId}` : '';
    const summary = stage.summary && stage.summary !== stage.output ? ' · ' + stage.summary : '';
    out.push(`- ${spec.label}（${spec.skill}） · ${engine} · ${STATUS[stage.status]}${trace}${summary}`);
    if (stage.output) {
      const recipient = specs.find(({ id }) => id === spec.replyTo);
      out.push('', `  ${spec.actorLabel || ACTORS[spec.actor || spec.id]}${recipient ? ' 回应' + recipient.label : ''}`, '',
        ...stage.output.split('\n').map((line) => '  > ' + line), '');
    }
    if (stage.details?.length) out.push(...stage.details.map((line) => '  - ' + line), '');
  }
  out.push('', '## 证据快照', '',
    `项目记忆${run.memory.enabled ? '已开启' : '已关闭'}，载入 ${run.memory.priorTurns} 轮历史上下文${run.memory.notesUsed ? '及人工维护的项目记忆' : ''}。`, '');
  for (const source of run.sources) {
    out.push(`### ${source.id} · ${cell(source.title)}`, '', `${source.kind} · ${source.locator}`, '');
    if (source.source) out.push(source.source, '');
    out.push(...source.text.split('\n').map((line) => `> ${line}`), '');
  }
  return out.join('\n') + '\n';
}
