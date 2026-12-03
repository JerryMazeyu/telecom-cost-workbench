<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Activity, BookOpen, ChevronRight, ClipboardList, Cpu, Database, Folder, Layers, LayoutDashboard, MessageCircle, Pencil, Plus, SlidersHorizontal } from '@lucide/vue';
import { Breadcrumb as ABreadcrumb, BreadcrumbItem as ABreadcrumbItem, Button as AButton, ConfigProvider as AConfigProvider, theme } from 'ant-design-vue';
import { request, workbenchLink } from './api.js';
import Dialog from './Dialog.vue';
import Workspace from './Workspace.vue';
import History from './History.vue';
import Knowledge from './Knowledge.vue';
import ReferenceReader from './ReferenceReader.vue';
import Settings from './Settings.vue';
import VectorIndex from './VectorIndex.vue';
import KnowledgeAnswers from './KnowledgeAnswers.vue';
import Risk from './Risk.vue';

const menus = [
  { id: 'workspace', label: '评估工作台', icon: LayoutDashboard },
  { id: 'history', label: '评估记录', icon: ClipboardList },
  { id: 'knowledge', label: '知识库', icon: BookOpen },
  { id: 'answers', label: '知识问答', icon: MessageCircle },
  { id: 'vectors', label: '向量库', icon: Database },
  { id: 'risk', label: '历史风险', icon: Activity },
  { id: 'settings', label: '系统配置', icon: SlidersHorizontal },
];

const consoleTheme = {
  algorithm: theme.darkAlgorithm,
  token: {
    colorPrimary: '#9078ff', colorBgBase: '#10131f', colorBgContainer: '#1a1e2e',
    colorBgElevated: '#24293c', colorText: '#eef1ff', colorTextSecondary: '#a4b0c7',
    colorBorder: '#39415a', colorSuccess: '#54dabb', borderRadius: 7,
    fontFamily: '"Inter", "Segoe UI", "Microsoft YaHei", sans-serif',
  },
  components: {
    Segmented: { itemSelectedBg: '#3c345d', itemSelectedColor: '#f2edff', trackBg: '#101421' },
    Button: { primaryShadow: 'none' },
  },
};

