import { computed, nextTick, ref, watch, type Ref } from 'vue'
import type { DiffLine, DiffSegment } from '@/services/diffParser'
import { computeRevealScrollTop } from '@/services/scrollReveal'

export interface KeyboardCommentRange {
  startLine: DiffLine
  endLine: DiffLine
  selectedKeys: Set<string>
}

export interface UseDiffCursorOptions {
  visibleLines: Ref<readonly DiffLine[]>
  segments: Ref<readonly DiffSegment[]>
  expandedGaps: Ref<Set<string>>
  useSplitView: Ref<boolean>
  toggleGap: (gapId: string) => void
  getScrollContainer: () => HTMLElement | null
  getDiffSurface: () => HTMLElement | null
  getHeaderOffset?: () => number
  onOpenComposer: (range: KeyboardCommentRange) => void
  onOpenFileComposer: () => void
  onHorizontalScroll?: (dir: -1 | 1) => boolean
}

function getDirectionalScrollSign(key: string): -1 | 0 | 1 {
  if (key === 'j' || key === 'J' || key === 'ArrowDown') return 1
  if (key === 'k' || key === 'K' || key === 'ArrowUp') return -1
  return 0
}

function sideForLine(
  line: DiffLine,
  currentSide: 'left' | 'right' | null,
): 'left' | 'right' {
  if (line.type === 'del') return 'left'
  if (line.type === 'add') return 'right'
  return currentSide ?? 'right'
}

/**
 * Finds the visible diff line nearest the upper-center of the scroll viewport.
 * Falls back to the first visible line when layout geometry is unavailable (e.g. jsdom).
 */
export function findNearestVisibleLineKey(
  containerEl: HTMLElement | null,
  surfaceEl: HTMLElement | null,
  visibleLines: readonly DiffLine[],
): string | null {
  if (visibleLines.length === 0) return null
  if (!containerEl || !surfaceEl) return visibleLines[0].key

  const containerRect = containerEl.getBoundingClientRect()
  if (containerRect.height <= 0) return visibleLines[0].key

  const targetY = containerRect.top + containerRect.height * 0.35
  const validKeys = new Set(visibleLines.map((l) => l.key))
  const lineEls = surfaceEl.querySelectorAll<HTMLElement>('[data-diff-line-key]')

  let bestVisibleKey: string | null = null
  let bestVisibleDist = Infinity
  let bestAnyKey: string | null = null
  let bestAnyDist = Infinity

  for (const el of lineEls) {
    const key = el.dataset.diffLineKey
    if (!key || !validKeys.has(key)) continue
    const rect = el.getBoundingClientRect()
    if (rect.height <= 0) continue

    const centerY = (rect.top + rect.bottom) / 2
    const dist = Math.abs(centerY - targetY)

    if (dist < bestAnyDist) {
      bestAnyDist = dist
      bestAnyKey = key
    }
    if (rect.bottom > containerRect.top && rect.top < containerRect.bottom && dist < bestVisibleDist) {
      bestVisibleDist = dist
      bestVisibleKey = key
    }
  }

  return bestVisibleKey ?? bestAnyKey ?? visibleLines[0].key
}

/**
 * Finds the collapsed gap segment adjacent to the cursor line, or nearest the viewport
 * when no cursor is active.
 */
