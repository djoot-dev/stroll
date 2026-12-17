<script setup lang="ts">
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Columns2,
  Copy,
  ExternalLink,
  Link2,
  MessageSquare,
  MessageSquarePlus,
  Rows2,
  Search,
} from '@lucide/vue'
import { computed, onBeforeUnmount, ref } from 'vue'
import { openFileInEditor } from '@/services/native'
import { isLockfile, LAYER_META } from '@/services/readingOrder'
import { buildGitHubPermalink } from '@/services/suggestions'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import type { TourStep } from '@/types/pr'
import FileCommitsBar from './FileCommitsBar.vue'
import RelatedFilesBar from './RelatedFilesBar.vue'

const props = defineProps<{
  step: TourStep
  isGeneratedStep: boolean
  isHeaderScrolledOut: boolean
  activeLineNumber: number | null
  activeComposerLine: number | null
  isFileSearchOpen: boolean
  fileComposerOpen: boolean
  commentPulloutOpen: boolean
  totalFileCommentCount: number
  modF: string
}>()

const emit = defineEmits<{
  'open-search': []
  'close-search': []
  'toggle-file-composer': []
  'toggle-comment-pullout': []
  'open-step-in-editor': [line: number]
}>()

const review = useReviewStore()
const settings = useSettingsStore()

const stepHeaderRef = ref<HTMLElement | null>(null)
const compactHeaderRef = ref<HTMLElement | null>(null)
const copiedState = ref<'path' | 'permalink' | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

defineExpose({
  stepHeaderRef,
  compactHeaderRef,
})

const splitFilePath = computed(() => {
  const full = props.step.file.path
  const idx = full.lastIndexOf('/')
  if (idx === -1) {
    return { dir: '', name: full }
  }
  return {
    dir: full.slice(0, idx + 1),
    name: full.slice(idx + 1),
  }
})

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'added':
      return 'border-pine-border bg-pine-soft text-pine-text'
    case 'deleted':
      return 'border-crimson-border bg-crimson-soft text-crimson-text'
    case 'renamed':
      return 'border-ochre-border bg-ochre-soft text-ochre-text'
    default:
      return 'border-terra-border bg-terra-soft text-terra-text'
  }
}

const editorLabel = computed(() => {
  if (settings.externalEditor === 'custom') return 'Editor'
  switch (settings.externalEditor) {
    case 'cursor':
      return 'Cursor'
    case 'zed':
      return 'Zed'
    default:
      switch (settings.localEditor) {
        case 'cursor':
          return 'Cursor'
        case 'zed':
          return 'Zed'
        default:
          return 'VS Code'
      }
  }
})

function setCopiedFeedback(kind: 'path' | 'permalink') {
  copiedState.value = kind
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copiedState.value = null
  }, 1500)
}

async function copyFilePath() {
  try {
    await navigator.clipboard.writeText(props.step.file.path)
    setCopiedFeedback('path')
  } catch {
    // Ignore clipboard errors in restricted contexts
  }
}

async function copyPermalink() {
  const pr = review.pr
  if (!pr) return
  const line = props.activeComposerLine ?? props.activeLineNumber
  const url = buildGitHubPermalink(
    settings.githubHost,
    pr.owner,
    pr.repo,
    pr.headRefOid,
    props.step.file.path,
    line,
  )
  try {
    await navigator.clipboard.writeText(url)
    setCopiedFeedback('permalink')
  } catch {
    // Ignore clipboard errors in restricted contexts
  }
}

