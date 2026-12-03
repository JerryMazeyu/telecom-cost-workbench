<script setup>
import { computed, onMounted, ref } from 'vue';
import { ArrowRight, ClipboardList, Plus, Search } from '@lucide/vue';
import { modeLabel, runWorkflowLabel, STATUS, WORKFLOWS } from '../domain.js';
import { money, request, timeLabel, workbenchLink } from './api.js';

const props = defineProps({ projectTitles: { type: Map, required: true } });
const history = ref([]);
const query = ref('');
const mode = ref('');
const workflow = ref('');
const status = ref('');
const loading = ref(true);
const error = ref('');
const titleOf = (entry) => props.projectTitles.get(entry.projectId) ?? entry.title;
const workflowKey = (entry) => entry.workflow === 'debate' && !entry.strictAudit ? 'legacy' : entry.workflow || 'serial';
const hasLegacy = computed(() => history.value.some((entry) => workflowKey(entry) === 'legacy'));
const visible = computed(() => {
  const term = query.value.trim().toLowerCase();
  return history.value.filter((entry) => (!mode.value || entry.mode === mode.value)
    && (!workflow.value || workflowKey(entry) === workflow.value)
    && (!status.value || entry.status === status.value)
    && (!term || (titleOf(entry) + ' ' + entry.preview).toLowerCase().includes(term)));
});
onMounted(async () => {
  try {
    history.value = await request('/runs');
  } catch (problem) {
    error.value = problem.message;
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="page-heading">
    <div><h1>评估记录</h1><p>查阅项目中的历次测算、复核意见和证据。</p></div>
    <a class="button primary" href="#/workspace"><Plus :size="17" />新建评估</a>
  </div>
  <div v-if="error" class="notice danger" role="alert">{{ error }}</div>
  <section v-else class="panel history-panel">
    <div class="filters">
      <label class="search-field"><Search :size="18" /><input v-model="query" aria-label="搜索项目或需求" placeholder="搜索项目或需求"></label>
      <select v-model="workflow" aria-label="按评估模式筛选">
        <option value="">全部评估模式</option><option v-for="(item, id) in WORKFLOWS" :key="id" :value="id">{{ item.label }}</option>
        <option v-if="hasLegacy" value="legacy">历史 Debate</option>
      </select>
      <select v-model="mode" aria-label="按执行引擎筛选"><option value="">全部引擎</option><option value="live">{{ modeLabel('live') }}</option><option value="demo">{{ modeLabel('demo') }}</option></select>
      <select v-model="status" aria-label="按状态筛选"><option value="">全部状态</option>
        <option v-for="value in ['running','completed','audit_pending','failed','interrupted']" :key="value" :value="value">{{ STATUS[value] }}</option>
      </select>
      <span v-if="!loading" class="filter-count">共 {{ visible.length }} 条</span>
    </div>
    <p v-if="loading" class="panel-loading muted">正在载入评估记录…</p>
    <div v-else-if="!visible.length" class="empty-state">
      <ClipboardList :size="27" />
      <h2>{{ history.length ? '没有符合条件的记录' : '暂无评估记录' }}</h2>
      <p>{{ history.length ? '可调整关键词或筛选条件。' : '运行一轮评估后，可以在这里查看与导出报告。' }}</p>
    </div>
    <div v-else class="table-scroll">
      <table class="table history-table">
        <thead><tr><th scope="col">项目</th><th scope="col">评估模式 / 引擎</th><th scope="col">状态</th><th scope="col">基准成本</th><th scope="col">创建时间</th><th scope="col"><span class="sr-only">操作</span></th></tr></thead>
        <tbody>
          <tr v-for="entry in visible" :key="entry.id">
            <td><a class="record-link" :href="workbenchLink(entry.projectId, entry.id)">{{ titleOf(entry) }}</a><small v-if="entry.preview" class="record-preview">{{ entry.preview }}</small></td>
            <td>{{ runWorkflowLabel(entry) }}<small>{{ modeLabel(entry.mode) }}</small></td>
            <td><span :class="['tag', 'status-' + entry.status]">{{ STATUS[entry.status] }}</span></td>
            <td>{{ entry.cost === null ? '—' : money(entry.cost) }}<small v-if="entry.cost !== null && entry.strictAudit && entry.status !== 'completed'">草案</small></td>
            <td>{{ timeLabel(entry.createdAt) }}</td>
            <td><a class="icon-button" :href="workbenchLink(entry.projectId, entry.id)" :aria-label="'查看 ' + titleOf(entry)" title="打开评估"><ArrowRight :size="18" /></a></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
