<script setup>
import { computed, ref, watch } from 'vue';
import { ChevronLeft, ChevronRight, Database, Download, ExternalLink, LoaderCircle, ScanLine } from '@lucide/vue';
import { fmt, knowledgeLink, materialPath, request, safeLink, vectorIndexLink } from './api.js';

const props = defineProps({ route: Object, config: Object });
const entry = ref(null);
const material = ref(null);
const page = ref(null);
const loading = ref(false);
const imageError = ref(false);
const error = ref('');
const actionError = ref('');
const working = ref('');
let version = 0;

const routePage = computed(() => props.route.referencePage);
const base = computed(() => material.value ? materialPath(entry.value.id, material.value.id) : '');
const original = computed(() => safeLink(material.value?.sourceUrl || entry.value?.source));
const imageUrl = computed(() => page.value && base.value ? '/api' + base.value + '/pages/' + page.value.page + '/image' : '');
const slide = computed(() => ['ppt', 'pptx'].includes(material.value?.format));
const vision = computed(() => props.config.agents?.vision);
const canAnalyze = computed(() => page.value && page.value.preview !== 'text');
const canIndex = computed(() => Boolean(page.value));

async function load() {
  const revision = ++version;
  const { projectId: id, runId: fileId, referencePage: number } = props.route;
  loading.value = true;
  page.value = null;
  imageError.value = false;
  error.value = '';
  actionError.value = '';
  if (entry.value?.id !== id) {
    entry.value = null;
    material.value = null;
  }
  try {
    const document = entry.value || await request('/knowledge/' + encodeURIComponent(id));
    if (revision !== version) return;
    entry.value = document;
    material.value = fileId ? document.materials.find((file) => file.id === fileId) : document.materials[0];
    if (!material.value && fileId) throw new Error('此原件已无法打开。');
    if (material.value) {
      const result = await request(materialPath(id, material.value.id) + '/pages/' + number);
      if (revision === version) page.value = result;
    }
  } catch (problem) {
    if (revision === version) error.value = problem.message;
  } finally {
    if (revision === version) loading.value = false;
  }
}
watch(() => [props.route.projectId, props.route.runId, props.route.referencePage], load, { immediate: true });

function selectMaterial(event) {
  window.location.hash = knowledgeLink(entry.value.id, event.target.value, 1);
}

function goTo(number) {
  if (!page.value || !Number.isInteger(number) || number < 1 || number > page.value.pages || number === page.value.page) return;
  window.location.hash = knowledgeLink(entry.value.id, material.value.id, number);
}

function jump(event) {
  const number = Number(event.target.value);
  if (number < 1 || number > page.value.pages || !Number.isInteger(number)) {
    event.target.value = page.value.page;
    return;
  }
  goTo(number);
}

async function runAction(action) {
  if (working.value || !page.value) return;
  const revision = version;
  const path = action === 'index' ? base.value + '/index' : base.value + '/pages/' + page.value.page + '/analyze';
  working.value = action;
  actionError.value = '';
  try {
    const result = await request(path, { method: 'POST' });
    if (revision === version) {
      page.value = { ...page.value, ...result };
      if (result.indexWarning) actionError.value = result.indexWarning;
    }
  } catch (problem) {
    if (revision === version) actionError.value = problem.message;
  } finally {
    working.value = '';
  }
}
</script>

