<script setup lang="ts">
import {
  ArrowRight,
  ArrowRightLeft,
  Code2,
  Eye,
  FileArchive,
  FileCode2,
  FileDiff,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Send,
  Sparkles,
  Trash2,
  X,
} from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCodeHover } from '@/composables/useCodeHover'
import { useDiffCursor } from '@/composables/useDiffCursor'
import { useDiffKeyboard } from '@/composables/useDiffKeyboard'
import { getScrollParent, useDiffSearch } from '@/composables/useDiffSearch'
import { useInlineComments } from '@/composables/useInlineComments'
import { createDiffTokenCache } from '@/services/diffHighlighting'
import { buildDiffSegments, isPureRename, type DiffLine, type DiffSegment } from '@/services/diffParser'
import { applySearchMatchRanges, type SearchTokenPart } from '@/services/diffSearch'
import { fetchFileBlobDataUrl, isBinaryFilePath, isImageFilePath } from '@/services/github'
import type { DiffTokenPart } from '@/services/inlineDiff'
import {
  buildMarkdownDiffBlocks,
  type MarkdownDiffBlock,
  type MarkdownDiffLineAnchor,
} from '@/services/markdownDiff'
import { formatMovedBadgeLabel, type MovedLineInfo } from '@/services/movedCode'
import type { ScrollAxisTarget } from '@/services/smoothScroll'
import { buildExternalEditorUrl, openInExternalEditor } from '@/services/native'
import { formatShortcut } from '@/services/shortcuts'
import { buildSplitDiffRows, type SplitDiffRow } from '@/services/splitDiff'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import { useSearchStore } from '@/stores/search'
import { useSettingsStore } from '@/stores/settings'
import type { DiffSide, TourStep } from '@/types/pr'
import CodeHoverPopover from './CodeHoverPopover.vue'
import CommentComposer from './CommentComposer.vue'
import DiffCommentPullout from './DiffCommentPullout.vue'
import DiffContextToolbar from './DiffContextToolbar.vue'
import DiffSegmentBlock from './DiffSegmentBlock.vue'
import DiffStepHeader from './DiffStepHeader.vue'
import ImageDiffViewer from './ImageDiffViewer.vue'
import MarkdownContent from './MarkdownContent.vue'
import MarkdownDiffPreview from './MarkdownDiffPreview.vue'
import ReviewThreadCard from './ReviewThreadCard.vue'

const props = defineProps<{
  step: TourStep
}>()

const auth = useAuthStore()
const review = useReviewStore()
const search = useSearchStore()
const settings = useSettingsStore()
const modF = formatShortcut('Mod+F')

const expandedGaps = ref<Set<string>>(new Set())
const isGeneratedExpanded = ref(false)
const showSvgSource = ref(false)
const showMarkdownPreview = ref(false)
const showMarkdownChanges = ref(true)
const flashPreviewBlockId = ref<string | null>(null)
let flashPreviewTimer: ReturnType<typeof setTimeout> | null = null

const baseImageSrc = ref<string | null>(null)
const headImageSrc = ref<string | null>(null)
const isLoadingImages = ref(false)
const imageLoadError = ref<string | null>(null)
const baseImageDims = ref<{ width: number; height: number } | null>(null)
const headImageDims = ref<{ width: number; height: number } | null>(null)
const imageDataUrlCache = new Map<string, string | null>()
let imageLoadSeq = 0

const flashLineKey = ref<string | null>(null)
let flashLineTimer: ReturnType<typeof setTimeout> | null = null

// Refs for layout, scroll, and sticky header
const viewerRootRef = ref<HTMLElement | null>(null)
const diffSurfaceRef = ref<HTMLElement | null>(null)
const unifiedScrollRef = ref<HTMLElement | null>(null)
const headerCompRef = ref<InstanceType<typeof DiffStepHeader> | null>(null)
const isHeaderScrolledOut = ref(false)
const compactHeaderHeight = ref(0)
let headerScrollEl: HTMLElement | null = null
let compactHeaderResizeObserver: ResizeObserver | null = null

