<script setup>
import { ref, watch } from 'vue';
import { ArrowUpRight, ChevronLeft, ChevronRight, Database, Search } from '@lucide/vue';
import { REFERENCE_LAYERS } from '../domain.js';
import { fmt, knowledgeLink, request, vectorIndexLink } from './api.js';
import ReferenceSearch from './ReferenceSearch.vue';

const props = defineProps({ knowledgeId: { type: String, default: '' } });
const result = ref(null);
const layer = ref('');
const loading = ref(true);
const error = ref('');
const showSearch = ref(false);
let version = 0;

async function load(page = 1) {
  const revision = ++version;
  loading.value = true;
  error.value = '';
  const params = new URLSearchParams({ page: String(page) });
  if (props.knowledgeId) params.set('knowledgeId', props.knowledgeId);
  if (layer.value) params.set('layer', layer.value);
  try {
    const index = await request('/vector-index?' + params);
    if (revision === version) result.value = index;
  } catch (problem) {
    if (revision === version) error.value = problem.message;
  } finally {
    if (revision === version) loading.value = false;
  }
}
watch(() => props.knowledgeId, () => void load(), { immediate: true });

function changeDocument(event) {
  window.location.hash = vectorIndexLink(event.target.value);
}

function changeLayer(event) {
  layer.value = event.target.value;
  void load();
}

function changePage(page) {
  window.scrollTo(0, 0);
  void load(page);
}
</script>

<template>
  <div class="page-heading">
    <div><h1>向量库</h1><p>浏览已入库的正文、OCR 文字和图文解读，按页核对来源。</p></div>
    <div class="page-actions">
      <a class="button secondary" href="#/knowledge">管理资料</a>
      <button class="button primary" type="button" @click="showSearch = true"><Search :size="16" />语义检索</button>
    </div>
  </div>

  <dl v-if="result && !error" class="panel vector-summary" aria-label="向量库状态">
    <div><dt>存储</dt><dd><span class="tag status-completed">已连接</span><span>SQLite · sqlite-vec</span></dd></div>
    <div><dt>已入库资料</dt><dd>{{ fmt(result.documents.length) }} 份</dd></div>
    <div><dt>已入库片段</dt><dd>{{ fmt(result.totalChunks) }} 个</dd></div>
    <div><dt>嵌入模型</dt><dd>{{ result.model }}<small class="muted">{{ result.dimensions }} 维</small></dd></div>
  </dl>

  <div v-if="error" class="notice danger" role="alert">
    {{ error }} <button class="link-button" type="button" @click="load(result?.page)">重试</button>
  </div>
  <section v-else class="panel vector-panel" aria-label="已入库片段">
    <div v-if="result" class="filters">
      <select class="document-filter" :value="knowledgeId" aria-label="按资料筛选" @change="changeDocument">
        <option value="">全部资料</option>
        <option v-if="knowledgeId && !result.documents.some(({ id }) => id === knowledgeId)" :value="knowledgeId">指定资料（未入库）</option>
        <option v-for="doc in result.documents" :key="doc.id" :value="doc.id">
          {{ doc.title }}（{{ doc.chunks }} 个片段{{ doc.enabled ? '' : ' · 已停用' }}）
        </option>
      </select>
      <select :value="layer" aria-label="按提取方式筛选" @change="changeLayer">
        <option value="">全部提取方式</option>
        <option v-for="(label, value) in REFERENCE_LAYERS" :key="value" :value="value">{{ label }}</option>
      </select>
      <span v-if="!loading" class="filter-count" role="status">共 {{ fmt(result.total) }} 个片段</span>
    </div>

    <p v-if="loading" class="panel-loading muted" role="status">正在读取入库片段…</p>
    <div v-else-if="!result?.total" class="empty-state">
      <Database :size="25" />
      <h2>{{ result?.totalChunks ? '没有符合筛选条件的片段' : '向量库暂无片段' }}</h2>
      <p v-if="!result?.totalChunks">可在资料页提取正文并建立索引。</p>
    </div>
    <div v-else class="table-scroll">
      <table class="table vector-table">
        <thead><tr><th scope="col">资料与原页</th><th scope="col">入库内容</th><th scope="col">提取方式</th></tr></thead>
        <tbody>
          <tr v-for="fragment in result.fragments" :key="fragment.id">
            <td class="vector-source">
              <strong>{{ fragment.title }}</strong>
              <small v-if="fragment.fileName !== fragment.title" class="muted">{{ fragment.fileName }}</small>
              <a class="link-button" :href="knowledgeLink(fragment.knowledgeId, fragment.materialId, fragment.page, fragment.digest)"
                :aria-label="'查看 ' + fragment.title + ' ' + fragment.pageLabel">{{ fragment.pageLabel }}<ArrowUpRight :size="13" /></a>
              <small v-if="!fragment.enabled" class="muted">资料已停用</small>
            </td>
            <td class="vector-text">{{ fragment.text }}</td>
            <td><span class="tag">{{ REFERENCE_LAYERS[fragment.layer] || fragment.layer }}</span></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="result && result.total > result.pageSize" class="vector-pager" role="group" aria-label="片段分页">
      <button class="button secondary small" type="button" :disabled="loading || result.page <= 1" @click="changePage(result.page - 1)">
        <ChevronLeft :size="15" />上一页
      </button>
      <span class="muted" aria-live="polite">{{ result.page }} / {{ Math.ceil(result.total / result.pageSize) }} 页</span>
      <button class="button secondary small" type="button" :disabled="loading || result.page * result.pageSize >= result.total" @click="changePage(result.page + 1)">
        下一页<ChevronRight :size="15" />
      </button>
    </div>
  </section>
  <ReferenceSearch v-if="showSearch" @close="showSearch = false" />
</template>

<style scoped>
.vector-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); margin-bottom: 16px; }
.vector-summary > div { min-width: 0; padding: 13px 16px; border-inline-start: 1px solid var(--soft-line); }
.vector-summary > div:first-child { border-inline-start: 0; }
.vector-summary dt { margin-bottom: 5px; color: var(--muted); font-size: 12px; }
.vector-summary dd { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin: 0; font-weight: 600; }
.document-filter { max-width: 100%; }
.vector-table { min-width: 680px; }
.vector-table td { vertical-align: top; }
.vector-source { width: 25%; min-width: 160px; overflow-wrap: anywhere; }
.vector-source strong, .vector-source small { display: block; margin-bottom: 4px; }
.vector-source a { display: inline-flex; align-items: center; gap: 3px; }
.vector-text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6; }
.vector-pager { display: flex; align-items: center; justify-content: flex-end; gap: 9px; padding: 12px 16px; border-top: 1px solid var(--soft-line); }
@media (max-width: 680px) {
  .vector-table, .vector-table tbody { display: block; min-width: 0; }
  .vector-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .vector-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; padding: 12px; }
  .vector-table tbody tr + tr { border-top: 1px solid var(--soft-line); }
  .vector-table td { padding: 0; border: 0; }
  .vector-source { width: auto; min-width: 0; }
  .vector-text { grid-area: 2 / 1 / auto / -1; }
}
</style>
