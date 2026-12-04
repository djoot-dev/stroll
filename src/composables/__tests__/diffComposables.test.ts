import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useCodeHover } from '../useCodeHover'
import { useDiffKeyboard } from '../useDiffKeyboard'
import { isMacPlatform } from '@/services/shortcuts'
import { useDiffSearch } from '../useDiffSearch'
import { useInlineComments } from '../useInlineComments'
import type { DiffLine, DiffSegment } from '@/services/diffParser'
import { useReviewStore } from '@/stores/review'
import { useSearchStore } from '@/stores/search'
import type { PRFile, PullRequestData } from '@/types/pr'

function makeFile(overrides: Partial<PRFile> = {}): PRFile {
  return {
    path: 'src/example.ts',
    status: 'modified',
    additions: 2,
    deletions: 1,
    patch: '@@ -1,3 +1,4 @@\n const a = 1\n-const b = 2\n+const b = 3\n+const c = 4',
    baseContent: 'const a = 1\nconst b = 2\nconst z = 9',
    headContent: 'const a = 1\nconst b = 3\nconst c = 4\nconst z = 9',
    language: 'typescript',
    ...overrides,
  }
}

function makeLine(overrides: Partial<DiffLine> = {}): DiffLine {
  return {
    key: 'hunk-1:1',
    type: 'add',
    content: 'const b = 3',
    oldLineNumber: null,
    newLineNumber: 2,
    commentLine: 2,
    commentSide: 'RIGHT',
    ...overrides,
  }
}

function makePR(file: PRFile): PullRequestData {
  return {
    owner: 'djoot-dev',
    repo: 'stroll',
    number: 168,
    title: 'Test PR',
    body: '',
    state: 'OPEN',
    author: { login: 'daniel', avatarUrl: '' },
    baseRefName: 'main',
    headRefName: 'feat/test',
    baseRefOid: 'base123',
    headRefOid: 'head456',
    url: 'https://github.com/djoot-dev/stroll/pull/168',
    files: [file],
    threads: [],
    commits: [],
    labels: [],
    reviewRequests: [],
    reviews: [],
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    viewerCanUpdate: true,
  } as unknown as PullRequestData
}

describe('useDiffKeyboard', () => {
  it('triggers search on Mod+F and ignores Shift+Mod+F', () => {
    const onOpenSearch = vi.fn()
    const onCloseHover = vi.fn()
    const onPopHover = vi.fn()
    const scope = effectScope()
    const kb = scope.run(() =>
      useDiffKeyboard({
        onOpenSearch,
        isHoverOpen: () => false,
        hoverStackDepth: () => 0,
        onCloseHover,
        onPopHover,
      }),
    )!

    const preventDefault = vi.fn()
    const isMac = isMacPlatform()
    kb.handleKeydown({
      key: 'f',
      metaKey: isMac,
      ctrlKey: !isMac,
      shiftKey: false,
      altKey: false,
      preventDefault,
    } as unknown as KeyboardEvent)
    expect(onOpenSearch).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalledTimes(1)

    kb.handleKeydown({
      key: 'f',
      metaKey: isMac,
      ctrlKey: !isMac,
      shiftKey: true,
      altKey: false,
      preventDefault,
    } as unknown as KeyboardEvent)
    expect(onOpenSearch).toHaveBeenCalledTimes(1)

    scope.stop()
  })

  it('closes hover on Escape and pops stack on Backspace when stack depth > 1', () => {
    const onOpenSearch = vi.fn()
    const onCloseHover = vi.fn()
    const onPopHover = vi.fn()
    let hoverOpen = true
    let depth = 2

    const scope = effectScope()
    const kb = scope.run(() =>
      useDiffKeyboard({
        onOpenSearch,
        isHoverOpen: () => hoverOpen,
        hoverStackDepth: () => depth,
        onCloseHover,
        onPopHover,
      }),
    )!

    const preventDefault = vi.fn()
    kb.handleKeydown({
      key: 'Backspace',
      target: null,
      preventDefault,
    } as unknown as KeyboardEvent)
    expect(onPopHover).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalledTimes(1)

    depth = 1
    kb.handleKeydown({
      key: 'Backspace',
      target: null,
      preventDefault,
    } as unknown as KeyboardEvent)
    expect(onPopHover).toHaveBeenCalledTimes(1)

    kb.handleKeydown({
      key: 'Escape',
      target: null,
      preventDefault,
    } as unknown as KeyboardEvent)
    expect(onCloseHover).toHaveBeenCalledTimes(1)

    hoverOpen = false
    kb.handleKeydown({
      key: 'Escape',
      target: null,
      preventDefault,
    } as unknown as KeyboardEvent)
    expect(onCloseHover).toHaveBeenCalledTimes(1)

    scope.stop()
  })
})