// File type & preview computeds
const isGeneratedStep = computed(() =>
  Boolean(props.step.isGenerated || props.step.file.isGenerated),
)
const isCollapsedGenerated = computed(() => isGeneratedStep.value && !isGeneratedExpanded.value)
const isPureRenameFile = computed(() => isPureRename(props.step.file))
const isImageFile = computed(() =>
  Boolean(props.step.file.isImage || isImageFilePath(props.step.file.path)),
)
const isSvgFile = computed(() => props.step.file.path.toLowerCase().endsWith('.svg'))
const isMarkdownFile = computed(() => /\.(md|markdown)$/i.test(props.step.file.path))
const markdownPreviewSource = computed(() => {
  if (!isMarkdownFile.value) return null
  if (props.step.file.status === 'deleted') return props.step.file.baseContent ?? null
  return props.step.file.headContent ?? props.step.file.baseContent ?? null
})
const canPreviewMarkdown = computed(
  () => isMarkdownFile.value && Boolean(markdownPreviewSource.value?.trim()),
)
const isNonImageBinary = computed(
  () =>
    !isImageFile.value &&
    !isPureRenameFile.value &&
    Boolean(props.step.file.isBinary || isBinaryFilePath(props.step.file.path)),
)
const showImagePreview = computed(
  () => isImageFile.value && (!isSvgFile.value || !showSvgSource.value),
)
const fileExtensionBadge = computed(() => {
  const name = props.step.file.path.split('/').pop() ?? ''
  const idx = name.lastIndexOf('.')
  return idx > 0 ? name.slice(idx + 1).toUpperCase() : 'BIN'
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

// Diff segments & split rows
const segments = computed(() =>
  buildDiffSegments(props.step.file, {
    ignoreWhitespace: review.ignoreWhitespace,
    movedCode: review.movedCodeIndex,
  }),
)

function equivalenceForSegment(seg: DiffSegment) {
  if (seg.kind !== 'hunk') return null
  return review.equivalenceByPath.get(props.step.file.path)?.byHunkId.get(seg.id) ?? null
}

const markdownPlainImageContext = computed(() => {
  const isDeleted = props.step.file.status === 'deleted'
  return {
    filePath: isDeleted
      ? (props.step.file.previousPath ?? props.step.file.path)
      : props.step.file.path,
    refOid: isDeleted ? review.pr?.baseRefOid : review.pr?.headRefOid,
    owner: review.pr?.owner,
    repo: review.pr?.repo,
    side: (isDeleted ? 'base' : 'head') as 'base' | 'head',
  }
})

const markdownDiffBlocks = computed<MarkdownDiffBlock[]>(() => {
  if (!canPreviewMarkdown.value) return []
  return buildMarkdownDiffBlocks({
    baseContent: props.step.file.baseContent,
    headContent: props.step.file.headContent,
    status: props.step.file.status,
    segments: segments.value,
    repoContext: review.pr ? { owner: review.pr.owner, repo: review.pr.repo } : undefined,
    imageContext: {
      filePath: props.step.file.path,
      previousFilePath: props.step.file.previousPath,
      baseRefOid: review.pr?.baseRefOid,
      headRefOid: review.pr?.headRefOid,
      owner: review.pr?.owner,
      repo: review.pr?.repo,
    },
  })
})

const gapSegments = computed(() => segments.value.filter((seg) => seg.kind === 'gap'))
const allGapsExpanded = computed(
  () =>
    gapSegments.value.length > 0 &&
    gapSegments.value.every((seg) => expandedGaps.value.has(seg.id)),
)

function toggleViewFullFile() {
  if (allGapsExpanded.value) {
    expandedGaps.value = new Set()
  } else {
    expandedGaps.value = new Set(gapSegments.value.map((seg) => seg.id))
  }
}

function toggleGap(gapId: string) {
  const next = new Set(expandedGaps.value)
  if (next.has(gapId)) next.delete(gapId)
  else next.add(gapId)
  expandedGaps.value = next
}

const isSingleSidedFile = computed(
  () => props.step.file.status === 'added' || props.step.file.status === 'deleted',
)
const useSplitView = computed(
  () => settings.diffViewMode === 'split' && !isSingleSidedFile.value,
)

const splitRowsBySegmentId = computed(() => {
  const map = new Map<string, SplitDiffRow[]>()
  if (!useSplitView.value) return map
  for (const seg of segments.value) {
    map.set(seg.id, buildSplitDiffRows(seg.lines))
  }
  return map
})

const visibleLines = computed<DiffLine[]>(() => {
  if (
    isCollapsedGenerated.value ||
    showImagePreview.value ||
    isNonImageBinary.value ||
    (showMarkdownPreview.value && canPreviewMarkdown.value)
  ) {
    return []
  }
  const list: DiffLine[] = []
  for (const seg of segments.value) {
    if (seg.kind === 'gap' && !expandedGaps.value.has(seg.id)) continue
    list.push(...seg.lines)
  }
  return list
})

// ── Composables ──────────────────────────────────────────────────────────────
let dragFocusRef: { value: string | null } | null = null
let isDraggingRef: { value: boolean } | null = null

const {
  activeScopes,
  activeReplacedCount,
  activeLineNumber,
  hoverState,
  activeHoverInfo,
  hoverBreadcrumbs,
  hoverableSymbols,
  baseHoverableSymbols,
  popoverHoverableSymbols,
  headLocalScope,
  baseLocalScope,
  closePopoverImmediately,
  popHoverStackEntry,
  dismissPopoverOnScroll,
  handleUsageHover,
  isHoveredUsageLine,
  handleLineMouseEnter,
  handleContextLineMouseEnter,
  handleContextLineMouseLeave,
  handleIdentMouseEnter,
  handleIdentMouseLeave,
  handlePopoverMouseEnter,
  handlePopoverMouseLeave,
  handleExpandSnippet,
  handleDrillDown,
  handleNavigateBreadcrumb,
  handleJumpFromPopover,
} = useCodeHover({
  file: () => props.step.file,
  isDraggingSelection: () => isDraggingRef?.value ?? false,
  onDragFocus: (key) => {
    if (dragFocusRef) dragFocusRef.value = key
  },
})

// Split-view synchronized horizontal scroll
const splitLeftTrackRef = ref<HTMLElement | null>(null)
const splitRightTrackRef = ref<HTMLElement | null>(null)
const splitScrollWidth = ref({ left: 0, right: 0 })
const splitScrollLeft = ref({ left: 0, right: 0 })
let splitResizeObserver: ResizeObserver | null = null

function syncSplitSideScroll(side: 'left' | 'right', scrollLeft: number) {
  splitScrollLeft.value[side] = scrollLeft
  const pres = diffSurfaceRef.value?.querySelectorAll<HTMLPreElement>(
    `pre[data-split-side="${side}"]`,
  )
  if (!pres) return
  for (const pre of pres) {
    if (pre.scrollLeft !== scrollLeft) {
      pre.scrollLeft = scrollLeft
    }
  }
}

function handleSplitTrackScroll(side: 'left' | 'right') {
  const track = side === 'left' ? splitLeftTrackRef.value : splitRightTrackRef.value
  if (!track) return
  dismissPopoverOnScroll()
  syncSplitSideScroll(side, track.scrollLeft)
}

function handleSplitCellWheel(event: WheelEvent, side: 'left' | 'right') {
  if (!useSplitView.value || settings.wrapLines) return
  const dx =
    event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)
      ? event.deltaY
      : event.deltaX
  if (dx === 0 || (!event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY))) {
    return
  }
  const track = side === 'left' ? splitLeftTrackRef.value : splitRightTrackRef.value
  if (!track || track.scrollWidth <= track.clientWidth) return

  event.preventDefault()
  const maxScroll = track.scrollWidth - track.clientWidth
  const nextLeft = Math.max(0, Math.min(maxScroll, track.scrollLeft + dx))
  if (track.scrollLeft !== nextLeft) {
    dismissPopoverOnScroll()
    track.scrollLeft = nextLeft
  }
  syncSplitSideScroll(side, nextLeft)
}

function measureSplitOverflow() {
  if (!useSplitView.value || settings.wrapLines || !diffSurfaceRef.value) {
    splitScrollWidth.value = { left: 0, right: 0 }
    splitScrollLeft.value = { left: 0, right: 0 }
    return
  }

  const nextWidths = { left: 0, right: 0 }
  for (const side of ['left', 'right'] as const) {
    const pres = diffSurfaceRef.value.querySelectorAll<HTMLPreElement>(
      `pre[data-split-side="${side}"]`,
    )
    let maxScrollWidth = 0
    let clientWidth = 0
    for (const pre of pres) {
      if (pre.clientWidth > 0) clientWidth = pre.clientWidth
      if (pre.scrollWidth > maxScrollWidth) maxScrollWidth = pre.scrollWidth
    }
    const overflows = clientWidth > 0 && maxScrollWidth > clientWidth + 1
    nextWidths[side] = overflows ? maxScrollWidth : 0
    const clamped = overflows
      ? Math.min(splitScrollLeft.value[side], maxScrollWidth - clientWidth)
      : 0
    syncSplitSideScroll(side, clamped)
  }

  splitScrollWidth.value = nextWidths
  void nextTick(() => {
    if (splitLeftTrackRef.value) {
      splitLeftTrackRef.value.scrollLeft = splitScrollLeft.value.left
    }
    if (splitRightTrackRef.value) {
      splitRightTrackRef.value.scrollLeft = splitScrollLeft.value.right
    }
  })
}

const {
  isFileSearchOpen,
  allDiffLines,
  searchMatchSet,
  activeMatchKey,
  searchMatchRangesByKey,
  findLineRow,
  ensureLineRendered,
  openDiffSearch,
  searchMatchClass,
} = useDiffSearch({
  filePath: () => props.step.file.path,
  segments,
  expandedGaps,
  isGeneratedExpanded,
  isCollapsedGenerated,
  showMarkdownPreview,
  isSvgFile,
  showSvgSource,
  diffSurfaceRef,
  unifiedScrollRef,
  wrapLines: () => settings.wrapLines,
  onRevealSplitHorizontal: (side, nextLeft) => {
    const track = side === 'left' ? splitLeftTrackRef.value : splitRightTrackRef.value
    if (track) track.scrollLeft = nextLeft
    syncSplitSideScroll(side, nextLeft)
  },
})

