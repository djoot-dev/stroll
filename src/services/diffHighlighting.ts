import type { FileLocalScope, HoverableSymbols } from './codeContext'
import type { DiffLine, DiffSegment } from './diffParser'
import { highlightLinesWithCodeMirror, type HighlightSpan } from './highlighter'
import { buildLineTokenParts, type DiffTokenPart } from './inlineDiff'

export type HighlightLinesFn = (lines: string[], language: string) => HighlightSpan[][]

export interface DiffTokenCacheOptions {
  segments: readonly DiffSegment[]
  language: string
  headSymbols: HoverableSymbols
  baseSymbols: HoverableSymbols
  headLocalScope?: FileLocalScope
  baseLocalScope?: FileLocalScope
  disabled?: boolean
  highlightLines?: HighlightLinesFn
}

export interface DiffTokenCache {
  readonly partsByKey: ReadonlyMap<string, DiffTokenPart[]>
  /**
   * Lazily highlights any gap segments present in `expandedGapIds` that have
   * not been highlighted yet. Returns `true` if any new gap was highlighted.
   */
  highlightExpandedGaps(expandedGapIds: ReadonlySet<string>): boolean
  /** Returns true if the given segment ID has already been tokenized. */
  isSegmentHighlighted(segmentId: string): boolean
}

const MAX_GAP_CONTEXT_LINES = 40

/**
 * Collects up to `maxLines` non-deleted line contents immediately preceding
 * `segmentIndex` so that lazily highlighted gap segments preserve open
 * multi-line syntax state (e.g. HTML/Vue tags, block comments, template strings)
 * started just before the gap.
 */
function collectPrecedingContextLines(
  segments: readonly DiffSegment[],
  segmentIndex: number,
  maxLines: number,
): string[] {
  if (segmentIndex <= 0 || maxLines <= 0) return []
  const collected: string[] = []
  for (let i = segmentIndex - 1; i >= 0 && collected.length < maxLines; i--) {
    const segLines = segments[i].lines
    for (let j = segLines.length - 1; j >= 0 && collected.length < maxLines; j--) {
      const line = segLines[j]
      if (line.type === 'del') continue
      collected.push(line.content)
    }
  }
  collected.reverse()
  return collected
}

/**
 * Creates a per-file token cache that eagerly highlights only diff hunk
 * segments and defers CodeMirror syntax highlighting of collapsed gap segments
 * until they are expanded.
 *
 * Expanding a gap highlights only that gap's lines (once, with a small
 * preceding context window for multi-line syntax accuracy) without re-running
 * highlighting on hunks or previously expanded gaps.
 */
export function createDiffTokenCache(options: DiffTokenCacheOptions): DiffTokenCache {
  const {
    segments,
    language,
    headSymbols,
    baseSymbols,
    headLocalScope,
    baseLocalScope,
    disabled = false,
    highlightLines = highlightLinesWithCodeMirror,
  } = options

  const partsByKey = new Map<string, DiffTokenPart[]>()
  const highlightedSegmentIds = new Set<string>()
  const gapIndexById = new Map<string, number>()

  function tokenizeLines(lines: readonly DiffLine[], prefixLines: readonly string[] = []): void {
    if (lines.length === 0) return

    const inputLines =
      prefixLines.length > 0
        ? [...prefixLines, ...lines.map((line) => line.content)]
        : lines.map((line) => line.content)

    const tokenized = highlightLines(inputLines, language)
    const offset = prefixLines.length

    lines.forEach((line, idx) => {
      const spans: HighlightSpan[] = tokenized[offset + idx] ?? [
        { text: line.content || ' ', className: '' },
      ]
      const isDel = line.type === 'del'
      const lineIndex = isDel ? baseSymbols : headSymbols
      const lineNum = isDel ? line.oldLineNumber : (line.newLineNumber ?? line.oldLineNumber)
      const scope = isDel ? baseLocalScope : headLocalScope
      const lineLookup: HoverableSymbols =
        lineNum != null && scope && scope.bindings.length > 0
          ? {
              has: (name, ctx) =>
                scope.hasAtLine(name, lineNum, ctx) || lineIndex.has(name, ctx),
            }
          : lineIndex
      partsByKey.set(line.key, buildLineTokenParts(spans, lineLookup, line.inlineChanges))
    })
  }

  function highlightSegment(seg: DiffSegment, prefixLines: readonly string[] = []): void {
    if (highlightedSegmentIds.has(seg.id)) return
    highlightedSegmentIds.add(seg.id)
    tokenizeLines(seg.lines, prefixLines)
  }

  if (!disabled) {
    segments.forEach((seg, idx) => {
      if (seg.kind === 'gap') {
        gapIndexById.set(seg.id, idx)
      } else {
        highlightSegment(seg)
      }
    })
  }

  return {
    partsByKey,
    highlightExpandedGaps(expandedGapIds: ReadonlySet<string>): boolean {
      if (disabled || expandedGapIds.size === 0) return false
      let didHighlight = false
      for (const gapId of expandedGapIds) {
        if (highlightedSegmentIds.has(gapId)) continue
        const gapIdx = gapIndexById.get(gapId)
        if (gapIdx === undefined) continue
        const gap = segments[gapIdx]
        const prefixLines = collectPrecedingContextLines(segments, gapIdx, MAX_GAP_CONTEXT_LINES)
        highlightSegment(gap, prefixLines)
        didHighlight = true
      }
      return didHighlight
    },
    isSegmentHighlighted(segmentId: string): boolean {
      return highlightedSegmentIds.has(segmentId)
    },
  }
}
