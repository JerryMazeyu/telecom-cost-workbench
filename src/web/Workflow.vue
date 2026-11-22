<script setup>
import { computed } from 'vue';
import { Check, ChevronDown, CircleAlert, GitBranch, LoaderCircle, Minus } from '@lucide/vue';
import { ACTORS, stagesFor, stagesForRun, STATUS } from '../domain.js';
import { seconds } from './api.js';
import { agentIcons } from './agent-icons.js';

const props = defineProps({ config: Object, run: Object, mode: String, workflow: String });
const display = computed(() => (props.run ? stagesForRun(props.run) : stagesFor(props.workflow)).map((spec) => {
  const state = props.run?.stages.find(({ id }) => id === spec.id);
  const actor = spec.actor || spec.id;
  const agent = state?.agent || props.config.agents[actor];
  const mode = props.run?.mode || props.mode;
  return { ...spec, ...state, actor, engine: spec.model ? (mode === 'live' ? agent?.model : '离线规则') : '本地程序' };
}));
const done = computed(() => display.value.filter(({ status }) => status === 'completed' || status === 'skipped').length);
const arrangement = computed(() => {
  if ((props.run?.workflow || props.workflow) !== 'debate') return '串行编排';
  return !props.run || props.run.audit ? '双 Agent 审计' : '交叉质询';
});
</script>

<template>
  <section class="panel workflow-panel">
    <div class="panel-heading">
      <div class="panel-title"><span class="section-icon topology-icon"><GitBranch :size="17" /></span><h2>协作流程</h2></div>
      <span v-if="run" :class="['tag', 'status-' + run.status]">{{ STATUS[run.status] }}</span>
      <span v-else class="idle-label"><i></i>待启动</span>
    </div>
    <div class="workflow-progress"><span>{{ arrangement }}</span><b>{{ done }} / {{ display.length }}</b>
      <div class="stage-meter" aria-hidden="true"><i v-for="s in display" :key="s.id" :class="'meter-' + (s.status || 'pending')"></i></div>
    </div>
    <ol class="pipeline" aria-label="评估执行过程">
      <li v-for="step in display" :key="step.id" :class="['pipeline-step', 'role-' + step.actor, 'step-' + (step.status || 'idle')]"
        :aria-current="step.status === 'running' ? 'step' : undefined">
        <span class="step-icon" aria-hidden="true">
          <Check v-if="step.status === 'completed'" :size="14" />
          <LoaderCircle v-else-if="step.status === 'running'" :size="14" class="spin" />
          <CircleAlert v-else-if="['failed', 'interrupted'].includes(step.status)" :size="14" />
          <Minus v-else-if="step.status === 'skipped'" :size="13" />
          <component v-else :is="agentIcons[step.actor]" :size="15" />
        </span>
        <div class="step-body">
          <div class="step-name">
            <strong>{{ step.label }}</strong>
            <span v-if="step.status && step.status !== 'pending'" class="step-state">{{ STATUS[step.status] }}</span>
          </div>
          <div class="step-meta">
            <span class="step-engine" :title="step.skill">{{ step.actorLabel || ACTORS[step.actor] }} · {{ step.engine }}</span>
            <span v-if="step.elapsedMs != null">{{ seconds(step.elapsedMs) }}</span>
          </div>
          <details v-if="step.summary" class="step-details">
            <summary>执行详情 <ChevronDown :size="12" /></summary>
            <p>{{ step.summary }}</p>
            <small>{{ step.skill }}</small>
            <small v-if="step.requestId" class="request-id" :title="step.requestId">请求 {{ step.requestId }}</small>
          </details>
        </div>
      </li>
    </ol>
  </section>
</template>
