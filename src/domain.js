export const TYPES = {
  ILF: { label: '内部逻辑文件', weight: 7 },
  EIF: { label: '外部接口文件', weight: 5 },
  EI: { label: '外部输入', weight: 4 },
  EO: { label: '外部输出', weight: 5 },
  EQ: { label: '外部查询', weight: 4 },
};

export const STAGES = [
  { id: 'vision', label: '图像解析', desc: '提取流程图和原型图中的业务信息', skill: '图像需求提取', model: true },
  { id: 'scope', label: '需求分析', desc: '梳理应用边界、范围和待确认项', skill: '需求范围分析', model: true },
  { id: 'retrieval', label: '知识检索', desc: '匹配标准、行业基准和项目资料', skill: '中文文本检索' },
  { id: 'sizing', label: '功能点拆解', desc: '识别数据与事务功能并关联证据', skill: '早期功能点拆解', model: true },
  { id: 'pricing', label: '成本测算', desc: '按固定口径汇总工作量与场景成本', skill: '工作量与成本计算' },
  { id: 'review', label: '评估复核', desc: '检查边界、假设和计数风险', skill: '造价估算复核', model: true },
];

export const MODEL_STAGES = STAGES.filter((stage) => stage.model);

export const WORKFLOWS = {
  serial: { label: '普通模式', description: '各环节依次交接，逐步输出评估结果。' },
  debate: { label: '严格模式', description: '方案 Agent 修订，审计 Agent 逐项复查，通过后定稿。' },
};
export const AUDIT_ROUNDS_PER_BATCH = 4;

export const ACTORS = {
  vision: '视觉 Agent', scope: '需求 Agent', retrieval: '知识检索器',
  sizing: '估算 Agent', pricing: '计算引擎', review: '复核 Agent',
};

const legacyDebateStages = [
  { id: 'challenge', label: '交叉质询', actor: 'review', model: true, skill: '计数质询', replyTo: 'sizing' },
  { id: 'rebuttal', label: '回应与修订', actor: 'sizing', model: true, skill: '证据答辩', replyTo: 'challenge' },
  { id: 'decision', label: '争议裁定', actor: 'scope', model: true, skill: '应用边界裁定', replyTo: 'rebuttal' },
];
const strictStages = [
  ...STAGES.filter(({ id }) => id !== 'review').map((stage) => (
    stage.id === 'sizing' ? { ...stage, label: '功能点提案', actorLabel: '方案 Agent' } : stage
  )),
  {
    id: 'challenge', label: '独立审计', actor: 'review', actorLabel: '审计 Agent', model: true, skill: '严格估算审计',
    replyTo: 'sizing', desc: '指出范围、功能点、依据或成本问题，并逐项复查',
  },
  {
    id: 'rebuttal', label: '答辩与修订', actor: 'sizing', actorLabel: '方案 Agent', model: true, skill: '审计答辩',
    replyTo: 'challenge', desc: '依据需求逐项应答，提交完整方案供重新测算和审计',
  },
];

export function stagesFor(workflow = 'serial') {
  return workflow === 'debate' ? strictStages : STAGES;
}

export function stagesForRun(run) {
  if (run.workflow !== 'debate' || run.audit) return stagesFor(run.workflow);
  return STAGES.flatMap((stage) => stage.id === 'sizing'
    ? [{ ...stage, label: '功能点提案' }, ...legacyDebateStages] : [stage]);
}

export const workflowLabel = (value) => WORKFLOWS[value]?.label || WORKFLOWS.serial.label;
export const runWorkflowLabel = (run) => run.workflow === 'debate' && !run.audit && !run.strictAudit
  ? '历史 Debate' : workflowLabel(run.workflow);
export const hasPassedAudit = (run) => run.status === 'completed' && run.audit?.approved === true;
export const canContinueAudit = (run) => Boolean(run.mode === 'live' && run.audit && !run.audit.approved
  && ['audit_pending', 'interrupted'].includes(run.status)
  && run.stages.some(({ id, status }) => id === 'pricing' && status === 'completed'));

export const PROTOCOLS = {
  responses: { label: '造价评估大模型 Responses', path: '/api/v1/responses' },
  chat: { label: '造价评估大模型 Chat Completions', path: '/api/paas/v4/chat/completions' },
};

export const PARAMETERS = [
  { id: 'hoursPerFp', label: '单位工作量', unit: '人时 / FP', initial: 10, min: 0.1, max: 1000, step: 0.01 },
  { id: 'dailyRate', label: '人天费率', unit: '元 / 人天', initial: 1200, min: 1, max: 100000, step: 0.01 },
  { id: 'hoursPerDay', label: '人天工时', unit: '小时 / 人天', initial: 8, min: 1, max: 24, step: 0.5 },
  { id: 'effortFactor', label: '工作量系数', unit: '倍', initial: 1, min: 0.1, max: 10, step: 0.01 },
  { id: 'directCost', label: '直接非人力费', unit: '元', initial: 0, min: 0, max: 100000000, step: 0.01 },
  { id: 'rangePercent', label: '人力场景浮动', unit: '%', initial: 20, min: 0, max: 99, step: 0.1 },
];

export const KNOWLEDGE_KINDS = ['标准与方法', '行业基准', '参考资料', '项目知识', '模拟案例'];
export const REFERENCE_LAYERS = { text: '原页提取正文', ocr: 'OCR 文字 · 待核对', vision: '模型图文解读 · 待复核', table: '表格行' };

export const DEMO = {
  title: '政企宽带装维工单',
  prompt: [
    '评估政企宽带装维工单系统的新建软件开发工作量，边界为装维应用。',
    '装维应用保存并维护装维工单台账，记录工单编号、客户编号和状态。',
    '客服在装维应用中新增装维工单，填写客户编号与安装地址。',
    '调度员派发工单，变更负责的装维人员和工单状态。',
    '装维人员上传现场回单，提交验收结论并更新工单状态。',
    '客服按工单编号查询工单详情与当前办理状态。',
    '班组长生成每日工单统计报表，计算已完工数和超期率。',
    '装维应用按客户编号只读引用 CRM 中维护的政企客户档案。',
    '排除 CRM 改造、现场施工、网络设备采购和上线后的运维。',
  ].join('\n'),
};

export const STATUS = {
  pending: '等待', running: '运行中', completed: '已完成', skipped: '已跳过',
  failed: '失败', interrupted: '已中断', audit_pending: '待审计通过',
};

export const ACCEPTED_FILES = '.txt,.md,.csv,.xlsx,.docx,.pdf,.png,.jpg,.jpeg,.webp';
export const MAX_FILE_SIZE = 5 * 1024 * 1024;
export const MAX_FILES = 4;

export const modeLabel = (mode) => mode === 'live' ? '造价评估大模型' : '离线演示';
