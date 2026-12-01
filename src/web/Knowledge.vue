<script setup>
import { computed, onMounted, ref } from 'vue';
import { BookOpen, Plus, Search, Upload, X } from '@lucide/vue';
import { ACCEPTED_FILES, KNOWLEDGE_KINDS } from '../domain.js';
import { knowledgeLink, request, vectorIndexLink } from './api.js';
import Dialog from './Dialog.vue';
import ReferenceSearch from './ReferenceSearch.vue';

const entries = ref([]);
const category = ref('');
const query = ref('');
const draft = ref(null);
const candidate = ref(null);
const importInput = ref(null);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const formError = ref('');
const savedMessage = ref('');
const pendingFile = ref(null);
const showSearch = ref(false);

const shown = computed(() => {
  const search = query.value.trim().toLowerCase();
  return entries.value.filter((entry) => (!category.value || entry.kind === category.value)
    && (!search || [entry.title, entry.content, entry.locator, entry.source].join(' ').toLowerCase().includes(search)));
});

async function load() {
  error.value = '';
  try {
    entries.value = await request('/knowledge');
  } catch (problem) {
    error.value = problem.message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

function edit(entry) {
  formError.value = '';
  savedMessage.value = '';
  pendingFile.value = null;
  draft.value = entry ? { ...entry } : { title: '', content: '', source: '', locator: '', kind: '项目知识', enabled: true };
}

async function importFile(event) {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  if (file.size > 40 * 1024 * 1024) {
    formError.value = '资料原件最大 40 MB。';
    return;
  }
  busy.value = true;
  formError.value = '';
  const target = draft.value;
  pendingFile.value = file;
  if (!target.title.trim()) target.title = file.name.replace(/\.[^.]+$/, '').slice(0, 100);
  if (!target.source.trim()) target.source = file.name;
  if (!/\.(txt|md|csv)$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
    busy.value = false;
    return;
  }
  const body = new FormData();
  body.set('file', file);
  try {
    const parsed = await request('/knowledge/extract', { method: 'POST', body });
    if (target !== draft.value) return;
    if (!target.title.trim()) target.title = parsed.title;
    target.content = parsed.content;
  } catch (problem) {
    formError.value = problem.message;
  } finally {
    busy.value = false;
  }
}

async function save() {
  busy.value = true;
  formError.value = '';
  try {
    const id = draft.value.id;
    let body = draft.value;
    if (pendingFile.value) {
      body = new FormData();
      body.set('entry', JSON.stringify(draft.value));
      body.set('file', pendingFile.value);
    }
    const hasOriginal = Boolean(pendingFile.value);
    const saved = await request('/knowledge' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body });
    draft.value = null;
    pendingFile.value = null;
    savedMessage.value = hasOriginal ? '资料已保存，正在建立索引…' : '资料已保存。';
    if (hasOriginal) {
      try {
        const { results } = await request('/knowledge/' + saved.id + '/index', { method: 'POST' });
        const problems = results.flatMap(({ name, error: issue, indexWarning }) => issue || indexWarning ? [name + ' · ' + (issue || indexWarning)] : []);
        savedMessage.value = problems.length ? '资料已保存。' + problems.join('。') : '资料和索引已保存。';
      } catch (problem) {
        savedMessage.value = '资料已保存。' + problem.message + ' 可在资料页重试建索引。';
      }
    }
    await load();
  } catch (problem) {
    formError.value = problem.message;
  } finally {
    busy.value = false;
  }
}

async function changeEnabled(entry) {
  busy.value = true;
  try {
    await request('/knowledge/' + entry.id, { method: 'PUT', body: { ...entry, enabled: !entry.enabled } });
    entry.enabled = !entry.enabled;
    savedMessage.value = entry.enabled ? '资料已启用。' : '资料已停用。';
    error.value = '';
  } catch (problem) {
    error.value = problem.message;
  } finally {
    busy.value = false;
  }
}

function askDelete(entry) {
  formError.value = '';
  candidate.value = entry;
}

async function remove() {
  busy.value = true;
  formError.value = '';
  try {
    await request('/knowledge/' + candidate.value.id, { method: 'DELETE' });
    candidate.value = null;
    await load();
    savedMessage.value = '资料已删除。';
  } catch (problem) {
    formError.value = problem.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="page-heading">
    <div><h1>知识库</h1><p>浏览标准、行业数据与项目原件，并检索定位到页的知识片段。</p></div>
    <div class="page-actions">
      <button class="button secondary" type="button" @click="showSearch = true"><Search :size="16" />资料检索</button>
      <button class="button primary" type="button" @click="edit()"><Plus :size="17" />添加资料</button>
    </div>
  </div>
  <p v-if="error" class="notice danger" role="alert">{{ error }}</p>
  <p v-if="savedMessage" class="notice success saved-note" role="status">{{ savedMessage }}</p>
  <section class="panel knowledge-panel" aria-label="资料列表">
    <div class="filters">
      <label class="search-field"><Search :size="18" /><input v-model="query" aria-label="搜索知识库" placeholder="搜索标题、内容或出处"></label>
      <select v-model="category" aria-label="知识类别"><option value="">全部类别</option><option v-for="kind in KNOWLEDGE_KINDS" :key="kind">{{ kind }}</option></select>
      <span v-if="!loading" class="filter-count">共 {{ shown.length }} 条</span>
    </div>
    <p v-if="loading" class="panel-loading muted">正在载入知识库…</p>
    <div v-else-if="!shown.length" class="empty-state">
      <BookOpen :size="26" /><h2>{{ entries.length ? '没有匹配的资料' : '暂无知识资料' }}</h2>
    </div>
    <div v-else class="table-scroll">
      <table class="table knowledge-table">
        <thead><tr>
          <th scope="col">资料名称</th><th scope="col">类别</th><th scope="col">状态</th>
          <th scope="col">原文</th><th scope="col">向量索引</th><th scope="col">操作</th>
        </tr></thead>
        <tbody>
          <tr v-for="entry in shown" :key="entry.id">
            <td class="knowledge-title">
              <a class="record-link" :href="knowledgeLink(entry.id)">{{ entry.title }}</a>
              <small v-if="entry.locator || entry.content" class="record-preview" :title="entry.locator || entry.content">{{ entry.locator || entry.content }}</small>
            </td>
            <td><span class="tag">{{ entry.kind }}</span></td>
            <td><span :class="['status-text', { enabled: entry.enabled }]">{{ entry.enabled ? '已启用' : '已停用' }}</span></td>
            <td><a class="link-button" :href="knowledgeLink(entry.id)" :aria-label="'查看原文 ' + entry.title">查看资料</a></td>
            <td class="index-cell">
              <a v-if="entry.indexedChunks" class="link-button" :href="vectorIndexLink(entry.id)"
                :aria-label="'查看 ' + entry.title + ' 的入库片段'">{{ entry.indexedChunks }} 个片段</a>
              <span v-else class="muted">未入库</span>
            </td>
            <td>
              <div class="table-actions">
                <button class="link-button" type="button" :aria-label="'编辑 ' + entry.title" @click="edit(entry)">编辑</button>
                <button class="link-button" type="button" :disabled="busy" @click="changeEnabled(entry)">{{ entry.enabled ? '停用' : '启用' }}</button>
                <button class="link-button danger-text" type="button" :aria-label="'删除 ' + entry.title" @click="askDelete(entry)">删除</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <Dialog v-if="draft" :title="draft.id ? '编辑知识资料' : '添加知识资料'" wide @close="draft = null">
    <form class="stack-form" @submit.prevent="save">
      <div class="form-grid">
        <label class="field">资料名称 <input v-model="draft.title" required maxlength="100"></label>
        <label class="field">知识类别 <select v-model="draft.kind"><option v-for="kind in KNOWLEDGE_KINDS" :key="kind">{{ kind }}</option></select></label>
        <label class="field">原始来源 <input v-model="draft.source" maxlength="500" placeholder="网页链接或文档名"></label>
        <label class="field">出处定位 <input v-model="draft.locator" maxlength="200" placeholder="标准号、页码或章节"></label>
      </div>
      <div class="inline-control">
        <label for="knowledge-body">摘要或补充知识</label>
        <button class="button secondary small" type="button" :disabled="busy" @click="importInput?.click()"><Upload :size="15" />选择资料原件</button>
      </div>
      <input ref="importInput" type="file" :accept="ACCEPTED_FILES + ',.ppt,.pptx'" hidden @change="importFile">
      <div v-if="pendingFile" class="attachment-link">
        <span>{{ pendingFile.name }}</span><button type="button" class="icon-button" aria-label="移除待上传原件" @click="pendingFile = null"><X :size="14" /></button>
      </div>
      <textarea id="knowledge-body" v-model="draft.content" rows="8" maxlength="45000" placeholder="上传原件时可选填。也可在此录入待检索的文本。"></textarea>
      <label class="check-line"><input v-model="draft.enabled" type="checkbox">允许在评估中检索</label>
      <div v-if="formError" class="notice danger" role="alert">{{ formError }}</div>
      <div class="dialog-actions">
        <button class="button secondary" type="button" @click="draft = null">取消</button>
        <button class="button primary" type="submit" :disabled="busy">保存资料</button>
      </div>
    </form>
  </Dialog>
  <Dialog v-if="candidate" title="删除知识资料" @close="candidate = null">
    <p>确认删除「{{ candidate.title }}」？历史报告中的证据快照会保留。</p>
    <p v-if="formError" class="notice danger" role="alert">{{ formError }}</p>
    <div class="dialog-actions">
      <button class="button secondary" type="button" @click="candidate = null">取消</button>
      <button class="button danger-button" :disabled="busy" type="button" @click="remove">删除资料</button>
    </div>
  </Dialog>
  <ReferenceSearch v-if="showSearch" @close="showSearch = false" />
</template>
