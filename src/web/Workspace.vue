<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Button as AButton, Segmented as ASegmented } from 'ant-design-vue';
import { ArrowRight, Brain, Check, ChevronDown, CircleAlert, CircuitBoard, FileInput, FileText, GitBranch, Image, ListTree, MessagesSquare, Paperclip, Send, SlidersHorizontal, Trash2, Upload, X } from '@lucide/vue';
import { ACCEPTED_FILES, AUDIT_ROUNDS_PER_BATCH, canContinueAudit, DEMO, MAX_FILES, MAX_FILE_SIZE, MODEL_STAGES,
  modeLabel, PARAMETERS, runWorkflowLabel, stagesFor, stagesForRun, STATUS, WORKFLOWS, workflowLabel } from '../domain.js';
import { fileUrl, fmt, request, timeLabel, workbenchLink } from './api.js';
import Dialog from './Dialog.vue';
import Report from './Report.vue';
import Workflow from './Workflow.vue';
import RunFeed from './RunFeed.vue';
import NetworkMap from './NetworkMap.vue';
import { applyTurnEvent } from '../run-events.js';

const props = defineProps({ route: Object, config: Object, newDraft: Number, projectTitle: String });
const emit = defineEmits(['refresh']);
const project = ref(null);
const projectTitle = computed(() => project.value ? props.projectTitle ?? project.value.title : '');
const selected = ref(null);
const loading = ref(false);
const viewError = ref('');
const streamError = ref('');
const auditError = ref('');
const title = ref('');
const prompt = ref('');
const mode = ref(props.config.defaultMode);
const workflow = ref('serial');
const visibleWorkflow = computed(() => selected.value?.workflow || workflow.value);
const specs = computed(() => selected.value ? stagesForRun(selected.value) : stagesFor(workflow.value));
const activeSpec = computed(() => specs.value.find((spec) => selected.value?.stages.some((stage) => stage.id === spec.id && stage.status === 'running')));
const sources = ['live', 'demo'].map((value) => ({ label: modeLabel(value), value }));
const files = ref([]);
const fileInput = ref(null);
const composer = ref(null);
const promptInput = ref(null);
const submitError = ref('');
const submitting = ref(false);
const manage = ref(null);
const manageError = ref('');
const savingProject = ref(false);
const confirmDelete = ref(false);
const active = computed(() => project.value?.runs.find(({ status }) => status === 'running'));
const params = computed(() => selected.value?.parameters || props.config.parameters);
const paramBasis = computed(() => selected.value?.parameterBasis || props.config.parameterSource);
const isBusy = computed(() => submitting.value || Boolean(active.value) || selected.value?.status === 'running');
const strictNeedsApi = computed(() => workflow.value === 'debate' && mode.value !== 'live');
let version = 0;
let stream;
let retry;

function disconnect() {
  stream?.close();
  stream = null;
  clearTimeout(retry);
}

async function loadRoute() {
  const versionAtStart = ++version;
  disconnect();
  const { projectId, runId } = props.route;
  viewError.value = '';
  streamError.value = '';
  auditError.value = '';
  if (!projectId) {
    project.value = null;
    selected.value = null;
    loading.value = false;
    return;
  }

  loading.value = true;
  if (project.value?.id !== projectId) {
    project.value = null;
    selected.value = null;
  } else if ((runId || project.value.runs[0]?.id) !== selected.value?.id) {
    selected.value = null;
  }
  try {
    const result = await request('/projects/' + encodeURIComponent(projectId));
    const id = runId || result.runs[0]?.id;
    if (id && !result.runs.some((entry) => entry.id === id)) throw new Error('此项目中找不到该评估记录。');
    const run = id ? await request('/runs/' + id) : null;
    if (versionAtStart === version) {
      project.value = result;
      selected.value = run;
      if (run) {
        workflow.value = run.workflow || 'serial';
        mode.value = run.mode;
      }
      const working = run?.status === 'running' ? run : result.runs.find((item) => item.status === 'running');
      if (working) connect(working.id, run?.id === working.id ? run.cursor : 0, versionAtStart);
    }
  } catch (error) {
    if (versionAtStart === version) viewError.value = error.message;
  } finally {
    if (versionAtStart === version) loading.value = false;
  }
}

