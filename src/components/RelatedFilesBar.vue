<script setup lang="ts">
import { ArrowDownLeft, ArrowRightLeft, ArrowUpRight, Check } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import {
  buildRelatedFiles,
  sliceRelatedFiles,
  type RelatedFileItem,
} from '@/services/relatedFiles'
import { useReviewStore } from '@/stores/review'
import type { TourStep } from '@/types/pr'

const MAX_VISIBLE_PILLS = 5

const props = defineProps<{
  step: TourStep
}>()

const review = useReviewStore()
const expanded = ref(false)

watch(
  () => props.step.file.path,
  () => {
    expanded.value = false
  },
)

const groups = computed(() =>
  buildRelatedFiles(props.step, review.tourSteps, (path) => review.isStepReviewed(path)),
)

const visible = computed(() =>
  sliceRelatedFiles(groups.value, MAX_VISIBLE_PILLS, expanded.value),
)

const showExpandToggle = computed(() => groups.value.totalCount > MAX_VISIBLE_PILLS)

function itemTooltip(item: RelatedFileItem): string {
  const rel =
    item.relation === 'test'
      ? 'Paired test'
      : item.relation === 'impl'
        ? 'Paired implementation'
        : item.relation === 'dependent'
          ? 'Used by'
          : 'Imports'
  const reviewedSuffix = item.isReviewed ? ' · Reviewed' : ''
  return `${rel}: ${item.path} (Step ${item.stepNumber}${reviewedSuffix})`
}
</script>

<template>
  <div
    v-if="groups.totalCount > 0"
    data-testid="related-files-bar"
    class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]"
  >
    <!-- Paired test / implementation -->
    <div v-if="visible.paired.length > 0" class="flex flex-wrap items-center gap-1.5">
      <span class="inline-flex items-center gap-1 text-[10.5px] font-medium text-ink-faint">
        <ArrowRightLeft class="h-3 w-3 text-pine-text" />
        <span>{{ visible.paired[0].relation === 'test' ? 'Test' : 'Impl' }}</span>
      </span>
      <button
        v-for="item in visible.paired"
        :key="item.path"
        type="button"
        :title="itemTooltip(item)"
        data-testid="related-file-pill"
        :data-relation="item.relation"
        class="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-pine-border/75 bg-pine-soft/60 px-2 py-0.5 font-mono text-[10.5px] text-pine-text transition-colors hover:border-pine-border hover:bg-pine-soft"
        @click="review.goToFile(item.path)"
      >
        <span class="truncate">{{ item.label }}</span>
        <Check v-if="item.isReviewed" class="h-2.5 w-2.5 shrink-0 opacity-80" />
      </button>
    </div>

    <!-- Downstream callers (Used by) -->
    <div v-if="visible.dependents.length > 0" class="flex flex-wrap items-center gap-1.5">
      <span class="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-ink-faint">
        <ArrowUpRight class="h-3 w-3" />
        <span>Used by</span>
      </span>
      <button
        v-for="item in visible.dependents"
        :key="item.path"
        type="button"
        :title="itemTooltip(item)"
        data-testid="related-file-pill"
        :data-relation="item.relation"
        class="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-border bg-canvas px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary transition-colors hover:border-terra-border hover:bg-terra-soft/50 hover:text-terra-text"
        @click="review.goToFile(item.path)"
      >
        <span class="truncate">{{ item.label }}</span>
        <Check v-if="item.isReviewed" class="h-2.5 w-2.5 shrink-0 text-pine-text" />
      </button>
    </div>

    <!-- Upstream imports -->
    <div v-if="visible.dependencies.length > 0" class="flex flex-wrap items-center gap-1.5">
      <span class="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-ink-faint">
        <ArrowDownLeft class="h-3 w-3" />
        <span>Imports</span>
      </span>
      <button
        v-for="item in visible.dependencies"
        :key="item.path"
        type="button"
        :title="itemTooltip(item)"
        data-testid="related-file-pill"
        :data-relation="item.relation"
        class="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-border bg-canvas px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary transition-colors hover:border-terra-border hover:bg-terra-soft/50 hover:text-terra-text"
        @click="review.goToFile(item.path)"
      >
        <span class="truncate">{{ item.label }}</span>
        <Check v-if="item.isReviewed" class="h-2.5 w-2.5 shrink-0 text-pine-text" />
      </button>
    </div>

    <!-- Expand / collapse overflow -->
    <button
      v-if="showExpandToggle"
      type="button"
      data-testid="related-files-toggle"
      class="inline-flex items-center rounded-md border border-border/80 bg-canvas-elevated/60 px-2 py-0.5 font-sans text-[10.5px] font-medium text-ink-muted transition-colors hover:border-border hover:bg-canvas-elevated hover:text-ink"
      @click="expanded = !expanded"
    >
      {{ expanded ? 'Show less' : `+${visible.hiddenCount} more` }}
    </button>
  </div>
</template>
