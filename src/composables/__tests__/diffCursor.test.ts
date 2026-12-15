import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref } from 'vue'
import {
  findAdjacentCollapsedGapId,
  findNearestVisibleLineKey,
  useDiffCursor,
} from '../useDiffCursor'
import { useInlineComments } from '../useInlineComments'
import type { DiffLine, DiffSegment } from '@/services/diffParser'
import type { PRFile } from '@/types/pr'

function makeLine(
  key: string,
  type: DiffLine['type'],
  oldLineNumber: number | null,
  newLineNumber: number | null,
): DiffLine {
  return {
    key,
    type,
    content: `line ${key}`,
    oldLineNumber,
    newLineNumber,
    commentLine: type === 'del' ? (oldLineNumber ?? 1) : (newLineNumber ?? 1),
    commentSide: type === 'del' ? 'LEFT' : 'RIGHT',
  }
}

function makeKeyEvent(
  key: string,
  opts: Partial<Pick<KeyboardEvent, 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>> = {},
): KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn> } {
  return {
    key,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    ...opts,
  } as unknown as KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn> }
}

function setupFixture() {
  const gap1Lines = [makeLine('gap1:0', 'context', 1, 1), makeLine('gap1:1', 'context', 2, 2)]
  const hunk1Lines = [
    makeLine('h1:0', 'context', 3, 3),
    makeLine('h1:1', 'del', 4, null),
    makeLine('h1:2', 'add', null, 4),
  ]
  const gap2Lines = [makeLine('gap2:0', 'context', 5, 5)]
  const hunk2Lines = [
    makeLine('h2:0', 'context', 6, 6),
    makeLine('h2:1', 'add', null, 7),
  ]

  const segments = ref<DiffSegment[]>([
    {
      id: 'gap-1',
      kind: 'gap',
      startNewLine: 1,
      endNewLine: 2,
      startOldLine: 1,
      lineCount: 2,
      lines: gap1Lines,
    },
    { id: 'hunk-1', kind: 'hunk', header: '@@ -3,2 +3,2 @@', lines: hunk1Lines },
    {
      id: 'gap-2',
      kind: 'gap',
      startNewLine: 5,
      endNewLine: 5,
      startOldLine: 5,
      lineCount: 1,
      lines: gap2Lines,
    },
    { id: 'hunk-2', kind: 'hunk', header: '@@ -6,1 +6,2 @@', lines: hunk2Lines },
  ])

  const expandedGaps = ref<Set<string>>(new Set())
  const previewOnly = ref(false)
  const useSplitView = ref(false)

  const visibleLines = computed<DiffLine[]>(() => {
    if (previewOnly.value) return []
    const out: DiffLine[] = []
    for (const seg of segments.value) {
      if (seg.kind === 'gap' && !expandedGaps.value.has(seg.id)) continue
      out.push(...seg.lines)
    }
    return out
  })

  const scrollTo = vi.fn()
  const scrollContainer = {
    scrollTop: 100,
    clientHeight: 400,
    scrollHeight: 1200,
    scrollTo,
    getBoundingClientRect: () => ({ top: 0, bottom: 400, height: 400 }),
  } as unknown as HTMLElement

  const toggleGap = vi.fn((gapId: string) => {
    const next = new Set(expandedGaps.value)
    if (next.has(gapId)) next.delete(gapId)
    else next.add(gapId)
    expandedGaps.value = next
  })

  const onOpenComposer = vi.fn()
  const onOpenFileComposer = vi.fn()
  const onHorizontalScroll = vi.fn(() => true)

  const scope = effectScope()
  const cursor = scope.run(() =>
    useDiffCursor({
      visibleLines,
      segments,
      expandedGaps,
      useSplitView,
      toggleGap,
      getScrollContainer: () => scrollContainer,
      getDiffSurface: () => null,
      onOpenComposer,
      onOpenFileComposer,
      onHorizontalScroll,
    }),
  )!

  return {
    scope,
    cursor,
    segments,
    expandedGaps,
    previewOnly,
    useSplitView,
    visibleLines,
    scrollContainer,
    scrollTo,
    toggleGap,
    onOpenComposer,
    onOpenFileComposer,
    onHorizontalScroll,
  }
}