function connect(id, after = 0, viewVersion) {
  const source = new EventSource('/api/runs/' + encodeURIComponent(id) + '/events?after=' + (after || 0));
  stream = source;
  source.onopen = () => { if (version === viewVersion) streamError.value = ''; };
  source.onerror = () => { if (version === viewVersion) streamError.value = '执行流连接中断，正在重连并补收后续输出。'; };
  source.onmessage = ({ data }) => {
    if (version !== viewVersion) return;
    const event = JSON.parse(data);
    if (event.type === 'finish') {
      disconnect();
      void refreshFinished(id, viewVersion);
      return;
    }
    const run = selected.value;
    if (run?.id !== id || event.seq <= (run.cursor || 0)) return;
    if (run.turns) applyTurnEvent(run.turns, event);
    const stage = run.stages.find((item) => item.id === (event.stage?.id || event.stageId));
    if (stage && event.type === 'stage') {
      if (event.stage.status === 'running') {
        delete stage.output;
        delete stage.structuredOutput;
        delete stage.summary;
        delete stage.elapsedMs;
      }
      Object.assign(stage, event.stage);
    }
    if (event.audit && run.audit) {
      run.audit.phase = event.audit.phase;
      const round = event.audit.round;
      if (round) {
        const index = run.audit.rounds.findIndex(({ number }) => number === round.number);
        if (index < 0) run.audit.rounds.push(round);
        else run.audit.rounds[index] = round;
      }
    }
    if (stage && event.type === 'delta') {
      if (event.text) stage.output = (stage.output || '') + event.text;
      if (event.structured) stage.structuredOutput = (stage.structuredOutput || '') + event.structured;
    }
    run.cursor = event.seq;
  };
}

async function refreshFinished(id, viewVersion) {
  try {
    const [record, result] = await Promise.all([request('/runs/' + id), request('/projects/' + props.route.projectId)]);
    if (viewVersion !== version) return;
    if (selected.value?.id === id) selected.value = record;
    project.value = result;
    streamError.value = '';
    const working = record.status === 'running' ? record : result.runs.find((item) => item.status === 'running');
    if (working) connect(working.id, selected.value?.id === working.id ? selected.value.cursor : 0, viewVersion);
    emit('refresh');
  } catch (error) {
    if (viewVersion !== version) return;
    streamError.value = error.message + ' 正在重新获取最终结果。';
    retry = setTimeout(() => void refreshFinished(id, viewVersion), 1500);
  }
}

function clearDraft() {
  title.value = '';
  prompt.value = '';
  submitError.value = '';
  for (const entry of files.value) if (entry.preview) URL.revokeObjectURL(entry.preview);
  files.value = [];
}

watch(() => [props.route.projectId, props.route.runId], () => void loadRoute(), { immediate: true });
watch(() => props.route.projectId, clearDraft);
watch(() => props.newDraft, () => {
  clearDraft();
  mode.value = props.config.defaultMode;
  workflow.value = 'serial';
});
onBeforeUnmount(() => {
  version += 1;
  disconnect();
  clearDraft();
});

function addFiles(list) {
  submitError.value = '';
  const errors = [];
  for (const file of list || []) {
    const ext = '.' + file.name.split('.').at(-1).toLowerCase();
    if (!ACCEPTED_FILES.split(',').includes(ext)) {
      errors.push(`${file.name} 的格式不受支持。`);
      continue;
    }
    if (file.size > MAX_FILE_SIZE) {
      errors.push(`${file.name} 超过 5 MB。`);
      continue;
    }
    if (files.value.some(({ file: existing }) => existing.name === file.name && existing.size === file.size)) continue;
    if (files.value.length >= MAX_FILES) {
      errors.push('每轮最多添加 4 个附件。');
      break;
    }
    files.value.push({ file, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : '' });
  }
  submitError.value = errors.join(' ');
}

function removeFile(index) {
  const [entry] = files.value.splice(index, 1);
  if (entry.preview) URL.revokeObjectURL(entry.preview);
  submitError.value = '';
}

function pasteFiles(event) {
  if (!event.clipboardData?.files.length) return;
  event.preventDefault();
  addFiles(event.clipboardData.files);
}

async function focusComposer() {
  await nextTick();
  composer.value?.scrollIntoView({ block: 'start' });
  promptInput.value?.focus({ preventScroll: true });
}

function fillExample() {
  title.value = DEMO.title;
  prompt.value = DEMO.prompt;
  promptInput.value?.focus();
}

function addQuestion(question) {
  const current = prompt.value.trim();
  prompt.value = (current ? current + '\n' : '') + question + '\n';
  void focusComposer();
}

