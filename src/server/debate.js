import { AUDIT_ROUNDS_PER_BATCH, TYPES } from '../domain.js';
import { normalizeRows, price, riskList, short, strings } from './estimate.js';
import { ModelError } from './models.js';

function required(condition, message) {
  if (!condition) throw new ModelError(message);
}

function matchReplies(openIssues, replies, read, message) {
  required(Array.isArray(replies) && replies.length === openIssues.length, message);
  const byId = new Map(replies.map((item) => [short(item?.id, 24), item]));
  return openIssues.map(({ id }) => {
    required(byId.has(id), message);
    return { id, ...read(byId.get(id)) };
  });
}

function findingsFrom(output, draft, sources, number) {
  const evidenceIds = new Set(sources.map(({ id }) => id));
  const rows = new Set(draft.rows.map(({ id }) => id));
  return output.findings.map((item, index) => {
    const problem = short(item?.problem, 580);
    const correction = short(item?.required, 580);
    required(problem && correction, '审计问题缺少说明或明确的验收条件。');
    return {
      id: `A${number}-${index + 1}`, problem, required: correction,
      rowIds: strings(item.rowIds, 12, 18).filter((id) => rows.has(id)),
      basisIds: strings(item.sourceIds, 12, 18).filter((id) => evidenceIds.has(id)),
    };
  });
}

function auditResult(output, previous, draft, sources, number) {
  let statement = short(output.statement, 1700);
  required(statement && ['pass', 'revise'].includes(output.verdict)
    && Array.isArray(output.findings) && output.findings.length <= 8, '审计员未返回有效的审计意见。');

  const earlier = previous?.openIssues || [];
  const checks = matchReplies(earlier, output.checks, (item) => {
    const reason = short(item?.reason, 500);
    required(typeof item?.resolved === 'boolean' && reason, '审计员未明确逐项复查上一轮问题。');
    return { resolved: item.resolved, reason };
  }, '审计员未按编号逐项复查上一轮问题。');

  const findings = findingsFrom(output, draft, sources, number);
  const openIssues = [...earlier.filter((_, index) => !checks[index].resolved), ...findings];
  if (!draft.cost && !openIssues.length) {
    const incomplete = {
      id: `A${number}-0`, problem: '当前清单没有可核查的费用测算。',
      required: '提供需求证据支持的功能点清单。缺少材料时明确列出待补充的需求。',
      rowIds: [], basisIds: [],
    };
    findings.push(incomplete);
    openIssues.push(incomplete);
  }
  const passed = output.verdict === 'pass' && openIssues.length === 0;
  if (output.verdict === 'pass' && !passed) statement = '仍有审计问题未关闭，当前方案需要继续修订。';
  required(passed || openIssues.length > 0, '审计员要求修订，但未给出可处理的问题。');
  return { statement, passed, findings, checks, openIssues, risks: riskList(output.risks), questions: strings(output.questions) };
}

function revisedProposal(output, review, sources) {
  const statement = short(output.statement, 1700);
  const scope = output.scope;
  required(statement && short(scope?.summary, 1500) && Array.isArray(output.rows)
    && ['inclusions', 'exclusions', 'questions'].every((key) => Array.isArray(scope[key])),
  '方案 Agent 未提交完整答辩、评估范围和功能点清单。');
  const responses = matchReplies(review.openIssues, output.responses, (item) => {
    const detail = short(item?.detail, 580);
    required(['revise', 'defend', 'clarify'].includes(item?.action) && detail, '方案 Agent 缺少有效的逐项答辩。');
    return { action: item.action, detail };
  }, '方案 Agent 未按编号逐项回答审计问题。');
  return {
    ...normalizeRows(output, sources), statement, responses,
    scope: { summary: short(scope.summary, 1500), inclusions: strings(scope.inclusions), exclusions: strings(scope.exclusions), questions: strings(scope.questions) },
  };
}

export async function runDebate({ snapshot, prompt, step, infer, deliver, skip }) {
  const { audit, report, sources, parameters, parameterBasis } = snapshot;
  const context = {
    latestRequest: prompt, evidence: sources, parameters, parameterBasis, knowledgeRelations: report.knowledgeRelations || [],
    weights: Object.fromEntries(Object.entries(TYPES).map(([type, { weight }]) => [type, weight])),
  };
  const proposal = () => ({ scope: report.scope, rows: report.rows, cost: report.cost, warnings: report.warnings });

  for (let count = 0; count < AUDIT_ROUNDS_PER_BATCH; count += 1) {
    const previous = audit.rounds.at(-1);
    if (previous?.review.passed) return true;

    if (previous && !previous.revision) {
      audit.phase = { role: 'sizing', round: previous.number };
      await step('rebuttal', async (stage) => {
        const output = await infer(stage, { ...context, proposal: proposal(), openIssues: previous.review.openIssues }, 7500);
        const next = revisedProposal(output, previous.review, sources);
        report.scope = next.scope;
        report.rows = next.rows;
        report.cost = price(report.rows, parameters);
        report.warnings = [...new Set([...audit.contextWarnings, ...next.warnings])];
        previous.revision = {
          model: stage.agent.model, requestId: stage.requestId, statement: next.statement,
          responses: next.responses, cost: report.cost,
        };
        audit.phase = null;
        await deliver(stage, [next.statement]);
        return next.statement;
      });
    }

    const number = audit.rounds.length + 1;
    const draft = proposal();
    audit.phase = { role: 'review', round: number };
    await step('challenge', async (stage) => {
      const output = await infer(stage, {
        ...context, proposal: draft,
        previousRound: previous ? {
          number: previous.number, openIssues: previous.review.openIssues, revision: previous.revision, draft: previous.draft,
        } : null,
      }, 4400);
      const review = auditResult(output, previous?.review, draft, sources, number);
      audit.rounds.push({ number, draft, review: { ...review, model: stage.agent.model, requestId: stage.requestId } });
      audit.phase = null;
      if (review.passed) report.review = { summary: review.statement, risks: review.risks, questions: review.questions };
      await deliver(stage, [review.statement]);
      return review.statement;
    });

    if (audit.rounds.at(-1).review.passed) {
      if (number === 1) skip('rebuttal', '首轮审计通过，方案无需修订。');
      return true;
    }
  }
  return false;
}
