<script setup lang="ts">
import { ChevronDown, ChevronRight, Filter, GitCommitHorizontal, Loader2, Sparkles } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { computeFileMaterialDelta } from '@/services/rebaseDelta'
import { useReviewStore } from '@/stores/review'
import type { PRFileCommit } from '@/types/pr'

const props = defineProps<{
  path: string
  stepIndex: number
}>()

const review = useReviewStore()
const expanded = ref(false)

watch(
  () => [props.path, props.stepIndex, review.pr?.headRefOid, review.lastReviewedCommitOid] as const,
  () => {
    void review.ensureFileCommitsForStep(props.stepIndex)
    if (review.lastReviewedCommitOid) {
      void review.ensureSinceLastReviewDelta()
    }
  },
  { immediate: true },
)

watch(
  () => props.path,
  () => {
    expanded.value = false
  },
)

const rawCommits = computed<PRFileCommit[] | null>(() => review.fileCommits[props.path] ?? null)
const isLoading = computed(() => review.fileCommitsLoading.has(props.path))

const fileDelta = computed(() =>
  computeFileMaterialDelta({
    rawCommits: rawCommits.value ?? [],
    hasBaseline: Boolean(review.lastReviewedCommitOid),
    latestReviewSubmittedAt: review.latestSubmittedReview?.submittedAt ?? null,
    deltaFile: review.sinceLastReviewDeltaFiles[props.path] ?? null,
    deltaLoaded: review.sinceLastReviewDeltaLoaded,
  }),
)

const displayCommits = computed(() =>
  fileDelta.value.hasBaseline && fileDelta.value.sinceReviewCommits.length > 0
    ? fileDelta.value.sinceReviewCommits
    : fileDelta.value.materialCommits,
)

const latest = computed(() => displayCommits.value[0] ?? null)
const moreCount = computed(() => Math.max(0, displayCommits.value.length - 1))
const sinceReviewOids = computed(
  () => new Set(fileDelta.value.sinceReviewCommits.map((c) => c.oid)),
)
const isDeltaFiltered = computed(() => review.commitFilter === 'since-last-review')

function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return ''
  const diffMs = Date.now() - ts
  if (diffMs < 60_000) return 'just now'
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return new Date(ts).toLocaleDateString()
}

function toggleDeltaFilter(): void {
  void review.setCommitFilter(isDeltaFiltered.value ? 'all' : 'since-last-review')
}

function retryLoad(): void {
  void review.ensureFileCommitsForStep(props.stepIndex)
  if (review.lastReviewedCommitOid) {
    void review.ensureSinceLastReviewDelta()
  }
}
</script>

