<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { isMacPlatform, isModKey } from '@/services/shortcuts'
import { getContextualShortcutHints } from '@/services/shortcutsBar'
import { useReviewStore } from '@/stores/review'
import UpdateIndicator from './UpdateIndicator.vue'

const emit = defineEmits<{
  (e: 'openCheatsheet'): void
}>()

const review = useReviewStore()
const isMac = isMacPlatform()
const pulsingHintId = ref<string | null>(null)
let pulseTimer: ReturnType<typeof setTimeout> | null = null

const hints = computed(() =>
  getContextualShortcutHints({
    hasPR: Boolean(review.pr),
    activeView: review.activeView,
    stepCount: review.tourSteps.length,
    currentStepIndex: review.currentStepIndex,
    hasUnreviewedSteps: review.reviewedCount < review.tourSteps.length,
    currentStepReviewed: review.currentStep
      ? review.isStepReviewed(review.currentStep.file.path)
      : false,
    isMac,
  }),
)

function normalizeKeyForHint(e: KeyboardEvent): string | null {
  if (isModKey(e) && e.key.toLowerCase() === 'k') return isMac ? '⌘K' : 'Ctrl+K'
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  if (e.key === 'ArrowLeft') return '←'
  if (e.key === 'ArrowRight') return '→'
  if (e.key === 'ArrowUp') return '↑'
  if (e.key === 'ArrowDown') return '↓'
  if (e.key.length === 1) return e.key.toUpperCase()
  return e.key
}

function handleWindowKeydown(e: KeyboardEvent) {
  const target = e.target
  if (target instanceof HTMLElement) {
    const tag = target.tagName.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || target.isContentEditable) return
  }
  const normalized = normalizeKeyForHint(e)
  if (!normalized) return

  const matched =
    normalized === '?'
      ? 'cheatsheet'
      : hints.value.find((h) => h.enabled && h.keys.some((k) => k.toUpperCase() === normalized.toUpperCase()))?.id
  if (!matched) return

  pulsingHintId.value = matched
  if (pulseTimer) clearTimeout(pulseTimer)
  pulseTimer = setTimeout(() => {
    pulsingHintId.value = null
  }, 240)
}

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown)
})

onBeforeUnmount(() => {
  if (pulseTimer) clearTimeout(pulseTimer)
  window.removeEventListener('keydown', handleWindowKeydown)
})
</script>

<template>
  <footer
    class="flex h-7 shrink-0 items-center justify-between gap-4 overflow-hidden border-t border-border bg-canvas-subtle px-4 text-[11px] text-ink-muted"
  >
    <div class="flex min-w-0 flex-1 items-center gap-4 overflow-x-auto whitespace-nowrap no-scrollbar">
      <span
        v-for="hint in hints"
        :key="hint.id"
        class="inline-flex items-center gap-1 transition-all duration-150"
        :class="[
          hint.enabled ? 'opacity-100' : 'opacity-35',
          pulsingHintId === hint.id ? 'text-terra-text' : '',
        ]"
        :aria-disabled="!hint.enabled || undefined"
        :title="hint.disabledReason"
      >
        <template v-for="(key, idx) in hint.keys" :key="key">
          <span v-if="idx > 0" class="text-ink-faint">/</span>
          <kbd
            class="rounded border px-1 font-mono transition-all duration-150"
            :class="
              pulsingHintId === hint.id
                ? 'scale-110 border-terra-border bg-terra-soft text-terra-text'
                : 'border-border bg-canvas text-ink-secondary'
            "
          >
            {{ key }}
          </kbd>
        </template>
        <span>{{ hint.label }}</span>
      </span>
    </div>
    <div class="flex shrink-0 items-center gap-3">
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
        title="Show all keyboard shortcuts (?)"
        @click="emit('openCheatsheet')"
      >
        <kbd
          class="rounded border px-1 font-mono transition-all duration-150"
          :class="
            pulsingHintId === 'cheatsheet'
              ? 'scale-110 border-terra-border bg-terra-soft text-terra-text'
              : 'border-border bg-canvas text-ink-secondary'
          "
        >?</kbd>
        <span class="hidden sm:inline">Shortcuts</span>
      </button>
      <UpdateIndicator class="hidden shrink-0 sm:inline-flex" />
    </div>
  </footer>
</template>
