import { DEMO, TYPES } from '../domain.js';

export const short = (value, size = 360) => typeof value === 'string' ? value.trim().slice(0, size) : '';
export const strings = (value, limit = 10, size = 300) => Array.isArray(value)
  ? [...new Set(value.map((item) => short(item, size)).filter(Boolean))].slice(0, limit) : [];
export const riskList = (value) => Array.isArray(value) ? value.map((risk) => ({
  title: short(risk?.title, 80), detail: short(risk?.detail, 400),
  level: ['高', '中', '低'].includes(risk?.level) ? risk.level : '中',
})).filter(({ title, detail }) => title && detail).slice(0, 10) : [];

export function normalizeRows(output, sources) {
  const allowed = new Set(sources.filter(({ id }) => id.startsWith('R')).map(({ id }) => id));
  const seen = new Set();
  const rows = [];
  let skipped = 0;
  for (const item of output.rows.slice(0, 80)) {
    const { module, name, reason } = {
      module: short(item?.module, 55) || '通用',
      name: short(item?.name, 85),
      reason: short(item?.reason, 300),
    };
    const type = short(item?.type, 5).toUpperCase();
    const basisIds = strings(item?.sourceIds, 6, 12).filter((id) => allowed.has(id));
    const key = `${module}/${type}/${name.replace(/\s|[、。；，,]/g, '')}`.normalize('NFKC').toLowerCase();
    if (!Object.hasOwn(TYPES, type) || !name || !reason || !basisIds.length || seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    rows.push({ id: `F${rows.length + 1}`, module, name, type, reason, basisIds, points: TYPES[type].weight });
  }
  const warnings = strings(output.warnings);
  if (skipped) warnings.push(`已排除 ${skipped} 项重复、缺少需求证据或格式不完整的候选功能。`);
  if (output.rows.length > 80) warnings.push('本轮最多校核 80 条候选功能，请分批评估余项。');
  return { rows, warnings };
}

export function price(rows, parameters) {
  if (!rows.length) return null;
  const points = rows.reduce((sum, row) => sum + row.points, 0);
  const { hoursPerFp, effortFactor, hoursPerDay, dailyRate, directCost, rangePercent } = parameters;
  const hours = points * hoursPerFp * effortFactor;
  const days = hours / hoursPerDay;
  const labor = days * dailyRate;
  const variation = rangePercent / 100;
  const round = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
  return {
    points, hours, days, labor: round(labor), direct: round(directCost), base: round(labor + directCost),
    low: round(labor * (1 - variation) + directCost),
    high: round(labor * (1 + variation) + directCost),
  };
}

const demoFunctions = [
  ['工单管理', '装维工单台账', 'ILF', '应用内部维护独立的工单数据组。'],
  ['工单管理', '新增装维工单', 'EI', '接收客户和地址数据，创建内部工单。'],
  ['工单调度', '派发工单', 'EI', '调度员输入人员信息并更新工单状态。'],
  ['现场回单', '上传现场回单', 'EI', '接收验收信息，更新内部工单记录。'],
  ['工单查询', '查询工单详情', 'EQ', '按编号取回工单与状态，无派生计算。'],
  ['进度统计', '每日工单统计报表', 'EO', '输出办理汇总与计算所得的超期率。'],
  ['客户资料', '政企客户档案', 'EIF', 'CRM 维护客户数据，装维应用只读引用。'],
];

function detectType(text) {
  if (/^(?:评估|估算|测算|排除|不含|不包含|无需|本次不|待确认|已取消|移除)/.test(text)) return '';
  if (/(只读|引用).*(档案|资料|目录|台账)|(外部|第三方|CRM).*(维护|提供).*(档案|目录)/i.test(text)) return 'EIF';
  if (/(保存|维护|存储).*(台账|档案|数据|目录|清单)/.test(text)) return 'ILF';
  if (/(统计|计算|汇总|生成).*(报表|报告|指标|数量|率)/.test(text)) return 'EO';
  if (/(查询|检索|查看|筛选)/.test(text)) return 'EQ';
  if (/(新增|录入|创建|派发|回单|上传|提交|更新|修改|删除|接收)/.test(text)) return 'EI';
  return '';
}

export function demoSizing(prompt, sources) {
  if (prompt === DEMO.prompt) {
    const requirements = sources.filter(({ kind }) => kind === '需求');
    return {
      rows: demoFunctions.map(([module, name, type, reason], index) => ({
        module, name, type, reason, sourceIds: [requirements[1 + index].id],
      })),
      warnings: [],
    };
  }
  return {
    rows: sources.filter(({ kind }) => ['需求', '附件正文', '项目记忆'].includes(kind)).flatMap((source) => {
      const type = detectType(source.text);
      return type ? [{
        module: '需求初筛', name: short(source.text.replace(/^(?:[-*•]\s*|\d+[.、]\s*)/, ''), 54),
        type, reason: `演示规则将此片段标记为${TYPES[type].label}，待人工校核。`, sourceIds: [source.id],
      }] : [];
    }),
    warnings: ['演示模式按本轮需求、附件正文及人工记忆做关键词初筛，适合体验估算流程。'],
  };
}