<template>
  <div class="space-y-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2.5">
      <div class="min-w-0 flex-1 basis-72 text-[11px]">
        <!-- Rebase-aware material delta summary when a prior submitted review exists -->
        <div
          v-if="fileDelta.hasBaseline"
          class="flex min-w-0 items-center gap-2"
        >
          <div
            v-if="review.sinceLastReviewDeltaLoading && !fileDelta.deltaLoaded"
            class="flex items-center gap-1.5 text-[11px] text-ink-faint"
          >
            <Loader2 class="h-3 w-3 animate-spin" />
            <span>Computing delta since last review…</span>
          </div>
          <template v-else>
            <button
              type="button"
              :aria-expanded="expanded"
              data-testid="delta-summary-toggle"
              class="group flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden rounded-md text-left text-ink-muted transition-colors hover:text-ink"
              :title="expanded ? 'Hide material delta details' : 'Show material delta since last submitted review'"
              @click="expanded = !expanded"
            >
              <Sparkles
                v-if="fileDelta.deltaFile"
                class="h-3.5 w-3.5 shrink-0 text-ochre-text"
              />
              <GitCommitHorizontal
                v-else
                class="h-3.5 w-3.5 shrink-0 text-ink-faint"
              />
              <template v-if="fileDelta.deltaFile">
                <span class="shrink-0 text-[10.5px] font-medium text-ochre-text">
                  Delta since review:
                </span>
                <span class="shrink-0 font-mono text-[10.5px]">
                  <span class="text-diff-add-text">+{{ fileDelta.deltaFile.additions }}</span>
                  <span class="mx-0.5 text-ink-faint">/</span>
                  <span class="text-diff-del-text">-{{ fileDelta.deltaFile.deletions }}</span>
                </span>
                <span
                  v-if="latest"
                  class="min-w-0 truncate font-medium text-ink-secondary group-hover:text-ink"
                >
                  {{ latest.messageHeadline }}
                </span>
                <span
                  v-if="moreCount > 0"
                  class="shrink-0 rounded-full border border-border bg-canvas px-1.5 font-mono text-[10px] text-ink-muted"
                >
                  +{{ moreCount }}
                </span>
              </template>
              <template v-else>
                <span class="min-w-0 truncate text-[10.5px] text-ink-muted">
                  No material delta since last review
                </span>
              </template>
              <span
                v-if="fileDelta.noiseFilteredCount > 0"
                data-testid="noise-filtered-badge"
                class="hidden shrink-0 rounded-full border border-border-muted bg-canvas px-1.5 text-[10px] text-ink-faint sm:inline"
                title="Merge and rebase-only commits filtered out"
              >
                {{ fileDelta.noiseFilteredCount }} noise filtered
              </span>
              <ChevronDown v-if="expanded" class="h-3 w-3 shrink-0 text-ink-faint" />
              <ChevronRight v-else class="h-3 w-3 shrink-0 text-ink-faint" />
            </button>

            <button
              v-if="fileDelta.deltaFile || isDeltaFiltered"
              type="button"
              data-testid="delta-filter-toggle"
              class="inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors"
              :class="
                isDeltaFiltered
                  ? 'border-ochre-border bg-ochre-soft text-ochre-text hover:bg-ochre/15'
                  : 'border-border text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              :title="
                isDeltaFiltered
                  ? 'Showing material delta since last review. Click to show full PR.'
                  : 'Filter PR tour to material delta since last submitted review'
              "
              @click="toggleDeltaFilter"
            >
              <Filter class="h-2.5 w-2.5" />
              <span>{{ isDeltaFiltered ? 'Delta filtered ×' : 'Filter delta' }}</span>
            </button>
          </template>
        </div>

        <!-- First-time review (no prior submitted review baseline): noise-filtered material commits -->
        <div v-else-if="latest" class="flex min-w-0 items-center gap-2">
          <button
            type="button"
            :aria-expanded="expanded"
            data-testid="delta-summary-toggle"
            class="group flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden rounded-md text-left text-ink-muted transition-colors hover:text-ink"
            :title="expanded ? 'Hide material commits for this file' : 'Show material commits for this file'"
            @click="expanded = !expanded"
          >
            <GitCommitHorizontal class="h-3.5 w-3.5 shrink-0 text-ink-faint" />
            <span class="shrink-0 text-[10.5px] text-ink-faint">Material commits:</span>
            <code class="shrink-0 rounded bg-canvas-elevated px-1 py-px font-mono text-[10.5px] text-terra-text">
              {{ latest.shortOid }}
            </code>
            <span class="min-w-0 truncate font-medium text-ink-secondary group-hover:text-ink">
              {{ latest.messageHeadline }}
            </span>
            <span class="hidden shrink-0 text-ink-faint sm:inline">
              · {{ latest.authorName }} · {{ formatRelativeTime(latest.committedDate) }}
            </span>
            <span
              v-if="moreCount > 0"
              class="shrink-0 rounded-full border border-border bg-canvas px-1.5 font-mono text-[10px] text-ink-muted"
            >
              +{{ moreCount }}
            </span>
            <span
              v-if="fileDelta.noiseFilteredCount > 0"
              data-testid="noise-filtered-badge"
              class="hidden shrink-0 rounded-full border border-border-muted bg-canvas px-1.5 text-[10px] text-ink-faint sm:inline"
              title="Merge and rebase-only commits filtered out"
            >
              {{ fileDelta.noiseFilteredCount }} noise filtered
            </span>
            <ChevronDown v-if="expanded" class="h-3 w-3 shrink-0 text-ink-faint" />
            <ChevronRight v-else class="h-3 w-3 shrink-0 text-ink-faint" />
          </button>
        </div>

        <div
          v-else-if="rawCommits && rawCommits.length > 0 && fileDelta.noiseFilteredCount > 0"
          class="flex items-center gap-1.5 text-[11px] text-ink-faint"
        >
          <GitCommitHorizontal class="h-3.5 w-3.5 shrink-0" />
          <span>No material changes ({{ fileDelta.noiseFilteredCount }} merge/rebase commits filtered)</span>
        </div>

        <div v-else-if="isLoading" class="flex items-center gap-1.5 text-[11px] text-ink-faint">
          <Loader2 class="h-3 w-3 animate-spin" />
          Loading commits…
        </div>
        <div
          v-else-if="review.fileCommitsError && !rawCommits"
          class="flex items-center gap-2 text-[11px] text-ink-faint"
        >
          <span :title="review.fileCommitsError">Couldn't load commits for this file.</span>
          <button
            type="button"
            class="font-medium text-terra-text hover:underline"
            @click="retryLoad"
          >
            Retry
          </button>
        </div>
      </div>

      <slot name="actions" />
    </div>

    <div
      v-if="expanded && (fileDelta.hasBaseline || fileDelta.materialCommits.length > 0)"
      class="overflow-hidden rounded-xl border border-border-muted bg-canvas text-[11px]"
    >
      <div
        v-if="fileDelta.hasBaseline"
        class="flex flex-wrap items-center justify-between gap-2 border-b border-border-muted bg-canvas-subtle px-3 py-2"
      >
        <div class="flex min-w-0 items-center gap-2">
          <span class="font-medium text-ink-secondary">
            {{
              fileDelta.deltaFile
                ? 'Material delta since your last submitted review'
                : 'No material changes since your last submitted review'
            }}
          </span>
          <span
            v-if="fileDelta.deltaFile"
            class="font-mono text-[10.5px]"
          >
            <span class="text-diff-add-text">+{{ fileDelta.deltaFile.additions }}</span>
            <span class="mx-0.5 text-ink-faint">/</span>
            <span class="text-diff-del-text">-{{ fileDelta.deltaFile.deletions }}</span>
          </span>
          <span
            v-if="fileDelta.noiseFilteredCount > 0"
            class="text-[10.5px] text-ink-faint"
          >
            · {{ fileDelta.noiseFilteredCount }} merge/rebase noise filtered
          </span>
        </div>
        <button
          v-if="fileDelta.deltaFile || isDeltaFiltered"
          type="button"
          class="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors"
          :class="
            isDeltaFiltered
              ? 'border-ochre-border bg-ochre-soft text-ochre-text'
              : 'border-border text-ink-muted hover:bg-canvas-elevated hover:text-ink'
          "
          @click="toggleDeltaFilter"
        >
          <Filter class="h-2.5 w-2.5" />
          {{ isDeltaFiltered ? 'Showing delta (reset)' : 'Filter tour to delta' }}
        </button>
      </div>

      <ul v-if="fileDelta.materialCommits.length > 0" class="divide-y divide-border-muted">
        <li
          v-for="commit in fileDelta.materialCommits"
          :key="commit.oid"
          data-testid="material-commit-row"
          class="space-y-1 px-3 py-2"
        >
          <div class="flex min-w-0 items-center gap-2">
            <code class="shrink-0 rounded bg-canvas-elevated px-1 py-px font-mono text-[10.5px] text-terra-text">
              {{ commit.shortOid }}
            </code>
            <span
              v-if="fileDelta.hasBaseline"
              class="shrink-0 rounded border px-1 py-px font-mono text-[9.5px] uppercase"
              :class="
                sinceReviewOids.has(commit.oid)
                  ? 'border-ochre-border bg-ochre-soft text-ochre-text'
                  : 'border-border-muted bg-canvas-subtle text-ink-faint'
              "
            >
              {{ sinceReviewOids.has(commit.oid) ? 'since review' : fileDelta.isRebaseOnly ? 'rebased' : 'reviewed' }}
            </span>
            <span class="min-w-0 flex-1 truncate font-medium text-ink" :title="commit.messageHeadline">
              {{ commit.messageHeadline }}
            </span>
            <span class="hidden shrink-0 text-ink-faint sm:inline">
              {{ commit.authorName }} · {{ formatRelativeTime(commit.committedDate) }}
            </span>
          </div>
          <p
            v-if="commit.messageBody.trim()"
            class="whitespace-pre-wrap break-words pl-0.5 font-mono text-[10.5px] leading-relaxed text-ink-muted"
          >{{ commit.messageBody.trim() }}</p>
        </li>
      </ul>
    </div>
  </div>
</template>