export function findAdjacentCollapsedGapId(
  segments: readonly DiffSegment[],
  expandedGaps: ReadonlySet<string>,
  cursorKey: string | null,
  containerEl: HTMLElement | null,
  surfaceEl: HTMLElement | null,
): string | null {
  const isCollapsedGap = (seg: DiffSegment | undefined): seg is DiffSegment & { kind: 'gap' } =>
    Boolean(seg && seg.kind === 'gap' && !expandedGaps.has(seg.id))

  if (cursorKey !== null) {
    const segIdx = segments.findIndex((seg) => seg.lines.some((l) => l.key === cursorKey))
    if (segIdx !== -1) {
      const seg = segments[segIdx]
      const lineIdx = seg.lines.findIndex((l) => l.key === cursorKey)
      const prevSeg = segments[segIdx - 1]
      const nextSeg = segments[segIdx + 1]

      if (lineIdx === 0 && isCollapsedGap(prevSeg)) return prevSeg.id
      if (lineIdx === seg.lines.length - 1 && isCollapsedGap(nextSeg)) return nextSeg.id
      if (isCollapsedGap(prevSeg) && isCollapsedGap(nextSeg)) {
        return lineIdx <= seg.lines.length / 2 ? prevSeg.id : nextSeg.id
      }
      if (isCollapsedGap(prevSeg)) return prevSeg.id
      if (isCollapsedGap(nextSeg)) return nextSeg.id

      for (let offset = 2; offset < segments.length; offset += 1) {
        if (isCollapsedGap(segments[segIdx + offset])) return segments[segIdx + offset].id
        if (isCollapsedGap(segments[segIdx - offset])) return segments[segIdx - offset].id
      }
    }
  }

  const collapsedGaps = segments.filter((seg) => isCollapsedGap(seg))
  if (collapsedGaps.length === 0) return null

  if (containerEl && surfaceEl) {
    const containerRect = containerEl.getBoundingClientRect()
    if (containerRect.height > 0) {
      const targetY = containerRect.top + containerRect.height * 0.35
      let bestId: string | null = null
      let bestDist = Infinity
      for (const gap of collapsedGaps) {
        const btn = surfaceEl.querySelector<HTMLElement>(`[data-diff-gap-id="${CSS.escape(gap.id)}"]`)
        if (!btn) continue
        const rect = btn.getBoundingClientRect()
        if (rect.height <= 0) continue
        const dist = Math.abs((rect.top + rect.bottom) / 2 - targetY)
        if (dist < bestDist) {
          bestDist = dist
          bestId = gap.id
        }
      }
      if (bestId) return bestId
    }
  }

  return collapsedGaps[0].id
}

/**
 * Manages Option B keyboard line cursor mode, visual range selection,
 * hunk/gap/top-bottom navigation, and keyboard inline commenting in DiffViewer.
 */
