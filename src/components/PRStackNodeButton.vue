<script setup lang="ts">
import { CornerDownRight, GitBranch, Loader2 } from '@lucide/vue'
import { computed, onBeforeUnmount, ref } from 'vue'
import type { PRStackNode } from '@/services/prStack'
import { useReviewStore } from '@/stores/review'

const props = defineProps<{
  node: PRStackNode
  branched?: boolean
}>()

const review = useReviewStore()
const buttonRef = ref<HTMLButtonElement | null>(null)
const isHovered = ref(false)
const tooltipStyle = ref<{ top: string; left: string; transform?: string }>({ top: '0px', left: '0px' })

const isOpening = computed(() => {
  const { owner, repo, number } = props.node
  return review.isLoadingPR && review.loadingPRKey === `${owner}/${repo}#${number}`
})

const ciLabel = computed(() => {
  switch (props.node.ciState) {
    case 'SUCCESS':
      return 'CI passing'
    case 'FAILURE':
    case 'ERROR':
      return 'CI failing'
    case 'PENDING':
      return 'CI pending'
    default:
      return null
  }
})

const stateLabel = computed(() => {
  if (props.node.isDraft) return 'Draft'
  if (props.node.state === 'MERGED') return 'Merged'
  if (props.node.state === 'CLOSED') return 'Closed'
  return 'Open'
})

const reviewLabel = computed(() => {
  switch (props.node.reviewDecision) {
    case 'APPROVED':
      return 'Approved'
    case 'CHANGES_REQUESTED':
      return 'Changes requested'
    case 'REVIEW_REQUIRED':
      return 'Review required'
    default:
      return null
  }
})

function updateTooltipPosition() {
  const el = buttonRef.value
  if (!el || typeof el.getBoundingClientRect !== 'function') return
  const rect = el.getBoundingClientRect()
  const popoverWidth = 320
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 768
  const clampedLeft = Math.max(12, Math.min(rect.left, viewportWidth - popoverWidth - 12))
  const placeAbove = rect.bottom + 180 > viewportHeight && rect.top > 180
  const top = placeAbove ? rect.top - 8 : rect.bottom + 6
  tooltipStyle.value = {
    top: `${top}px`,
    left: `${clampedLeft}px`,
    transform: placeAbove ? 'translateY(-100%)' : undefined,
  }
}

function showTooltip() {
  updateTooltipPosition()
  isHovered.value = true
}

function hideTooltip() {
  isHovered.value = false
}

onBeforeUnmount(() => {
  isHovered.value = false
})
</script>

<template>
  <button
    ref="buttonRef"
    type="button"
    :disabled="node.isCurrent || review.isLoadingPR"
    :aria-current="node.isCurrent ? 'true' : undefined"
    :aria-busy="isOpening"
    :aria-label="
      !node.isCurrent
        ? `Open #${node.number}: ${node.title}`
        : `Current PR #${node.number}: ${node.title}`
    "
    class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-left text-[11px] transition-colors"
    :class="
      node.isCurrent
        ? 'border-terra-border bg-terra-soft font-semibold text-terra-text'
        : review.isLoadingPR
          ? 'cursor-not-allowed border-border bg-canvas text-ink-secondary opacity-60'
          : 'border-border bg-canvas text-ink-secondary hover:border-terra-border hover:text-ink'
    "
    @mouseenter="showTooltip"
    @mouseleave="hideTooltip"
    @focus="showTooltip"
    @blur="hideTooltip"
    @click="review.openStackPR(node)"
  >
    <Loader2
      v-if="isOpening"
      class="h-3 w-3 shrink-0 animate-spin text-terra"
    />
    <span
      v-else
      class="h-1.5 w-1.5 shrink-0 rounded-full"
      :class="
        node.ciState === 'SUCCESS'
          ? 'bg-pine'
          : node.ciState === 'FAILURE' || node.ciState === 'ERROR'
            ? 'bg-crimson'
            : node.ciState === 'PENDING'
              ? 'bg-ochre-text'
              : 'bg-ink-faint'
      "
    />
    <span class="font-mono">#{{ node.number }}</span>
    <span v-if="node.isCurrent" class="text-[9.5px] uppercase tracking-wide opacity-80">(this)</span>
  </button>

  <Teleport to="body">
    <div
      v-if="isHovered"
      role="tooltip"
      :style="tooltipStyle"
      class="animate-pop-in stroll-elevated pointer-events-none fixed z-50 w-80 space-y-2 rounded-xl border border-border bg-canvas-subtle p-3 text-xs shadow-lg"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-mono font-semibold text-terra-text">#{{ node.number }}</span>
        <div class="flex flex-wrap items-center gap-1.5">
          <span
            v-if="ciLabel"
            class="inline-flex items-center gap-1 text-[10.5px] text-ink-muted"
          >
            <span
              class="h-1.5 w-1.5 rounded-full"
              :class="
                node.ciState === 'SUCCESS'
                  ? 'bg-pine'
                  : node.ciState === 'FAILURE' || node.ciState === 'ERROR'
                    ? 'bg-crimson'
                    : 'bg-ochre-text'
              "
            />
            {{ ciLabel }}
          </span>
          <span
            v-if="reviewLabel"
            class="rounded border border-border bg-canvas-elevated px-1.5 py-0.5 text-[10px] text-ink-secondary"
          >
            {{ reviewLabel }}
          </span>
          <span
            class="rounded border px-1.5 py-0.5 font-mono text-[10px]"
            :class="
              node.isDraft
                ? 'border-border bg-canvas-elevated text-ink-muted'
                : 'border-pine-border bg-pine-soft text-pine-text'
            "
          >
            {{ stateLabel }}
          </span>
        </div>
      </div>
      <p class="font-medium leading-snug text-ink">{{ node.title }}</p>
      <div class="space-y-1 rounded-lg border border-border-muted bg-canvas px-2.5 py-2 font-mono text-[10.5px]">
        <div class="flex min-w-0 items-start gap-1.5 text-ink-secondary">
          <GitBranch class="mt-0.5 h-3 w-3 shrink-0 text-ink-faint" />
          <span class="break-all">{{ node.headRefName }}</span>
        </div>
        <div class="flex min-w-0 items-start gap-1.5 pl-1 text-ink-faint">
          <CornerDownRight class="mt-0.5 h-3 w-3 shrink-0 opacity-75" />
          <span class="break-all text-ink-secondary">{{ node.baseRefName }}</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>
