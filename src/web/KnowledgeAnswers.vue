<script setup>
import { computed, ref } from 'vue';
import { knowledgeLink, request } from './api.js';

const props = defineProps({ config: { type: Object, required: true } });
const canUseModel = computed(() => props.config.available[props.config.agents.scope?.protocol]);
const turnList = ref([]);
const question = ref('');
const mode = ref('local');
const busy = ref(false);
const error = ref('');
const citation = (turn, id) => turn.hits.find((hit) => hit.id === id);
const sourceLink = (source) => knowledgeLink(source.knowledgeId, source.materialId, source.page, source.digest);

async function ask() {
  const text = question.value.trim();
  if (!text || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const earlier = turnList.value.slice(-5).map((turn) => ({
      question: turn.question,
      summary: turn.conclusions.map(({ text }) => text).join('\n').slice(0, 900),
    }));
    const result = await request('/knowledge/ask', {
      method: 'POST', body: { question: text, mode: mode.value, earlier },
    });
    turnList.value.push({ question: text, mode: mode.value, ...result });
    question.value = '';
  } catch (problem) {
    error.value = problem.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <header class="page-header">
    <div><h1>造价知识问答</h1><p>查询造价口径、功能点规则和参考资料。</p></div>
    <button type="button" class="button secondary" :disabled="busy || !turnList.length" @click="turnList = []; error = ''">新对话</button>
  </header>
  <section v-for="(turn, i) in turnList" :key="i" class="panel qa-turn">
    <h2>{{ turn.question }}</h2>
    <p v-if="!turn.conclusions.length" class="muted">当前资料中没有可核对的答案。</p>
    <ul v-else class="qa-conclusions">
      <li v-for="(answer, j) in turn.conclusions" :key="j">
        <p>{{ answer.text }}</p>
        <a class="link-button" :href="sourceLink(citation(turn, answer.sourceId))" target="_blank" rel="noopener">
          [{{ answer.sourceId }}] {{ citation(turn, answer.sourceId).title }} · {{ citation(turn, answer.sourceId).locator }}
        </a>
        <blockquote v-if="answer.quote !== answer.text" class="muted">{{ answer.quote }}</blockquote>
      </li>
    </ul>
    <details v-if="turn.relations.length">
      <summary>查看相关知识关系</summary>
      <ul>
        <li v-for="(edge, j) in turn.relations" :key="j">
          {{ edge.subject }} · {{ edge.relation }} · {{ edge.object }}
          <a class="link-button" :href="sourceLink(citation(turn, edge.sourceId))" target="_blank" rel="noopener">[{{ edge.sourceId }}]</a>
        </li>
      </ul>
    </details>
  </section>
  <form class="panel qa-turn" @submit.prevent="ask">
    <label for="knowledge-question">问题</label>
    <textarea id="knowledge-question" v-model="question" class="prompt-input" maxlength="640" rows="3"
      placeholder="例如，高层功能点估算中的外部查询如何计数？" :disabled="busy" @keydown.ctrl.enter.prevent="ask" />
    <div class="page-actions">
      <select v-model="mode" aria-label="问答方式" :disabled="busy">
        <option value="local">本地摘录</option>
        <option value="live" :disabled="!canUseModel">智谱 API 综合回答</option>
      </select>
      <button class="button primary" type="submit" :disabled="busy || !question.trim()">{{ busy ? '正在检索…' : '提问' }}</button>
    </div>
    <p v-if="mode === 'live'" class="muted">智谱 API 会收到问题、相关前文和命中的资料片段。</p>
    <p v-if="error" class="notice danger" role="alert">{{ error }}</p>
  </form>
</template>