async function submit() {
  if (isBusy.value || strictNeedsApi.value || (!prompt.value.trim() && !files.value.length)) return;
  const versionAtStart = version;
  const body = new FormData();
  body.set('projectId', project.value?.id || '');
  body.set('title', title.value.trim());
  body.set('prompt', prompt.value.trim());
  body.set('mode', mode.value);
  body.set('workflow', workflow.value);
  for (const entry of files.value) body.append('files', entry.file);
  submitError.value = '';
  submitting.value = true;
  try {
    const result = await request('/runs', { method: 'POST', body });
    emit('refresh');
    if (versionAtStart !== version) return;
    clearDraft();
    window.location.hash = workbenchLink(result.projectId, result.id);
    window.scrollTo(0, 0);
  } catch (error) {
    if (versionAtStart === version) submitError.value = error.message;
  } finally {
    submitting.value = false;
  }
}

async function resumeAudit() {
  const run = selected.value;
  if (!run || !canContinueAudit(run) || isBusy.value) return;
  const viewVersion = version;
  auditError.value = '';
  submitting.value = true;
  try {
    await request('/runs/' + run.id + '/continue-audit', { method: 'POST' });
    if (viewVersion === version) {
      await loadRoute();
      emit('refresh');
    }
  } catch (error) {
    if (viewVersion === version) auditError.value = error.message;
  } finally {
    submitting.value = false;
  }
}

async function restoreDraft() {
  const run = selected.value;
  if (!run) return;
  clearDraft();
  prompt.value = run.prompt;
  mode.value = run.mode;
  workflow.value = run.workflow || 'serial';
  try {
    const original = await Promise.all(run.attachments.map(async (file) => {
      const response = await fetch(fileUrl(run.id, file.id));
      if (!response.ok) throw new Error('部分附件未能恢复，请从本轮附件重新下载。');
      return new File([await response.blob()], file.name, { type: file.mime });
    }));
    if (selected.value?.id === run.id) addFiles(original);
  } catch (error) {
    submitError.value = error.message;
  }
  await focusComposer();
}

function openProject() {
  manage.value = { title: projectTitle.value, notes: project.value.notes, useMemory: project.value.useMemory };
  manageError.value = '';
  confirmDelete.value = false;
}

function chooseRun(event) {
  window.location.hash = workbenchLink(project.value.id, event.target.value);
}

function showReport() {
  const heading = document.getElementById('report-title');
  heading?.scrollIntoView({ block: 'start' });
  heading?.focus({ preventScroll: true });
}

async function saveProject() {
  savingProject.value = true;
  manageError.value = '';
  try {
    project.value = await request('/projects/' + project.value.id, { method: 'PATCH', body: manage.value });
    manage.value = null;
    emit('refresh');
  } catch (error) {
    manageError.value = error.message;
  } finally {
    savingProject.value = false;
  }
}

async function removeProject() {
  savingProject.value = true;
  manageError.value = '';
  try {
    await request('/projects/' + project.value.id, { method: 'DELETE' });
    manage.value = null;
    window.location.hash = workbenchLink();
    emit('refresh');
  } catch (error) {
    manageError.value = error.message;
  } finally {
    savingProject.value = false;
  }
}
</script>

