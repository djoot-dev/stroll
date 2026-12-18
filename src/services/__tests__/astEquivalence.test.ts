import { describe, expect, it } from 'vitest'
import {
  analyzeEquivalenceFallback,
  analyzeFileEquivalence,
  extractHunkLineInputs,
} from '@/services/astEquivalence'
import { buildDiffSegments } from '@/services/diffParser'
import type { PRFile } from '@/types/pr'

describe('astEquivalence', () => {
  it('detects format-only line wrapping and trailing commas in TypeScript', () => {
    const baseContent = [
      'export function greet(a: string, b: string) {',
      '  return foo(a, b)',
      '}',
      '',
    ].join('\n')
    const headContent = [
      'export function greet(',
      '  a: string,',
      '  b: string,',
      ') {',
      '  return foo(',
      '    a,',
      '    b,',
      '  )',
      '}',
      '',
    ].join('\n')

    const res = analyzeEquivalenceFallback('src/greet.ts', baseContent, headContent, [
      {
        id: 'hunk-0',
        oldLines: [1, 2],
        newLines: [1, 2, 3, 4, 5, 6, 7, 8],
      },
    ])

    expect(res.supported).toBe(true)
    expect(res.fileMechanicalOnly).toBe(true)
    expect(res.byHunkId.get('hunk-0')?.kind).toBe('format_only')
  })

  it('detects comment-only additions as format_only', () => {
    const baseContent = 'const x = 1\n'
    const headContent = '// Explain why\nconst x = 1\n'

    const res = analyzeEquivalenceFallback('src/a.ts', baseContent, headContent, [
      { id: 'hunk-0', oldLines: [], newLines: [1] },
    ])

    expect(res.fileMechanicalOnly).toBe(true)
    expect(res.byHunkId.get('hunk-0')?.kind).toBe('format_only')
  })

  it('detects reordered imports as import_order', () => {
    const baseContent = "import { z } from './z'\nimport { a } from './a'\n\nexport const x = a + z\n"
    const headContent = "import { a } from './a'\nimport { z } from './z'\n\nexport const x = a + z\n"

    const res = analyzeEquivalenceFallback('src/a.ts', baseContent, headContent, [
      { id: 'hunk-0', oldLines: [1, 2], newLines: [1, 2] },
    ])

    expect(res.fileMechanicalOnly).toBe(true)
    expect(res.byHunkId.get('hunk-0')?.kind).toBe('import_order')
  })

  it('does not flag actual logic changes or Python 1-tuples', () => {
    const logicRes = analyzeEquivalenceFallback(
      'src/a.ts',
      'export const x = 1\n',
      'export const x = 2\n',
      [{ id: 'hunk-0', oldLines: [1], newLines: [1] }],
    )
    expect(logicRes.fileMechanicalOnly).toBe(false)
    expect(logicRes.byHunkId.get('hunk-0')?.kind).toBe('none')

    const pyTupleRes = analyzeEquivalenceFallback('script.py', 'x = (a,)\n', 'x = (a)\n', [
      { id: 'hunk-0', oldLines: [1], newLines: [1] },
    ])
    expect(pyTupleRes.byHunkId.get('hunk-0')?.kind).toBe('none')
  })

  it('integrates with buildDiffSegments via analyzeFileEquivalence', async () => {
    const file: PRFile = {
      path: 'src/format.ts',
      language: 'typescript',
      status: 'modified',
      additions: 4,
      deletions: 1,
      patch: [
        '@@ -1,3 +1,6 @@',
        '-export const sum = (a: number, b: number) => a + b',
        '+export const sum = (',
        '+  a: number,',
        '+  b: number,',
        '+) => a + b',
        ' ',
      ].join('\n'),
      baseContent: 'export const sum = (a: number, b: number) => a + b\n',
      headContent: 'export const sum = (\n  a: number,\n  b: number,\n) => a + b\n',
    }

    const segments = buildDiffSegments(file)
    const inputs = extractHunkLineInputs(segments)
    expect(inputs).toHaveLength(1)

    const res = await analyzeFileEquivalence(file, segments)
    expect(res.supported).toBe(true)
    expect(res.fileMechanicalOnly).toBe(true)
    expect(res.byHunkId.get('hunk-0')?.kind).toBe('format_only')
  })

  it('returns supported=false for unsupported file extensions', async () => {
    const file: PRFile = {
      path: 'README.md',
      language: 'markdown',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1 +1 @@\n-hello\n+world\n',
      baseContent: 'hello\n',
      headContent: 'world\n',
    }
    const segments = buildDiffSegments(file)
    const res = await analyzeFileEquivalence(file, segments)
    expect(res.supported).toBe(false)
    expect(res.fileMechanicalOnly).toBe(false)
  })
})