async function openInLocalEditor() {
  const repoPath = review.currentRepoPath
  if (!repoPath) return
  const line = props.activeComposerLine ?? props.activeLineNumber ?? 1
  if (settings.externalEditor === 'custom' && settings.externalEditorCustomCommand.trim()) {
    emit('open-step-in-editor', line)
    return
  }
  const editor =
    settings.externalEditor === 'cursor' || settings.externalEditor === 'zed'
      ? settings.externalEditor
      : settings.localEditor
  await openFileInEditor(repoPath, props.step.file.path, line, editor)
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<template>
  <!-- Compact Sticky Step Header (appears when full Step Header scrolls out of view) -->
  <div class="sticky top-0 z-20 h-0 overflow-visible">
    <Transition name="reveal-down">
      <div
        v-show="isHeaderScrolledOut"
        ref="compactHeaderRef"
        class="-mx-5 bg-canvas px-5 pt-2 pb-1.5"
      >
        <div
          class="stroll-card flex flex-nowrap items-center justify-between gap-3 rounded-xl border border-border bg-canvas-subtle/95 px-3.5 py-1.5 shadow-sm"
        >
        <div class="group/path flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <span
            v-if="isGeneratedStep"
            class="shrink-0 rounded-md border border-border bg-canvas-elevated px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-muted"
          >
            {{ isLockfile(step.file.path) ? 'LOCKFILE' : 'GENERATED' }}
          </span>
          <span
            v-else
            class="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold"
            :class="LAYER_META[step.layer].badgeClass"
          >
            {{ LAYER_META[step.layer].shortLabel }}
          </span>
          <span
            class="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] uppercase"
            :class="statusBadgeClass(step.file.status)"
          >
            {{ step.file.status }}
          </span>
          <span class="flex min-w-0 items-baseline font-mono text-xs" :title="step.file.path">
            <span
              v-if="splitFilePath.dir"
              class="min-w-0 truncate font-normal text-ink-muted"
            >{{ splitFilePath.dir }}</span>
            <span class="min-w-0 shrink-[0.01] truncate font-semibold text-ink">{{ splitFilePath.name }}</span>
          </span>
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink-muted transition-all hover:bg-canvas-elevated hover:text-ink"
            :class="
              copiedState === 'path'
                ? 'opacity-100'
                : 'opacity-0 group-hover/path:opacity-100 group-focus-within/path:opacity-100'
            "
            title="Copy file path"
            @click="copyFilePath"
          >
            <Check v-if="copiedState === 'path'" class="h-3 w-3 text-pine-text" />
            <Copy v-else class="h-3 w-3" />
          </button>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          <div class="hidden font-mono text-[11px] sm:block">
            <span class="text-diff-add-text">+{{ step.file.additions }}</span>
            <span class="mx-1 text-ink-faint">/</span>
            <span class="text-diff-del-text">-{{ step.file.deletions }}</span>
          </div>

          <div
            class="inline-flex rounded-lg border border-border bg-canvas p-0.5 text-[10.5px]"
            role="group"
            aria-label="Diff layout"
          >
            <button
              type="button"
              title="Unified diff"
              class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors"
              :class="
                settings.diffViewMode === 'unified'
                  ? 'bg-terra font-semibold text-white'
                  : 'text-ink-muted hover:text-ink'
              "
              @click="settings.setDiffViewMode('unified')"
            >
              <Rows2 class="h-3 w-3" />
            </button>
            <button
              type="button"
              title="Side-by-side split diff"
              class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors"
              :class="
                settings.diffViewMode === 'split'
                  ? 'bg-terra font-semibold text-white'
                  : 'text-ink-muted hover:text-ink'
              "
              @click="settings.setDiffViewMode('split')"
            >
              <Columns2 class="h-3 w-3" />
            </button>
          </div>

          <button
            type="button"
            :title="
              review.isStepReviewed(step.file.path)
                ? 'Mark as unreviewed (M)'
                : 'Mark as reviewed (M)'
            "
            class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-0.5 text-[11px] font-medium transition-all active:scale-[0.97]"
            :class="
              review.isStepReviewed(step.file.path)
                ? 'border-pine-border bg-pine-soft text-pine-text'
                : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated'
            "
            @click="review.toggleReviewed(step.file.path)"
          >
            <CheckCircle2
              class="h-3 w-3"
              :class="{ 'animate-check-pop': review.isStepReviewed(step.file.path) }"
            />
            <span>{{ review.isStepReviewed(step.file.path) ? 'Reviewed' : 'Mark Reviewed' }}</span>
          </button>
        </div>
      </div>
      </div>
    </Transition>
  </div>

  <!-- Step Header -->
  <div
    ref="stepHeaderRef"
    class="stroll-card !mt-0 rounded-2xl border border-border bg-canvas-subtle p-4"
  >
    <!-- Tier 1: File Identity + Hover-Reveal Copy/Permalink + Primary Action -->
    <div class="flex items-start justify-between gap-3">
      <div class="group/path flex min-w-0 flex-1 items-center gap-2 pt-0.5">
        <span
          v-if="isGeneratedStep"
          class="shrink-0 rounded-md border border-border bg-canvas-elevated px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-muted"
        >
          {{ isLockfile(step.file.path) ? 'LOCKFILE' : 'GENERATED' }}
        </span>
        <span
          v-else
          class="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold"
          :class="LAYER_META[step.layer].badgeClass"
        >
          {{ LAYER_META[step.layer].shortLabel }}
        </span>
        <span
          class="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] uppercase"
          :class="statusBadgeClass(step.file.status)"
        >
          {{ step.file.status }}
        </span>
        <h1
          class="flex min-w-0 items-baseline font-mono text-sm leading-snug"
          :title="step.file.path"
        >
          <span
            v-if="splitFilePath.dir"
            class="min-w-0 truncate font-normal text-ink-muted"
          >{{ splitFilePath.dir }}</span>
          <span class="min-w-0 shrink-[0.01] truncate font-semibold text-ink">{{ splitFilePath.name }}</span>
        </h1>
        <div
          class="flex shrink-0 items-center gap-1 transition-opacity duration-150"
          :class="
            copiedState !== null
              ? 'opacity-100'
              : 'opacity-0 group-hover/path:opacity-100 group-focus-within/path:opacity-100'
          "
        >
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Copy file path"
            @click="copyFilePath"
          >
            <Check v-if="copiedState === 'path'" class="h-3 w-3 text-pine-text" />
            <Copy v-else class="h-3 w-3" />
            <span v-if="copiedState === 'path'" class="text-pine-text">Copied</span>
          </button>
          <button
            v-if="review.pr"
            type="button"
            class="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
            :title="
              activeLineNumber
                ? `Copy GitHub permalink (line ${activeLineNumber})`
                : 'Copy GitHub file permalink'
            "
            @click="copyPermalink"
          >
            <Check v-if="copiedState === 'permalink'" class="h-3 w-3 text-pine-text" />
            <Link2 v-else class="h-3 w-3" />
            <span v-if="copiedState === 'permalink'" class="text-pine-text">Copied</span>
          </button>
        </div>
      </div>

      <button
        type="button"
        :title="
          review.isStepReviewed(step.file.path)
            ? 'Mark as unreviewed (M)'
            : 'Mark as reviewed (M)'
        "
        class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium transition-all active:scale-[0.97]"
        :class="
          review.isStepReviewed(step.file.path)
            ? 'border-pine-border bg-pine-soft text-pine-text'
            : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated'
        "
        @click="review.toggleReviewed(step.file.path)"
      >
        <CheckCircle2
          class="h-3.5 w-3.5"
          :class="{ 'animate-check-pop': review.isStepReviewed(step.file.path) }"
        />
        <span>{{ review.isStepReviewed(step.file.path) ? 'Reviewed' : 'Mark Reviewed' }}</span>
      </button>
    </div>

    <!-- Context: Rename info & Step Reason -->
    <div
      v-if="(step.file.status === 'renamed' && step.file.previousPath) || step.reason"
      class="mt-1.5 space-y-1"
    >
      <div
        v-if="step.file.status === 'renamed' && step.file.previousPath"
        class="flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-[11px] text-ochre-text"
      >
        <span class="shrink-0 font-sans text-ink-muted">Renamed from</span>
        <span class="min-w-0 break-all rounded bg-ochre-soft px-1.5 py-0.5">{{ step.file.previousPath }}</span>
        <ArrowRight class="h-3 w-3 shrink-0 text-ink-faint" />
        <span class="min-w-0 break-all rounded bg-canvas-elevated px-1.5 py-0.5 text-ink">{{ step.file.path }}</span>
      </div>

      <p v-if="step.reason" class="text-xs text-ink-muted">
        {{ step.reason }}
      </p>
    </div>

    <!-- Related PR Files Strip (Paired test/impl, Used by, Imports) -->
    <RelatedFilesBar :step="step" />

    <!-- Tier 2: Dedicated Action Bar -->
    <div class="mt-3 border-t border-border/70 pt-2.5">
      <FileCommitsBar :path="step.file.path" :step-index="step.stepIndex">
        <template #actions>
          <div class="ml-auto flex max-w-full shrink-0 flex-wrap items-center gap-2">
            <div class="font-mono text-xs">
              <span class="text-diff-add-text">+{{ step.file.additions }}</span>
              <span class="mx-1 text-ink-faint">/</span>
              <span class="text-diff-del-text">-{{ step.file.deletions }}</span>
            </div>

            <div
              class="inline-flex rounded-lg border border-border bg-canvas p-0.5 text-[11px]"
              role="group"
              aria-label="Diff layout"
            >
              <button
                type="button"
                title="Unified diff"
                class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors"
                :class="
                  settings.diffViewMode === 'unified'
                    ? 'bg-terra font-semibold text-white'
                    : 'text-ink-muted hover:text-ink'
                "
                @click="settings.setDiffViewMode('unified')"
              >
                <Rows2 class="h-3 w-3" />
                <span class="hidden md:inline">Unified</span>
              </button>
              <button
                type="button"
                title="Side-by-side split diff"
                class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors"
                :class="
                  settings.diffViewMode === 'split'
                    ? 'bg-terra font-semibold text-white'
                    : 'text-ink-muted hover:text-ink'
                "
                @click="settings.setDiffViewMode('split')"
              >
                <Columns2 class="h-3 w-3" />
                <span class="hidden md:inline">Split</span>
              </button>
            </div>

            <button
              v-if="review.currentRepoPath"
              type="button"
              :title="`Open in ${editorLabel}${activeLineNumber ? ` at line ${activeLineNumber}` : ''}`"
              class="inline-flex items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-1 text-[11px] font-medium text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="openInLocalEditor"
            >
              <ExternalLink class="h-3 w-3" />
              <span class="hidden lg:inline">{{ editorLabel }}</span>
            </button>

            <button
              type="button"
              :title="`Find in file (${modF})`"
              data-diff-search-toggle
              class="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
              :class="
                isFileSearchOpen
                  ? 'border-terra-border bg-terra-soft text-terra-text'
                  : 'border-border bg-canvas text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              @click="isFileSearchOpen ? emit('close-search') : emit('open-search')"
            >
              <Search class="h-3 w-3" />
            </button>

            <button
              type="button"
              title="Hide whitespace-only changes"
              class="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
              :class="
                review.ignoreWhitespace
                  ? 'border-terra-border bg-terra-soft text-terra-text'
                  : 'border-border bg-canvas text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              @click="review.toggleIgnoreWhitespace()"
            >
              <span class="font-mono text-[10px]">-w</span>
              <span class="hidden sm:inline">Ignore WS</span>
            </button>

            <button
              type="button"
              title="Comment on this file as a whole"
              class="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
              :class="
                fileComposerOpen
                  ? 'border-terra-border bg-terra-soft text-terra-text'
                  : 'border-border bg-canvas text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              @click="emit('toggle-file-composer')"
            >
              <MessageSquarePlus class="h-3 w-3" />
              <span class="hidden sm:inline">File comment</span>
            </button>

            <button
              type="button"
              data-testid="comment-pullout-toggle"
              :title="commentPulloutOpen ? 'Hide comments panel (])' : 'Show comments panel (])'"
              class="inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
              :class="
                commentPulloutOpen
                  ? 'border-terra-border bg-terra-soft text-terra-text'
                  : 'border-border bg-canvas text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              @click="emit('toggle-comment-pullout')"
            >
              <MessageSquare class="h-3 w-3" />
              <span class="hidden sm:inline">Comments</span>
              <span
                v-if="totalFileCommentCount > 0"
                class="rounded bg-canvas-elevated px-1 py-0.2 font-mono text-[10px]"
                :class="commentPulloutOpen ? 'text-terra-text' : 'text-ink-secondary'"
              >
                {{ totalFileCommentCount }}
              </span>
            </button>
          </div>
        </template>
      </FileCommitsBar>
    </div>
  </div>
</template>
