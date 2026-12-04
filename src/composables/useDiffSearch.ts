import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { DiffLine, DiffSegment } from '@/services/diffParser'
import {
  computeCenteredRevealDelta,
  findDiffMatches,
  findLineMatchRanges,
  pickStartMatchIndex,
  type SearchMatchRange,
  type SearchTokenPart,
} from '@/services/diffSearch'
import type { DiffTokenPart } from '@/services/inlineDiff'
import { type SearchCloseMode, useSearchStore } from '@/stores/search'

export function getScrollParent(el: HTMLElement | null): HTMLElement {
  let node = el?.parentElement ?? null
  while (node) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node
    }
    node = node.parentElement
  }
  if (typeof document === 'undefined') {
    return {
      scrollTop: 0,
      scrollBy: () => {},
      scrollTo: () => {},
      getBoundingClientRect: () => ({ top: 0, bottom: 0 }),
    } as unknown as HTMLElement
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement
}

function scrollerBounds(scroller: HTMLElement) {
  if (typeof document !== 'undefined' && scroller === document.scrollingElement) {
    return { top: 0, bottom: window.innerHeight }
  }
  const rect = scroller.getBoundingClientRect()
  return { top: rect.top, bottom: rect.bottom }
}

export interface UseDiffSearchOptions {
  filePath: () => string
  segments: Ref<readonly DiffSegment[]>
  expandedGaps: Ref<Set<string>>
  isGeneratedExpanded: Ref<boolean>
  isCollapsedGenerated: Ref<boolean>
  showMarkdownPreview: Ref<boolean>
  isSvgFile: Ref<boolean>
  showSvgSource: Ref<boolean>
  diffSurfaceRef: Ref<HTMLElement | null>
  unifiedScrollRef: Ref<HTMLElement | null>
  wrapLines: () => boolean
  onRevealSplitHorizontal?: (side: 'left' | 'right', nextLeft: number) => void
}

interface SearchSession {
  scroller: HTMLElement
  scrollTop: number
  anchorLineIdx: number
  expandedGaps: Set<string>
  generatedExpanded: boolean
  markdownPreview: boolean
  svgSource: boolean
  userScrolled: boolean
  isProgrammaticScroll: boolean
  programmaticScrollTimer: ReturnType<typeof setTimeout> | null
  cleanupListeners: () => void
}

/**
 * Manages find-in-file search state, match highlighting, gap/view auto-expansion,
 * scroll-to-match reveal, and cancel-restore session state for DiffViewer.
 */