function locationRoute() {
  const [page, projectId, runId, referencePage, referenceDigest] = window.location.hash.replace(/^#\/?/, '').split('/');
  return { page: menus.some(({ id }) => id === page) ? page : 'workspace', projectId: projectId || '',
    runId: runId || '', referencePage: Number(referencePage) || 1, referenceDigest: referenceDigest || '' };
}

const route = ref(locationRoute());
const config = ref(null);
const projects = ref([]);
const projectTitles = computed(() => new Map(projects.value.map(({ id, title }) => [id, title])));
const error = ref('');
const newDraft = ref(0);
const renameTarget = ref(null);
const renameTitle = ref('');
const renaming = ref(false);
const renameError = ref('');
let projectsVersion = 0;

function onNavigation() {
  const previous = route.value;
  route.value = locationRoute();
  if (previous.page !== route.value.page || previous.projectId !== route.value.projectId) window.scrollTo(0, 0);
}

async function loadProjects() {
  const version = ++projectsVersion;
  try {
    const result = await request('/projects');
    if (version === projectsVersion) projects.value = result;
  } catch (problem) {
    if (version === projectsVersion) error.value = problem.message;
  }
}

function openRename(project) {
  renameTarget.value = project;
  renameTitle.value = project.title;
  renameError.value = '';
}

function closeRename() {
  if (!renaming.value) renameTarget.value = null;
}

async function saveRename() {
  const title = renameTitle.value.trim();
  if (!title || renaming.value) return;
  renaming.value = true;
  renameError.value = '';
  try {
    const updated = await request('/projects/' + encodeURIComponent(renameTarget.value.id), {
      method: 'PATCH', body: { title },
    });
    projects.value = projects.value.map((project) => project.id === updated.id
      ? { ...project, title: updated.title, updatedAt: updated.updatedAt }
      : project);
    renameTarget.value = null;
    void loadProjects();
  } catch (problem) {
    renameError.value = problem.message;
  } finally {
    renaming.value = false;
  }
}

async function bootstrap() {
  error.value = '';
  try {
    config.value = await request('/config');
    await loadProjects();
  } catch (problem) {
    error.value = problem.message;
  }
}

function newAssessment() {
  newDraft.value += 1;
  window.location.hash = workbenchLink();
  window.scrollTo(0, 0);
}

onMounted(() => {
  window.addEventListener('hashchange', onNavigation);
  void bootstrap();
});
onBeforeUnmount(() => window.removeEventListener('hashchange', onNavigation));
</script>

<template>
  <AConfigProvider :theme="consoleTheme">
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#/workspace">
        <span class="brand-icon"><Layers :size="23" :stroke-width="2.2" /></span>
        <span class="brand-type"><strong>电信造价</strong><small>Telecost Studio</small></span>
      </a>

      <AButton class="new-button" type="primary" @click="newAssessment"><Plus :size="16" />新建评估</AButton>

      <nav class="nav-list" aria-label="系统导航">
        <a v-for="item in menus" :key="item.id"
          :class="['nav-link', { active: route.page === item.id }]"
          :href="'#/' + item.id" :aria-current="route.page === item.id ? 'page' : undefined">
          <component :is="item.icon" :size="18" />
          <span>{{ item.label }}</span>
        </a>
      </nav>

      <div class="recent">
        <div class="recent-heading">最近项目</div>
        <p v-if="!projects.length" class="recent-empty">暂无项目</p>
        <div v-for="project in projects.slice(0, 6)" :key="project.id" class="recent-row">
          <a :href="workbenchLink(project.id)"
            :class="['recent-link', { current: route.projectId === project.id && route.page === 'workspace' }]" :title="project.title">
            <Folder :size="15" /><span>{{ project.title }}</span>
          </a>
          <button class="icon-button recent-rename" type="button" :aria-label="'重命名项目 ' + project.title" title="重命名" @click="openRename(project)">
            <Pencil :size="14" />
          </button>
        </div>
      </div>
      <a v-if="config" href="#/settings" class="side-engine">
        <span class="engine-symbol"><Cpu :size="17" /></span>
        <span><strong>模型服务</strong><small>{{ config.available.chat || config.available.responses ? '造价评估大模型已配置' : '离线引擎可用' }}</small></span>
        <ChevronRight :size="14" />
      </a>
    </aside>

    <div class="app-body">
      <header class="topbar">
        <ABreadcrumb class="console-crumb" aria-label="当前位置">
          <template #separator><ChevronRight :size="12" /></template>
          <ABreadcrumbItem><a href="#/workspace">工作空间</a></ABreadcrumbItem>
          <ABreadcrumbItem v-if="route.page === 'knowledge' && route.projectId"><a href="#/knowledge">知识库</a></ABreadcrumbItem>
          <ABreadcrumbItem>{{ route.page === 'knowledge' && route.projectId ? '资料详情' : menus.find(({ id }) => id === route.page).label }}</ABreadcrumbItem>
        </ABreadcrumb>
        <span class="service-status"><Activity :size="14" /><span>{{ error ? '连接异常' : config ? '本地服务在线' : '正在连接' }}</span><i :class="['service-dot', { offline: error || !config }]"></i></span>
      </header>

      <main class="main" id="main">
        <div v-if="error" class="notice danger" role="alert">{{ error }} <button class="link-button" @click="bootstrap">重新连接</button></div>
        <template v-if="config">
          <Workspace v-if="route.page === 'workspace'" :route="route" :config="config" :new-draft="newDraft"
            :project-title="projectTitles.get(route.projectId)" @refresh="loadProjects" />
          <History v-else-if="route.page === 'history'" :project-titles="projectTitles" />
          <ReferenceReader v-else-if="route.page === 'knowledge' && route.projectId" :route="route" :config="config" />
          <Knowledge v-else-if="route.page === 'knowledge'" />
          <KnowledgeAnswers v-else-if="route.page === 'answers'" :config="config" />
          <VectorIndex v-else-if="route.page === 'vectors'" :knowledge-id="route.projectId" />
          <Risk v-else-if="route.page === 'risk'" />
          <Settings v-else :config="config" @save="config = $event" />
        </template>
        <p v-else-if="!error" class="muted" role="status">正在载入工作台…</p>
      </main>
    </div>
  </div>

  <Dialog v-if="renameTarget" title="重命名项目" @close="closeRename">
    <form class="stack-form" @submit.prevent="saveRename">
      <label class="field">项目名称
        <input v-model="renameTitle" required maxlength="70" autofocus :disabled="renaming">
      </label>
      <p v-if="renameError" class="notice danger" role="alert">{{ renameError }}</p>
      <div class="dialog-actions">
        <button class="button secondary" type="button" :disabled="renaming" @click="closeRename">取消</button>
        <button class="button primary" type="submit" :disabled="renaming || !renameTitle.trim()">{{ renaming ? '保存中…' : '保存' }}</button>
      </div>
    </form>
  </Dialog>
  </AConfigProvider>
</template>