export function useDiffCursor(options: UseDiffCursorOptions) {
  const cursorKey = ref<string | null>(null)
  const cursorSide = ref<'left' | 'right' | null>(null)
  const selectionAnchorKey = ref<string | null>(null)

  const isCursorActive = computed(() => cursorKey.value !== null)
  const isSelectingRange = computed(
    () => cursorKey.value !== null && selectionAnchorKey.value !== null,
  )

  const cursorIndex = computed(() => {
    if (!cursorKey.value) return -1
    return options.visibleLines.value.findIndex((l) => l.key === cursorKey.value)
  })

  function clearCursor() {
    cursorKey.value = null
    cursorSide.value = null
    selectionAnchorKey.value = null
  }

  function clearRangeSelection() {
    selectionAnchorKey.value = null
  }

  function isSplitCellFocused(line: DiffLine, side: 'left' | 'right'): boolean {
    if (cursorKey.value !== line.key) return false
    if (line.type === 'del') return side === 'left'
    if (line.type === 'add') return side === 'right'
    return (cursorSide.value ?? 'right') === side
  }

  function isUnifiedLineFocused(line: DiffLine): boolean {
    return cursorKey.value === line.key
  }

  function revealCursorLine(behavior: ScrollBehavior = 'auto') {
    const key = cursorKey.value
    if (!key) return
    const container = options.getScrollContainer()
    const surface = options.getDiffSurface()
    if (!container || !surface) return

    const selector = `[data-diff-cursor-key="${CSS.escape(key)}"], [data-diff-line-key="${CSS.escape(key)}"]`
    const el = surface.querySelector<HTMLElement>(selector)
    if (!el) return

    const containerTop = container.getBoundingClientRect().top - container.scrollTop
    const rect = el.getBoundingClientRect()
    const activeTop = rect.top - containerTop
    const activeBottom = rect.bottom - containerTop
    const margin = Math.max(48, options.getHeaderOffset?.() ?? 48)

    const target = computeRevealScrollTop({
      scrollTop: container.scrollTop,
      viewportHeight: container.clientHeight,
      scrollHeight: container.scrollHeight,
      activeTop,
      activeBottom,
      margin,
    })

    if (Math.abs(target - container.scrollTop) >= 1) {
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({ top: target, behavior })
      } else {
        container.scrollTop = target
      }
    }
  }

  function setCursorToLine(line: DiffLine, behavior: ScrollBehavior = 'auto') {
    cursorKey.value = line.key
    cursorSide.value = sideForLine(line, cursorSide.value)
    void nextTick(() => revealCursorLine(behavior))
  }

  function enterCursorAtViewport(): DiffLine | null {
    const lines = options.visibleLines.value
    if (lines.length === 0) return null
    const key = findNearestVisibleLineKey(
      options.getScrollContainer(),
      options.getDiffSurface(),
      lines,
    )
    const line = lines.find((l) => l.key === key) ?? lines[0]
    setCursorToLine(line, 'auto')
    return line
  }

  function moveCursorBy(delta: number) {
    const lines = options.visibleLines.value
    if (lines.length === 0) return
    const currentIdx = cursorIndex.value
    const baseIdx = currentIdx === -1 ? 0 : currentIdx
    const nextIdx = Math.max(0, Math.min(lines.length - 1, baseIdx + delta))
    setCursorToLine(lines[nextIdx], 'auto')
  }

  function jumpToHunk(direction: 1 | -1) {
    const lines = options.visibleLines.value
    if (lines.length === 0) return

    const hunkFirstIndices: number[] = []
    for (const seg of options.segments.value) {
      if (seg.kind !== 'hunk' || seg.lines.length === 0) continue
      const idx = lines.findIndex((l) => l.key === seg.lines[0].key)
      if (idx !== -1) hunkFirstIndices.push(idx)
    }
    if (hunkFirstIndices.length === 0) return

    let curIdx = cursorIndex.value
    if (curIdx === -1) {
      const anchorLine = enterCursorAtViewport()
      curIdx = anchorLine ? lines.findIndex((l) => l.key === anchorLine.key) : 0
      if (direction === 1) {
        const nextHunk = hunkFirstIndices.find((idx) => idx >= curIdx)
        const targetIdx = nextHunk ?? hunkFirstIndices[hunkFirstIndices.length - 1]
        setCursorToLine(lines[targetIdx], 'smooth')
      } else {
        let prevHunk: number | undefined
        for (const idx of hunkFirstIndices) {
          if (idx <= curIdx) prevHunk = idx
        }
        const targetIdx = prevHunk ?? hunkFirstIndices[0]
        setCursorToLine(lines[targetIdx], 'smooth')
      }
      return
    }

    if (direction === 1) {
      const nextHunk = hunkFirstIndices.find((idx) => idx > curIdx)
      if (nextHunk !== undefined) {
        setCursorToLine(lines[nextHunk], 'smooth')
      }
    } else {
      let prevHunk: number | undefined
      for (const idx of hunkFirstIndices) {
        if (idx < curIdx) prevHunk = idx
      }
      if (prevHunk !== undefined) {
        setCursorToLine(lines[prevHunk], 'smooth')
      }
    }
  }

  function buildCurrentCommentRange(): KeyboardCommentRange | null {
    const lines = options.visibleLines.value
    if (lines.length === 0 || !cursorKey.value) return null

    const focusIdx = lines.findIndex((l) => l.key === cursorKey.value)
    if (focusIdx === -1) return null

    const anchorIdx = selectionAnchorKey.value
      ? lines.findIndex((l) => l.key === selectionAnchorKey.value)
      : focusIdx

    const lo = anchorIdx === -1 ? focusIdx : Math.min(anchorIdx, focusIdx)
    const hi = anchorIdx === -1 ? focusIdx : Math.max(anchorIdx, focusIdx)
    const selectedKeys = new Set(lines.slice(lo, hi + 1).map((l) => l.key))

    return {
      startLine: lines[lo],
      endLine: lines[hi],
      selectedKeys,
    }
  }

  function openCommentForCursor() {
    if (cursorKey.value === null) {
      enterCursorAtViewport()
    }
    const range = buildCurrentCommentRange()
    if (!range) return
    selectionAnchorKey.value = null
    options.onOpenComposer(range)
  }

  function expandNearestGap(): boolean {
    const gapId = findAdjacentCollapsedGapId(
      options.segments.value,
      options.expandedGaps.value,
      cursorKey.value,
      options.getScrollContainer(),
      options.getDiffSurface(),
    )
    if (!gapId) return false
    options.toggleGap(gapId)
    if (cursorKey.value !== null) {
      void nextTick(() => revealCursorLine('auto'))
    }
    return true
  }

  function scrollContainerEdge(edge: 'top' | 'bottom') {
    const container = options.getScrollContainer()
    if (!container) return
    const target = edge === 'top' ? 0 : Math.max(0, container.scrollHeight - container.clientHeight)
    if (typeof container.scrollTo === 'function') {
      container.scrollTo({ top: target, behavior: 'smooth' })
    } else {
      container.scrollTop = target
    }
  }

  function handleKeydown(e: KeyboardEvent): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey) return false

    const scrollDir = getDirectionalScrollSign(e.key)
    if (scrollDir !== 0) {
      if (e.shiftKey) {
        if (!options.onHorizontalScroll) return false
        e.preventDefault()
        options.onHorizontalScroll(scrollDir)
        return true
      }
      if (cursorKey.value !== null) {
        e.preventDefault()
        moveCursorBy(scrollDir)
        return true
      }
      return false
    }

    if ((e.key === 'i' || e.key === 'I') && !e.shiftKey) {
      if (options.visibleLines.value.length === 0) return false
      e.preventDefault()
      if (cursorKey.value === null) {
        enterCursorAtViewport()
      } else {
        revealCursorLine('auto')
      }
      return true
    }

    if ((e.key === 'v' || e.key === 'V') && !e.shiftKey) {
      if (options.visibleLines.value.length === 0) return false
      e.preventDefault()
      if (cursorKey.value === null) {
        const line = enterCursorAtViewport()
        if (line) selectionAnchorKey.value = line.key
      } else if (selectionAnchorKey.value === null) {
        selectionAnchorKey.value = cursorKey.value
      } else {
        selectionAnchorKey.value = null
      }
      return true
    }

    if (e.key === 'c' && !e.shiftKey) {
      if (options.visibleLines.value.length === 0) return false
      e.preventDefault()
      openCommentForCursor()
      return true
    }

    if (e.key === 'C' && e.shiftKey) {
      e.preventDefault()
      options.onOpenFileComposer()
      return true
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      if (cursorKey.value === null) return false
      e.preventDefault()
      openCommentForCursor()
      return true
    }

    if (e.key === '}') {
      if (options.visibleLines.value.length === 0) return false
      e.preventDefault()
      jumpToHunk(1)
      return true
    }

    if (e.key === '{') {
      if (options.visibleLines.value.length === 0) return false
      e.preventDefault()
      jumpToHunk(-1)
      return true
    }

    if ((e.key === 'e' || e.key === 'E') && !e.shiftKey) {
      const expanded = expandNearestGap()
      if (expanded) {
        e.preventDefault()
        return true
      }
      return false
    }

    if (e.key === 'g' && !e.shiftKey) {
      e.preventDefault()
      const lines = options.visibleLines.value
      if (cursorKey.value !== null && lines.length > 0) {
        setCursorToLine(lines[0], 'smooth')
      } else {
        scrollContainerEdge('top')
      }
      return true
    }

    if (e.key === 'G' && e.shiftKey) {
      e.preventDefault()
      const lines = options.visibleLines.value
      if (cursorKey.value !== null && lines.length > 0) {
        setCursorToLine(lines[lines.length - 1], 'smooth')
      } else {
        scrollContainerEdge('bottom')
      }
      return true
    }

    return false
  }

  function handleEscape(): boolean {
    if (cursorKey.value === null && selectionAnchorKey.value === null) return false
    clearCursor()
    return true
  }

  watch(
    options.visibleLines,
    (lines) => {
      if (lines.length === 0) {
        clearCursor()
        return
      }
      const keySet = new Set(lines.map((l) => l.key))
      if (cursorKey.value && !keySet.has(cursorKey.value)) {
        clearCursor()
        return
      }
      if (selectionAnchorKey.value && !keySet.has(selectionAnchorKey.value)) {
        selectionAnchorKey.value = null
      }
    },
    { flush: 'sync' },
  )

  return {
    cursorKey,
    cursorSide,
    selectionAnchorKey,
    isCursorActive,
    isSelectingRange,
    cursorIndex,
    clearCursor,
    clearRangeSelection,
    isSplitCellFocused,
    isUnifiedLineFocused,
    enterCursorAtViewport,
    moveCursorBy,
    jumpToHunk,
    openCommentForCursor,
    expandNearestGap,
    revealCursorLine,
    handleKeydown,
    handleEscape,
  }
}