export function useDiffSearch(options: UseDiffSearchOptions) {
  const search = useSearchStore()
  const isFileSearchOpen = computed(() => search.open && search.scope === 'file')
  const lingerMatchKey = ref<string | null>(null)
  let lingerTimer: ReturnType<typeof setTimeout> | null = null
  let searchSession: SearchSession | null = null

  const allDiffLines = computed<DiffLine[]>(() => options.segments.value.flatMap((seg) => seg.lines))

  const lineIndexByKey = computed(() => {
    const map = new Map<string, number>()
    allDiffLines.value.forEach((line, idx) => map.set(line.key, idx))
    return map
  })

  const gapIdByLineKey = computed(() => {
    const map = new Map<string, string>()
    for (const seg of options.segments.value) {
      if (seg.kind !== 'gap') continue
      for (const line of seg.lines) map.set(line.key, seg.id)
    }
    return map
  })

  const searchMatches = computed(() =>
    isFileSearchOpen.value ? findDiffMatches(allDiffLines.value, search.query) : [],
  )
  const searchMatchSet = computed(() => new Set(searchMatches.value.map((m) => m.line.key)))
  const activeMatchKey = computed(
    () => searchMatches.value[search.activeIndex]?.line.key ?? lingerMatchKey.value,
  )

  const searchMatchRangesByKey = computed(() => {
    const map = new Map<string, SearchMatchRange[]>()
    const q = search.query.trim()
    if (!q || (!isFileSearchOpen.value && !lingerMatchKey.value)) return map
    if (isFileSearchOpen.value) {
      for (const m of searchMatches.value) {
        const ranges = findLineMatchRanges(m.line.content, q)
        if (ranges.length > 0) map.set(m.line.key, ranges)
      }
    } else if (lingerMatchKey.value) {
      const line = allDiffLines.value.find((l) => l.key === lingerMatchKey.value)
      if (line) {
        const ranges = findLineMatchRanges(line.content, q)
        if (ranges.length > 0) map.set(line.key, ranges)
      }
    }
    return map
  })

  function findLineRow(key: string): HTMLElement | null {
    return (
      options.diffSurfaceRef.value?.querySelector<HTMLElement>(
        `[data-diff-line-key="${CSS.escape(key)}"]`,
      ) ?? null
    )
  }

  /** Index (in display order) of the first line row visible at the top of the viewport. */
  function findAnchorLineIdx(scroller: HTMLElement): number {
    const rows = options.diffSurfaceRef.value?.querySelectorAll<HTMLElement>('[data-diff-line-key]') ?? []
    const { top } = scrollerBounds(scroller)
    for (const row of rows) {
      if (row.getBoundingClientRect().bottom > top) {
        return lineIndexByKey.value.get(row.dataset.diffLineKey ?? '') ?? 0
      }
    }
    return rows.length > 0 ? Number.POSITIVE_INFINITY : 0
  }

  /** Switch views / unfold the gap needed for a line to be rendered as a diff row. */
  function ensureLineRendered(key: string) {
    if (options.isCollapsedGenerated.value) options.isGeneratedExpanded.value = true
    if (options.showMarkdownPreview.value) options.showMarkdownPreview.value = false
    if (options.isSvgFile.value && !options.showSvgSource.value) options.showSvgSource.value = true
    const gapId = gapIdByLineKey.value.get(key)
    if (gapId && !options.expandedGaps.value.has(gapId)) {
      options.expandedGaps.value = new Set([...options.expandedGaps.value, gapId])
    }
  }

  function markProgrammaticScroll(session: SearchSession, durationMs = 700) {
    session.isProgrammaticScroll = true
    if (session.programmaticScrollTimer) clearTimeout(session.programmaticScrollTimer)
    session.programmaticScrollTimer = setTimeout(() => {
      session.isProgrammaticScroll = false
      session.programmaticScrollTimer = null
    }, durationMs)
  }

  function clearSearchSession() {
    if (!searchSession) return
    if (searchSession.programmaticScrollTimer) {
      clearTimeout(searchSession.programmaticScrollTimer)
      searchSession.programmaticScrollTimer = null
    }
    searchSession.cleanupListeners()
    searchSession = null
  }

  async function revealActiveMatch() {
    const key = activeMatchKey.value
    if (!key || !searchSession) return
    const session = searchSession
    markProgrammaticScroll(session, 150)
    ensureLineRendered(key)
    await nextTick()
    if (searchSession !== session) return
    const row = findLineRow(key)
    if (!row) return
    const bounds = scrollerBounds(session.scroller)
    const paletteBottom =
      document.querySelector('[data-diff-search-palette]')?.getBoundingClientRect().bottom ?? bounds.top
    let visibleTop = Math.max(bounds.top, paletteBottom) + 12
    let visibleBottom = bounds.bottom - 12
    if (visibleBottom - visibleTop < 60) {
      visibleTop = bounds.top
      visibleBottom = bounds.bottom
    }
    const rect = row.getBoundingClientRect()
    const delta = computeCenteredRevealDelta({
      itemTop: rect.top,
      itemBottom: rect.bottom,
      visibleTop,
      visibleBottom,
    })
    if (delta !== 0) {
      markProgrammaticScroll(session, 700)
      session.scroller.scrollBy({ top: delta, behavior: 'smooth' })
    }

    if (!options.wrapLines()) {
      const matchEl = row.querySelector<HTMLElement>('[data-search-match]')
      if (matchEl) {
        const matchRect = matchEl.getBoundingClientRect()
        const pre = row.querySelector<HTMLPreElement>('pre[data-split-side]')
        if (pre) {
          const side = pre.dataset.splitSide as 'left' | 'right'
          const preRect = pre.getBoundingClientRect()
          const dx = computeCenteredRevealDelta({
            itemTop: matchRect.left,
            itemBottom: matchRect.right,
            visibleTop: preRect.left + 12,
            visibleBottom: preRect.right - 12,
          })
          if (dx !== 0 && pre.scrollWidth > pre.clientWidth) {
            const nextLeft = Math.max(0, Math.min(pre.scrollWidth - pre.clientWidth, pre.scrollLeft + dx))
            options.onRevealSplitHorizontal?.(side, nextLeft)
          }
        } else if (options.unifiedScrollRef.value) {
          const scrollerRect = options.unifiedScrollRef.value.getBoundingClientRect()
          const dx = computeCenteredRevealDelta({
            itemTop: matchRect.left,
            itemBottom: matchRect.right,
            visibleTop: scrollerRect.left + 16,
            visibleBottom: scrollerRect.right - 16,
          })
          if (dx !== 0) options.unifiedScrollRef.value.scrollBy({ left: dx, behavior: 'smooth' })
        }
      }
    }
  }

  function selectedTextInDiff(): string {
    const sel = window.getSelection()
    const text = sel?.toString().trim() ?? ''
    if (!text || text.includes('\n') || text.length > 200) return ''
    const anchor = sel?.anchorNode ?? null
    return anchor && options.diffSurfaceRef.value?.contains(anchor) ? text : ''
  }

  function startFileSearchSession() {
    if (searchSession) return
    const scroller = getScrollParent(options.diffSurfaceRef.value)
    const scrollEventTarget: EventTarget | null =
      typeof document !== 'undefined' &&
      (scroller === document.scrollingElement || scroller === document.documentElement)
        ? document
        : scroller
    const session: SearchSession = {
      scroller,
      scrollTop: scroller.scrollTop,
      anchorLineIdx: findAnchorLineIdx(scroller),
      expandedGaps: new Set(options.expandedGaps.value),
      generatedExpanded: options.isGeneratedExpanded.value,
      markdownPreview: options.showMarkdownPreview.value,
      svgSource: options.showSvgSource.value,
      userScrolled: false,
      isProgrammaticScroll: false,
      programmaticScrollTimer: null,
      cleanupListeners: () => {},
    }

    const onUserInputScroll = () => {
      session.isProgrammaticScroll = false
      if (session.programmaticScrollTimer) {
        clearTimeout(session.programmaticScrollTimer)
        session.programmaticScrollTimer = null
      }
      session.userScrolled = true
    }
    const onScroll = () => {
      if (!session.isProgrammaticScroll) {
        session.userScrolled = true
      }
    }
    const onScrollEnd = () => {
      session.isProgrammaticScroll = false
      if (session.programmaticScrollTimer) {
        clearTimeout(session.programmaticScrollTimer)
        session.programmaticScrollTimer = null
      }
    }

    if (scrollEventTarget && typeof scrollEventTarget.addEventListener === 'function') {
      scrollEventTarget.addEventListener('wheel', onUserInputScroll, { passive: true })
      scrollEventTarget.addEventListener('touchmove', onUserInputScroll, { passive: true })
      scrollEventTarget.addEventListener('scroll', onScroll, { passive: true })
      scrollEventTarget.addEventListener('scrollend', onScrollEnd, { passive: true })
      session.cleanupListeners = () => {
        scrollEventTarget.removeEventListener('wheel', onUserInputScroll)
        scrollEventTarget.removeEventListener('touchmove', onUserInputScroll)
        scrollEventTarget.removeEventListener('scroll', onScroll)
        scrollEventTarget.removeEventListener('scrollend', onScrollEnd)
      }
    }

    searchSession = session
    if (lingerTimer) clearTimeout(lingerTimer)
    lingerMatchKey.value = null
  }

  function openDiffSearch() {
    if (isFileSearchOpen.value) {
      search.requestFocus()
      return
    }
    const prefill = search.open ? undefined : selectedTextInDiff()
    search.openSearch('file', prefill)
  }

  /**
   * confirm: stay at the active match (briefly keep it highlighted).
   * dismiss: close where you are.
   * cancel: undo every unfold/view switch and return to the original scroll position
   *   (unless the user manually scrolled while search was open).
   */
  async function endFileSearchSession(mode: SearchCloseMode) {
    const session = searchSession
    if (!session) return
    const effectiveMode: SearchCloseMode =
      mode === 'cancel' && session.userScrolled ? 'dismiss' : mode
    const keepKey = effectiveMode === 'cancel' ? null : (activeMatchKey.value ?? null)
    const keepGap = keepKey ? gapIdByLineKey.value.get(keepKey) : undefined
    const keepRow = keepKey ? findLineRow(keepKey) : null
    const keepTopBefore = keepRow?.getBoundingClientRect().top ?? null

    clearSearchSession()

    const gaps = new Set(session.expandedGaps)
    if (keepGap) gaps.add(keepGap)
    options.expandedGaps.value = gaps
    if (!keepKey) {
      options.isGeneratedExpanded.value = session.generatedExpanded
      options.showMarkdownPreview.value = session.markdownPreview
      options.showSvgSource.value = session.svgSource
    }

    await nextTick()
    if (effectiveMode === 'cancel') {
      session.scroller.scrollTo({ top: session.scrollTop })
      return
    }
    if (keepKey && keepTopBefore !== null) {
      const keepTopAfter = findLineRow(keepKey)?.getBoundingClientRect().top
      if (keepTopAfter !== undefined && keepTopAfter !== keepTopBefore) {
        session.scroller.scrollBy({ top: keepTopAfter - keepTopBefore })
      }
    }
    if (effectiveMode === 'confirm' && keepKey) {
      lingerMatchKey.value = keepKey
      lingerTimer = setTimeout(() => {
        lingerMatchKey.value = null
      }, 1500)
    }
  }

  function searchMatchClass(pt: DiffTokenPart | SearchTokenPart, lineKey: string): string {
    if (!('searchMatch' in pt) || !pt.searchMatch) return ''
    const isActive = activeMatchKey.value === lineKey
    const classes = [isActive ? 'bg-terra/30 text-ink' : 'bg-ochre-border text-ink']
    if (pt.matchStart) classes.push('rounded-l-[2px]')
    if (pt.matchEnd) classes.push('rounded-r-[2px]')
    return classes.join(' ')
  }

  watch(
    searchMatches,
    (matches) => {
      search.setFileMatches(matches)
      if (!searchSession || matches.length === 0) {
        search.activeIndex = 0
        return
      }
      search.activeIndex = pickStartMatchIndex(
        matches.map((m) => lineIndexByKey.value.get(m.line.key) ?? 0),
        searchSession.anchorLineIdx,
      )
    },
    { immediate: true },
  )

  watch(activeMatchKey, (key) => {
    if (isFileSearchOpen.value && key) void revealActiveMatch()
  })

  watch(
    isFileSearchOpen,
    (isOpen) => {
      if (isOpen) {
        startFileSearchSession()
      } else if (searchSession) {
        void endFileSearchSession(search.open ? 'cancel' : search.lastCloseMode)
      }
    },
    { immediate: true },
  )

  watch(
    options.filePath,
    () => {
      if (isFileSearchOpen.value) {
        clearSearchSession()
        search.close('dismiss')
      }
    },
  )

  if (getCurrentInstance()) {
    onBeforeUnmount(() => {
      if (isFileSearchOpen.value) {
        clearSearchSession()
        search.close('dismiss')
      }
      search.setFileMatches([])
      if (lingerTimer) clearTimeout(lingerTimer)
    })
  }

  return {
    isFileSearchOpen,
    allDiffLines,
    searchMatches,
    searchMatchSet,
    activeMatchKey,
    searchMatchRangesByKey,
    findLineRow,
    ensureLineRendered,
    openDiffSearch,
    searchMatchClass,
  }
}
