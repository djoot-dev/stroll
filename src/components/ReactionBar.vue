<script setup lang="ts">
import { SmilePlus } from '@lucide/vue'
import { ref } from 'vue'
import { useReviewStore } from '@/stores/review'
import type { ReactionContent, ReactionGroup } from '@/types/pr'

const props = defineProps<{
  subjectId: string
  reactions?: ReactionGroup[]
}>()

const review = useReviewStore()
const pickerOpen = ref(false)
const isUpdating = ref(false)
const hoveredContent = ref<ReactionContent | null>(null)
const poppedContent = ref<ReactionContent | null>(null)
let popTimer: ReturnType<typeof setTimeout> | null = null

const REACTION_OPTIONS: Array<{ content: ReactionContent; emoji: string; label: string }> = [
  { content: 'THUMBS_UP', emoji: '👍', label: '+1' },
  { content: 'THUMBS_DOWN', emoji: '👎', label: '-1' },
  { content: 'LAUGH', emoji: '😄', label: 'Laugh' },
  { content: 'HOORAY', emoji: '🎉', label: 'Hooray' },
  { content: 'CONFUSED', emoji: '😕', label: 'Confused' },
  { content: 'HEART', emoji: '❤️', label: 'Heart' },
  { content: 'ROCKET', emoji: '🚀', label: 'Rocket' },
  { content: 'EYES', emoji: '👀', label: 'Eyes' },
]

function emojiFor(content: ReactionContent): string {
  return REACTION_OPTIONS.find((r) => r.content === content)?.emoji ?? '👍'
}

function formatReactors(reaction: ReactionGroup): string {
  const names = reaction.reactors?.filter(Boolean) ?? []
  if (names.length > 0) {
    const remaining = Math.max(0, reaction.count - names.length)
    if (remaining > 0) {
      return `${names.join(', ')}, and ${remaining} more`
    }
    if (names.length === 1) return names[0]!
    if (names.length === 2) return `${names[0]} and ${names[1]}`
    return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
  }

  if (reaction.viewerHasReacted) {
    if (reaction.count <= 1) return 'You'
    const others = reaction.count - 1
    return `You and ${others} ${others === 1 ? 'other' : 'others'}`
  }

  return `${reaction.count} ${reaction.count === 1 ? 'person' : 'people'}`
}

function clearHover(content: ReactionContent) {
  if (hoveredContent.value === content) {
    hoveredContent.value = null
  }
}

function togglePicker() {
  pickerOpen.value = !pickerOpen.value
  hoveredContent.value = null
}

async function handleToggle(content: ReactionContent) {
  if (isUpdating.value) return
  isUpdating.value = true
  pickerOpen.value = false
  try {
    await review.toggleCommentReaction(props.subjectId, content)
    poppedContent.value = content
    if (popTimer) clearTimeout(popTimer)
    popTimer = setTimeout(() => {
      poppedContent.value = null
    }, 260)
  } catch {
    // Store reverts optimistic update on error
  } finally {
    isUpdating.value = false
  }
}
</script>

<template>
  <div class="relative flex flex-wrap items-center gap-1.5 pt-1">
    <div
      v-for="reaction in reactions ?? []"
      :key="reaction.content"
      class="relative inline-flex"
    >
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-all active:scale-[0.93]"
        :class="[
          reaction.viewerHasReacted
            ? 'border-terra-border bg-terra-soft text-terra-text'
            : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated',
          poppedContent === reaction.content ? 'animate-check-pop' : '',
        ]"
        :disabled="isUpdating"
        :aria-busy="isUpdating"
        @mouseenter="hoveredContent = reaction.content"
        @mouseleave="clearHover(reaction.content)"
        @focus="hoveredContent = reaction.content"
        @blur="clearHover(reaction.content)"
        @click="handleToggle(reaction.content)"
      >
        <span>{{ emojiFor(reaction.content) }}</span>
        <span class="font-mono text-[10.5px]">{{ reaction.count }}</span>
      </button>

      <div
        v-if="hoveredContent === reaction.content && !pickerOpen"
        role="tooltip"
        class="animate-pop-in pointer-events-none absolute left-0 bottom-full z-30 mb-1.5 w-max max-w-60 rounded-xl border border-border bg-canvas-subtle px-2.5 py-1.5 text-[11px] leading-snug text-ink-secondary shadow-lg"
      >
        <span class="mr-1">{{ emojiFor(reaction.content) }}</span>
        <span class="font-medium text-ink">{{ formatReactors(reaction) }}</span>
        <span> reacted</span>
      </div>
    </div>

    <div class="relative">
      <button
        type="button"
        title="Add reaction"
        class="inline-flex h-6 w-6 items-center justify-center rounded-full border border-border-muted bg-canvas text-ink-muted transition-colors hover:border-border hover:bg-canvas-elevated hover:text-ink"
        @click="togglePicker"
      >
        <SmilePlus class="h-3 w-3" />
      </button>

      <div
        v-if="pickerOpen"
        class="animate-pop-in absolute left-0 bottom-full z-20 mb-1.5 flex items-center gap-0.5 rounded-xl border border-border bg-canvas-subtle p-1 shadow-lg"
      >
        <button
          v-for="opt in REACTION_OPTIONS"
          :key="opt.content"
          type="button"
          :title="opt.label"
          class="flex h-7 w-7 items-center justify-center rounded-lg text-sm transition-colors hover:bg-canvas-elevated"
          @click="handleToggle(opt.content)"
        >
          {{ opt.emoji }}
        </button>
      </div>
    </div>
  </div>
</template>
