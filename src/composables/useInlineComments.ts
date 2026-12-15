import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { DiffLine } from '@/services/diffParser'
import type { MarkdownDiffLineAnchor } from '@/services/markdownDiff'
import type { SplitDiffRow } from '@/services/splitDiff'
import { useReviewStore } from '@/stores/review'
import type { DiffSide, DraftComment, PRFile, ReviewThread } from '@/types/pr'

export interface ActiveInlineComposer {
  key: string
  line: number
  side: DiffSide
  startLine?: number
  startSide?: DiffSide
  selectedKeys: Set<string>
}

export interface ActivePreviewComposer {
  blockId: string
  line: number
  side: DiffSide
}

export interface UseInlineCommentsOptions {
  file: () => PRFile
  visibleLines: Ref<readonly DiffLine[]>
  allDiffLines: Ref<readonly DiffLine[]>
  ensureLineRendered: (key: string) => void
  onCloseHover: () => void
  keyboardAnchorKey?: Ref<string | null>
  keyboardFocusKey?: Ref<string | null>
}

/**
 * Manages inline comment selection (single-line click and multiline drag),
 * file-level & preview composers, pending draft editing, thread/draft
 * lookups per line or split row, and focus-to-draft scroll reveal.
 */
export function useInlineComments(options: UseInlineCommentsOptions) {
  const review = useReviewStore()

  const activeComposer = ref<ActiveInlineComposer | null>(null)
  const fileComposerOpen = ref(false)
  const editingDraftId = ref<string | null>(null)
  const draftEditError = ref<string | null>(null)
  const flashDraftId = ref<string | null>(null)
  let flashTimer: ReturnType<typeof setTimeout> | null = null

  const activePreviewComposer = ref<ActivePreviewComposer | null>(null)

  const isDraggingSelection = ref(false)
  const dragAnchorKey = ref<string | null>(null)
  const dragFocusKey = ref<string | null>(null)

  const selectedRange = computed<{
    keys: Set<string>
    startKey: string | null
    endKey: string | null
  }>(() => {
    const keys = (() => {
      if (isDraggingSelection.value && dragAnchorKey.value && dragFocusKey.value) {
        const lines = options.visibleLines.value
        const idxA = lines.findIndex((l) => l.key === dragAnchorKey.value)
        const idxB = lines.findIndex((l) => l.key === dragFocusKey.value)
        if (idxA !== -1 && idxB !== -1) {
          const lo = Math.min(idxA, idxB)
          const hi = Math.max(idxA, idxB)
          return lines.slice(lo, hi + 1).map((l) => l.key)
        }
      }
      if (
        !activeComposer.value &&
        options.keyboardAnchorKey?.value &&
        options.keyboardFocusKey?.value
      ) {
        const lines = options.visibleLines.value
        const idxA = lines.findIndex((l) => l.key === options.keyboardAnchorKey!.value)
        const idxB = lines.findIndex((l) => l.key === options.keyboardFocusKey!.value)
        if (idxA !== -1 && idxB !== -1) {
          const lo = Math.min(idxA, idxB)
          const hi = Math.max(idxA, idxB)
          return lines.slice(lo, hi + 1).map((l) => l.key)
        }
      }
      return Array.from(activeComposer.value?.selectedKeys ?? [])
    })()

    return {
      keys: new Set(keys),
      startKey: keys[0] ?? null,
      endKey: keys[keys.length - 1] ?? null,
    }
  })

  function selectionRowClass(key: string): string {
    const { keys, startKey, endKey } = selectedRange.value
    if (!keys.has(key)) return ''
    const classes = ['stroll-diff-selected']
    if (key === startKey) classes.push('border-t border-t-terra-border')
    if (key === endKey) classes.push('border-b border-b-terra-border')
    return classes.join(' ')
  }

  const fileThreads = computed<ReviewThread[]>(() =>
    (review.pr?.threads ?? []).filter(
      (t) => t.path === options.file().path && t.subjectType !== 'FILE',
    ),
  )

  const fileDrafts = computed<DraftComment[]>(() =>
    review.draftComments.filter(
      (d) => d.path === options.file().path && d.subjectType !== 'FILE',
    ),
  )

  const allFileLevelThreads = computed<ReviewThread[]>(() =>
    (review.pr?.threads ?? []).filter(
      (t) => t.path === options.file().path && t.subjectType === 'FILE',
    ),
  )

  const fileLevelThreads = computed<ReviewThread[]>(() =>
    review.showUnresolvedOnly
      ? allFileLevelThreads.value.filter((t) => !t.isResolved)
      : allFileLevelThreads.value,
  )

  const totalFileThreadCount = computed(
    () => fileThreads.value.length + allFileLevelThreads.value.length,
  )

  const resolvedFileThreadCount = computed(
    () =>
      fileThreads.value.filter((t) => t.isResolved).length +
      allFileLevelThreads.value.filter((t) => t.isResolved).length,
  )

  const fileLevelDrafts = computed<DraftComment[]>(() =>
    review.draftComments.filter(
      (d) => d.path === options.file().path && d.subjectType === 'FILE',
    ),
  )

  const allFileThreadsForPullout = computed<ReviewThread[]>(() => [
    ...allFileLevelThreads.value,
    ...fileThreads.value,
  ])

  const allFileDraftsForPullout = computed<DraftComment[]>(() => [
    ...fileLevelDrafts.value,
    ...fileDrafts.value,
  ])

  const totalFileCommentCount = computed(
    () => allFileThreadsForPullout.value.length + allFileDraftsForPullout.value.length,
  )

  const hasFileLevelSection = computed(
    () =>
      fileComposerOpen.value ||
      fileLevelThreads.value.length > 0 ||
      fileLevelDrafts.value.length > 0,
  )

  function threadsForLine(line: DiffLine): ReviewThread[] {
    return fileThreads.value.filter(
      (t) =>
        t.line === line.commentLine &&
        t.side === line.commentSide &&
        (!review.showUnresolvedOnly || !t.isResolved),
    )
  }

  function draftsForLine(line: DiffLine): DraftComment[] {
    return fileDrafts.value.filter(
      (d) => d.line === line.commentLine && d.side === line.commentSide,
    )
  }

  function splitRowThreads(row: SplitDiffRow): ReviewThread[] {
    const threads: ReviewThread[] = []
    if (row.left && row.left.type === 'del') {
      threads.push(...threadsForLine(row.left))
    }
    if (row.right) {
      threads.push(...threadsForLine(row.right))
    }
    return threads
  }

  function splitRowDrafts(row: SplitDiffRow): DraftComment[] {
    const drafts: DraftComment[] = []
    if (row.left && row.left.type === 'del') {
      drafts.push(...draftsForLine(row.left))
    }
    if (row.right) {
      drafts.push(...draftsForLine(row.right))
    }
    return drafts
  }

  function splitRowActiveComposer(row: SplitDiffRow): ActiveInlineComposer | null {
    if (!activeComposer.value) return null
    if (row.left && row.left.type === 'del' && activeComposer.value.key === row.left.key) {
      return activeComposer.value
    }
    if (row.right && activeComposer.value.key === row.right.key) {
      return activeComposer.value
    }
    return null
  }

  function startLineDrag(line: DiffLine) {
    options.onCloseHover()
    isDraggingSelection.value = true
    dragAnchorKey.value = line.key
    dragFocusKey.value = line.key
  }

  function handleWindowMouseUp() {
    if (!isDraggingSelection.value) return
    const anchorKey = dragAnchorKey.value
    const focusKey = dragFocusKey.value
    isDraggingSelection.value = false
    dragAnchorKey.value = null
    dragFocusKey.value = null

    if (!anchorKey || !focusKey) return
    const lines = options.visibleLines.value
    const idxA = lines.findIndex((l) => l.key === anchorKey)
    const idxB = lines.findIndex((l) => l.key === focusKey)
    if (idxA === -1 || idxB === -1) return

    const lo = Math.min(idxA, idxB)
    const hi = Math.max(idxA, idxB)
    const startLineObj = lines[lo]
    const endLineObj = lines[hi]
    const keys = new Set(lines.slice(lo, hi + 1).map((l) => l.key))

    activeComposer.value = {
      key: endLineObj.key,
      line: endLineObj.commentLine,
      side: endLineObj.commentSide,
      startLine: startLineObj.commentLine,
      startSide: startLineObj.commentSide,
      selectedKeys: keys,
    }
  }

  function getOriginalLinesForRange(
    line: number,
    side: DiffSide,
    startLine?: number,
  ): string[] | undefined {
    const file = options.file()
    const content = side === 'LEFT' ? file.baseContent : file.headContent
    if (content) {
      const all = content.split('\n')
      const start = Math.max(1, startLine ?? line)
      const end = Math.min(all.length, line)
      if (start <= end) return all.slice(start - 1, end)
    }

    if (
      activeComposer.value &&
      activeComposer.value.line === line &&
      activeComposer.value.side === side
    ) {
      const keys = activeComposer.value.selectedKeys
      const matched = options.allDiffLines.value
        .filter((l) => keys.has(l.key))
        .map((l) => l.content)
      if (matched.length > 0) return matched
    }
    return undefined
  }

  function getOriginalCodeForRange(
    line: number,
    side: DiffSide,
    startLine?: number,
  ): string | undefined {
    const lines = getOriginalLinesForRange(line, side, startLine)
    return lines ? lines.join('\n') : undefined
  }

  async function handleCreateDraft(body: string) {
    if (!activeComposer.value) return
    await review.addDraftComment(
      options.file().path,
      activeComposer.value.line,
      activeComposer.value.side,
      body,
      activeComposer.value.startLine,
      activeComposer.value.startSide,
    )
    activeComposer.value = null
  }

  function openComposerForRange(
    startLineObj: DiffLine,
    endLineObj: DiffLine,
    selectedKeys: Set<string>,
  ) {
    options.onCloseHover()
    fileComposerOpen.value = false
    editingDraftId.value = null
    activeComposer.value = {
      key: endLineObj.key,
      line: endLineObj.commentLine,
      side: endLineObj.commentSide,
      startLine: startLineObj.commentLine,
      startSide: startLineObj.commentSide,
      selectedKeys,
    }
  }

  function openFileComposer() {
    activeComposer.value = null
    fileComposerOpen.value = true
  }

  async function handleCreateFileDraft(body: string) {
    await review.addFileDraftComment(options.file().path, body)
    fileComposerOpen.value = false
  }

  function startEditingDraft(id: string) {
    activeComposer.value = null
    fileComposerOpen.value = false
    draftEditError.value = null
    editingDraftId.value = id
  }

  function cancelEditingDraft() {
    editingDraftId.value = null
    draftEditError.value = null
  }

  async function handleUpdateDraft(id: string, body: string) {
    draftEditError.value = null
    try {
      await review.updateDraftComment(id, body)
      editingDraftId.value = null
    } catch (err) {
      draftEditError.value = err instanceof Error ? err.message : 'Failed to update pending comment'
    }
  }

  function findDraftCard(id: string): HTMLElement | null {
    return document.querySelector<HTMLElement>(`[data-draft-id="${CSS.escape(id)}"]`)
  }

  async function revealFocusedDraft() {
    const id = review.focusedDraftId
    if (!id) return
    const draft = review.draftComments.find((d) => d.id === id)
    if (!draft || draft.path !== options.file().path) return

    if (draft.subjectType !== 'FILE') {
      if (options.allDiffLines.value.length === 0) return
      const line = options.allDiffLines.value.find(
        (l) => l.commentLine === draft.line && l.commentSide === draft.side,
      )
      if (!line) {
        review.focusedDraftId = null
        return
      }
      options.ensureLineRendered(line.key)
    }

    await nextTick()
    const card = findDraftCard(id)
    if (!card || review.focusedDraftId !== id) return
    review.focusedDraftId = null
    card.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
    flashDraftId.value = id
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => {
      flashDraftId.value = null
    }, 1600)
  }

  function openPreviewComment(blockId: string, anchor: MarkdownDiffLineAnchor) {
    fileComposerOpen.value = false
    editingDraftId.value = null
    activePreviewComposer.value = {
      blockId,
      line: anchor.line,
      side: anchor.side,
    }
  }

  async function handleCreatePreviewDraft(body: string) {
    if (!activePreviewComposer.value) return
    await review.addDraftComment(
      options.file().path,
      activePreviewComposer.value.line,
      activePreviewComposer.value.side,
      body,
    )
    activePreviewComposer.value = null
  }

  watch(
    () => [review.focusedDraftId, options.allDiffLines.value] as const,
    () => void revealFocusedDraft(),
    { immediate: true, flush: 'post' },
  )

  if (getCurrentInstance()) {
    onMounted(() => {
      window.addEventListener('mouseup', handleWindowMouseUp)
    })

    onBeforeUnmount(() => {
      window.removeEventListener('mouseup', handleWindowMouseUp)
      if (flashTimer) clearTimeout(flashTimer)
    })
  }

  return {
    activeComposer,
    fileComposerOpen,
    editingDraftId,
    draftEditError,
    flashDraftId,
    activePreviewComposer,
    isDraggingSelection,
    dragAnchorKey,
    dragFocusKey,
    selectedRange,
    selectionRowClass,
    fileThreads,
    fileDrafts,
    allFileLevelThreads,
    fileLevelThreads,
    totalFileThreadCount,
    resolvedFileThreadCount,
    fileLevelDrafts,
    allFileThreadsForPullout,
    allFileDraftsForPullout,
    totalFileCommentCount,
    hasFileLevelSection,
    threadsForLine,
    draftsForLine,
    splitRowThreads,
    splitRowDrafts,
    splitRowActiveComposer,
    startLineDrag,
    handleWindowMouseUp,
    getOriginalLinesForRange,
    getOriginalCodeForRange,
    handleCreateDraft,
    openComposerForRange,
    openFileComposer,
    handleCreateFileDraft,
    startEditingDraft,
    cancelEditingDraft,
    handleUpdateDraft,
    openPreviewComment,
    handleCreatePreviewDraft,
  }
}