const {
  activeComposer,
  fileComposerOpen,
  editingDraftId,
  draftEditError,
  flashDraftId,
  activePreviewComposer,
  isDraggingSelection,
  dragFocusKey,
  selectedRange,
  selectionRowClass,
  fileThreads,
  fileDrafts,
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
} = useInlineComments({
  file: () => props.step.file,
  visibleLines,
  allDiffLines,
  ensureLineRendered,
  onCloseHover: closePopoverImmediately,
  keyboardAnchorKey: computed(() => diffCursor.selectionAnchorKey.value),
  keyboardFocusKey: computed(() => diffCursor.cursorKey.value),
})

isDraggingRef = isDraggingSelection
dragFocusRef = dragFocusKey

function restoreDiffFocus() {
  if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
    const tag = document.activeElement.tagName.toLowerCase()
    if (tag === 'textarea' || tag === 'input' || document.activeElement.isContentEditable) {
      document.activeElement.blur()
    }
  }
  diffSurfaceRef.value?.focus({ preventScroll: true })
}

const diffCursor = useDiffCursor({
  visibleLines,
  segments,
  expandedGaps,
  useSplitView,
  toggleGap,
  getScrollContainer: () => headerScrollEl ?? (viewerRootRef.value ? getScrollParent(viewerRootRef.value) : null),
  getDiffSurface: () => diffSurfaceRef.value,
  getHeaderOffset: () => compactHeaderHeight.value + 44,
  onOpenComposer: (range) => {
    requestAnimationFrame(() => {
      openComposerForRange(range.startLine, range.endLine, range.selectedKeys)
      void nextTick(() => {
        const targetEl = diffSurfaceRef.value?.querySelector<HTMLElement>(
          `[data-diff-line-key="${CSS.escape(range.endLine.key)}"]`,
        )
        targetEl?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
      })
    })
  },
  onOpenFileComposer: () => {
    requestAnimationFrame(() => {
      openFileComposer()
      void nextTick(() => {
        const el = viewerRootRef.value?.querySelector<HTMLElement>('[data-file-composer]')
        el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
      })
    })
  },
})

async function handleCreateDraftAndRestore(body: string) {
  await handleCreateDraft(body)
  await nextTick()
  restoreDiffFocus()
}

function handleCancelComposerAndRestore() {
  activeComposer.value = null
  void nextTick(restoreDiffFocus)
}

async function handleCreateFileDraftAndRestore(body: string) {
  await handleCreateFileDraft(body)
  await nextTick()
  restoreDiffFocus()
}

function handleCancelFileComposerAndRestore() {
  fileComposerOpen.value = false
  void nextTick(restoreDiffFocus)
}

function handleViewerEscape(): boolean {
  if (hoverState.value) {
    closePopoverImmediately()
    return true
  }
  if (activeComposer.value) {
    handleCancelComposerAndRestore()
    return true
  }
  if (fileComposerOpen.value) {
    handleCancelFileComposerAndRestore()
    return true
  }
  return diffCursor.handleEscape()
}

useDiffKeyboard({
  onOpenSearch: openDiffSearch,
  isHoverOpen: () => Boolean(hoverState.value),
  hoverStackDepth: () => hoverState.value?.stack.length ?? 0,
  onCloseHover: closePopoverImmediately,
  onPopHover: popHoverStackEntry,
})

// ── Syntax highlighting & line presentation helpers ──────────────────────────
const diffTokenCache = computed(() =>
  createDiffTokenCache({
    segments: segments.value,
    language: props.step.file.language,
    headSymbols: hoverableSymbols.value,
    baseSymbols: baseHoverableSymbols.value,
    headLocalScope: headLocalScope.value,
    baseLocalScope: baseLocalScope.value,
    disabled:
      isCollapsedGenerated.value ||
      isPureRenameFile.value ||
      showImagePreview.value ||
      isNonImageBinary.value,
  }),
)

const tokenizedByKey = computed(() => {
  const cache = diffTokenCache.value
  cache.highlightExpandedGaps(expandedGaps.value)
  return {
    get: (key: string) => cache.partsByKey.get(key),
  }
})

function inlineChangeClass(
  pt: DiffTokenPart | SearchTokenPart,
  lineType: DiffLine['type'],
): string {
  if (!pt.changed || ('searchMatch' in pt && pt.searchMatch)) return ''
  const classes = [lineType === 'add' ? 'bg-diff-add-word' : 'bg-diff-del-word']
  if (pt.changeStart) classes.push('rounded-l-[3px]')
  if (pt.changeEnd) classes.push('rounded-r-[3px]')
  return classes.join(' ')
}

function lineTokenParts(line: DiffLine): readonly (DiffTokenPart | SearchTokenPart)[] {
  const parts = tokenizedByKey.value.get(line.key) ?? []
  const ranges = searchMatchRangesByKey.value.get(line.key)
  if (!ranges || ranges.length === 0) return parts
  return applySearchMatchRanges(parts, ranges)
}

const hoveredMoveId = ref<string | null>(null)
let hoverMoveClearTimer: ReturnType<typeof setTimeout> | null = null

function clearHoverMoveTimer(): void {
  if (hoverMoveClearTimer !== null) {
    clearTimeout(hoverMoveClearTimer)
    hoverMoveClearTimer = null
  }
}

function diffLineSurfaceClass(line: DiffLine): string {
  if (line.moved) {
    if (hoveredMoveId.value === line.moved.moveId) {
      return 'border-l-diff-move-border bg-diff-move-active'
    }
    return 'border-l-diff-move-border bg-diff-move hover:bg-diff-move-hover'
  }
  if (line.type === 'add') return 'border-l-diff-add-border bg-diff-add hover:bg-diff-add-hover'
  if (line.type === 'del') return 'border-l-diff-del-border bg-diff-del hover:bg-diff-del-hover'
  return 'border-l-transparent hover:bg-diff-hover'
}

function diffLineSignClass(line: DiffLine): string {
  if (line.moved) return 'text-diff-move-text'
  if (line.type === 'add') return 'text-diff-add-text'
  if (line.type === 'del') return 'text-diff-del-text'
  return 'text-code-gutter-text'
}

function movedBadgeLabel(line: DiffLine): string {
  if (!line.moved || (line.type !== 'add' && line.type !== 'del')) return ''
  return formatMovedBadgeLabel(props.step.file.path, line.type, line.moved)
}

function movedBadgeTitle(line: DiffLine): string {
  if (!line.moved) return ''
  const verb = line.type === 'add' ? 'Moved from' : 'Moved to'
  return `${verb} ${line.moved.peerPath}:${line.moved.peerStartLine} (${line.moved.blockLength} lines) — Click to jump`
}

function jumpToMovedPeer(moved: MovedLineInfo): void {
  clearHoverMoveTimer()
  hoveredMoveId.value = null
  review.goToFileLine(moved.peerPath, moved.peerStartLine, moved.peerSide)
}

function handleHoverMovedRegion(moveId: string | null): void {
  clearHoverMoveTimer()
  if (moveId !== null) {
    hoveredMoveId.value = moveId
  } else {
    hoverMoveClearTimer = setTimeout(() => {
      hoverMoveClearTimer = null
      hoveredMoveId.value = null
    }, 40)
  }
}

// ── Image diff loading ───────────────────────────────────────────────────────
function svgTextToDataUrl(svg: string | null): string | null {
  if (!svg) return null
  try {
    const bytes = new TextEncoder().encode(svg)
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    return `data:image/svg+xml;base64,${btoa(binary)}`
  } catch {
    return null
  }
}

