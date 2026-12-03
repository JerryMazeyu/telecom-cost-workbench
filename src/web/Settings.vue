<script setup>
import { ref, watch } from 'vue';
import { Check, LoaderCircle, Plug, Save } from '@lucide/vue';
import { modeLabel, MODEL_STAGES, PARAMETERS, PROTOCOLS, STAGES, stagesFor } from '../domain.js';
import { request, seconds } from './api.js';

const props = defineProps({ config: Object });
const emit = defineEmits(['save']);
const draft = ref(null);
const error = ref('');
const success = ref('');
const saving = ref(false);
const checking = ref('');
const results = ref({});
const skills = [...STAGES, ...stagesFor('debate').filter((stage) => !STAGES.some(({ id }) => id === stage.id))];

watch(() => props.config, (config) => {
  draft.value = JSON.parse(JSON.stringify(config));
}, { immediate: true });

async function save() {
  error.value = '';
  success.value = '';
  saving.value = true;
  try {
    const result = await request('/config', { method: 'PUT', body: draft.value });
    emit('save', result);
    success.value = '配置已保存，将用于后续评估。';
  } catch (problem) {
    error.value = problem.message;
  } finally {
    saving.value = false;
  }
}

async function check(id) {
  checking.value = id;
  results.value[id] = null;
  try {
    const agent = draft.value.agents[id];
    const result = await request('/config/check', { method: 'POST', body: { stage: id, agent } });
    results.value[id] = { ok: true, text: `${result.model} 测试通过 · ${seconds(result.elapsedMs)}` };
  } catch (problem) {
    results.value[id] = { ok: false, text: problem.message };
  } finally {
    checking.value = '';
  }
}
</script>

<template>
  <form id="settings-form" class="settings" @submit.prevent="save">
    <div class="page-heading">
      <div><h1>系统配置</h1><p>分配 Agent 模型、设置测算口径并测试连接。</p></div>
      <button class="button primary" type="submit" :disabled="saving"><Save :size="17" />保存配置</button>
    </div>
    <p v-if="error" class="notice danger" role="alert">{{ error }}</p>
    <p v-if="success" class="notice success" role="status"><Check :size="17" />{{ success }}</p>

    <section class="panel settings-panel">
      <div class="panel-heading">
        <h2>Agent 模型</h2>
        <span :class="['tag', config.available.responses || config.available.chat ? 'status-completed' : '']">
          {{ config.available.responses || config.available.chat ? '服务端凭据已加载' : '未配置服务端凭据' }}
        </span>
      </div>
      <div class="settings-body">
        <p class="muted settings-help">使用造价评估大模型时，参与评估的需求、图像和检索片段会发往对应模型。连接测试使用固定测试资料。</p>
        <div v-for="stage in MODEL_STAGES" :key="stage.id" class="agent-row">
          <div class="agent-title"><h3>{{ stage.label }}</h3><small>{{ stage.skill }}</small>
            <small v-if="stage.id === 'sizing' || stage.id === 'review'" class="agent-role">严格模式 · {{ stage.id === 'sizing' ? '方案 Agent' : '审计 Agent' }}</small>
          </div>
          <label class="field">接口
            <select v-model="draft.agents[stage.id].protocol" :disabled="checking === stage.id" @change="results[stage.id] = null" :aria-label="stage.label + '接口'">
              <option v-for="(protocol, id) in PROTOCOLS" :key="id" :value="id">{{ protocol.label }}</option>
            </select>
          </label>
          <label class="field">模型名称
            <input v-model="draft.agents[stage.id].model" :list="'models-' + stage.id" required maxlength="64"
              :aria-label="stage.label + '模型'" :disabled="checking === stage.id" @input="results[stage.id] = null">
            <datalist :id="'models-' + stage.id">
              <option v-for="model in config.catalog[stage.id === 'vision' ? 'vision' : 'text']" :key="model" :value="model"></option>
            </datalist>
          </label>
          <button class="button secondary test-button" type="button" :disabled="Boolean(checking)" @click="check(stage.id)"
            :aria-label="'测试' + stage.label + '模型'">
            <LoaderCircle v-if="checking === stage.id" :size="15" class="spin" /><Plug v-else :size="15" />{{ checking === stage.id ? '测试中' : '测试连接' }}
          </button>
          <p v-if="results[stage.id]" :class="['agent-result', results[stage.id].ok ? 'success-text' : 'danger-text']" role="status">{{ results[stage.id].text }}</p>
        </div>
        <label class="field default-mode-field">默认执行引擎
          <select v-model="draft.defaultMode"><option value="live">{{ modeLabel('live') }}</option><option value="demo">{{ modeLabel('demo') }}</option></select>
        </label>
      </div>
    </section>

    <section class="panel settings-panel">
      <div class="panel-heading"><h2>测算参数</h2></div>
      <div class="settings-body">
        <p class="muted settings-help">原型初始参数用于模拟。请在应用于实际项目时填写采用的生产率、费率和来源。</p>
        <div class="parameter-grid">
          <label v-for="item in PARAMETERS" :key="item.id" class="field">{{ item.label }}
            <span class="unit-input">
              <input v-model.number="draft.parameters[item.id]" type="number" :min="item.min" :max="item.max" :step="item.step" required>
              <span>{{ item.unit }}</span>
            </span>
          </label>
        </div>
        <label class="field parameter-basis-field">参数依据
          <textarea v-model="draft.parameterBasis" rows="3" maxlength="500" placeholder="例如 采用某项目群已确认的历史工时与人天费率。"></textarea>
        </label>
      </div>
    </section>

    <section class="panel settings-panel">
      <div class="panel-heading"><h2>已启用技能</h2></div>
      <div class="skills-list">
        <div v-for="stage in skills" :key="stage.id"><strong>{{ stage.skill }}</strong><p>{{ stage.desc }}</p></div>
      </div>
    </section>
  </form>
</template>