describe('useDiffSearch', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('finds matches across hunk and gap lines and expands gap when ensuring line rendered', async () => {
    const search = useSearchStore()
    const line1 = makeLine({ key: 'hunk:1', content: 'const alpha = 1', newLineNumber: 1 })
    const gapLine = makeLine({
      key: 'gap:4',
      type: 'context',
      content: 'const alphaInGap = 2',
      oldLineNumber: 4,
      newLineNumber: 4,
      commentLine: 4,
    })
    const segments = ref<DiffSegment[]>([
      {
        id: 'hunk-1',
        kind: 'hunk',
        header: '@@ -1,1 +1,1 @@',
        lines: [line1],
      },
      {
        id: 'gap-1',
        kind: 'gap',
        lines: [gapLine],
        lineCount: 1,
        startOldLine: 4,
        startNewLine: 4,
        endNewLine: 4,
      },
    ])
    const expandedGaps = ref(new Set<string>())
    const isGeneratedExpanded = ref(false)
    const isCollapsedGenerated = ref(false)
    const showMarkdownPreview = ref(true)
    const isSvgFile = ref(false)
    const showSvgSource = ref(false)

    const scope = effectScope()
    const diffSearch = scope.run(() =>
      useDiffSearch({
        filePath: () => 'src/example.ts',
        segments,
        expandedGaps,
        isGeneratedExpanded,
        isCollapsedGenerated,
        showMarkdownPreview,
        isSvgFile,
        showSvgSource,
        diffSurfaceRef: ref(null),
        unifiedScrollRef: ref(null),
        wrapLines: () => false,
      }),
    )!

    search.openSearch('file', 'alpha')
    await nextTick()

    expect(diffSearch.isFileSearchOpen.value).toBe(true)
    expect(diffSearch.searchMatches.value.map((m) => m.line.key)).toEqual(['hunk:1', 'gap:4'])
    expect(diffSearch.searchMatchSet.value.has('gap:4')).toBe(true)

    diffSearch.ensureLineRendered('gap:4')
    const checkGaps = () => expandedGaps.value.has('gap-1')
    const checkMarkdown = () => showMarkdownPreview.value
    expect(checkGaps()).toBe(true)
    expect(checkMarkdown()).toBe(false)

    scope.stop()
  })

  it('does not snap back to initial scrollTop on cancel after user scrolls', async () => {
    const search = useSearchStore()
    const listeners = new Map<string, Set<EventListener>>()
    const scrollTo = vi.fn()
    const scroller = {
      scrollTop: 120,
      scrollHeight: 2000,
      clientHeight: 600,
      parentElement: null,
      scrollTo,
      scrollBy: vi.fn(),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn)
      },
    } as unknown as HTMLElement

    const diffSurface = {
      parentElement: scroller,
      querySelectorAll: () => [],
      querySelector: () => null,
    } as unknown as HTMLElement

    vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'auto' }))
    vi.stubGlobal('document', {
      scrollingElement: null,
      documentElement: null,
      querySelector: () => null,
    })

    const scope = effectScope()
    scope.run(() =>
      useDiffSearch({
        filePath: () => 'src/example.ts',
        segments: ref([]),
        expandedGaps: ref(new Set<string>()),
        isGeneratedExpanded: ref(false),
        isCollapsedGenerated: ref(false),
        showMarkdownPreview: ref(false),
        isSvgFile: ref(false),
        showSvgSource: ref(false),
        diffSurfaceRef: ref(diffSurface),
        unifiedScrollRef: ref(null),
        wrapLines: () => false,
      }),
    )

    search.openSearch('file')
    await nextTick()

    // Simulate user scrolling while search bar is open
    scroller.scrollTop = 480
    for (const fn of listeners.get('scroll') ?? []) fn(new Event('scroll'))

    search.close('cancel')
    await nextTick()
    await nextTick()

    expect(scrollTo).not.toHaveBeenCalled()

    scope.stop()
    vi.unstubAllGlobals()
  })

  it('restores initial scrollTop on cancel when user has not manually scrolled', async () => {
    const search = useSearchStore()
    const listeners = new Map<string, Set<EventListener>>()
    const scrollTo = vi.fn()
    const scroller = {
      scrollTop: 120,
      scrollHeight: 2000,
      clientHeight: 600,
      parentElement: null,
      scrollTo,
      scrollBy: vi.fn(),
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn)
      },
    } as unknown as HTMLElement

    const diffSurface = {
      parentElement: scroller,
      querySelectorAll: () => [],
      querySelector: () => null,
    } as unknown as HTMLElement

    vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'auto' }))
    vi.stubGlobal('document', {
      scrollingElement: null,
      documentElement: null,
      querySelector: () => null,
    })

    const scope = effectScope()
    scope.run(() =>
      useDiffSearch({
        filePath: () => 'src/example.ts',
        segments: ref([]),
        expandedGaps: ref(new Set<string>()),
        isGeneratedExpanded: ref(false),
        isCollapsedGenerated: ref(false),
        showMarkdownPreview: ref(false),
        isSvgFile: ref(false),
        showSvgSource: ref(false),
        diffSurfaceRef: ref(diffSurface),
        unifiedScrollRef: ref(null),
        wrapLines: () => false,
      }),
    )

    search.openSearch('file')
    await nextTick()

    search.close('cancel')
    await nextTick()
    await nextTick()

    expect(scrollTo).toHaveBeenCalledWith({ top: 120 })

    scope.stop()
    vi.unstubAllGlobals()
  })
})

