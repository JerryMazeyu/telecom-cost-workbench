<script setup>
import { computed, ref } from 'vue';
import { BookOpen, ChevronDown, CircleAlert, Download, ExternalLink, Link2, ShieldCheck } from '@lucide/vue';
import { hasPassedAudit, modeLabel, PARAMETERS, TYPES } from '../domain.js';
import { fileUrl, fmt, knowledgeLink, money, safeLink } from './api.js';
import Dialog from './Dialog.vue';

const props = defineProps({ run: { type: Object, required: true } });
const emit = defineEmits(['add-question']);
const report = computed(() => props.run.report);
const cost = computed(() => report.value.cost);
const draft = computed(() => props.run.audit && !hasPassedAudit(props.run));
const source = ref(null);
const tab = ref('detail');
const sections = computed(() => [
  { title: '需求与附件', sources: props.run.sources.filter(({ id }) => id.startsWith('R')) },
  { title: '知识库命中', sources: props.run.sources.filter(({ id }) => id.startsWith('K')) },
]);
function showEvidence(id) {
  source.value = props.run.sources.find((item) => item.id === id) || null;
}
</script>

<template>
  <section class="panel report-panel" aria-labelledby="report-title">
    <div class="panel-heading">
      <div class="panel-title">
        <h2 id="report-title" tabindex="-1">{{ draft ? '估算草案' : '评估报告' }}</h2>
        <span :class="['tag', { 'tag-blue': run.mode === 'live' }]">{{ modeLabel(run.mode) }}</span>
        <span v-if="run.audit" :class="['tag', draft ? 'status-audit_pending' : 'status-completed']">
          {{ draft ? '待审计通过' : '严格审计通过' }}
        </span>
      </div>
      <a v-if="!draft" class="button secondary small" :href="'/api/runs/' + run.id + '/export'"><Download :size="15" />下载报告</a>
    </div>

    <div class="report-content">
      <dl v-if="cost" class="report-metrics">
        <div class="stat-primary">
          <dt>{{ draft ? '草案基准成本' : '基准成本' }}</dt>
          <dd class="cost-figure">{{ money(cost.base) }}</dd>
          <dd class="cost-range">场景区间 {{ money(cost.low) }} 至 {{ money(cost.high) }}</dd>
        </div>
        <div><dt>软件规模</dt><dd>{{ fmt(cost.points) }} <small>FP</small></dd></div>
        <div><dt>估算工作量</dt><dd>{{ fmt(cost.days) }} <small>人天</small></dd></div>
        <div><dt>直接非人力费</dt><dd>{{ money(cost.direct) }}</dd></div>
      </dl>
      <div v-else class="notice" role="status">本轮未生成金额。请查看评估范围和待确认项。</div>

      <div v-if="report.debate" class="debate-verdict">
        <h3>历史 Debate 裁定</h3>
        <p>{{ report.debate.statement }}</p>
        <small>成本按{{ report.debate.choice === 'original' ? '原提案' : '答辩清单' }}计算 · 待确认 {{ report.debate.unresolved.length }} 项</small>
        <details>
          <summary>对照原提案与答辩清单</summary>
          <div v-for="version in [{label:'原提案',data:report.debate.proposal},{label:'答辩清单',data:report.debate.rebuttal}]" :key="version.label" class="proposal-version">
            <strong>{{ version.label }} · {{ version.data.rows.length }} 项</strong>
            <ul><li v-for="row in version.data.rows" :key="row.id">{{ row.name }} · {{ row.type }} · {{ row.points }} FP
              <button v-for="id in row.basisIds" :key="id" type="button" class="evidence-id" @click="showEvidence(id)">{{ id }}</button>
            </li></ul>
          </div>
          <ul v-if="report.debate.unresolved.length"><li v-for="item in report.debate.unresolved" :key="item">待确认 · {{ item }}</li></ul>
        </details>
      </div>
      <div class="report-tabs" aria-label="报告内容">
        <button type="button" :class="{ active: tab === 'detail' }" :aria-pressed="tab === 'detail'" @click="tab = 'detail'">评估明细</button>
        <button type="button" :class="{ active: tab === 'evidence' }" :aria-pressed="tab === 'evidence'" @click="tab = 'evidence'">证据与来源 <span>{{ run.sources.length }}</span></button>
      </div>

      <div v-if="tab === 'detail'" class="report-sections">
        <details v-if="report.scope" class="report-details" :open="!cost">
          <summary><strong>评估范围</strong><ChevronDown :size="17" /></summary>
          <div class="details-body">
            <p>{{ report.scope.summary }}</p>
            <template v-for="group in [{ title: '纳入范围', items: report.scope.inclusions }, { title: '排除范围', items: report.scope.exclusions }, { title: '待确认', items: report.scope.questions }]" :key="group.title">
              <div v-if="group.items.length" class="scope-group">
                <h4>{{ group.title }}</h4><ul><li v-for="item in group.items" :key="item">{{ item }}</li></ul>
              </div>
            </template>
          </div>
        </details>

        <details v-if="report.rows.length" class="report-details" open>
          <summary><strong>功能点清单 <span class="small-count">{{ report.rows.length }}</span></strong><ChevronDown :size="17" /></summary>
          <div class="details-body">
            <div class="table-scroll">
              <table class="table function-table">
                <thead><tr><th scope="col">功能项</th><th scope="col">类型</th><th scope="col" class="align-right">FP</th><th scope="col">需求依据</th></tr></thead>
                <tbody>
                  <tr v-for="row in report.rows" :key="row.id">
                    <td><strong>{{ row.name }}</strong><small>{{ row.module }} · {{ row.reason }}</small></td>
                    <td><span class="type-code" :title="TYPES[row.type].label">{{ row.type }}</span></td>
                    <td class="align-right">{{ row.points }}</td>
                    <td><button v-for="id in row.basisIds" :key="id" type="button" class="evidence-id" :aria-label="'查看需求证据 ' + id" @click="showEvidence(id)">{{ id }}</button></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </details>

        <details class="report-details">
          <summary><strong>测算公式与参数</strong><ChevronDown :size="17" /></summary>
          <div class="details-body">
            <p>采用 NESMA 高层功能点口径，ILF、EIF、EI、EO、EQ 权重为 7、5、4、5、4。</p>
            <ul class="formula-lines">
              <li>人时 = 功能点 × 单位工作量 × 工作量系数</li>
              <li>人天 = 人时 ÷ 人天工时</li>
              <li>成本 = 人天 × 人天费率 + 直接非人力费</li>
            </ul>
            <p v-if="cost" class="calculation">{{ cost.points }} FP × {{ fmt(run.parameters.hoursPerFp) }} × {{ fmt(run.parameters.effortFactor) }} = {{ fmt(cost.hours) }} 人时。人力费用 {{ money(cost.labor) }}。</p>
            <p>场景区间只浮动人力费用，直接非人力费固定。</p>
            <dl class="compact-params">
              <div v-for="item in PARAMETERS" :key="item.id"><dt>{{ item.label }}</dt><dd>{{ fmt(run.parameters[item.id]) }} {{ item.unit }}</dd></div>
            </dl>
            <p class="muted basis-line">参数依据 · {{ run.parameterBasis }}</p>
            <p v-if="report.riskForecast?.probability != null">
              历史超支概率估计 {{ fmt(report.riskForecast.probability * 100) }}%
              <span class="muted"> · {{ fmt(report.riskForecast.sampleCount) }} 个历史项目 · 模型 {{ report.riskForecast.modelId }}</span>
            </p>
            <p v-else-if="report.riskForecast" class="muted">当前测算超出历史风险模型的训练范围。</p>
          </div>
        </details>

        <details v-if="report.review" class="report-details" open>
          <summary><strong>复核意见</strong><ChevronDown :size="17" /></summary>
          <div class="details-body">
            <p>{{ report.review.summary }}</p>
            <ul v-if="report.review.risks.length" class="risk-list">
              <li v-for="(risk, index) in report.review.risks" :key="index">
                <span :class="['risk-tag', 'risk-' + risk.level]">{{ risk.level }}</span>
                <div><strong>{{ risk.title }}</strong><p>{{ risk.detail }}</p></div>
              </li>
            </ul>
            <div v-if="report.review.questions.length" class="question-list">
              <h4>下一轮可补充</h4>
              <button v-for="item in report.review.questions" :key="item" class="question-button" type="button"
                :title="'将问题填入补充需求'" @click="emit('add-question', item)">{{ item }}</button>
            </div>
          </div>
        </details>

        <ul v-if="report.warnings.length" class="report-warnings">
          <li v-for="(warning, index) in report.warnings" :key="index"><CircleAlert :size="16" />{{ warning }}</li>
        </ul>
      </div>

      <div v-else class="report-sections sources-view">
        <div class="memory-context"><ShieldCheck :size="16" />
          <span v-if="run.memory.enabled">本轮载入了 {{ run.memory.priorTurns }} 轮历史上下文{{ run.memory.notesUsed ? '及人工维护的项目记忆' : '' }}。</span>
          <span v-else>此项目的对话记忆已关闭。</span>
        </div>
        <div v-for="group in sections" :key="group.title" class="source-group">
          <h3>{{ group.title }} <span class="small-count">{{ group.sources.length }}</span></h3>
          <p v-if="!group.sources.length" class="muted">本轮无记录。</p>
          <button v-for="item in group.sources" :key="item.id" type="button" class="source-card" @click="showEvidence(item.id)">
            <span class="source-badge">{{ item.id }}</span>
            <span><strong>{{ item.title }}</strong><small>{{ item.kind }} · {{ item.locator }}</small><span class="source-excerpt">{{ item.text }}</span></span>
            <Link2 :size="16" class="source-link-icon" />
          </button>
        </div>
      </div>
    </div>
  </section>

  <Dialog v-if="source" :title="source.id + ' · ' + source.title" wide @close="source = null">
    <p class="muted source-locator"><BookOpen :size="16" />{{ source.kind }} · {{ source.locator }}</p>
    <div v-if="source.kind === '图像解析' && source.attachmentId && !source.derivedImage" class="evidence-image">
      <img :src="fileUrl(source.attachmentRunId, source.attachmentId)" :alt="source.title">
    </div>
    <blockquote class="evidence-text">{{ source.text }}</blockquote>
    <div class="dialog-actions source-actions">
      <a v-if="source.knowledgeId" class="button secondary"
        :href="knowledgeLink(source.knowledgeId, source.materialId, source.page, source.digest)">{{ source.materialId ? '核对原页' : '打开知识资料' }}</a>
      <a v-if="safeLink(source.source)" class="button secondary" :href="safeLink(source.source)" target="_blank" rel="noopener noreferrer"><ExternalLink :size="16" />查看原始出处</a>
      <span v-else-if="source.source" class="muted">{{ source.source }}</span>
      <a v-if="source.attachmentId" class="button secondary" :href="fileUrl(source.attachmentRunId, source.attachmentId)"
        target="_blank" rel="noopener noreferrer"><ExternalLink :size="16" />查看原附件</a>
      <button class="button primary" type="button" @click="source = null">完成</button>
    </div>
  </Dialog>
</template>
