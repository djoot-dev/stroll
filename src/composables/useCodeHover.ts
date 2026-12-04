import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  buildFileLocalScope,
  buildPRSymbolIndex,
  createHoverableSymbols,
  createHoverableSymbolsForDeclaration,
  expandDeclarationSnippets,
  extractImportedSymbolNames,
  getEnclosingScope,
  getReplacedLinesForAddedLine,
  navigateHoverStack,
  popHoverStack,
  pushHoverStack,
  resolveHoverSymbolWithRepoFallback,
  resolveNestedHoverSymbol,
  type FileLocalScope,
  type HoverableSymbols,
  type HoverSymbolInfo,
  type SymbolUsage,
} from '@/services/codeContext'
import { isCSharpPath, loadCSharpTypeIndex, type CSharpTypeIndex } from '@/services/csharpIndex'
import type { DiffLine } from '@/services/diffParser'
import { gitBlameLine, isTauriRuntime, type GitBlameInfo } from '@/services/native'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import type { DiffSide, PRFile } from '@/types/pr'

export interface HoverPopoverState {
  stack: HoverSymbolInfo[]
  blame: GitBlameInfo | null
  replacedLines: string[]
  preferBase: boolean
  x: number
  y: number
}

export interface UseCodeHoverOptions {
  file: () => PRFile
  isDraggingSelection: () => boolean
  onDragFocus?: (lineKey: string) => void
}

/**
 * Manages symbol hover popovers, git blame fetching, enclosing scope
 * breadcrumbs, replaced-line counts, and popover drill-down navigation.
 */
