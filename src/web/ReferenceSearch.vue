<script setup>
import { ref } from 'vue';
import { ArrowUpRight, LoaderCircle, Search } from '@lucide/vue';
import Dialog from './Dialog.vue';
import { knowledgeLink, request } from './api.js';

const emit = defineEmits(['close']);
const query = ref('');
const result = ref(null);
const error = ref('');
const busy = ref(false);

async function find() {
  if (!query.value.trim() || busy.value) return;
  busy.value = true;
  result.value = null;
  error.value = '';
  try {
    result.value = await request('/knowledge/search', { method: 'POST', body: { query: query.value } });
  } catch (problem) {
    error.value = problem.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Dialog title="资料检索" wide @close="emit('close')">
    <form class="reference-search-form" @submit.prevent="find">
      <input v-model="query" maxlength="640" aria-label="检索问题" placeholder="例如 电信软件开发生产率和上海开发人月费率">
      <button class="button primary" type="submit" :disabled="busy || !query.trim()">
        <LoaderCircle v-if="busy" class="spin" :size="16" /><Search v-else :size="16" />检索
      </button>
    </form>
    <p v-if="error" class="notice danger" role="alert">{{ error }}</p>
    <div v-if="result" class="reference-hits">
      <p class="muted" role="status">找到 {{ result.hits.length }} 个资料片段<span v-if="result.vectorAvailable"> · {{ result.model }}</span></p>
      <p v-if="!result.hits.length" class="muted">可打开已启用的资料并建立索引。</p>
      <a v-for="hit in result.hits" :key="hit.id"
        class="reference-hit" :href="knowledgeLink(hit.knowledgeId, hit.materialId, hit.page, hit.digest)">
        <div class="reference-hit-title"><strong>{{ hit.title }}</strong><ArrowUpRight :size="16" /></div>
        <small>{{ hit.locator }} · {{ hit.methods.join('、') }}</small>
        <p>{{ hit.text }}</p>
      </a>
    </div>
  </Dialog>
</template>
