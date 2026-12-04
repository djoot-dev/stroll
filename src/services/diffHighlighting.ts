import type { HoverableSymbols } from './codeContext'
import type { DiffLine, DiffSegment } from './diffParser'
import { highlightLinesWithCodeMirror, type HighlightSpan } from './highlighter'
import { buildLineTokenParts, type DiffTokenPart } from './inlineDiff'
import type { FileLocalScope } from './localSymbols'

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

const MAX_CONTEXT_LINES = 40

const BLOCK_COMMENT_LANGUAGES = new Set([
  'typescript',
  'javascript',
  'rust',
  'go',
  'java',
  'cpp',
  'csharp',
  'kotlin',
  'swift',
  'css',
  'scss',
  'sql',
  'php',
])

/**
 * Scans non-deleted lines preceding the bounded context window to detect any
 * still-open enclosing syntax construct (such as `<script>` / `<style>` in Vue/HTML,
 * `<?php` in PHP, fenced code blocks in Markdown, or `/*` block comments) so that
 * CodeMirror parses both hunks and lazily expanded gaps in the right language mode.
 */
function detectOpenEnclosingPrefix(
  earlierLines: readonly string[],
  language: string,
): string[] {
  if (earlierLines.length === 0) return []

  if (language === 'vue' || language === 'html') {
    let openTag: { kind: 'script' | 'style'; lines: string[] } | null = null
    let collectingTagLines: string[] | null = null
    let collectingKind: 'script' | 'style' | null = null
    let inHtmlComment = false

    for (const line of earlierLines) {
      // Handle multi-line <script ...> or <style ...> opening tag
      if (collectingTagLines && collectingKind) {
        collectingTagLines.push(line)
        if (line.includes('>')) {
          openTag = { kind: collectingKind, lines: collectingTagLines }
          collectingTagLines = null
          collectingKind = null
        }
        continue
      }

      if (inHtmlComment) {
        if (line.includes('-->')) {
          inHtmlComment = false
        }
        continue
      }

      if (openTag) {
        const closeRe = openTag.kind === 'script' ? /<\/script\s*>/i : /<\/style\s*>/i
        if (closeRe.test(line)) {
          openTag = null
        }
        continue
      }

      const commentStart = line.indexOf('<!--')
      if (commentStart !== -1 && !line.includes('-->', commentStart + 4)) {
        inHtmlComment = true
        continue
      }

      const tagMatch = line.match(/<(script|style)\b([^>]*)/i)
      if (tagMatch) {
        const kind = tagMatch[1].toLowerCase() as 'script' | 'style'
        const afterOpen = line.slice(tagMatch.index ?? 0)
        const closeTagRe = kind === 'script' ? /<\/script\s*>/i : /<\/style\s*>/i
        if (closeTagRe.test(afterOpen)) {
          continue
        }
        if (afterOpen.includes('>')) {
          // Self-closing tag like <script src="..." /> does not open a block
          if (!/\/>\s*$/.test(afterOpen.slice(0, afterOpen.indexOf('>') + 1))) {
            openTag = { kind, lines: [line] }
          }
        } else {
          collectingKind = kind
          collectingTagLines = [line]
        }
      }
    }

    const prefix: string[] = []
    if (openTag) {
      prefix.push(...openTag.lines)
    } else if (collectingTagLines) {
      prefix.push(...collectingTagLines)
    } else if (inHtmlComment) {
      prefix.push('<!--')
    }
    return prefix
  }

  if (language === 'php') {
    let inPhp = false
    for (const line of earlierLines) {
      let idx = 0
      while (idx < line.length) {
        if (!inPhp) {
          const openIdx = line.indexOf('<?', idx)
          if (openIdx === -1) break
          inPhp = true
          idx = openIdx + 2
        } else {
          const closeIdx = line.indexOf('?>', idx)
          if (closeIdx === -1) break
          inPhp = false
          idx = closeIdx + 2
        }
      }
    }
    return inPhp ? ['<?php'] : []
  }

  if (language === 'markdown') {
    let openFence: { char: string; len: number; line: string } | null = null
    for (const line of earlierLines) {
      const match = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
      if (!match) continue
      const fence = match[1]
      const rest = match[2]
      if (!openFence) {
        // Backtick info strings cannot contain backticks
        if (fence[0] === '`' && rest.includes('`')) continue
        openFence = { char: fence[0], len: fence.length, line }
      } else if (
        fence[0] === openFence.char &&
        fence.length >= openFence.len &&
        rest.trim() === ''
      ) {
        openFence = null
      }
    }
    return openFence ? [openFence.line] : []
  }

  if (BLOCK_COMMENT_LANGUAGES.has(language)) {
    let inBlockComment = false
    for (const line of earlierLines) {
      let i = 0
      let quote: string | null = null
      while (i < line.length) {
        const ch = line[i]
        const next = line[i + 1]
        if (inBlockComment) {
          if (ch === '*' && next === '/') {
            inBlockComment = false
            i += 2
            continue
          }
          i += 1
          continue
        }
        if (quote) {
          if (ch === '\\') {
            i += 2
            continue
          }
          if (ch === quote) {
            quote = null
          }
          i += 1
          continue
        }
        if (ch === '/' && next === '/') {
          break
        }
        if (ch === '/' && next === '*') {
          inBlockComment = true
          i += 2
          continue
        }
        if (ch === '"' || ch === "'" || ch === '`') {
          quote = ch
        }
        i += 1
      }
    }
    return inBlockComment ? ['/*'] : []
  }

  return []
}