async function loadImageDiffAssets() {
  const file = props.step.file
  baseImageSrc.value = null
  headImageSrc.value = null
  baseImageDims.value = null
  headImageDims.value = null
  imageLoadError.value = null

  if (!isImageFile.value) return

  if (file.baseImageDataUrl !== undefined) {
    baseImageSrc.value = file.baseImageDataUrl
  } else if (isSvgFile.value && file.baseContent) {
    baseImageSrc.value = svgTextToDataUrl(file.baseContent)
  }

  if (file.headImageDataUrl !== undefined) {
    headImageSrc.value = file.headImageDataUrl
  } else if (isSvgFile.value && file.headContent) {
    headImageSrc.value = svgTextToDataUrl(file.headContent)
  }

  const pr = review.pr
  if (!pr || pr.isMock || !auth.pat) return

  const needBase = file.status !== 'added' && !baseImageSrc.value
  const needHead = file.status !== 'deleted' && !headImageSrc.value
  if (!needBase && !needHead) return

  const reqId = ++imageLoadSeq
  isLoadingImages.value = true

  try {
    const fetchCached = async (
      path: string,
      refOid: string,
      sha?: string,
    ): Promise<string | null> => {
      const cacheKey = `${pr.owner}/${pr.repo}:${refOid}:${path}`
      if (imageDataUrlCache.has(cacheKey)) {
        return imageDataUrlCache.get(cacheKey) ?? null
      }
      const url = await fetchFileBlobDataUrl(auth.pat, pr.owner, pr.repo, path, refOid, sha)
      imageDataUrlCache.set(cacheKey, url)
      return url
    }

    const [baseUrl, headUrl] = await Promise.all([
      needBase
        ? fetchCached(file.previousPath ?? file.path, pr.baseRefOid)
        : Promise.resolve(baseImageSrc.value),
      needHead
        ? fetchCached(file.path, pr.headRefOid, file.sha)
        : Promise.resolve(headImageSrc.value),
    ])

    if (reqId !== imageLoadSeq) return
    baseImageSrc.value = baseUrl
    headImageSrc.value = headUrl
  } catch (err) {
    if (reqId !== imageLoadSeq) return
    imageLoadError.value = err instanceof Error ? err.message : 'Failed to load image preview'
  } finally {
    if (reqId === imageLoadSeq) {
      isLoadingImages.value = false
    }
  }
}

function handleBaseImageLoad(e: Event) {
  const img = e.target as HTMLImageElement | null
  if (img && img.naturalWidth && img.naturalHeight) {
    baseImageDims.value = { width: img.naturalWidth, height: img.naturalHeight }
  }
}

function handleHeadImageLoad(e: Event) {
  const img = e.target as HTMLImageElement | null
  if (img && img.naturalWidth && img.naturalHeight) {
    headImageDims.value = { width: img.naturalWidth, height: img.naturalHeight }
  }
}

// ── Pullout layout ───────────────────────────────────────────────────────────
const commentPulloutOpen = computed({
  get: () => review.commentPulloutOpen,
  set: (next: boolean) => {
    review.toggleCommentPullout(next)
  },
})
const isPulloutOverlay = ref(true)
const pulloutTop = ref(0)
const pulloutHeight = ref(0)
const pulloutHostExists = ref(false)
const PULLOUT_WIDTH_PX = 320
const MIN_DOCKED_MAIN_WIDTH_PX = 760
let pulloutResizeObserver: ResizeObserver | null = null

function updatePulloutLayout() {
  const rootEl = viewerRootRef.value
  if (!rootEl) return
  const mainEl = rootEl.closest('main')
  const viewerRect = rootEl.getBoundingClientRect()
  if (mainEl) {
    const mainRect = mainEl.getBoundingClientRect()
    pulloutTop.value = mainRect.top
    pulloutHeight.value = mainRect.height
    const availableWidth =
      mainRect.width + (commentPulloutOpen.value && !isPulloutOverlay.value ? PULLOUT_WIDTH_PX : 0)
    isPulloutOverlay.value = availableWidth < MIN_DOCKED_MAIN_WIDTH_PX
  } else {
    pulloutTop.value = 0
    pulloutHeight.value = 0
    isPulloutOverlay.value = window.innerWidth - viewerRect.right < PULLOUT_WIDTH_PX + 12
  }
}

// ── Line & preview jump navigation ───────────────────────────────────────────
function findDiffLine(targetLine: number, side?: DiffSide): DiffLine | undefined {
  if (allDiffLines.value.length === 0) return undefined
  return side === 'LEFT'
    ? (allDiffLines.value.find((l) => l.oldLineNumber === targetLine && l.type === 'del') ??
       allDiffLines.value.find((l) => l.oldLineNumber === targetLine) ??
       allDiffLines.value.find((l) => l.newLineNumber === targetLine) ??
       allDiffLines.value.find((l) => l.commentLine === targetLine))
    : side === 'RIGHT'
      ? (allDiffLines.value.find((l) => l.newLineNumber === targetLine && l.type === 'add') ??
         allDiffLines.value.find((l) => l.newLineNumber === targetLine) ??
         allDiffLines.value.find((l) => l.commentLine === targetLine) ??
         allDiffLines.value.find((l) => l.oldLineNumber === targetLine))
      : (allDiffLines.value.find((l) => l.newLineNumber === targetLine) ??
         allDiffLines.value.find((l) => l.commentLine === targetLine) ??
         allDiffLines.value.find((l) => l.oldLineNumber === targetLine))
}

function isLineReachable(targetLine: number, side: DiffSide): boolean {
  return findDiffLine(targetLine, side) !== undefined
}

async function jumpToFileCommentsSection(): Promise<void> {
  await nextTick()
  const el = viewerRootRef.value?.querySelector<HTMLElement>('[data-testid="file-level-comments"]')
  el?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
}

async function scrollToSourceLine(
  targetLine: number,
  side?: DiffSide,
  behavior: ScrollBehavior = 'smooth',
): Promise<boolean> {
  const line = findDiffLine(targetLine, side)
  if (!line) return false

  ensureLineRendered(line.key)
  await nextTick()
  const row = findLineRow(line.key)
  if (!row) return false
  row.scrollIntoView({ block: 'center', inline: 'nearest', behavior })
  flashLineKey.value = line.key
  if (flashLineTimer) clearTimeout(flashLineTimer)
  flashLineTimer = setTimeout(() => {
    flashLineKey.value = null
  }, 1800)
  return true
}

async function jumpFromPreviewToSource(anchor: MarkdownDiffLineAnchor) {
  await scrollToSourceLine(anchor.line, anchor.side)
}

async function jumpFromHunkToPreview(seg: DiffSegment) {
  if (!canPreviewMarkdown.value) return
  const changedLines = seg.lines.filter((l) => l.type === 'add' || l.type === 'del')
  const probeLines = changedLines.length > 0 ? changedLines : seg.lines

  showMarkdownPreview.value = true
  showMarkdownChanges.value = true
  await nextTick()

  const match =
    markdownDiffBlocks.value.find((block) => {
      if (block.changeKind === 'unchanged') return false
      return probeLines.some((line) => {
        if (line.type === 'del' && line.oldLineNumber !== null && block.baseRange) {
          return (
            line.oldLineNumber >= block.baseRange.startLine &&
            line.oldLineNumber <= block.baseRange.endLine
          )
        }
        if (line.newLineNumber !== null && block.headRange) {
          return (
            line.newLineNumber >= block.headRange.startLine &&
            line.newLineNumber <= block.headRange.endLine
          )
        }
        return false
      })
    }) ?? markdownDiffBlocks.value.find((b) => b.changeKind !== 'unchanged')

  if (!match) return
  const el = diffSurfaceRef.value?.querySelector<HTMLElement>(
    `[data-md-block-id="${CSS.escape(match.id)}"]`,
  )
  if (!el) return
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
  flashPreviewBlockId.value = match.id
  if (flashPreviewTimer) clearTimeout(flashPreviewTimer)
  flashPreviewTimer = setTimeout(() => {
    flashPreviewBlockId.value = null
  }, 1800)
}