<template>
  <p v-if="loading && !entry" class="muted" role="status">正在载入资料…</p>
  <p v-else-if="!entry && error" class="notice danger" role="alert">{{ error }} <a href="#/knowledge">返回知识库</a></p>
  <template v-if="entry">
    <div class="page-heading reference-heading">
      <div>
        <a href="#/knowledge" class="link-button reference-back"><ChevronLeft :size="15" />返回知识库</a>
        <h1>{{ entry.title }}</h1>
        <p>{{ entry.kind }}<template v-if="entry.locator"> · {{ entry.locator }}</template><template v-if="material"> · {{ material.origin }}</template></p>
      </div>
      <a v-if="original" class="button secondary" :href="original" target="_blank" rel="noopener noreferrer">
        <ExternalLink :size="15" />打开原始出处
      </a>
    </div>

    <p v-if="route.referenceDigest && page && route.referenceDigest !== page.digest" class="notice" role="status">
      当前原件已更新。历史报告仍保留当时引用的文字片段。
    </p>
    <div v-if="entry.materials.length" class="reference-grid">
      <section class="panel reader-panel" aria-labelledby="reader-title">
        <div class="panel-heading">
          <h2 id="reader-title">原件预览</h2>
          <a v-if="material" class="button secondary small" :href="'/api' + base + '/file'"><Download :size="15" />下载原件</a>
        </div>
        <div class="reader-toolbar">
          <label class="field">
            资料文件
            <select :value="material?.id" :title="material?.name" @change="selectMaterial">
              <option v-for="file in entry.materials" :key="file.id" :value="file.id">{{ file.name }}</option>
            </select>
          </label>
          <div v-if="page" class="reference-pager" role="group" :aria-label="slide ? '幻灯片页码' : '页码'">
            <button class="icon-button" type="button" :disabled="page.page <= 1 || loading" aria-label="上一页" @click="goTo(page.page - 1)"><ChevronLeft :size="18" /></button>
            <label class="page-number">
              <span class="sr-only">跳转页码</span>
              <input type="number" min="1" :max="page.pages" :value="routePage" @change="jump" @keydown.enter.prevent="jump">
            </label>
            <span class="muted">/ {{ page.pages }} {{ slide ? '张' : '页' }}</span>
            <button class="icon-button" type="button" :disabled="page.page >= page.pages || loading" aria-label="下一页" @click="goTo(page.page + 1)"><ChevronRight :size="18" /></button>
          </div>
        </div>
        <div v-if="loading" class="reader-loading" role="status"><LoaderCircle class="spin" :size="20" />正在读取原件…</div>
        <p v-else-if="error" class="notice danger reader-notice" role="alert">{{ error }}</p>
        <div v-else-if="page?.preview === 'text'" class="reader-text">{{ page.text }}</div>
        <div v-else-if="page" class="reader-image">
          <p v-if="imageError" class="notice danger" role="alert">暂时无法显示本页图像，可下载原件。</p>
          <a v-else :href="imageUrl" target="_blank" rel="noopener noreferrer" title="打开大图">
            <img :key="imageUrl" :src="imageUrl" :alt="material.name + ' · 第 ' + page.page + (slide ? ' 张幻灯片' : ' 页')" @error="imageError = true">
          </a>
        </div>
      </section>

      <aside class="reader-side" aria-label="解析与索引">
        <section class="panel">
          <div class="panel-heading"><h2>向量索引</h2><a v-if="page?.chunks" class="link-button" :href="vectorIndexLink(entry.id)">查看入库片段</a></div>
          <div class="reader-block">
            <p v-if="page?.index" class="muted">{{ fmt(page.chunks) }} 个片段。共 {{ fmt(page.index.pages) }} 页，提取原生文字 {{ fmt(page.index.textPages) }} 页，OCR 识别 {{ fmt(page.index.ocrPages) }} 页，图文解读 {{ fmt(page.analyses) }} 页。</p>
            <p v-else-if="page?.chunks" class="muted">已收录本原件的图文解读。</p>
            <p v-else-if="page" class="muted">本原件待建立向量索引。</p>
            <button v-if="canIndex" class="button secondary" type="button" :disabled="Boolean(working)" @click="runAction('index')">
              <LoaderCircle v-if="working === 'index'" class="spin" :size="16" /><Database v-else :size="16" />
              {{ working === 'index' ? '正在提取并向量化…' : page.index ? '重建正文索引' : '提取正文并建立索引' }}
            </button>
            <p v-if="!canIndex && canAnalyze && !page.chunks" class="muted">图片原件可通过下方图文解读生成检索片段。</p>
          </div>
        </section>

        <section v-if="page" class="panel">
          <div class="panel-heading"><h2>本页图文解读</h2></div>
          <div class="reader-block">
            <div v-if="canAnalyze" class="reader-analysis-action">
              <button class="button primary" type="button" :disabled="Boolean(working)" @click="runAction('analyze')">
                <LoaderCircle v-if="working === 'analyze'" class="spin" :size="16" /><ScanLine v-else :size="16" />
                {{ working === 'analyze' ? '正在解读…' : page.interpretation ? '重新解读本页' : '解读本页' }}
              </button>
              <small v-if="vision?.model" class="muted">发送本页给 {{ vision.model }}</small>
            </div>
            <div v-if="page.interpretation" class="reader-analysis">
              <p class="muted">{{ page.interpretation.model }} · {{ page.interpretation.indexed ? '已加入向量索引，待人工核对' : '已保存解读' }}</p>
              <p>{{ page.interpretation.summary }}</p>
              <dl v-for="(observation, i) in page.interpretation.observations" :key="i" class="reader-observation">
                <dt>{{ observation.finding }}</dt><dd>原页依据 · {{ observation.evidence }}</dd>
              </dl>
              <ul v-if="page.interpretation.limitations.length" class="muted">
                <li v-for="limitation in page.interpretation.limitations" :key="limitation">{{ limitation }}</li>
              </ul>
            </div>
            <p v-else-if="!canAnalyze" class="muted">该附件提供文本预览。</p>
          </div>
        </section>

        <p v-if="actionError" class="notice danger" role="alert">{{ actionError }}</p>
        <details v-if="page && page.preview === 'pdf'" class="panel reader-details">
          <summary class="panel-heading"><strong>{{ page.ocr ? '本页 OCR 文字 · 待核对' : '本页提取文字' }}</strong><ChevronRight :size="16" /></summary>
          <div class="reader-block reader-page-text">{{ page.text || '本页未识别到文字层。' }}</div>
        </details>
        <details v-if="entry.content" class="panel reader-details" :open="Boolean(error)">
          <summary class="panel-heading"><strong>知识摘要</strong><ChevronRight :size="16" /></summary>
          <div class="reader-block reader-page-text">{{ entry.content }}</div>
        </details>
      </aside>
    </div>

    <section v-else class="panel">
      <div class="panel-heading"><h2>知识正文</h2></div>
      <div class="reader-text">{{ entry.content }}</div>
    </section>
  </template>
</template>
