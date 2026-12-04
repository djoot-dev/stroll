<script setup lang="ts">
import {
  CheckCircle2,
  CornerDownRight,
  Loader2,
  MessageSquare,
  Pencil,
  RotateCcw,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import type { DiffSide, DraftComment, ReviewThread } from '@/types/pr'
import CommentEditForm from './CommentEditForm.vue'
import ConfirmDeleteButton from './ConfirmDeleteButton.vue'
import MarkdownContent from './MarkdownContent.vue'

type CommentFilter = 'all' | 'unresolved' | 'drafts'

type PulloutItem =
  | {
      kind: 'draft'
      id: string
      isFileLevel: boolean
      line: number
      startLine?: number
      side: DiffSide
      draft: DraftComment
    }
  | {
      kind: 'thread'
      id: string
      isFileLevel: boolean
      line: number
      startLine?: number | null
      side: DiffSide
      thread: ReviewThread
      canJump: boolean
    }

const props = defineProps<{
  open: boolean
  filePath: string
  threads: ReviewThread[]
  drafts: DraftComment[]
  isLineReachable: (line: number, side: DiffSide) => boolean
  isOverlay: boolean
  panelTop: number
  panelHeight: number
}>()

const emit = defineEmits<{
  close: []
  jumpToLine: [line: number, side: DiffSide]
  jumpToFileComments: []
}>()

const auth = useAuthStore()
const review = useReviewStore()

const filter = ref<CommentFilter>(review.showUnresolvedOnly ? 'unresolved' : 'all')
const editingDraftId = ref<string | null>(null)
const savingDraftId = ref<string | null>(null)
const editingCommentId = ref<string | null>(null)
const savingCommentId = ref<string | null>(null)
const deletingCommentId = ref<string | null>(null)
const togglingThreadId = ref<string | null>(null)
const actionError = ref<string | null>(null)

watch(
  () => review.showUnresolvedOnly,
  (unresolvedOnly) => {
    filter.value = unresolvedOnly ? 'unresolved' : 'all'
  },
)

watch(
  () => props.filePath,
  () => {
    editingDraftId.value = null
    editingCommentId.value = null
    actionError.value = null
  },
)

function canModifyComment(authorLogin: string): boolean {
  if (review.pr?.isMock) return true
  return Boolean(auth.viewer?.login && auth.viewer.login === authorLogin)
}

const allItems = computed<PulloutItem[]>(() => {
  const items: PulloutItem[] = []

  for (const draft of props.drafts) {
    const isFileLevel = draft.subjectType === 'FILE'
    items.push({
      kind: 'draft',
      id: `draft:${draft.id}`,
      isFileLevel,
      line: draft.line,
      startLine: draft.startLine,
      side: draft.side,
      draft,
    })
  }

  for (const thread of props.threads) {
    const isFileLevel = thread.subjectType === 'FILE'
    const canJump = isFileLevel || props.isLineReachable(thread.line, thread.side)
    items.push({
      kind: 'thread',
      id: `thread:${thread.id}`,
      isFileLevel,
      line: thread.line,
      startLine: thread.startLine,
      side: thread.side,
      thread,
      canJump,
    })
  }

  return items.sort((a, b) => {
    if (a.isFileLevel !== b.isFileLevel) return a.isFileLevel ? -1 : 1
    const aStart = a.startLine ?? a.line
    const bStart = b.startLine ?? b.line
    if (aStart !== bStart) return aStart - bStart
    if (a.side !== b.side) return a.side === 'LEFT' ? -1 : 1
    return a.kind === 'draft' && b.kind === 'thread' ? -1 : 1
  })
})

const unresolvedCount = computed(
  () =>
    props.drafts.length + props.threads.filter((t) => !t.isResolved).length,
)

const filteredItems = computed<PulloutItem[]>(() => {
  if (filter.value === 'drafts') {
    return allItems.value.filter((item) => item.kind === 'draft')
  }
  if (filter.value === 'unresolved') {
    return allItems.value.filter(
      (item) => item.kind === 'draft' || !item.thread.isResolved,
    )
  }
  return allItems.value
})

function formatLocationLabel(item: PulloutItem): string {
  if (item.isFileLevel) return 'File'
  if (item.startLine && item.startLine !== item.line) {
    return `L${item.startLine}–${item.line}`
  }
  return `L${item.line}`
}

function handleJump(item: PulloutItem) {
  if (item.isFileLevel) {
    emit('jumpToFileComments')
    return
  }
  if (item.kind === 'thread' && !item.canJump) return
  emit('jumpToLine', item.line, item.side)
}

async function handleSaveDraft(draftId: string, body: string) {
  if (savingDraftId.value) return
  savingDraftId.value = draftId
  actionError.value = null
  try {
    await review.updateDraftComment(draftId, body)
    editingDraftId.value = null
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Failed to update draft'
  } finally {
    savingDraftId.value = null
  }
}

async function handleDiscardDraft(draftId: string) {
  actionError.value = null
  try {
    await review.deleteDraftComment(draftId)
    if (editingDraftId.value === draftId) {
      editingDraftId.value = null
    }
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Failed to discard draft'
  }
}

async function handleSaveThreadComment(threadId: string, commentId: string, body: string) {
  if (savingCommentId.value) return
  savingCommentId.value = commentId
  actionError.value = null
  try {
    await review.editReviewComment(threadId, commentId, body)
    editingCommentId.value = null
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Failed to update comment'
  } finally {
    savingCommentId.value = null
  }
}

async function handleDeleteThreadComment(threadId: string, commentId: string) {
  if (deletingCommentId.value) return
  deletingCommentId.value = commentId
  actionError.value = null
  try {
    await review.deleteReviewComment(threadId, commentId)
    if (editingCommentId.value === commentId) {
      editingCommentId.value = null
    }
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Failed to delete comment'
  } finally {
    deletingCommentId.value = null
  }
}

async function handleToggleResolve(threadId: string) {
  if (togglingThreadId.value) return
  togglingThreadId.value = threadId
  actionError.value = null
  try {
    await review.toggleThreadResolved(threadId)
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : 'Failed to update thread state'
  } finally {
    togglingThreadId.value = null
  }
}

function handleKeyDown(e: KeyboardEvent) {
  if (!props.open || e.key !== 'Escape') return
  if (editingDraftId.value || editingCommentId.value) return
  e.preventDefault()
  emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeyDown)
})