<template>
  <div v-if="viewError" class="notice danger" role="alert">{{ viewError }} <a href="#/workspace">返回工作台</a></div>
  <p v-else-if="loading && !project" class="muted" role="status">正在载入项目…</p>
  <template v-else>
    <header class="workbench-hero">
      <div class="hero-copy">
        <div class="hero-mode"><span></span>{{ selected ? runWorkflowLabel(selected) : workflowLabel(visibleWorkflow) }}</div>
        <h1>{{ projectTitle || '软件造价评估工作台' }}</h1>
        <p>{{ project ? '查阅本轮评估、协作记录与测算依据。' : '从需求与附件出发，追踪每一项功能点、工作量与成本。' }}</p>
        <div class="hero-facts">
          <span><CircuitBoard :size="14" /><b>{{ MODEL_STAGES.length }}</b> 个模型角色</span>
          <span><GitBranch :size="14" /><b>{{ specs.length }}</b> 个流程节点</span>
          <button v-if="project" class="link-button" @click="openProject"><Brain :size="14" />项目与记忆</button>
        </div>
      </div>
      <NetworkMap :workflow="visibleWorkflow" :active-actor="activeSpec?.actor || activeSpec?.id" />
    </header>

    <div class="workspace-grid">
      <div class="workspace-main">
        <div v-if="project && project.runs.length" class="panel round-bar">
          <label for="run-selector">评估轮次</label>
          <select id="run-selector" :value="selected?.id" :disabled="loading" @change="chooseRun">
            <option v-for="(run, index) in project.runs" :key="run.id" :value="run.id">
              第 {{ project.runs.length - index }} 轮 · {{ timeLabel(run.createdAt) }} · {{ STATUS[run.status] }}
            </option>
          </select>
          <button class="button secondary small round-add" type="button" @click="focusComposer"><Send :size="14" />补充需求</button>
        </div>
        <p v-if="streamError" class="notice" role="status">{{ streamError }}</p>
        <p v-if="loading && !selected" class="muted" role="status">正在载入本轮评估…</p>

        <template v-if="selected">
          <details class="panel input-summary">
            <summary class="panel-heading">
              <strong>本轮需求</strong>
              <span class="input-summary-tail">
                <span v-if="selected.status === 'running'" :class="['tag', { 'tag-blue': selected.mode === 'live' }]">{{ modeLabel(selected.mode) }}</span>
                <ChevronDown :size="16" />
              </span>
            </summary>
            <div class="input-summary-content">
              <p v-if="selected.prompt" class="prompt-copy">{{ selected.prompt }}</p>
              <div v-if="selected.attachments.length" class="stored-files">
                <a v-for="file in selected.attachments" :key="file.id" :href="fileUrl(selected.id, file.id)" class="attachment-link" target="_blank" rel="noopener noreferrer">
                  <Image v-if="file.mime.startsWith('image/')" :size="17" /><Paperclip v-else :size="16" />{{ file.name }}
                </a>
              </div>
              <button v-if="selected.status !== 'running'" class="link-button" type="button" @click="restoreDraft">恢复本轮输入到编辑框</button>
            </div>
          </details>
          <div v-if="selected.error" class="notice danger" role="alert"><CircleAlert :size="18" /><span>{{ selected.error }}</span></div>
          <RunFeed :key="selected.id" :run="selected" :busy="isBusy" :audit-error="auditError"
            @show-report="showReport" @resume-audit="resumeAudit" />
          <Report v-if="selected.status !== 'running'" :key="selected.id" :run="selected" @add-question="addQuestion" />
        </template>

        <section ref="composer" class="panel compose-panel" aria-labelledby="compose-heading">
          <div class="panel-heading">
            <div class="panel-title"><span class="section-icon"><FileInput :size="17" /></span><h2 id="compose-heading">{{ project ? '补充需求' : '评估需求' }}</h2></div>
            <button v-if="!project" class="button secondary small" type="button" :title="DEMO.title" @click="fillExample">
              <FileText :size="15" />填入示例
            </button>
          </div>
          <form class="composer" @submit.prevent="submit" @dragover.prevent @drop.prevent="addFiles($event.dataTransfer.files)">
            <fieldset class="workflow-choice">
              <legend>{{ project ? '下一轮评估模式' : '评估模式' }}</legend>
              <div class="choice-grid">
                <label v-for="(option, value) in WORKFLOWS" :key="value" :class="['choice-card', { chosen: workflow === value }]">
                  <input type="radio" name="workflow" v-model="workflow" :value="value">
                  <component :is="value === 'debate' ? MessagesSquare : ListTree" :size="20" class="choice-icon" />
                  <span class="choice-text"><strong>{{ option.label }}</strong><small>{{ option.description }}</small></span>
                  <span class="choice-check" aria-hidden="true"><Check v-if="workflow === value" :size="11" /></span>
                </label>
              </div>
              <p v-if="workflow === 'debate'" class="muted">每次自动审计最多 {{ AUDIT_ROUNDS_PER_BATCH }} 轮，未通过时可从草案继续。</p>
            </fieldset>
            <label v-if="!project" class="field project-title-field">项目名称 <span>选填</span>
              <input v-model="title" maxlength="70" placeholder="例如 政企宽带装维工单">
            </label>
            <div class="field">
              <div class="field-heading">
                <label for="assessment-prompt">需求描述</label>
                <span class="field-count" aria-hidden="true">{{ fmt(prompt.length) }} / 12,000</span>
              </div>
              <textarea id="assessment-prompt" ref="promptInput" v-model="prompt" class="prompt-input" rows="4" maxlength="12000"
                :placeholder="project ? '补充新功能、明确排除项，或回答复核提出的问题。' : '请填写应用边界、主要功能和外部系统接口。'"
                @keydown.ctrl.enter.prevent="submit" @paste="pasteFiles"></textarea>
            </div>
            <div class="field">
              <span class="field-label">附件</span>
              <input ref="fileInput" type="file" :accept="ACCEPTED_FILES" multiple hidden @change="addFiles($event.target.files); $event.target.value = ''">
              <button class="upload-area" type="button" aria-label="添加附件" @click="fileInput?.click()">
                <Upload :size="20" />
                <span>
                  <strong>点击上传或拖入附件</strong>
                  <small>图片、PDF、Word、文本 · 最多 4 份 · 每份 5&nbsp;MB</small>
                </span>
                <span v-if="files.length" class="upload-count">{{ files.length }} / 4</span>
              </button>
              <div v-if="files.length" class="selected-files">
                <div v-for="(entry, index) in files" :key="entry.file.name + entry.file.size" class="file-chip">
                  <img v-if="entry.preview" :src="entry.preview" alt="">
                  <Paperclip v-else :size="15" />
                  <span :title="entry.file.name">{{ entry.file.name }}</span>
                  <button type="button" class="icon-button" :aria-label="'移除 ' + entry.file.name" @click="removeFile(index)"><X :size="14" /></button>
                </div>
              </div>
            </div>
            <div v-if="submitError" class="notice danger" role="alert">{{ submitError }}</div>
            <div v-if="strictNeedsApi" class="notice" role="status">请选择造价评估大模型运行严格模式。</div>
            <div v-if="mode === 'live' && !config.available.responses && !config.available.chat" class="notice">尚未配置造价评估大模型的 API 密钥。可先运行离线演示。</div>
            <div class="compose-footer">
              <div class="run-controls">
                <span id="mode-label">执行引擎</span>
                <ASegmented v-model:value="mode" :options="sources" aria-labelledby="mode-label" />
              </div>
              <AButton class="run-button" type="primary" html-type="submit" :loading="isBusy" :disabled="isBusy || strictNeedsApi || (!prompt.trim() && !files.length)">
                {{ isBusy ? '运行中' : project ? '开始下一轮' : '运行评估' }}<ArrowRight v-if="!isBusy" :size="15" />
              </AButton>
            </div>
          </form>
        </section>
      </div>

      <aside class="inspector" aria-label="评估流程与参数">
        <Workflow :config="config" :run="selected" :mode="mode" :workflow="visibleWorkflow" />
        <section class="panel params-panel">
          <div class="panel-heading">
            <div class="panel-title"><span class="section-icon parameter-icon"><SlidersHorizontal :size="16" /></span><h2>测算参数</h2></div>
            <a href="#/settings" class="link-button" aria-label="进入测算配置">配置</a>
          </div>
          <dl class="compact-params">
            <div v-for="item in PARAMETERS.filter(({ id }) => ['hoursPerFp', 'dailyRate', 'effortFactor', 'rangePercent'].includes(id))" :key="item.id">
              <dt>{{ item.label }}</dt><dd>{{ fmt(params[item.id]) }} <span>{{ item.unit }}</span></dd>
            </div>
          </dl>
          <p class="params-basis">{{ paramBasis }}</p>
        </section>
      </aside>
    </div>
  </template>

  <Dialog v-if="manage" title="项目与记忆" @close="manage = null">
    <form class="stack-form" @submit.prevent="saveProject">
      <label class="field">项目名称 <input v-model="manage.title" required maxlength="70"></label>
      <label class="check-line"><input type="checkbox" v-model="manage.useMemory">后续评估引用项目记忆与近期对话</label>
      <label class="field">已确认的项目记忆
        <textarea v-model="manage.notes" rows="6" maxlength="4000" placeholder="记录已确认的应用边界、接口责任或费用口径。"></textarea>
      </label>
      <p class="muted">后续评估最多引用本项目最近四轮已完成的需求。用当前需求明确修改旧范围。</p>
      <div v-if="manageError" class="notice danger" role="alert">{{ manageError }}</div>
      <div v-if="confirmDelete" class="notice danger" role="alert">删除项目会同时删除其全部评估记录和附件。</div>
      <div class="dialog-actions split-actions">
        <button v-if="confirmDelete" class="button danger-button" type="button" :disabled="savingProject" @click="removeProject">确认删除项目</button>
        <button v-else class="button subtle danger-text" type="button" :disabled="isBusy" @click="confirmDelete = true"><Trash2 :size="16" />删除项目</button>
        <div>
          <button class="button secondary" type="button" @click="confirmDelete ? confirmDelete = false : manage = null">取消</button>
          <button class="button primary" type="submit" :disabled="savingProject">保存项目</button>
        </div>
      </div>
    </form>
  </Dialog>
</template>
