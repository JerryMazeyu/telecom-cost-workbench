<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { fmt, request } from './api.js';

const fields = { functionPoints: '功能点', plannedDays: '计划人天', plannedCost: '计划成本（元）' };
const model = ref(null);
const job = ref(null);
const file = ref(null);
const busy = ref(false);
const predicting = ref(false);
const result = ref(null);
const error = ref('');
const input = ref({ functionPoints: '', plannedDays: '', plannedCost: '' });
const template = 'data:text/csv;charset=utf-8,projectId%2CfunctionPoints%2CplannedDays%2CplannedCost%2CactualCost%0A';
let timer;
let disposed = false;

async function load() {
  try {
    const data = await request('/risk/status');
    model.value = data.model;
    job.value = data.importJob;
    if (!disposed && ['receiving', 'training'].includes(job.value?.state)) timer = setTimeout(load, 800);
  } catch (problem) {
    error.value = problem.message;
  }
}
onMounted(load);
onBeforeUnmount(() => { disposed = true; clearTimeout(timer); });

async function upload() {
  if (!file.value || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const response = await fetch('/api/risk/import', { method: 'POST',
      headers: { 'Content-Type': 'text/csv' }, body: file.value });
    const reply = await response.json();
    if (!response.ok) throw new Error(reply.error);
    job.value = reply;
    file.value = null;
    result.value = null;
    await load();
  } catch (problem) {
    error.value = problem.message;
  } finally {
    busy.value = false;
  }
}

async function predict() {
  predicting.value = true;
  result.value = null;
  error.value = '';
  try {
    result.value = await request('/risk/predict', { method: 'POST',
      body: Object.fromEntries(Object.keys(fields).map((key) => [key, Number(input.value[key])])) });
  } catch (problem) {
    error.value = problem.message;
  } finally {
    predicting.value = false;
  }
}
</script>

<template>
  <header class="page-header">
    <div><h1>历史项目超支预测</h1><p>导入已结项项目，以实际成本超过计划成本作为超支标签。</p></div>
    <a class="button secondary" :href="template" download="历史项目模板.csv">下载 CSV 模板</a>
  </header>
  <form class="panel qa-turn" @submit.prevent="upload">
    <h2>训练数据</h2>
    <label for="risk-file">UTF-8 CSV，最大 128 MB，超支和未超支项目各至少 5 条</label>
    <input id="risk-file" type="file" accept=".csv,text/csv" @change="file = $event.target.files[0] || null">
    <button class="button primary" type="submit" :disabled="!file || busy || ['receiving', 'training'].includes(job?.state)">导入并训练</button>
    <p v-if="busy || ['receiving', 'training'].includes(job?.state)" role="status">正在接收或训练，可继续使用工作台。</p>
    <p v-if="job?.state === 'failed'" class="notice danger" role="alert">{{ job.error }}</p>
    <p v-if="model">模型 {{ model.id }}，未超支 {{ fmt(model.counts[0]) }} 条，超支 {{ fmt(model.counts[1]) }} 条。</p>
    <p v-if="model?.validation.count" class="muted">
      留出验证 {{ fmt(model.validation.count) }} 条，Brier 分数 {{ model.validation.brier.toFixed(4) }}，历史基线
      {{ model.validation.baselineBrier.toFixed(4) }}，另有 {{ fmt(model.validation.outsideCount) }} 条超出训练范围。
    </p>
    <p v-else-if="model" class="muted">当前样本不足以给出有效的留出验证结果。</p>
  </form>
  <form class="panel qa-turn" @submit.prevent="predict">
    <h2>估计超支概率</h2>
    <div class="risk-inputs">
      <label v-for="(label, key) in fields" :key="key">
        {{ label }}
        <input v-model="input[key]" required type="number" min="0.01" max="1000000000000" step="any">
      </label>
    </div>
    <button class="button primary" type="submit" :disabled="predicting || !model">预测</button>
    <p v-if="result?.probability === null" role="status">超出训练数据范围，无法估计（{{ result.outside.map((key) => fields[key]).join('、') }}）。</p>
    <p v-else-if="result" role="status">估计超支概率 {{ fmt(result.probability * 100) }}%，历史超支率 {{ fmt(result.baseRate * 100) }}%。</p>
  </form>
  <p v-if="error" class="notice danger" role="alert">{{ error }}</p>
</template>
