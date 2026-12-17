<script setup lang="ts">
import { ArrowRight, CheckCircle2, Info, Sparkles, X } from '@lucide/vue'
import { computed } from 'vue'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore, type ToastItem, type ToastTone } from '@/stores/toast'

const toast = useToastStore()
const review = useReviewStore()
const settings = useSettingsStore()

const bottomOffsetClass = computed(() => {
  if (review.screen === 'review' && settings.showShortcutsBar && !review.zenMode) {
    return 'bottom-11'
  }
  return 'bottom-4'
})

function toneClasses(tone: ToastTone): string {
  switch (tone) {
    case 'pine':
      return 'border-pine-border bg-canvas-subtle text-ink'
    case 'terra':
      return 'border-terra-border bg-canvas-subtle text-ink'
    case 'ochre':
      return 'border-ochre-border bg-canvas-subtle text-ink'
    default:
      return 'border-border bg-canvas-subtle text-ink'
  }
}

function iconClasses(tone: ToastTone): string {
  switch (tone) {
    case 'pine':
      return 'text-pine-text'
    case 'terra':
      return 'text-terra-text'
    case 'ochre':
      return 'text-ochre-text'
    default:
      return 'text-ink-muted'
  }
}

function runAction(item: ToastItem) {
  item.action?.onClick()
  toast.dismiss(item.id)
}
</script>

<template>
  <div
    v-if="toast.toasts.length > 0"
    aria-live="polite"
    aria-atomic="false"
    class="pointer-events-none fixed right-4 z-[60] flex flex-col items-end gap-2 transition-all duration-200"
    :class="bottomOffsetClass"
  >
    <TransitionGroup name="toast-pop">
      <div
        v-for="item in toast.toasts"
        :key="item.id"
        role="status"
        class="stroll-elevated pointer-events-auto flex max-w-sm items-center gap-2 rounded-xl border px-3 py-2 text-xs shadow-md backdrop-blur-md"
        :class="toneClasses(item.tone)"
      >
        <CheckCircle2
          v-if="item.tone === 'pine'"
          class="animate-check-pop h-3.5 w-3.5 shrink-0"
          :class="iconClasses(item.tone)"
        />
        <Sparkles
          v-else-if="item.tone === 'terra'"
          class="h-3.5 w-3.5 shrink-0"
          :class="iconClasses(item.tone)"
        />
        <Info
          v-else
          class="h-3.5 w-3.5 shrink-0"
          :class="iconClasses(item.tone)"
        />

        <span class="min-w-0 font-medium text-ink">{{ item.message }}</span>

        <button
          v-if="item.action"
          type="button"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-terra-border bg-terra-soft px-2 py-0.5 text-[11px] font-semibold text-terra-text transition-all hover:bg-terra hover:text-white active:scale-[0.97]"
          @click="runAction(item)"
        >
          <span>{{ item.action.label }}</span>
          <ArrowRight class="h-3 w-3" />
        </button>

        <button
          type="button"
          aria-label="Dismiss notification"
          title="Dismiss"
          class="shrink-0 rounded-md p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
          @click="toast.dismiss(item.id)"
        >
          <X class="h-3 w-3" />
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>