export function useCodeHover(options: UseCodeHoverOptions) {
  const review = useReviewStore()
  const settings = useSettingsStore()

  const activeScopes = ref<string[]>([])
  const activeReplacedCount = ref(0)
  const activeLineNumber = ref<number | null>(null)
  const hoverState = ref<HoverPopoverState | null>(null)
  const hoveredUsageTarget = ref<{ line: number; side: DiffSide } | null>(null)

  const activeHoverInfo = computed<HoverSymbolInfo | null>(() => {
    const stack = hoverState.value?.stack
    if (!stack || stack.length === 0) return null
    return stack[stack.length - 1]
  })

  const hoverBreadcrumbs = computed<string[]>(() =>
    (hoverState.value?.stack ?? []).map((entry) => entry.declaration.name),
  )

  const blameCache = new Map<string, GitBlameInfo | null>()
  let hoverRequestSeq = 0
  let hoverOpenTimer: number | null = null
  let hoverCloseTimer: number | null = null

  function clearHoverTimers() {
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer)
      hoverOpenTimer = null
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer)
      hoverCloseTimer = null
    }
  }

  function closePopoverImmediately() {
    hoverRequestSeq += 1
    clearHoverTimers()
    hoverState.value = null
  }

  function popHoverStackEntry() {
    if (!hoverState.value || hoverState.value.stack.length <= 1) return
    hoverRequestSeq += 1
    hoverState.value = {
      ...hoverState.value,
      stack: popHoverStack(hoverState.value.stack),
    }
  }

  function dismissPopoverOnScroll() {
    if (hoverState.value || hoverOpenTimer !== null) {
      closePopoverImmediately()
    }
  }

  function handleUsageHover(usage: SymbolUsage | null) {
    const file = options.file()
    if (!usage || usage.path !== file.path) {
      hoveredUsageTarget.value = null
      return
    }
    const side: DiffSide =
      usage.change === 'del' || file.headContent == null ? 'LEFT' : 'RIGHT'
    hoveredUsageTarget.value = { line: usage.line, side }
  }

  watch(hoverState, (state) => {
    if (!state) hoveredUsageTarget.value = null
  })

  /** Matches a rendered diff line against the currently hovered "Used in" entry. */
  function isHoveredUsageLine(line: {
    type?: 'add' | 'del' | 'context'
    newLineNumber?: number | null
    oldLineNumber?: number | null
  }) {
    const target = hoveredUsageTarget.value
    if (target === null) return false
    if (target.side === 'LEFT') {
      return (
        line.oldLineNumber === target.line &&
        (line.type === 'del' || line.newLineNumber == null)
      )
    }
    return line.newLineNumber === target.line
  }

  const symbolIndex = computed(() => buildPRSymbolIndex(review.pr?.files ?? []))

  const csharpTypeIndex = shallowRef<CSharpTypeIndex | null>(null)
  watch(
    () =>
      [
        review.currentRepoPath,
        isCSharpPath(options.file().path),
        review.pr?.headRefOid ?? '',
      ] as const,
    async ([repoPath, isCSharp, version]) => {
      csharpTypeIndex.value = null
      if (!repoPath || !isCSharp || !isTauriRuntime()) return
      const loaded = await loadCSharpTypeIndex(repoPath, version)
      if (
        review.currentRepoPath === repoPath &&
        isCSharpPath(options.file().path) &&
        (review.pr?.headRefOid ?? '') === version
      ) {
        csharpTypeIndex.value = loaded
      }
    },
    { immediate: true },
  )

  const hoverableSymbols = computed<HoverableSymbols>(() => {
    const file = options.file()
    const index = symbolIndex.value
    const currentPath = file.path
    const currentContent = file.headContent ?? file.baseContent
    if (!review.currentRepoPath || !isTauriRuntime()) {
      return createHoverableSymbols({ index, currentPath, currentContent, side: 'head' })
    }

    const repoNames = new Set(extractImportedSymbolNames(currentContent))
    const csharpTypes = csharpTypeIndex.value
    if (csharpTypes) {
      for (const name of csharpTypes.keys()) repoNames.add(name)
    }
    return createHoverableSymbols({ index, currentPath, currentContent, repoNames, side: 'head' })
  })

  const baseHoverableSymbols = computed<HoverableSymbols>(() => {
    const file = options.file()
    const index = symbolIndex.value
    const currentPath = file.path
    const currentContent = file.baseContent ?? file.headContent
    if (!review.currentRepoPath || !isTauriRuntime()) {
      return createHoverableSymbols({ index, currentPath, currentContent, side: 'base' })
    }

    const repoNames = new Set(extractImportedSymbolNames(currentContent))
    const csharpTypes = csharpTypeIndex.value
    if (csharpTypes) {
      for (const name of csharpTypes.keys()) repoNames.add(name)
    }
    return createHoverableSymbols({ index, currentPath, currentContent, repoNames, side: 'base' })
  })

  const popoverHoverableSymbols = computed<HoverableSymbols | null>(() => {
    const active = activeHoverInfo.value
    if (!active) return null
    const side =
      hoverState.value?.preferBase || active.declaration.isRemovedInPR ? 'base' : 'head'
    return createHoverableSymbolsForDeclaration(
      active.declaration,
      review.pr?.files ?? [],
      symbolIndex.value,
      review.currentRepoPath,
      csharpTypeIndex.value,
      side,
    )
  })

  const headLocalScope = computed<FileLocalScope>(() => {
    const file = options.file()
    return buildFileLocalScope(file.headContent, file.language, file.path)
  })

  const baseLocalScope = computed<FileLocalScope>(() => {
    const file = options.file()
    return buildFileLocalScope(file.baseContent, file.language, file.path)
  })

  function handleLineMouseEnter(line: DiffLine, hunkLines: DiffLine[], lineIdx: number) {
    if (options.isDraggingSelection()) {
      options.onDragFocus?.(line.key)
    }
    const targetLine = line.newLineNumber ?? line.oldLineNumber ?? line.commentLine
    activeLineNumber.value = targetLine
    activeScopes.value = getEnclosingScope(options.file(), targetLine)
    activeReplacedCount.value =
      line.type === 'add' ? getReplacedLinesForAddedLine(hunkLines, lineIdx).length : 0
  }

  function canBlameLine(line: DiffLine): boolean {
    return Boolean(
      review.currentRepoPath &&
        isTauriRuntime() &&
        line.type === 'context' &&
        line.oldLineNumber != null,
    )
  }

  async function fetchBlameForLine(line: DiffLine): Promise<GitBlameInfo | null> {
    if (!canBlameLine(line)) return null
    const file = options.file()
    const repoPath = review.currentRepoPath!
    const filePath = file.previousPath ?? file.path
    const refOid = review.pr?.baseRefOid ?? ''
    const cacheKey = `${repoPath}:${filePath}:${refOid}:${line.oldLineNumber}`
    if (blameCache.has(cacheKey)) {
      return blameCache.get(cacheKey) ?? null
    }
    const info = await gitBlameLine({
      repoPath,
      filePath,
      line: line.oldLineNumber!,
      refOid: refOid || undefined,
    })
    blameCache.set(cacheKey, info)
    return info
  }

  function handleContextLineMouseEnter(event: MouseEvent, line: DiffLine) {
    if (options.isDraggingSelection()) return
    if (settings.requireAltForHover && !event.altKey) return
    if (!canBlameLine(line)) return

    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer)
      hoverOpenTimer = null
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const anchorX = event.clientX
    const reqId = ++hoverRequestSeq

    hoverOpenTimer = window.setTimeout(async () => {
      const blame = await fetchBlameForLine(line)
      if (reqId !== hoverRequestSeq || !blame) return
      hoverState.value = {
        stack: [],
        blame,
        replacedLines: [],
        preferBase: false,
        x: anchorX,
        y: rect.bottom,
      }
    }, 350)
  }

  function handleContextLineMouseLeave() {
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer)
      hoverOpenTimer = null
    }
    if (hoverState.value && hoverState.value.stack.length === 0 && hoverCloseTimer === null) {
      hoverCloseTimer = window.setTimeout(() => {
        hoverState.value = null
      }, 150)
    }
  }

  function handleIdentMouseEnter(
    event: MouseEvent,
    ident: string,
    hunkLines: DiffLine[],
    lineIdx: number,
    line: DiffLine,
  ) {
    if (settings.requireAltForHover && !event.altKey) return

    clearHoverTimers()
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const replacedLines = getReplacedLinesForAddedLine(hunkLines, lineIdx)
    const reqId = ++hoverRequestSeq

    const preferBase = line.type === 'del'
    const hoverSide = preferBase ? 'base' : 'head'
    const lineNumber = preferBase ? line.oldLineNumber : (line.newLineNumber ?? line.oldLineNumber)
    const lineCtx =
      lineNumber != null
        ? {
            lineNumber,
            side: hoverSide as 'base' | 'head',
            localScope: preferBase ? baseLocalScope.value : headLocalScope.value,
          }
        : null

    hoverOpenTimer = window.setTimeout(async () => {
      const [info, blame] = await Promise.all([
        resolveHoverSymbolWithRepoFallback(
          ident,
          options.file(),
          review.pr?.files ?? [],
          symbolIndex.value,
          review.currentRepoPath,
          csharpTypeIndex.value,
          review.pr?.headRefOid ?? '',
          hoverSide,
          lineCtx,
        ),
        fetchBlameForLine(line),
      ])
      if (reqId !== hoverRequestSeq) return
      if (!info && !blame) return
      hoverState.value = {
        stack: info ? [info] : [],
        blame,
        replacedLines,
        preferBase,
        x: rect.left,
        y: rect.bottom,
      }
    }, 250)
  }

  function handleIdentMouseLeave() {
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer)
      hoverOpenTimer = null
    }
    if (hoverState.value) {
      hoverCloseTimer = window.setTimeout(() => {
        hoverState.value = null
      }, 150)
    }
  }

  function handlePopoverMouseEnter() {
    hoverRequestSeq += 1
    clearHoverTimers()
  }

  function handlePopoverMouseLeave() {
    hoverCloseTimer = window.setTimeout(() => {
      hoverState.value = null
    }, 140)
  }

  function handleExpandSnippet(maxLines: number) {
    const state = hoverState.value
    if (!state || state.stack.length === 0) return
    const topIdx = state.stack.length - 1
    const top = state.stack[topIdx]
    const nextStack = state.stack.slice()
    nextStack[topIdx] = {
      ...top,
      declaration: expandDeclarationSnippets(
        top.declaration,
        maxLines,
        review.pr?.files ?? [],
      ),
    }
    hoverState.value = {
      ...state,
      stack: nextStack,
    }
  }

  async function handleDrillDown(ident: string) {
    const state = hoverState.value
    const active = activeHoverInfo.value
    if (!state || !active) return
    const reqId = ++hoverRequestSeq
    const side = state.preferBase || active.declaration.isRemovedInPR ? 'base' : 'head'
    const resolved = await resolveNestedHoverSymbol(
      ident,
      active.declaration,
      options.file().path,
      review.pr?.files ?? [],
      symbolIndex.value,
      review.currentRepoPath,
      csharpTypeIndex.value,
      review.pr?.headRefOid ?? '',
      side,
    )
    if (reqId !== hoverRequestSeq || !hoverState.value) return
    if (!resolved) return
    hoverState.value = {
      ...hoverState.value,
      stack: pushHoverStack(hoverState.value.stack, resolved),
    }
  }

  function handleNavigateBreadcrumb(index: number) {
    const state = hoverState.value
    if (!state) return
    hoverRequestSeq += 1
    hoverState.value = {
      ...state,
      stack: navigateHoverStack(state.stack, index),
    }
  }

  function handleJumpFromPopover(path: string, line?: number, side?: DiffSide) {
    closePopoverImmediately()
    if (line != null && line > 0) {
      review.goToFileLine(path, line, side)
    } else {
      review.goToFile(path)
    }
  }

  if (getCurrentInstance()) {
    onMounted(() => {
      window.addEventListener('scroll', dismissPopoverOnScroll, { passive: true })
    })

    onBeforeUnmount(() => {
      clearHoverTimers()
      window.removeEventListener('scroll', dismissPopoverOnScroll)
    })
  }

  return {
    activeScopes,
    activeReplacedCount,
    activeLineNumber,
    hoverState,
    activeHoverInfo,
    hoverBreadcrumbs,
    hoveredUsageTarget,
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
  }
}