describe('useDiffCursor', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('leaves J/K/ArrowUp/ArrowDown for smooth scroll by default when cursor is inactive', () => {
    const fx = setupFixture()

    for (const key of ['j', 'k', 'ArrowDown', 'ArrowUp']) {
      const ev = makeKeyEvent(key)
      expect(fx.cursor.handleKeydown(ev)).toBe(false)
      expect(ev.preventDefault).not.toHaveBeenCalled()
    }
    expect(fx.cursor.isCursorActive.value).toBe(false)
    fx.scope.stop()
  })

  it('delegates Shift+J/K/ArrowUp/ArrowDown to horizontal scroll regardless of cursor state', () => {
    const fx = setupFixture()

    const shiftJ = makeKeyEvent('J', { shiftKey: true })
    expect(fx.cursor.handleKeydown(shiftJ)).toBe(true)
    expect(fx.onHorizontalScroll).toHaveBeenCalledWith(1)

    const shiftUp = makeKeyEvent('ArrowUp', { shiftKey: true })
    expect(fx.cursor.handleKeydown(shiftUp)).toBe(true)
    expect(fx.onHorizontalScroll).toHaveBeenCalledWith(-1)

    fx.cursor.handleKeydown(makeKeyEvent('i'))
    expect(fx.cursor.isCursorActive.value).toBe(true)

    const shiftK = makeKeyEvent('K', { shiftKey: true })
    expect(fx.cursor.handleKeydown(shiftK)).toBe(true)
    expect(fx.onHorizontalScroll).toHaveBeenCalledWith(-1)
    expect(fx.cursor.cursorKey.value).toBe('h1:0')
    fx.scope.stop()
  })

  it('steps cursor through visibleLines and clamps at bounds when active', () => {
    const fx = setupFixture()

    expect(fx.cursor.handleKeydown(makeKeyEvent('i'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h1:0')

    // Clamp at top
    fx.cursor.handleKeydown(makeKeyEvent('k'))
    expect(fx.cursor.cursorKey.value).toBe('h1:0')

    // Step down through h1:1, h1:2, h2:0, h2:1
    fx.cursor.handleKeydown(makeKeyEvent('j'))
    expect(fx.cursor.cursorKey.value).toBe('h1:1')
    expect(fx.cursor.cursorSide.value).toBe('left')

    fx.cursor.handleKeydown(makeKeyEvent('ArrowDown'))
    expect(fx.cursor.cursorKey.value).toBe('h1:2')
    expect(fx.cursor.cursorSide.value).toBe('right')

    fx.cursor.handleKeydown(makeKeyEvent('j'))
    expect(fx.cursor.cursorKey.value).toBe('h2:0')

    fx.cursor.handleKeydown(makeKeyEvent('j'))
    expect(fx.cursor.cursorKey.value).toBe('h2:1')

    // Clamp at bottom
    fx.cursor.handleKeydown(makeKeyEvent('j'))
    expect(fx.cursor.cursorKey.value).toBe('h2:1')

    // Step back up
    fx.cursor.handleKeydown(makeKeyEvent('ArrowUp'))
    expect(fx.cursor.cursorKey.value).toBe('h2:0')
    fx.scope.stop()
  })

  it('supports visual range selection with V, updates useInlineComments selectedRange, and clears on V or Esc', () => {
    const fx = setupFixture()
    const file: PRFile = {
      path: 'src/a.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
      patch: '',
      baseContent: '',
      headContent: '',
      language: 'typescript',
    }
    const comments = fx.scope.run(() =>
      useInlineComments({
        file: () => file,
        visibleLines: fx.visibleLines,
        allDiffLines: fx.visibleLines,
        ensureLineRendered: vi.fn(),
        onCloseHover: vi.fn(),
        keyboardAnchorKey: computed(() => fx.cursor.selectionAnchorKey.value),
        keyboardFocusKey: computed(() => fx.cursor.cursorKey.value),
      }),
    )!

    // V enters cursor mode & anchors selection
    expect(fx.cursor.handleKeydown(makeKeyEvent('v'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h1:0')
    expect(fx.cursor.selectionAnchorKey.value).toBe('h1:0')
    expect(Array.from(comments.selectedRange.value.keys)).toEqual(['h1:0'])

    // Move down twice -> selects h1:0..h1:2
    fx.cursor.handleKeydown(makeKeyEvent('j'))
    fx.cursor.handleKeydown(makeKeyEvent('j'))
    expect(Array.from(comments.selectedRange.value.keys)).toEqual(['h1:0', 'h1:1', 'h1:2'])

    // Pressing V again clears range selection but keeps cursor active
    expect(fx.cursor.handleKeydown(makeKeyEvent('v'))).toBe(true)
    expect(fx.cursor.selectionAnchorKey.value).toBeNull()
    expect(fx.cursor.isCursorActive.value).toBe(true)
    expect(comments.selectedRange.value.keys.size).toBe(0)

    // Esc exits cursor mode completely
    expect(fx.cursor.handleEscape()).toBe(true)
    expect(fx.cursor.isCursorActive.value).toBe(false)
    expect(fx.cursor.handleEscape()).toBe(false)
    fx.scope.stop()
  })

  it('opens inline composer on C or Enter for single line and multi-line range, and file composer on Shift+C', () => {
    const fx = setupFixture()

    // Enter does nothing when cursor is inactive
    expect(fx.cursor.handleKeydown(makeKeyEvent('Enter'))).toBe(false)

    // C when inactive enters cursor mode and opens single-line composer
    expect(fx.cursor.handleKeydown(makeKeyEvent('c'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h1:0')
    expect(fx.onOpenComposer).toHaveBeenCalledTimes(1)
    expect(fx.onOpenComposer.mock.calls[0][0].startLine.key).toBe('h1:0')
    expect(fx.onOpenComposer.mock.calls[0][0].endLine.key).toBe('h1:0')

    // Range selection + Enter opens multi-line composer and clears anchor
    fx.cursor.handleKeydown(makeKeyEvent('v'))
    fx.cursor.handleKeydown(makeKeyEvent('j'))
    fx.cursor.handleKeydown(makeKeyEvent('j'))
    expect(fx.cursor.handleKeydown(makeKeyEvent('Enter'))).toBe(true)
    expect(fx.onOpenComposer).toHaveBeenCalledTimes(2)
    const rangeArg = fx.onOpenComposer.mock.calls[1][0]
    expect(rangeArg.startLine.key).toBe('h1:0')
    expect(rangeArg.endLine.key).toBe('h1:2')
    expect(Array.from(rangeArg.selectedKeys)).toEqual(['h1:0', 'h1:1', 'h1:2'])
    expect(fx.cursor.selectionAnchorKey.value).toBeNull()

    // Shift+C opens file composer
    expect(fx.cursor.handleKeydown(makeKeyEvent('C', { shiftKey: true }))).toBe(true)
    expect(fx.onOpenFileComposer).toHaveBeenCalledTimes(1)
    fx.scope.stop()
  })

  it('jumps between hunks with } and {, and jumps top/bottom with g and G', () => {
    const fx = setupFixture()

    // } enters cursor mode and jumps to hunk 1
    expect(fx.cursor.handleKeydown(makeKeyEvent('}'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h1:0')

    // } again jumps to hunk 2
    expect(fx.cursor.handleKeydown(makeKeyEvent('}'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h2:0')

    // Step to h2:1, then { jumps back to h2:0 (start of current hunk)
    fx.cursor.handleKeydown(makeKeyEvent('j'))
    expect(fx.cursor.cursorKey.value).toBe('h2:1')
    expect(fx.cursor.handleKeydown(makeKeyEvent('{'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h2:0')

    // { again jumps to h1:0
    expect(fx.cursor.handleKeydown(makeKeyEvent('{'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h1:0')

    // G (Shift+G) jumps to last visible line; g jumps to first visible line
    expect(fx.cursor.handleKeydown(makeKeyEvent('G', { shiftKey: true }))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h2:1')
    expect(fx.cursor.handleKeydown(makeKeyEvent('g'))).toBe(true)
    expect(fx.cursor.cursorKey.value).toBe('h1:0')

    // When cursor is inactive, g / G scroll the container
    fx.cursor.handleEscape()
    expect(fx.cursor.handleKeydown(makeKeyEvent('G', { shiftKey: true }))).toBe(true)
    expect(fx.scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'smooth' })
    expect(fx.cursor.handleKeydown(makeKeyEvent('g'))).toBe(true)
    expect(fx.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    fx.scope.stop()
  })

  it('expands adjacent collapsed gap on E while keeping cursor anchored', () => {
    const fx = setupFixture()
    fx.cursor.handleKeydown(makeKeyEvent('i'))
    expect(fx.cursor.cursorKey.value).toBe('h1:0')

    // h1:0 is at start of hunk-1, adjacent to gap-1
    expect(fx.cursor.handleKeydown(makeKeyEvent('e'))).toBe(true)
    expect(fx.toggleGap).toHaveBeenCalledWith('gap-1')
    expect(fx.cursor.cursorKey.value).toBe('h1:0')
    expect(fx.visibleLines.value.map((l) => l.key)).toContain('gap1:0')

    // Next E expands gap-2
    expect(fx.cursor.handleKeydown(makeKeyEvent('e'))).toBe(true)
    expect(fx.toggleGap).toHaveBeenCalledWith('gap-2')
    fx.scope.stop()
  })

  it('clears cursor when entering preview-only mode or collapsing a gap that hides cursor line', async () => {
    const fx = setupFixture()
    fx.toggleGap('gap-1')
    fx.cursor.handleKeydown(makeKeyEvent('i'))
    // Move to gap1:0 (now first visible line)
    fx.cursor.handleKeydown(makeKeyEvent('g'))
    expect(fx.cursor.cursorKey.value).toBe('gap1:0')

    // Collapse gap-1 -> hides gap1:0 -> cursor clears
    fx.toggleGap('gap-1')
    await nextTick()
    expect(fx.cursor.isCursorActive.value).toBe(false)

    // Re-enter on h1:0, then switch to preview-only mode -> cursor clears
    fx.cursor.handleKeydown(makeKeyEvent('i'))
    expect(fx.cursor.isCursorActive.value).toBe(true)
    fx.previewOnly.value = true
    await nextTick()
    expect(fx.cursor.isCursorActive.value).toBe(false)
    fx.scope.stop()
  })
})

describe('viewport geometry helpers', () => {
  it('findNearestVisibleLineKey picks the line closest to upper-center of viewport', () => {
    const lines = [
      makeLine('l1', 'context', 1, 1),
      makeLine('l2', 'context', 2, 2),
      makeLine('l3', 'context', 3, 3),
    ]
    const makeEl = (key: string, top: number, bottom: number) =>
      ({
        dataset: { diffLineKey: key },
        getBoundingClientRect: () => ({ top, bottom, height: bottom - top }),
      }) as unknown as HTMLElement

    const container = {
      getBoundingClientRect: () => ({ top: 100, bottom: 500, height: 400 }),
    } as unknown as HTMLElement
    // targetY = 100 + 400 * 0.35 = 240
    const surface = {
      querySelectorAll: () => [
        makeEl('l1', 100, 120),
        makeEl('l2', 230, 250),
        makeEl('l3', 420, 440),
      ],
    } as unknown as HTMLElement

    expect(findNearestVisibleLineKey(container, surface, lines)).toBe('l2')
  })

  it('findAdjacentCollapsedGapId picks the gap closest to cursor line', () => {
    const segments: DiffSegment[] = [
      { id: 'g1', kind: 'gap', startNewLine: 1, endNewLine: 1, startOldLine: 1, lineCount: 1, lines: [makeLine('g1:0', 'context', 1, 1)] },
      { id: 'h1', kind: 'hunk', header: '@@', lines: [makeLine('h1:0', 'context', 2, 2), makeLine('h1:1', 'add', null, 3)] },
      { id: 'g2', kind: 'gap', startNewLine: 4, endNewLine: 4, startOldLine: 3, lineCount: 1, lines: [makeLine('g2:0', 'context', 3, 4)] },
    ]
    const expanded = new Set<string>()
    expect(findAdjacentCollapsedGapId(segments, expanded, 'h1:0', null, null)).toBe('g1')
    expect(findAdjacentCollapsedGapId(segments, expanded, 'h1:1', null, null)).toBe('g2')
  })
})