let skipSavedScrollRestore = false

async function revealFocusedLine(instant = false) {
  const target = review.focusedLine
  if (!target || target.path !== props.step.file.path) return
  if (allDiffLines.value.length === 0 || !diffSurfaceRef.value) return

  skipSavedScrollRestore = true
  if (instant && typeof requestAnimationFrame === 'function') {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
  const revealed = await scrollToSourceLine(target.line, target.side, instant ? 'auto' : 'smooth')
  if (!revealed || review.focusedLine?.path !== target.path) {
    if (!revealed) review.focusedLine = null
    return
  }
  review.focusedLine = null
}

const linkedRepoPath = computed(() => {
  if (!review.pr) return null
  return review.repoPaths[`${review.pr.owner}/${review.pr.repo}`] ?? null
})

async function openStepInEditor(line = 1) {
  if (!linkedRepoPath.value) return
  const url = buildExternalEditorUrl(
    settings.externalEditor,
    settings.externalEditorCustomCommand,
    linkedRepoPath.value,
    props.step.file.path,
    line,
  )
  if (url) {
    await openInExternalEditor(url)
  }
}

// ── Compact sticky step header tracking ──────────────────────────────────────
function updateCompactHeaderHeight() {
  const compactEl = headerCompRef.value?.compactHeaderRef
  const height = compactEl?.getBoundingClientRect().height ?? 0
  compactHeaderHeight.value = height > 1 ? Math.floor(height) - 1 : 0
}

function updateStickyHeaderState() {
  const stepEl = headerCompRef.value?.stepHeaderRef
  if (!stepEl) return
  const scrollerTop =
    headerScrollEl &&
    headerScrollEl !== document.documentElement &&
    headerScrollEl !== document.body
      ? headerScrollEl.getBoundingClientRect().top
      : 0

  const scrolledOut = stepEl.getBoundingClientRect().bottom <= scrollerTop + 1
  if (isHeaderScrolledOut.value !== scrolledOut) {
    isHeaderScrolledOut.value = scrolledOut
    if (scrolledOut) {
      void nextTick(updateCompactHeaderHeight)
    }
  }
}

function handleStepScroll() {
  dismissPopoverOnScroll()
  updateStickyHeaderState()
  if (headerScrollEl) {
    review.setStepScrollTop(props.step.file.path, headerScrollEl.scrollTop)
  }
}

// ── Watchers & lifecycle ─────────────────────────────────────────────────────
watch(
  () => props.step.file.path,
  () => {
    expandedGaps.value = new Set()
    diffCursor.clearCursor()
    isGeneratedExpanded.value = false
    showSvgSource.value = false
    showMarkdownPreview.value = false
    activeComposer.value = null
    activePreviewComposer.value = null
    flashPreviewBlockId.value = null
    fileComposerOpen.value = false
    activeScopes.value = []
    activeReplacedCount.value = 0
    activeLineNumber.value = null
    clearHoverMoveTimer()
    hoveredMoveId.value = null
    closePopoverImmediately()
    void loadImageDiffAssets()
  },
  { immediate: true },
)

watch(
  [
    useSplitView,
    () => settings.wrapLines,
    () => settings.codeFontSize,
    () => settings.tabSize,
    () => props.step.file.path,
    () => expandedGaps.value.size,
    isGeneratedExpanded,
    showSvgSource,
    showMarkdownPreview,
  ],
  () => {
    void nextTick(measureSplitOverflow)
  },
)

watch(
  () => [review.focusedLine, allDiffLines.value] as const,
  () => void revealFocusedLine(false),
  { flush: 'post' },
)

watch(
  () => review.focusedFileComments,
  (target) => {
    if (!target || target.path !== props.step.file.path) return
    review.focusedFileComments = null
    void jumpToFileCommentsSection()
  },
  { immediate: true, flush: 'post' },
)

watch(
  () => review.commentPulloutOpen,
  () => {
    void nextTick(updatePulloutLayout)
  },
)

onMounted(() => {
  void nextTick(() => {
    pulloutHostExists.value =
      typeof document !== 'undefined' && Boolean(document.getElementById('comment-pullout-host'))
  })
  if (typeof ResizeObserver !== 'undefined' && diffSurfaceRef.value) {
    splitResizeObserver = new ResizeObserver(() => {
      measureSplitOverflow()
    })
    splitResizeObserver.observe(diffSurfaceRef.value)
  }
  void nextTick(measureSplitOverflow)

  updatePulloutLayout()
  window.addEventListener('resize', updatePulloutLayout)
  if (typeof ResizeObserver !== 'undefined' && viewerRootRef.value) {
    pulloutResizeObserver = new ResizeObserver(updatePulloutLayout)
    pulloutResizeObserver.observe(viewerRootRef.value)
    const mainEl = viewerRootRef.value.closest('main')
    if (mainEl) pulloutResizeObserver.observe(mainEl)
  }

  const stepEl = headerCompRef.value?.stepHeaderRef ?? null
  if (stepEl) {
    headerScrollEl = getScrollParent(stepEl)
    headerScrollEl.addEventListener('scroll', handleStepScroll, { passive: true })
    updateStickyHeaderState()
  }

  const compactEl = headerCompRef.value?.compactHeaderRef ?? null
  if (typeof ResizeObserver !== 'undefined' && compactEl) {
    compactHeaderResizeObserver = new ResizeObserver(() => {
      updateCompactHeaderHeight()
      updateStickyHeaderState()
    })
    compactHeaderResizeObserver.observe(compactEl)
  }

  if (!skipSavedScrollRestore && !review.focusedLine && !review.focusedFileComments) {
    const savedScrollTop = review.getStepScrollTop(props.step.file.path)
    if (savedScrollTop > 0 && headerScrollEl) {
      void nextTick().then(() => {
        if (!skipSavedScrollRestore) {
          headerScrollEl?.scrollTo({ top: savedScrollTop })
        }
      })
    }
  }

  void revealFocusedLine(true)
})

  onBeforeUnmount(() => {
  pulloutHostExists.value = false
  if (flashPreviewTimer) clearTimeout(flashPreviewTimer)
  if (flashLineTimer) clearTimeout(flashLineTimer)
  clearHoverMoveTimer()
  splitResizeObserver?.disconnect()
  splitResizeObserver = null
  window.removeEventListener('resize', updatePulloutLayout)
  pulloutResizeObserver?.disconnect()
  pulloutResizeObserver = null
  if (headerScrollEl) {
    review.setStepScrollTop(props.step.file.path, headerScrollEl.scrollTop)
    headerScrollEl.removeEventListener('scroll', handleStepScroll)
  }
  compactHeaderResizeObserver?.disconnect()
})

function makeSplitHorizontalTarget(
  side: 'left' | 'right',
  trackRef: typeof splitLeftTrackRef,
): ScrollAxisTarget {
  return {
    getScroll: () => trackRef.value?.scrollLeft ?? 0,
    getMaxScroll: () => {
      const track = trackRef.value
      return track ? Math.max(0, track.scrollWidth - track.clientWidth) : 0
    },
    setScroll: (nextLeft: number) => {
      const track = trackRef.value
      if (!track) return
      if (track.scrollLeft !== nextLeft) {
        dismissPopoverOnScroll()
        track.scrollLeft = nextLeft
      }
      syncSplitSideScroll(side, nextLeft)
    },
  }
}

const splitLeftHorizontalTarget = makeSplitHorizontalTarget('left', splitLeftTrackRef)
const splitRightHorizontalTarget = makeSplitHorizontalTarget('right', splitRightTrackRef)

const unifiedHorizontalTarget: ScrollAxisTarget = {
  getScroll: () => unifiedScrollRef.value?.scrollLeft ?? 0,
  getMaxScroll: () => {
    const el = unifiedScrollRef.value
    return el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0
  },
  setScroll: (nextLeft: number) => {
    const el = unifiedScrollRef.value
    if (!el) return
    if (el.scrollLeft !== nextLeft) {
      dismissPopoverOnScroll()
      el.scrollLeft = nextLeft
    }
  },
}

function getHorizontalScrollTargets(): ScrollAxisTarget[] {
  if (
    settings.wrapLines ||
    isCollapsedGenerated.value ||
    isPureRenameFile.value ||
    showImagePreview.value ||
    isNonImageBinary.value ||
    (showMarkdownPreview.value && canPreviewMarkdown.value)
  ) {
    return []
  }

  if (useSplitView.value) {
    return [splitLeftHorizontalTarget, splitRightHorizontalTarget].filter(
      (target) => target.getMaxScroll() > 0,
    )
  }

  return unifiedHorizontalTarget.getMaxScroll() > 0 ? [unifiedHorizontalTarget] : []
}

defineExpose({
  getHorizontalScrollTargets,
  handleKeydown: diffCursor.handleKeydown,
  handleEscape: handleViewerEscape,
  isCursorActive: diffCursor.isCursorActive,
})
</script>

<template>
  <div ref="viewerRootRef" class="mx-auto max-w-6xl space-y-4 p-5 pb-16">
    <DiffStepHeader
      ref="headerCompRef"
      :step="step"
      :is-generated-step="isGeneratedStep"
      :is-header-scrolled-out="isHeaderScrolledOut"
      :active-line-number="activeLineNumber"
      :active-composer-line="activeComposer?.line ?? null"
      :is-file-search-open="isFileSearchOpen"
      :file-composer-open="fileComposerOpen"
      :comment-pullout-open="commentPulloutOpen"
      :total-file-comment-count="totalFileCommentCount"
      :mod-f="modF"
      @open-search="openDiffSearch"
      @close-search="search.close('dismiss')"
      @toggle-file-composer="fileComposerOpen ? (fileComposerOpen = false) : openFileComposer()"
      @toggle-comment-pullout="commentPulloutOpen = !commentPulloutOpen; updatePulloutLayout()"
      @open-step-in-editor="openStepInEditor"
    />

    <!-- Tour Complete Wrap-Up Banner -->
    <div
      v-if="review.showTourCompleteBanner"
      role="status"
      data-testid="tour-complete-banner"
      class="stroll-card animate-pop-in flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-pine-border bg-pine-soft/75 px-4 py-3"
    >
      <div class="flex min-w-0 items-center gap-3">
        <div
          class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-pine/15 text-pine-text"
        >
          <Sparkles class="h-4 w-4" />
        </div>
        <div class="min-w-0">
          <p class="text-xs font-semibold text-ink">
            You've walked through every file — ready to finish your review?
          </p>
          <p class="text-[11px] text-pine-text">
            All {{ review.tourSteps.length }}
            {{ review.tourSteps.length === 1 ? 'file' : 'files' }} reviewed
            <template v-if="review.draftComments.length > 0">
              · {{ review.draftComments.length }} pending
              {{ review.draftComments.length === 1 ? 'draft' : 'drafts' }}
            </template>
          </p>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-xl bg-pine px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-all hover:bg-pine-hover active:scale-[0.98]"
          title="Finish & Submit Review (R)"
          @click="review.openFinishReview()"
        >
          <Send class="h-3.5 w-3.5" />
          <span>Finish Review</span>
          <kbd
            class="rounded border border-white/25 bg-white/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-white"
          >
            R
          </kbd>
        </button>
        <button
          type="button"
          class="rounded-lg p-1.5 text-pine-text/70 transition-colors hover:bg-pine/10 hover:text-pine-text"
          title="Dismiss"
          aria-label="Dismiss tour complete banner"
          @click="review.dismissTourCompleteBanner()"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
    </div>

    <!-- File-level Comments (threads + drafts + composer) -->
    <div
      v-if="hasFileLevelSection"
      class="stroll-card overflow-hidden rounded-2xl border border-border bg-canvas py-1"
      data-testid="file-level-comments"
    >
      <div class="flex items-center gap-1.5 px-4 pt-2 text-[11px] font-medium text-ink-muted">
        <MessageSquare class="h-3 w-3" />
        <span>Comments on this file</span>
      </div>

      <ReviewThreadCard
        v-for="thread in fileLevelThreads"
        :key="thread.id"
        :thread="thread"
      />

      <div v-for="draft in fileLevelDrafts" :key="draft.id" class="py-1.5" :data-draft-id="draft.id">
        <template v-if="editingDraftId === draft.id">
          <CommentComposer
            :line="0"
            side="RIGHT"
            file-level
            :initial-body="draft.body"
            @submit="(body) => handleUpdateDraft(draft.id, body)"
            @cancel="cancelEditingDraft"
          />
          <p v-if="draftEditError" class="mx-3 text-[11px] text-crimson-text">{{ draftEditError }}</p>
        </template>
        <div
          v-else
          class="animate-pop-in mx-3 rounded-xl border border-ochre-border bg-ochre-soft p-3 font-sans transition-shadow"
          :class="flashDraftId === draft.id ? 'ring-2 ring-ochre-text' : ''"
        >
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="min-w-0 truncate font-semibold text-ochre-text">Pending Draft (File)</span>
            <div class="flex shrink-0 items-center gap-3 whitespace-nowrap">
              <button
                class="inline-flex items-center gap-1 text-ink-muted hover:text-ink"
                title="Edit draft"
                @click.stop="startEditingDraft(draft.id)"
              >
                <Pencil class="h-3 w-3" />
                <span>Edit</span>
              </button>
              <button
                class="inline-flex items-center gap-1 text-ink-muted hover:text-crimson-text"
                title="Delete draft"
                @click.stop="review.deleteDraftComment(draft.id)"
              >
                <Trash2 class="h-3 w-3" />
                <span>Discard</span>
              </button>
            </div>
          </div>
          <MarkdownContent :content="draft.body" class="mt-1 text-xs leading-relaxed text-ink" />
        </div>
      </div>

      <div v-if="fileComposerOpen" data-file-composer>
        <CommentComposer
          :line="0"
          side="RIGHT"
          file-level
          @submit="handleCreateFileDraftAndRestore"
          @cancel="handleCancelFileComposerAndRestore"
        />
      </div>

      <button
        v-else
        type="button"
        class="mx-3 my-2 inline-flex items-center gap-1 rounded-lg border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
        @click="openFileComposer"
      >
        <MessageSquarePlus class="h-3 w-3" />
        <span>Add file comment</span>
      </button>
    </div>

    <!-- Isolated Diff Surface -->
    <div
      ref="diffSurfaceRef"
      tabindex="-1"
      class="relative outline-none"
      :class="
        isCollapsedGenerated ||
        isPureRenameFile ||
        showImagePreview ||
        isNonImageBinary ||
        (showMarkdownPreview && canPreviewMarkdown)
          ? 'stroll-card overflow-hidden rounded-2xl border border-border bg-code'
          : ''
      "
    >
      <!-- Collapsed Generated / Lockfile Banner -->
      <div
        v-if="isCollapsedGenerated"
        class="flex flex-col items-center justify-center gap-3 bg-canvas-subtle/60 px-6 py-10 text-center"
      >
        <div class="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-canvas-elevated text-ink-muted">
          <FileCode2 class="h-5 w-5" />
        </div>
        <div class="space-y-1">
          <p class="text-xs font-medium text-ink">
            Generated / lockfile diff hidden to reduce noise
            <span class="ml-1 font-mono">
              (<span class="text-diff-add-text">+{{ step.file.additions }}</span> /
              <span class="text-diff-del-text">-{{ step.file.deletions }}</span>)
            </span>
          </p>
          <p class="text-[11px] text-ink-muted">
            Syntax highlighting is deferred until you expand this file.
          </p>
        </div>
        <button
          class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-canvas px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-terra-border hover:bg-terra-soft hover:text-terra-text"
          @click="isGeneratedExpanded = true"
        >
          <Eye class="h-3.5 w-3.5" />
          <span>Load Diff</span>
        </button>
      </div>

      <!-- Pure Rename (No Content Changes) -->
      <div
        v-else-if="isPureRenameFile"
        class="flex flex-col items-center justify-center gap-3 bg-canvas-subtle/60 px-6 py-10 text-center"
      >
        <div class="flex h-10 w-10 items-center justify-center rounded-xl border border-ochre-border bg-ochre-soft text-ochre-text">
          <ArrowRightLeft class="h-5 w-5" />
        </div>
        <div class="space-y-1">
          <p class="text-xs font-semibold text-ink">
            File renamed without content changes
          </p>
          <p
            v-if="step.file.previousPath"
            class="flex flex-wrap items-center justify-center gap-1.5 font-mono text-[11px] text-ink-muted"
          >
            <span class="break-all">{{ step.file.previousPath }}</span>
            <ArrowRight class="h-3 w-3 shrink-0 text-ochre-text" />
            <span class="break-all text-ink">{{ step.file.path }}</span>
          </p>
        </div>
      </div>

      <!-- Image Diff Preview -->
      <template v-else-if="showImagePreview">
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-canvas-subtle/95 px-3.5 py-1.5 text-[11px] text-ink-muted"
        >
          <div class="flex items-center gap-2">
            <ImageIcon class="h-3.5 w-3.5 text-terra" />
            <span>Image diff preview</span>
          </div>
          <button
            v-if="isSvgFile && segments.length > 0"
            class="inline-flex items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            @click="showSvgSource = true"
          >
            <Code2 class="h-3 w-3" />
            <span>View Source Diff</span>
          </button>
        </div>

        <ImageDiffViewer
          :file="step.file"
          :base-src="baseImageSrc"
          :head-src="headImageSrc"
          :is-loading="isLoadingImages"
          :load-error="imageLoadError"
          :base-dims="baseImageDims"
          :head-dims="headImageDims"
          @base-load="handleBaseImageLoad"
          @head-load="handleHeadImageLoad"
        />
      </template>

      <!-- Non-Image Binary File Card -->
      <div
        v-else-if="isNonImageBinary"
        class="flex flex-col items-center justify-center gap-3 bg-canvas-subtle/60 px-6 py-10 text-center"
      >
        <div class="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-canvas-elevated text-ink-muted">
          <FileArchive class="h-5 w-5" />
        </div>
        <div class="space-y-1.5">
          <div class="flex items-center justify-center gap-2">
            <span class="rounded-md border border-border bg-canvas-elevated px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-secondary">
              {{ fileExtensionBadge }}
            </span>
            <span
              class="rounded-md border px-1.5 py-0.5 font-mono text-[10px] uppercase"
              :class="statusBadgeClass(step.file.status)"
            >
              {{ step.file.status }}
            </span>
          </div>
          <p class="text-xs font-semibold text-ink">
            Binary file ({{ step.file.status }})
          </p>
          <p class="text-[11px] text-ink-muted">
            Binary assets cannot be displayed as a textual diff.
          </p>
        </div>
      </div>

      <!-- Rendered Markdown File Preview -->
      <template v-else-if="showMarkdownPreview && canPreviewMarkdown">
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-canvas-subtle/95 px-3.5 py-1.5 text-[11px] text-ink-muted"
        >
          <div class="flex items-center gap-2">
            <FileText class="h-3.5 w-3.5 text-terra" />
            <span>
              Markdown preview ({{ step.file.status === 'deleted' ? 'Before / Base' : 'After / Head' }})
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              data-toggle-markdown-changes
              class="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] transition-colors"
              :class="
                showMarkdownChanges
                  ? 'border-terra-border bg-terra-soft text-terra-text'
                  : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated hover:text-ink'
              "
              :aria-pressed="showMarkdownChanges"
              title="Toggle inline diff highlights in markdown preview"
              @click="showMarkdownChanges = !showMarkdownChanges"
            >
              <FileDiff class="h-3 w-3" />
              <span>Show changes</span>
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="showMarkdownPreview = false"
            >
              <Code2 class="h-3 w-3" />
              <span>View Source Diff</span>
            </button>
          </div>
        </div>

        <div class="bg-canvas p-6">
          <MarkdownDiffPreview
            :blocks="markdownDiffBlocks"
            :plain-source="markdownPreviewSource ?? ''"
            :image-context="markdownPlainImageContext"
            :show-changes="showMarkdownChanges"
            :threads="fileThreads"
            :drafts="fileDrafts"
            :show-unresolved-only="review.showUnresolvedOnly"
            :editing-draft-id="editingDraftId"
            :draft-edit-error="draftEditError"
            :flash-draft-id="flashDraftId"
            :active-composer="activePreviewComposer"
            :flash-block-id="flashPreviewBlockId"
            :get-original-code="getOriginalCodeForRange"
            :get-original-lines="getOriginalLinesForRange"
            @jump-to-source="jumpFromPreviewToSource"
            @open-comment="openPreviewComment"
            @submit-comment="handleCreatePreviewDraft"
            @cancel-comment="activePreviewComposer = null"
            @start-edit-draft="startEditingDraft"
            @update-draft="handleUpdateDraft"
            @cancel-edit-draft="cancelEditingDraft"
            @delete-draft="review.deleteDraftComment"
          />
        </div>
      </template>

      <!-- Standard Textual Diff -->
      <template v-else>
        <DiffContextToolbar
          :is-header-scrolled-out="isHeaderScrolledOut"
          :compact-header-height="compactHeaderHeight"
          :active-scopes="activeScopes"
          :active-replaced-count="activeReplacedCount"
          :has-gaps="gapSegments.length > 0"
          :all-gaps-expanded="allGapsExpanded"
          :total-file-thread-count="totalFileThreadCount"
          :resolved-file-thread-count="resolvedFileThreadCount"
          :is-svg-file="isSvgFile"
          :can-preview-markdown="canPreviewMarkdown"
          :is-generated-step="isGeneratedStep"
          :is-generated-expanded="isGeneratedExpanded"
          @toggle-view-full-file="toggleViewFullFile"
          @show-svg-preview="showSvgSource = false"
          @show-markdown-preview="showMarkdownPreview = true"
          @collapse-generated="isGeneratedExpanded = false"
        />

        <div class="stroll-card overflow-clip rounded-b-2xl border-x border-b border-border bg-code">
          <div v-if="segments.length === 0" class="p-8 text-center text-xs text-ink-muted">
            No textual diff available for this file (binary or empty change).
          </div>

          <div
            v-else
            ref="unifiedScrollRef"
            class="@container font-mono leading-[1.55]"
            :class="[
              settings.wrapLines || useSplitView
                ? 'overflow-x-clip'
                : 'overflow-x-auto',
              { 'select-none': isDraggingSelection },
            ]"
            :style="{ fontSize: `${settings.codeFontSize}px`, tabSize: settings.tabSize }"
            @scroll.passive="dismissPopoverOnScroll"
          >
            <div :class="useSplitView || settings.wrapLines ? 'w-full' : 'w-max min-w-full'">
              <DiffSegmentBlock
                v-for="seg in segments"
                :key="seg.id"
                :segment="seg"
                :expanded="expandedGaps.has(seg.id)"
                :equivalence="equivalenceForSegment(seg)"
                :can-preview-markdown="canPreviewMarkdown"
                :use-split-view="useSplitView"
                :split-rows="splitRowsBySegmentId.get(seg.id) ?? []"
                :selected-keys="selectedRange.keys"
                :selection-row-class="selectionRowClass"
                :is-unified-line-focused="diffCursor.isUnifiedLineFocused"
                :is-split-cell-focused="diffCursor.isSplitCellFocused"
                :flash-line-key="flashLineKey"
                :active-match-key="activeMatchKey"
                :search-match-set="searchMatchSet"
                :is-hovered-usage-line="isHoveredUsageLine"
                :line-token-parts="lineTokenParts"
                :inline-change-class="inlineChangeClass"
                :search-match-class="searchMatchClass"
                :diff-line-surface-class="diffLineSurfaceClass"
                :diff-line-sign-class="diffLineSignClass"
                :moved-badge-label="movedBadgeLabel"
                :moved-badge-title="movedBadgeTitle"
                :threads-for-line="threadsForLine"
                :drafts-for-line="draftsForLine"
                :active-composer="activeComposer"
                :split-row-threads="splitRowThreads"
                :split-row-drafts="splitRowDrafts"
                :split-row-active-composer="splitRowActiveComposer"
                :editing-draft-id="editingDraftId"
                :draft-edit-error="draftEditError"
                :flash-draft-id="flashDraftId"
                :get-original-lines="getOriginalLinesForRange"
                :get-original-code="getOriginalCodeForRange"
                @toggle-gap="toggleGap"
                @jump-to-preview="jumpFromHunkToPreview"
                @line-mouse-enter="handleLineMouseEnter"
                @split-cell-wheel="handleSplitCellWheel"
                @start-line-drag="startLineDrag"
                @context-line-mouse-enter="handleContextLineMouseEnter"
                @context-line-mouse-leave="handleContextLineMouseLeave"
                @ident-mouse-enter="handleIdentMouseEnter"
                @ident-mouse-leave="handleIdentMouseLeave"
                @jump-to-moved-peer="jumpToMovedPeer"
                @hover-moved-region="handleHoverMovedRegion"
                @start-edit="startEditingDraft"
                @cancel-edit="cancelEditingDraft"
                @update-draft="handleUpdateDraft"
                @delete-draft="review.deleteDraftComment"
                @create-draft="handleCreateDraftAndRestore"
                @cancel-composer="handleCancelComposerAndRestore"
              />
            </div>

            <div
              v-if="
                useSplitView &&
                !settings.wrapLines &&
                (splitScrollWidth.left > 0 || splitScrollWidth.right > 0)
              "
              data-split-scrollbar-bar
              class="sticky bottom-0 z-10 grid grid-cols-2 divide-x divide-border-muted border-t border-border-muted bg-canvas-subtle/95 backdrop-blur-xs"
            >
              <div class="flex min-w-0 items-center border-l-2 border-l-transparent">
                <div class="w-11 shrink-0 border-r border-border-muted" />
                <div class="w-5 shrink-0" />
                <div
                  ref="splitLeftTrackRef"
                  data-split-scroll-track="left"
                  class="min-w-0 flex-1 overflow-x-auto"
                  @scroll="handleSplitTrackScroll('left')"
                >
                  <div
                    v-if="splitScrollWidth.left > 0"
                    :style="{ width: `${splitScrollWidth.left}px`, height: '1px' }"
                  />
                </div>
              </div>
              <div class="flex min-w-0 items-center border-l-2 border-l-transparent">
                <div class="w-11 shrink-0 border-r border-border-muted" />
                <div class="w-5 shrink-0" />
                <div
                  ref="splitRightTrackRef"
                  data-split-scroll-track="right"
                  class="min-w-0 flex-1 overflow-x-auto"
                  @scroll="handleSplitTrackScroll('right')"
                >
                  <div
                    v-if="splitScrollWidth.right > 0"
                    :style="{ width: `${splitScrollWidth.right}px`, height: '1px' }"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- Hover Context Popover -->
    <CodeHoverPopover
      v-if="hoverState"
      :info="activeHoverInfo"
      :blame="hoverState.stack.length <= 1 ? hoverState.blame : null"
      :replaced-lines="hoverState.stack.length <= 1 ? hoverState.replacedLines : []"
      :default-show-before="hoverState.preferBase"
      :breadcrumbs="hoverBreadcrumbs"
      :hoverable-symbols="popoverHoverableSymbols"
      :x="hoverState.x"
      :y="hoverState.y"
      @mouseenter="handlePopoverMouseEnter"
      @mouseleave="handlePopoverMouseLeave"
      @close="closePopoverImmediately"
      @jump-to-file="handleJumpFromPopover"
      @expand-snippet="handleExpandSnippet"
      @usage-hover="handleUsageHover"
      @drill-down="handleDrillDown"
      @navigate-breadcrumb="handleNavigateBreadcrumb"
    />

    <!-- Right-side File Comments Pullout -->
    <Teleport to="#comment-pullout-host" :disabled="!pulloutHostExists">
      <DiffCommentPullout
        :open="commentPulloutOpen"
        :file-path="step.file.path"
        :threads="allFileThreadsForPullout"
        :drafts="allFileDraftsForPullout"
        :is-line-reachable="isLineReachable"
        :is-overlay="isPulloutOverlay"
        :panel-top="pulloutTop"
        :panel-height="pulloutHeight"
        @close="commentPulloutOpen = false"
        @jump-to-line="(line, side) => scrollToSourceLine(line, side)"
        @jump-to-file-comments="jumpToFileCommentsSection"
      />
    </Teleport>
  </div>
</template>
