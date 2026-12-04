import { describe, expect, it } from 'vitest'
import { MOCK_PR } from '@/data/mockPR'
import type { PRFile } from '@/types/pr'
import { buildDiffSegments } from '../diffParser'

function makeFile(overrides: Partial<PRFile>): PRFile {
  return {
    path: 'src/example.ts',
    status: 'modified',
    additions: 0,
    deletions: 0,
    language: 'typescript',
    baseContent: null,
    headContent: null,
    patch: '',
    ...overrides,
  }
}

describe('buildDiffSegments', () => {
  it('produces no spurious unchanged-line gaps for any file in MOCK_PR', () => {
    for (const file of MOCK_PR.files) {
      const segments = buildDiffSegments(file)
      const gaps = segments.filter((s) => s.kind === 'gap')
      expect(gaps, `expected no gaps for ${file.path}`).toEqual([])
    }
  })

  it('does not emit a trailing gap when a hunk header undercounts actual parsed lines', () => {
    const lines = Array.from({ length: 16 }, (_, i) => `line ${i + 1}`)
    const file = makeFile({
      status: 'added',
      additions: 16,
      headContent: lines.join('\n'),
      patch: [
        '@@ -0,0 +1,15 @@',
        ...lines.map((l) => `+${l}`),
      ].join('\n'),
    })

    const segments = buildDiffSegments(file)
    expect(segments).toHaveLength(1)
    expect(segments[0].kind).toBe('hunk')
    expect(segments[0].lines).toHaveLength(16)
    expect(segments[0].lines[segments[0].lines.length - 1]?.newLineNumber).toBe(16)
  })

  it('computes accurate leading, middle, and trailing gaps across multiple hunks', () => {
    const baseLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`)
    const headLines = [
      'line 1',
      'line 2',
      'line 3 edited',
      'line 4',
      'line 5',
      'line 6',
      'line 7',
      'line 8',
      'line 9',
      'line 10 added',
      'line 10',
      'line 11',
      'line 12',
    ]
    const file = makeFile({
      status: 'modified',
      baseContent: baseLines.join('\n'),
      headContent: headLines.join('\n'),
      patch: [
        '@@ -2,3 +2,3 @@',
        ' line 2',
        '-line 3',
        '+line 3 edited',
        ' line 4',
        '@@ -9,2 +9,3 @@',
        ' line 9',
        '+line 10 added',
        ' line 10',
      ].join('\n'),
    })

    const segments = buildDiffSegments(file)
    expect(segments.map((s) => s.kind)).toEqual(['gap', 'hunk', 'gap', 'hunk', 'gap'])

    const [gap1, hunk1, gap2, hunk2, gap3] = segments
    if (gap1.kind !== 'gap' || gap2.kind !== 'gap' || gap3.kind !== 'gap') {
      throw new Error('Expected gap segments')
    }
    expect([gap1.startNewLine, gap1.endNewLine]).toEqual([1, 1])
    expect(hunk1.lines.map((l) => l.newLineNumber).filter(Boolean)).toEqual([2, 3, 4])
    expect([gap2.startNewLine, gap2.endNewLine]).toEqual([5, 8])
    expect(hunk2.lines.map((l) => l.newLineNumber).filter(Boolean)).toEqual([9, 10, 11])
    expect([gap3.startNewLine, gap3.endNewLine]).toEqual([12, 13])
  })

  it('handles pure-deletion hunks without duplicating or skipping surrounding lines', () => {
    const baseLines = ['a', 'b', 'c', 'd', 'e']
    const headLines = ['a', 'b', 'e']
    const file = makeFile({
      status: 'modified',
      baseContent: baseLines.join('\n'),
      headContent: headLines.join('\n'),
      patch: ['@@ -3,2 +2,0 @@', '-c', '-d'].join('\n'),
    })

    const segments = buildDiffSegments(file)
    expect(segments.map((s) => s.kind)).toEqual(['gap', 'hunk', 'gap'])
    const [before, , after] = segments
    if (before.kind !== 'gap' || after.kind !== 'gap') {
      throw new Error('Expected gap segments')
    }
    expect([before.startNewLine, before.endNewLine]).toEqual([1, 2])
    expect([after.startNewLine, after.endNewLine]).toEqual([3, 3])
    expect(after.startOldLine).toBe(5)
  })
})
