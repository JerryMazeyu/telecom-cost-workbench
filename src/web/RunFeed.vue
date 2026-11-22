<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { Segmented as ASegmented } from 'ant-design-vue';
import { ArrowDownToLine, Braces, Check, ChevronDown, CircleAlert, CornerDownRight, Radio, RadioTower, RotateCw } from '@lucide/vue';
import { ACTORS, canContinueAudit, hasPassedAudit, modeLabel, runWorkflowLabel, stagesForRun, STATUS } from '../domain.js';
import { agentIcons } from './agent-icons.js';
import { fmt, money } from './api.js';

const props = defineProps({ run: { type: Object, required: true }, busy: Boolean, auditError: String });
defineEmits(['show-report', 'resume-audit']);
const viewport = ref(null);
const follow = ref(true);
const expanded = ref(true);
const filter = ref('all');
const openPayloads = ref(new Set());
const feedViews = [{ label: '全部环节', value: 'all' }, { label: '仅看辩论', value: 'debate' }];
const latestAudit = computed(() => props.run.audit?.rounds.at(-1));
const auditActions = { revise: '修订', defend: '保留并说明依据', clarify: '待补充材料' };
const messages = computed(() => {
  const run = props.run;
  const specs = stagesForRun(run);
  const turns = run.turns?.length ? run.turns : run.stages;
  const chronological = [];
  for (const stage of turns) {
    if (stage.status === 'pending' || stage.status === 'skipped') continue;
    const spec = specs.find((item) => item.id === stage.id) || { id: stage.id, label: stage.id };
    const replyId = run.audit && stage.id === 'challenge' && chronological.at(-1)?.id === 'rebuttal' ? 'rebuttal' : spec.replyTo;
    const parent = replyId && chronological.findLast((item) => item.id === replyId);
    const actor = spec.actor || spec.id;
    const round = stage.status === 'completed' && stage.round
      ? run.audit?.rounds.find(({ number }) => number === stage.round) : null;
    const role = spec.actorLabel || ACTORS[actor];
    chronological.push({ ...stage, key: stage.turnId || stage.id, spec, actor, role, parent,
      review: stage.id === 'challenge' ? round?.review : null,
      draft: stage.id === 'challenge' ? round?.draft : null,
      revision: stage.id === 'rebuttal' ? round?.revision : null,
    });
  }
  return chronological.filter((message) => filter.value === 'all' || message.id === 'sizing' || message.spec.replyTo);
});
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' });
function scrollToLatest() {
  if (viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight;
}
function toggleFollow() {
  follow.value = !follow.value;
  if (follow.value) scrollToLatest();
}
function onScroll() {
  const el = viewport.value;
  if (el && el.scrollHeight - el.scrollTop - el.clientHeight > 40) follow.value = false;
}
function jumpTo(id) {
  const el = viewport.value;
  const message = el?.querySelector('[data-turn="' + id + '"]');
  if (!message) return;
  follow.value = false;
  el.scrollTop += message.getBoundingClientRect().top - el.getBoundingClientRect().top;
  message.focus({ preventScroll: true });
}
function togglePayload(id, opened) {
  if (opened) openPayloads.value.add(id);
  else openPayloads.value.delete(id);
}
function payloadText(message) {
  if (message.status !== 'completed') return message.structuredOutput;
  try { return JSON.stringify(JSON.parse(message.structuredOutput.replace(/\s*```$/, '')), null, 2); }
  catch { return message.structuredOutput; }
}
watch(() => [props.run.cursor, expanded.value], async () => {
  if (follow.value && expanded.value && props.run.status === 'running') {
    await nextTick();
    scrollToLatest();
  }
});
onMounted(() => { if (props.run.status === 'running') scrollToLatest(); });
watch(filter, async () => {
  await nextTick();
  if (follow.value && props.run.status === 'running') scrollToLatest();
  else if (viewport.value) viewport.value.scrollTop = 0;
});
</script>

<template>
  <section class="panel feed-panel" aria-labelledby="feed-heading">
    <div class="panel-heading">
      <div class="panel-title"><span class="section-icon feed-icon"><RadioTower :size="17" /></span>
        <h2 id="feed-heading">{{ !run.cursor && run.status !== 'running' ? '历史阶段摘要' : run.workflow === 'debate' ? 'Agent 辩论与执行流' : 'Agent 执行流' }}</h2>
      </div>
      <button type="button" class="icon-button fold-feed" :aria-expanded="expanded" :aria-label="expanded ? '收起执行流' : '展开执行流'" @click="expanded = !expanded">
        <ChevronDown :size="17" :class="{ flipped: expanded }" />
      </button>
    </div>
    <template v-if="expanded">
      <div class="feed-toolbar">
        <span :class="['feed-status', 'feed-' + run.status]"><Radio :size="14" />{{ STATUS[run.status] }}</span>
        <span>{{ runWorkflowLabel(run) }} · {{ modeLabel(run.mode) }}</span>
        <ASegmented v-if="run.workflow === 'debate'" v-model:value="filter" size="small" :options="feedViews" aria-label="筛选协作发言" />
        <button v-if="run.status === 'running'" type="button" class="feed-follow" :aria-pressed="follow" @click="toggleFollow">
          <ArrowDownToLine :size="13" />{{ follow ? '跟随输出' : '继续跟随' }}
        </button>
      </div>
      <div v-if="run.audit" class="audit-banner">
        <div class="audit-state">
          <span :class="['tag', hasPassedAudit(run) ? 'status-completed' : run.status === 'running' ? 'status-running' : 'status-audit_pending']">
            {{ hasPassedAudit(run) ? '严格审计通过' : run.status === 'running' ? '严格审计进行中' : '待审计通过' }}
          </span>
          <span v-if="latestAudit" class="muted">已审计 {{ run.audit.rounds.length }} 轮 · {{ latestAudit.review.openIssues.length }} 个问题待关闭</span>
          <button v-if="canContinueAudit(run)" type="button" class="button secondary small" :disabled="busy" @click="$emit('resume-audit')">
            <RotateCw :size="14" />继续审计
          </button>
        </div>
        <p v-if="run.audit.notice" class="muted" role="status">{{ run.audit.notice }}</p>
        <p v-if="auditError" class="notice danger" role="alert">{{ auditError }}</p>
      </div>
      <div ref="viewport" class="feed-viewport" tabindex="0" aria-label="按时间排列的 Agent 发言" @scroll.passive="onScroll">
        <p v-if="!messages.length" class="muted">{{ run.status !== 'running' ? '本轮没有对应的执行记录。' : filter === 'debate' ? '正在等待估算方提案…' : '正在等待首个环节输出…' }}</p>
        <article v-for="message in messages" :key="message.key" :data-stage="message.id" :data-turn="message.key" tabindex="-1" :class="['feed-message', 'role-' + message.actor]">
          <span class="agent-avatar"><component :is="agentIcons[message.actor]" :size="15" /></span>
          <div class="message-body">
            <div class="message-meta">
              <strong>{{ message.role }}</strong><span class="message-action">{{ message.spec.label }}{{ message.round ? ' · 第 ' + message.round + ' 轮' : '' }}</span>
              <time v-if="message.startedAt" :datetime="message.startedAt">{{ clock.format(new Date(message.startedAt)) }}</time>
            </div>
            <button v-if="message.parent" type="button" class="message-reply" @click="jumpTo(message.parent.key)"><CornerDownRight :size="12" />回复 {{ message.parent.role }} · {{ message.parent.spec.label }}</button>
            <p class="message-text">{{ message.output || message.summary || (message.structuredOutput ? '正在接收模型数据…' : '等待首段输出…') }}<i v-if="message.status === 'running'" class="stream-cursor" aria-hidden="true"></i></p>
            <div v-if="message.review" class="audit-details">
              <div class="audit-state">
                <span :class="['tag', message.review.passed ? 'status-completed' : 'status-audit_pending']">{{ message.review.passed ? '本轮通过' : '需要修订' }}</span>
                <span v-if="message.draft.cost" class="muted">送审草案 · {{ fmt(message.draft.cost.points) }} FP · {{ money(message.draft.cost.base) }}</span>
              </div>
              <ul v-if="message.review.findings.length || message.review.checks.length">
                <li v-for="item in message.review.findings" :key="item.id">
                  <strong>{{ item.id }} · {{ item.problem }}</strong>
                  <p>修正条件 · {{ item.required }}</p>
                  <small v-if="item.rowIds.length || item.basisIds.length" class="muted">依据 {{ [...item.rowIds, ...item.basisIds].join('、') }}</small>
                </li>
                <li v-for="item in message.review.checks" :key="item.id">
                  <strong>{{ item.id }} · {{ item.resolved ? '已关闭' : '仍待修订' }}</strong>
                  <p>{{ item.reason }}</p>
                </li>
              </ul>
              <details v-if="message.draft.rows.length" class="message-payload">
                <summary>查看本轮送审清单</summary>
                <ul><li v-for="row in message.draft.rows" :key="row.id">{{ row.id }} · {{ row.name }} · {{ row.type }} · {{ row.points }} FP [{{ row.basisIds.join('、') }}]</li></ul>
              </details>
              <small class="muted">{{ message.review.model }}<template v-if="message.review.requestId"> · 请求 {{ message.review.requestId }}</template></small>
            </div>
            <div v-if="message.revision" class="audit-details">
              <ul><li v-for="reply in message.revision.responses" :key="reply.id">
                <strong>{{ reply.id }} · {{ auditActions[reply.action] }}</strong><p>{{ reply.detail }}</p>
              </li></ul>
              <p v-if="message.revision.cost" class="muted">修订草案 · {{ fmt(message.revision.cost.points) }} FP · {{ money(message.revision.cost.base) }}</p>
              <small class="muted">{{ message.revision.model }}<template v-if="message.revision.requestId"> · 请求 {{ message.revision.requestId }}</template></small>
            </div>
            <ul v-if="message.details?.length" class="message-details"><li v-for="detail in message.details" :key="detail">{{ detail }}</li></ul>
            <details v-if="message.structuredOutput" class="message-payload" @toggle="togglePayload(message.key, $event.target.open)">
              <summary><Braces :size="12" />结构化输出 <ChevronDown :size="11" /></summary>
              <pre v-if="openPayloads.has(message.key)">{{ payloadText(message) }}</pre>
            </details>
            <p v-if="message.status === 'failed' && message.output" class="danger-text"><CircleAlert :size="13" /> {{ message.summary }}</p>
          </div>
        </article>
      </div>
      <div v-if="run.audit && !hasPassedAudit(run) && run.status !== 'running'" class="feed-end">
        <button type="button" class="link-button" @click="$emit('show-report')">查看草案</button>
      </div>
      <div v-if="run.status === 'completed'" class="feed-end">
        <Check :size="13" /><strong>已完成</strong>
        <span v-if="run.report.cost">{{ fmt(run.report.cost.points) }} FP · 基准成本 {{ money(run.report.cost.base) }}</span>
        <button type="button" class="link-button" @click="$emit('show-report')">查看报告</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.audit-banner { display: grid; gap: 7px; padding: 10px 14px; border-bottom: 1px solid var(--soft-line); }
.audit-state { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.audit-state > .button { margin-left: auto; }
.audit-details { display: grid; gap: 8px; padding-top: 8px; overflow-wrap: anywhere; }
.audit-details ul { display: grid; gap: 6px; }
</style>
