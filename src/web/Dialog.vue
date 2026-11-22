<script setup>
import { nextTick, onMounted, ref, useId } from 'vue';
import { X } from '@lucide/vue';

defineProps({ title: { type: String, required: true }, wide: Boolean });
const emit = defineEmits(['close']);
const dialog = ref(null);
const titleId = useId();
onMounted(async () => {
  await nextTick();
  dialog.value?.showModal();
});
</script>

<template>
  <dialog ref="dialog" :class="['dialog', { wide }]" :aria-labelledby="titleId" @cancel.prevent="emit('close')">
    <div class="dialog-head">
      <h2 :id="titleId">{{ title }}</h2>
      <button class="icon-button" type="button" aria-label="关闭" @click="emit('close')"><X :size="20" /></button>
    </div>
    <div class="dialog-body"><slot /></div>
  </dialog>
</template>
