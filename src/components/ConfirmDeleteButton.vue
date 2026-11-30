<script setup lang="ts">
import { Loader2, Trash2 } from '@lucide/vue'
import { ref } from 'vue'

withDefaults(
  defineProps<{
    confirmLabel?: string
    title?: string
    ariaLabel?: string
    deleting?: boolean
    buttonLabel?: string
  }>(),
  {
    confirmLabel: 'Delete?',
    title: 'Delete comment',
    ariaLabel: 'Delete comment',
    deleting: false,
    buttonLabel: '',
  },
)

const emit = defineEmits<{
  confirm: []
}>()

const confirming = ref(false)

function handleConfirm() {
  confirming.value = false
  emit('confirm')
}
</script>

<template>
  <template v-if="confirming">
    <span class="text-[10.5px] text-crimson-text">{{ confirmLabel }}</span>
    <button
      type="button"
      class="rounded bg-crimson px-1.5 py-0.5 text-[10px] font-semibold text-white hover:opacity-90 disabled:opacity-40"
      :disabled="deleting"
      @click.stop="handleConfirm"
    >
      Confirm
    </button>
    <button
      type="button"
      class="rounded border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink-secondary hover:bg-canvas-elevated"
      @click.stop="confirming = false"
    >
      Cancel
    </button>
  </template>
  <button
    v-else
    type="button"
    :title="title"
    :aria-label="ariaLabel"
    class="inline-flex items-center gap-1 rounded p-0.5 text-ink-faint transition-colors hover:bg-crimson-soft hover:text-crimson-text disabled:opacity-40"
    :disabled="deleting"
    :aria-busy="deleting"
    @click.stop="confirming = true"
  >
    <Loader2 v-if="deleting" class="h-3 w-3 animate-spin" />
    <Trash2 v-else class="h-3 w-3" />
    <span v-if="buttonLabel">{{ buttonLabel }}</span>
  </button>
</template>