/**
 * Collects preceding non-deleted context lines for `segmentIndex`: up to
 * `MAX_CONTEXT_LINES` immediate lines, plus any still-open enclosing block
 * opener (like `<script setup lang="ts">` or `<?php`) from earlier in the file.
 */
function collectPrecedingContext(
  segments: readonly DiffSegment[],
  segmentIndex: number,
  language: string,
  maxLines: number,
): string[] {
  if (segmentIndex <= 0 || maxLines <= 0) return []

  const windowLines: string[] = []
  let reachedSeg = segmentIndex - 1
  let reachedLine = 0
  let exhausted = true

  outer: for (let i = segmentIndex - 1; i >= 0; i--) {
    const segLines = segments[i].lines
    for (let j = segLines.length - 1; j >= 0; j--) {
      const line = segLines[j]
      if (line.type === 'del') continue
      if (windowLines.length >= maxLines) {
        reachedSeg = i
        reachedLine = j
        exhausted = false
        break outer
      }
      windowLines.push(line.content)
    }
  }
  windowLines.reverse()

  if (exhausted) {
    return windowLines
  }

  const earlierLines: string[] = []
  for (let i = 0; i <= reachedSeg; i++) {
    const segLines = segments[i].lines
    const limit = i === reachedSeg ? reachedLine + 1 : segLines.length
    for (let j = 0; j < limit; j++) {
      const line = segLines[j]
      if (line.type === 'del') continue
      earlierLines.push(line.content)
    }
  }

  const enclosingPrefix = detectOpenEnclosingPrefix(earlierLines, language)
  return enclosingPrefix.length > 0 ? [...enclosingPrefix, ...windowLines] : windowLines
}

/**
 * Creates a per-file token cache that eagerly highlights only diff hunk
 * segments and defers CodeMirror syntax highlighting of collapsed gap segments
 * until they are expanded.
 *
 * Both hunks and newly expanded gaps receive a bounded preceding non-deleted
 * context window (plus any still-open enclosing block opener such as `<script>`
 * in Vue/HTML) so multi-line syntax state remains accurate without parsing
 * collapsed gaps upfront.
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

  function highlightSegment(seg: DiffSegment, segmentIndex: number): void {
    if (highlightedSegmentIds.has(seg.id)) return
    highlightedSegmentIds.add(seg.id)
    const prefixLines = collectPrecedingContext(segments, segmentIndex, language, MAX_CONTEXT_LINES)
    tokenizeLines(seg.lines, prefixLines)
  }

  if (!disabled) {
    segments.forEach((seg, idx) => {
      if (seg.kind === 'gap') {
        gapIndexById.set(seg.id, idx)
      } else {
        highlightSegment(seg, idx)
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
        highlightSegment(segments[gapIdx], gapIdx)
        didHighlight = true
      }
      return didHighlight
    },
    isSegmentHighlighted(segmentId: string): boolean {
      return highlightedSegmentIds.has(segmentId)
    },
  }
}