const panelStyle = computed(() => {
  if (!props.isOverlay) return undefined
  if (props.panelHeight > 0) {
    return {
      top: `${props.panelTop}px`,
      height: `${props.panelHeight}px`,
    }
  }
  return {
    top: '0px',
    bottom: '0px',
  }
})
</script>

<template>
  <Transition name="pullout-slide">
    <aside
      v-if="open"
      role="complementary"
      aria-label="File comments"
      data-testid="comment-pullout"
      :data-layout-mode="isOverlay ? 'overlay' : 'docked'"
      :style="panelStyle"
      class="flex w-80 shrink-0 flex-col border-l border-border bg-canvas-subtle"
      :class="isOverlay ? 'fixed right-0 z-30 shadow-2xl' : 'relative h-full'"
    >
      <!-- Header -->
      <div class="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
        <div class="flex min-w-0 items-center gap-2">
          <MessageSquare class="h-4 w-4 shrink-0 text-terra-text" />
          <h2 class="truncate text-xs font-semibold text-ink">Comments</h2>
          <span
            class="rounded-md bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-ink-muted"
          >
            {{ allItems.length }}
          </span>
        </div>
        <button
          type="button"
          title="Close comments panel (Esc)"
          aria-label="Close comments panel"
          class="rounded-lg p-1 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
          @click="emit('close')"
        >
          <X class="h-4 w-4" />
        </button>
      </div>

      <!-- Filter Pills -->
      <div class="flex items-center gap-1 border-b border-border-muted bg-canvas/50 px-3 py-2">
        <button
          type="button"
          data-testid="pullout-filter-all"
          class="rounded-md px-2 py-1 text-[11px] font-medium transition-colors"
          :class="
            filter === 'all'
              ? 'bg-terra-soft text-terra-text'
              : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
          "
          @click="filter = 'all'"
        >
          All ({{ allItems.length }})
        </button>
        <button
          type="button"
          data-testid="pullout-filter-unresolved"
          class="rounded-md px-2 py-1 text-[11px] font-medium transition-colors"
          :class="
            filter === 'unresolved'
              ? 'bg-terra-soft text-terra-text'
              : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
          "
          @click="filter = 'unresolved'"
        >
          Unresolved ({{ unresolvedCount }})
        </button>
        <button
          type="button"
          data-testid="pullout-filter-drafts"
          class="rounded-md px-2 py-1 text-[11px] font-medium transition-colors"
          :class="
            filter === 'drafts'
              ? 'bg-ochre-soft text-ochre-text'
              : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
          "
          @click="filter = 'drafts'"
        >
          Drafts ({{ drafts.length }})
        </button>
      </div>

      <!-- Error Banner -->
      <p
        v-if="actionError"
        role="alert"
        class="border-b border-crimson-border bg-crimson-soft/40 px-3 py-1.5 text-[11px] text-crimson-text"
      >
        {{ actionError }}
      </p>

      <!-- Scrollable List -->
      <div class="flex-1 space-y-2.5 overflow-y-auto p-3">
        <div
          v-if="filteredItems.length === 0"
          class="rounded-xl border border-dashed border-border p-6 text-center text-xs text-ink-muted"
        >
          <p v-if="allItems.length === 0">No comments on this file yet.</p>
          <p v-else>No comments match the selected filter.</p>
        </div>

        <template v-for="item in filteredItems" :key="item.id">
          <!-- Draft Comment Card -->
          <div
            v-if="item.kind === 'draft'"
            data-testid="pullout-draft-item"
            class="rounded-xl border border-ochre-border bg-ochre-soft/60 p-2.5 transition-colors"
          >
            <div class="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
              <div class="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="pullout-jump-btn"
                  class="inline-flex shrink-0 items-center gap-1 rounded border border-ochre-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ochre-text transition-colors hover:border-terra-border hover:text-terra-text"
                  :title="item.isFileLevel ? 'Jump to file comments' : 'Jump to line'"
                  @click="handleJump(item)"
                >
                  <CornerDownRight class="h-2.5 w-2.5" />
                  <span>{{ formatLocationLabel(item) }}</span>
                  <span v-if="!item.isFileLevel && item.side === 'LEFT'" class="text-[9px] opacity-75">
                    OLD
                  </span>
                </button>
                <span class="shrink-0 text-[10px] font-semibold text-ochre-text">
                  Pending draft
                </span>
              </div>

              <div class="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  title="Edit draft"
                  aria-label="Edit draft"
                  class="rounded p-0.5 text-ink-muted transition-colors hover:bg-canvas hover:text-ink"
                  @click="editingDraftId = item.draft.id"
                >
                  <Pencil class="h-3 w-3" />
                </button>
                <ConfirmDeleteButton
                  confirm-label="Discard?"
                  title="Discard draft"
                  aria-label="Discard draft"
                  @confirm="handleDiscardDraft(item.draft.id)"
                />
              </div>
            </div>

            <div v-if="editingDraftId === item.draft.id" class="mt-2">
              <CommentEditForm
                :initial-body="item.draft.body"
                :saving="savingDraftId === item.draft.id"
                @save="(body) => handleSaveDraft(item.draft.id, body)"
                @cancel="editingDraftId = null"
              />
            </div>
            <button
              v-else
              type="button"
              class="mt-1.5 block w-full text-left"
              @click="handleJump(item)"
            >
              <MarkdownContent
                :content="item.draft.body"
                class="text-xs leading-relaxed text-ink"
              />
            </button>
          </div>

          <!-- Existing Review Thread Card -->
          <div
            v-else
            data-testid="pullout-thread-item"
            class="rounded-xl border bg-canvas p-2.5 transition-colors"
            :class="item.thread.isResolved ? 'border-pine-border/70 opacity-80' : 'border-border'"
          >
            <div class="flex items-center justify-between gap-2 text-[11px]">
              <div class="flex min-w-0 items-center gap-1.5">
                <button
                  v-if="item.canJump"
                  type="button"
                  data-testid="pullout-jump-btn"
                  class="inline-flex items-center gap-1 rounded border border-border bg-canvas-subtle px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
                  :title="item.isFileLevel ? 'Jump to file comments' : 'Jump to line'"
                  @click="handleJump(item)"
                >
                  <CornerDownRight class="h-2.5 w-2.5" />
                  <span>{{ formatLocationLabel(item) }}</span>
                  <span v-if="!item.isFileLevel && item.side === 'LEFT'" class="text-[9px] opacity-75">
                    OLD
                  </span>
                </button>
                <span
                  v-else
                  data-testid="pullout-jump-disabled"
                  title="Line is not in the current diff"
                  class="inline-flex cursor-not-allowed items-center gap-1 rounded border border-border-muted bg-canvas-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-faint"
                >
                  <span>{{ formatLocationLabel(item) }}</span>
                </span>

                <span
                  v-if="item.thread.isResolved"
                  class="inline-flex shrink-0 items-center gap-0.5 rounded border border-pine-border bg-pine-soft px-1.5 py-0.5 text-[10px] font-medium text-pine-text"
                >
                  <CheckCircle2 class="h-2.5 w-2.5" />
                  Resolved
                </span>
                <span
                  v-if="item.thread.isOutdated"
                  class="shrink-0 rounded border border-ochre-border bg-ochre-soft px-1.5 py-0.5 text-[10px] text-ochre-text"
                >
                  Outdated
                </span>
              </div>

              <button
                type="button"
                class="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-canvas-subtle px-1.5 py-0.5 text-[10px] text-ink-secondary transition-colors hover:bg-canvas-elevated disabled:opacity-40"
                :disabled="togglingThreadId === item.thread.id"
                :aria-busy="togglingThreadId === item.thread.id"
                @click="handleToggleResolve(item.thread.id)"
              >
                <Loader2
                  v-if="togglingThreadId === item.thread.id"
                  class="h-2.5 w-2.5 animate-spin"
                />
                <RotateCcw v-else-if="item.thread.isResolved" class="h-2.5 w-2.5" />
                <CheckCircle2 v-else class="h-2.5 w-2.5 text-pine" />
                <span>{{ item.thread.isResolved ? 'Unresolve' : 'Resolve' }}</span>
              </button>
            </div>

            <div class="mt-2 divide-y divide-border-muted">
              <div
                v-for="comment in item.thread.comments"
                :key="comment.id"
                class="py-1.5 first:pt-0 last:pb-0"
              >
                <div class="flex items-center justify-between gap-2 text-[10.5px]">
                  <span class="truncate font-semibold text-ink">@{{ comment.author.login }}</span>
                  <div
                    v-if="canModifyComment(comment.author.login)"
                    class="flex shrink-0 items-center gap-1"
                  >
                    <button
                      type="button"
                      title="Edit comment"
                      aria-label="Edit comment"
                      class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
                      @click="editingCommentId = comment.id"
                    >
                      <Pencil class="h-3 w-3" />
                    </button>
                    <ConfirmDeleteButton
                      :deleting="deletingCommentId === comment.id"
                      @confirm="handleDeleteThreadComment(item.thread.id, comment.id)"
                    />
                  </div>
                </div>

                <div v-if="editingCommentId === comment.id" class="mt-1.5">
                  <CommentEditForm
                    :initial-body="comment.body"
                    :saving="savingCommentId === comment.id"
                    @save="(body) => handleSaveThreadComment(item.thread.id, comment.id, body)"
                    @cancel="editingCommentId = null"
                  />
                </div>
                <div
                  v-else
                  class="mt-1"
                  :class="item.canJump ? 'cursor-pointer' : ''"
                  @click="item.canJump && handleJump(item)"
                >
                  <MarkdownContent
                    :content="comment.body"
                    class="text-xs leading-relaxed text-ink-secondary"
                  />
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.pullout-slide-enter-active,
.pullout-slide-leave-active {
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
}

.pullout-slide-enter-from,
.pullout-slide-leave-to {
  transform: translateX(100%);
  opacity: 0;
}
</style>
