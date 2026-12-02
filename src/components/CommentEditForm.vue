<script setup lang="ts">
import { Loader2 } from '@lucide/vue'
import { ref, watch } from 'vue'
import { formatShortcut } from '@/services/shortcuts'
import MarkdownEditor from './MarkdownEditor.vue'

const props = withDefaults(
  defineProps<{
    initialBody: string
    saving?: boolean
    rows?: number
    saveLabel?: string
  }>(),
  {
    saving: false,
    rows: 3,
    saveLabel: 'Save',
  },
)

const emit = defineEmits<{
  save: [body: string]
  cancel: []
}>()

const body = ref('')
const modEnter = formatShortcut('Mod+Enter')

watch(
  () => props.initialBody,
  (next) => {
    body.value = next
  },
  { immediate: true },
)

function handleSave() {
  if (!body.value.trim() || props.saving) return
  emit('save', body.value)
}
</script>

<template>
  <MarkdownEditor
    v-model="body"
    :rows="rows"
    autofocus
    @submit="handleSave"
    @cancel="emit('cancel')"
  >
    <template #footer>
      <div class="flex items-center justify-between gap-2">
        <span class="text-[10.5px] text-ink-faint">{{ modEnter }} to save · Esc to cancel</span>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="rounded-lg border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary hover:bg-canvas-elevated"
            @click="emit('cancel')"
          >
            Cancel
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-lg bg-terra px-3 py-1 text-[11px] font-semibold text-white hover:bg-terra-hover disabled:opacity-40"
            :disabled="saving || !body.trim()"
            :aria-busy="saving"
            @click="handleSave"
          >
            <Loader2 v-if="saving" class="h-3 w-3 animate-spin" />
            <span>{{ saveLabel }}</span>
          </button>
        </div>
      </div>
    </template>
  </MarkdownEditor>
</template>
