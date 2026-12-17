<script setup lang="ts">
import { Loader2 } from '@lucide/vue'
import { computed } from 'vue'
import type { PRStackNode } from '@/services/prStack'
import { useReviewStore } from '@/stores/review'

const props = defineProps<{
  node: PRStackNode
  branched?: boolean
}>()

const review = useReviewStore()
const isOpening = computed(() => {
  const { owner, repo, number } = props.node
  return review.isLoadingPR && review.loadingPRKey === `${owner}/${repo}#${number}`
})
</script>

<template>
  <button
    type="button"
    :disabled="node.isCurrent || review.isLoadingPR"
    :aria-current="node.isCurrent ? 'true' : undefined"
    :aria-busy="isOpening"
    :title="node.isCurrent ? 'Current PR' : `Open #${node.number}: ${node.title}`"
    class="inline-flex items-center gap-1.5 rounded-lg border px-2.5 text-left text-[11px] transition-colors"
    :class="[
      branched ? 'w-44 shrink-0 py-2' : 'max-w-64 py-1',
      node.isCurrent
        ? 'border-terra-border bg-terra-soft font-semibold text-terra-text'
        : review.isLoadingPR
          ? 'cursor-not-allowed border-border bg-canvas text-ink-secondary opacity-60'
          : 'border-border bg-canvas text-ink-secondary hover:border-terra-border hover:text-ink',
    ]"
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
              ? 'bg-ochre'
              : 'bg-ink-faint'
      "
    />
    <span class="min-w-0" :class="branched ? 'block' : 'flex items-center gap-1.5'">
      <span class="shrink-0 font-mono">#{{ node.number }}</span>
      <span v-if="branched && node.isCurrent" class="ml-1 text-[9.5px] uppercase tracking-wide opacity-80">Current PR</span>
      <span :class="branched ? 'block wrap-anywhere' : 'truncate'">{{ node.title }}</span>
      <span v-if="!branched && node.isCurrent" class="shrink-0 text-[9.5px] uppercase tracking-wide opacity-80">(this)</span>
    </span>
  </button>
</template>
