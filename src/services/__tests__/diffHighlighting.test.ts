import { describe, expect, it, vi } from 'vitest'
import type { HoverableSymbols } from '@/services/codeContext'
import { createDiffTokenCache } from '@/services/diffHighlighting'
import type { DiffGap, DiffHunkBlock, DiffLine, DiffSegment } from '@/services/diffParser'
import { highlightLinesWithCodeMirror } from '@/services/highlighter'

const EMPTY_SYMBOLS: HoverableSymbols = new Set<string>()

function makeLine(
  key: string,
  content: string,
  type: DiffLine['type'] = 'context',
  lineNumber = 1,
): DiffLine {
  return {
    key,
    type,
    content,
    oldLineNumber: type === 'add' ? null : lineNumber,
    newLineNumber: type === 'del' ? null : lineNumber,
    commentLine: lineNumber,
    commentSide: type === 'del' ? 'LEFT' : 'RIGHT',
  }
}

function makeSampleSegments(): {
  gapTop: DiffGap
  hunk: DiffHunkBlock
  gapBottom: DiffGap
  segments: DiffSegment[]
} {
  const gapTop: DiffGap = {
    id: 'gap-top',
    kind: 'gap',
    startNewLine: 1,
    endNewLine: 3,
    startOldLine: 1,
    lineCount: 3,
    lines: [
      makeLine('gap-1', '/* header comment', 'context', 1),
      makeLine('gap-2', ' * spanning multiple lines', 'context', 2),
      makeLine('gap-3', ' */', 'context', 3),
    ],
  }

  const hunk: DiffHunkBlock = {
    id: 'hunk-1',
    kind: 'hunk',
    header: '@@ -4,2 +4,2 @@',
    lines: [
      makeLine('del-4', 'const oldVal = 1', 'del', 4),
      makeLine('add-4', 'const newVal = 2', 'add', 4),
    ],
  }

  const gapBottom: DiffGap = {
    id: 'gap-bottom',
    kind: 'gap',
    startNewLine: 6,
    endNewLine: 7,
    startOldLine: 6,
    lineCount: 2,
    lines: [
      makeLine('gap-6', 'export function helper() {', 'context', 6),
      makeLine('gap-7', '  return newVal', 'context', 7),
    ],
  }

  return { gapTop, hunk, gapBottom, segments: [gapTop, hunk, gapBottom] }
}