describe('useCodeHover', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('tracks hovered usage target and matches lines on LEFT and RIGHT sides', () => {
    const file = makeFile()
    const scope = effectScope()
    const hover = scope.run(() =>
      useCodeHover({
        file: () => file,
        isDraggingSelection: () => false,
      }),
    )!

    hover.handleUsageHover({
      path: 'src/example.ts',
      line: 2,
      change: 'add',
      preview: 'const b = 3',
    })
    expect(hover.hoveredUsageTarget.value).toEqual({ line: 2, side: 'RIGHT' })
    expect(hover.isHoveredUsageLine({ type: 'add', newLineNumber: 2, oldLineNumber: null })).toBe(
      true,
    )
    expect(hover.isHoveredUsageLine({ type: 'del', newLineNumber: null, oldLineNumber: 2 })).toBe(
      false,
    )

    hover.handleUsageHover({
      path: 'src/example.ts',
      line: 2,
      change: 'del',
      preview: 'const b = 2',
    })
    expect(hover.hoveredUsageTarget.value).toEqual({ line: 2, side: 'LEFT' })
    expect(hover.isHoveredUsageLine({ type: 'del', newLineNumber: null, oldLineNumber: 2 })).toBe(
      true,
    )

    hover.handleUsageHover({
      path: 'src/other.ts',
      line: 2,
      change: 'add',
      preview: 'const x = 1',
    })
    expect(hover.hoveredUsageTarget.value).toBeNull()

    scope.stop()
  })

  it('navigates hover stack breadcrumbs and closes popover immediately', () => {
    const file = makeFile()
    const scope = effectScope()
    const hover = scope.run(() =>
      useCodeHover({
        file: () => file,
        isDraggingSelection: () => false,
      }),
    )!

    const declA = {
      name: 'Alpha',
      kind: 'function',
      path: 'src/example.ts',
      line: 1,
      signature: 'function Alpha()',
      snippets: [],
    }
    const declB = {
      name: 'Beta',
      kind: 'function',
      path: 'src/example.ts',
      line: 2,
      signature: 'function Beta()',
      snippets: [],
    }
    hover.hoverState.value = {
      stack: [
        { declaration: declA as never, usages: [], isSameFile: true },
        { declaration: declB as never, usages: [], isSameFile: true },
      ],
      blame: null,
      replacedLines: [],
      preferBase: false,
      x: 10,
      y: 20,
    }

    expect(hover.hoverBreadcrumbs.value).toEqual(['Alpha', 'Beta'])
    expect(hover.activeHoverInfo.value?.declaration.name).toBe('Beta')

    hover.popHoverStackEntry()
    expect(hover.hoverBreadcrumbs.value).toEqual(['Alpha'])

    hover.closePopoverImmediately()
    expect(hover.hoverState.value).toBeNull()

    scope.stop()
  })
})

describe('useInlineComments', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('supports multiline drag selection and creates a draft comment', async () => {
    const file = makeFile()
    const review = useReviewStore()
    review.pr = makePR(file)

    const l1 = makeLine({ key: 'l1', commentLine: 1, newLineNumber: 1, content: 'const a = 1' })
    const l2 = makeLine({ key: 'l2', commentLine: 2, newLineNumber: 2, content: 'const b = 3' })
    const l3 = makeLine({ key: 'l3', commentLine: 3, newLineNumber: 3, content: 'const c = 4' })
    const visibleLines = ref<DiffLine[]>([l1, l2, l3])
    const allDiffLines = ref<DiffLine[]>([l1, l2, l3])
    const onCloseHover = vi.fn()

    const scope = effectScope()
    const comments = scope.run(() =>
      useInlineComments({
        file: () => file,
        visibleLines,
        allDiffLines,
        ensureLineRendered: () => {},
        onCloseHover,
      }),
    )!

    comments.startLineDrag(l1)
    expect(onCloseHover).toHaveBeenCalledTimes(1)
    expect(comments.isDraggingSelection.value).toBe(true)

    comments.dragFocusKey.value = 'l3'
    expect(comments.selectedRange.value.keys).toEqual(new Set(['l1', 'l2', 'l3']))
    expect(comments.selectionRowClass('l1')).toContain('border-t-terra-border')
    expect(comments.selectionRowClass('l3')).toContain('border-b-terra-border')

    comments.handleWindowMouseUp()
    expect(comments.isDraggingSelection.value).toBe(false)
    expect(comments.activeComposer.value).toMatchObject({
      key: 'l3',
      line: 3,
      side: 'RIGHT',
      startLine: 1,
      startSide: 'RIGHT',
    })

    expect(comments.getOriginalCodeForRange(3, 'RIGHT', 1)).toBe(
      'const a = 1\nconst b = 3\nconst c = 4',
    )

    await comments.handleCreateDraft('Looks good')
    expect(comments.activeComposer.value).toBeNull()
    expect(review.draftComments).toHaveLength(1)
    expect(review.draftComments[0]).toMatchObject({
      path: 'src/example.ts',
      line: 3,
      startLine: 1,
      body: 'Looks good',
    })

    scope.stop()
  })
})