describe('createDiffTokenCache', () => {
  it('highlights only hunk segments initially and skips collapsed gaps', () => {
    const { segments } = makeSampleSegments()
    const spy = vi.fn(highlightLinesWithCodeMirror)

    const cache = createDiffTokenCache({
      segments,
      language: 'typescript',
      headSymbols: EMPTY_SYMBOLS,
      baseSymbols: EMPTY_SYMBOLS,
      highlightLines: spy,
    })

    // Only the single hunk should be highlighted initially
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith(['const oldVal = 1', 'const newVal = 2'], 'typescript')

    expect(cache.isSegmentHighlighted('hunk-1')).toBe(true)
    expect(cache.isSegmentHighlighted('gap-top')).toBe(false)
    expect(cache.isSegmentHighlighted('gap-bottom')).toBe(false)

    // Hunk lines have highlighted tokens; collapsed gap lines are absent
    expect(cache.partsByKey.get('add-4')?.some((p) => p.className !== '')).toBe(true)
    expect(cache.partsByKey.get('del-4')?.some((p) => p.className !== '')).toBe(true)
    expect(cache.partsByKey.has('gap-1')).toBe(false)
    expect(cache.partsByKey.has('gap-6')).toBe(false)
  })

  it('lazily highlights only newly expanded gaps without re-highlighting hunks or other gaps', () => {
    const { segments } = makeSampleSegments()
    const spy = vi.fn(highlightLinesWithCodeMirror)

    const cache = createDiffTokenCache({
      segments,
      language: 'typescript',
      headSymbols: EMPTY_SYMBOLS,
      baseSymbols: EMPTY_SYMBOLS,
      highlightLines: spy,
    })

    expect(spy).toHaveBeenCalledTimes(1)

    // Expand gap-bottom only (receives non-deleted preceding context lines + gap-bottom lines)
    const didHighlightFirst = cache.highlightExpandedGaps(new Set(['gap-bottom']))
    expect(didHighlightFirst).toBe(true)
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy).toHaveBeenLastCalledWith(
      [
        '/* header comment',
        ' * spanning multiple lines',
        ' */',
        'const newVal = 2',
        'export function helper() {',
        '  return newVal',
      ],
      'typescript',
    )

    expect(cache.isSegmentHighlighted('gap-bottom')).toBe(true)
    expect(cache.isSegmentHighlighted('gap-top')).toBe(false)
    expect(cache.partsByKey.get('gap-6')?.some((p) => p.className !== '')).toBe(true)
    expect(cache.partsByKey.has('gap-1')).toBe(false)

    // Collapsing and re-expanding gap-bottom reuses cached tokens with zero extra calls
    expect(cache.highlightExpandedGaps(new Set())).toBe(false)
    expect(cache.highlightExpandedGaps(new Set(['gap-bottom']))).toBe(false)
    expect(spy).toHaveBeenCalledTimes(2)

    // Expanding both gaps ("View full file") only highlights gap-top (which has no preceding lines)
    const didHighlightSecond = cache.highlightExpandedGaps(new Set(['gap-top', 'gap-bottom']))
    expect(didHighlightSecond).toBe(true)
    expect(spy).toHaveBeenCalledTimes(3)
    expect(spy).toHaveBeenLastCalledWith(
      ['/* header comment', ' * spanning multiple lines', ' */'],
      'typescript',
    )

    // Multi-line comment inside gap-top is highlighted across all its lines
    const commentLine2 = cache.partsByKey.get('gap-2') ?? []
    expect(commentLine2.some((p) => p.className !== '')).toBe(true)
  })

  it('preserves open multi-line syntax context (e.g. Vue/HTML tag attributes) across hunk-to-gap boundaries', () => {
    const hunk: DiffHunkBlock = {
      id: 'hunk-vue',
      kind: 'hunk',
      header: '@@ -1,4 +1,4 @@',
      lines: [
        makeLine('vue-1', '<template>', 'context', 1),
        makeLine('vue-2', '  <input', 'add', 2),
        makeLine('vue-3', '    type="number"', 'add', 3),
      ],
    }
    const gap: DiffGap = {
      id: 'gap-vue',
      kind: 'gap',
      startNewLine: 4,
      endNewLine: 6,
      startOldLine: 4,
      lineCount: 3,
      lines: [
        makeLine('vue-4', '    min="1"', 'context', 4),
        makeLine('vue-5', '    class="w-20"', 'context', 5),
        makeLine('vue-6', '  />', 'context', 6),
      ],
    }

    const cache = createDiffTokenCache({
      segments: [hunk, gap],
      language: 'vue',
      headSymbols: EMPTY_SYMBOLS,
      baseSymbols: EMPTY_SYMBOLS,
    })

    cache.highlightExpandedGaps(new Set(['gap-vue']))

    const minAttrParts = cache.partsByKey.get('vue-4') ?? []
    const classAttrParts = cache.partsByKey.get('vue-5') ?? []
    const closeTagParts = cache.partsByKey.get('vue-6') ?? []

    // Attribute names, string values, and closing `/>` must be syntax-highlighted
    expect(minAttrParts.some((p) => p.text === 'min' && p.className !== '')).toBe(true)
    expect(minAttrParts.some((p) => p.text === '"1"' && p.className !== '')).toBe(true)
    expect(classAttrParts.some((p) => p.text === 'class' && p.className !== '')).toBe(true)
    expect(closeTagParts.some((p) => p.text === '/>' && p.className !== '')).toBe(true)
  })

  it('uses baseSymbols for deleted lines and headSymbols for added and context lines', () => {
    const { segments } = makeSampleSegments()
    const headSymbols: HoverableSymbols = new Set(['newVal'])
    const baseSymbols: HoverableSymbols = new Set(['oldVal'])

    const cache = createDiffTokenCache({
      segments,
      language: 'typescript',
      headSymbols,
      baseSymbols,
    })

    const delParts = cache.partsByKey.get('del-4') ?? []
    const addParts = cache.partsByKey.get('add-4') ?? []
    expect(delParts.some((p) => p.ident === 'oldVal')).toBe(true)
    expect(delParts.some((p) => p.ident === 'newVal')).toBe(false)
    expect(addParts.some((p) => p.ident === 'newVal')).toBe(true)
    expect(addParts.some((p) => p.ident === 'oldVal')).toBe(false)

    cache.highlightExpandedGaps(new Set(['gap-bottom']))
    const gapParts = cache.partsByKey.get('gap-7') ?? []
    expect(gapParts.some((p) => p.ident === 'newVal')).toBe(true)
  })

  it('skips all highlighting when disabled', () => {
    const { segments } = makeSampleSegments()
    const spy = vi.fn(highlightLinesWithCodeMirror)

    const cache = createDiffTokenCache({
      segments,
      language: 'typescript',
      headSymbols: EMPTY_SYMBOLS,
      baseSymbols: EMPTY_SYMBOLS,
      disabled: true,
      highlightLines: spy,
    })

    expect(spy).not.toHaveBeenCalled()
    expect(cache.highlightExpandedGaps(new Set(['gap-top', 'gap-bottom']))).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    expect(cache.partsByKey.size).toBe(0)
  })
})
