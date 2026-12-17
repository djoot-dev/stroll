import { describe, expect, it } from 'vitest'
import { filterAndRankFuzzy, fuzzyMatch, splitFuzzySegments } from '@/services/fuzzyMatch'

describe('fuzzyMatch', () => {
  it('matches empty query with empty indices', () => {
    expect(fuzzyMatch('', 'main')).toEqual({ score: 0, indices: [] })
    expect(fuzzyMatch('   ', 'main')).toEqual({ score: 0, indices: [] })
  })

  it('returns null when characters do not appear in order', () => {
    expect(fuzzyMatch('xyz', 'main')).toBeNull()
    expect(fuzzyMatch('niam', 'main')).toBeNull()
  })

  it('matches fuzzy subsequences across branch separators', () => {
    const match = fuzzyMatch('far', 'feat/auth-refresh')
    expect(match).not.toBeNull()
    expect(match!.indices).toEqual([0, 5, 10])
  })

  it('ranks exact and prefix matches above loose subsequence matches', () => {
    const branches = ['feat/main-refactor', 'release/maintenance', 'main', 'fix/m-a-i-n']
    const ranked = filterAndRankFuzzy(branches, 'main', (b) => b).map((r) => r.item)
    expect(ranked[0]).toBe('main')
    expect(ranked.indexOf('feat/main-refactor')).toBeLessThan(ranked.indexOf('fix/m-a-i-n'))
  })

  it('preserves original order when query is empty', () => {
    const branches = ['main', 'develop', 'feat/auth-refresh']
    expect(filterAndRankFuzzy(branches, '', (b) => b).map((r) => r.item)).toEqual(branches)
  })

  it('splits text into highlighted and plain segments', () => {
    expect(splitFuzzySegments('feat/auth-refresh', [0, 5, 10])).toEqual([
      { text: 'f', matched: true },
      { text: 'eat/', matched: false },
      { text: 'a', matched: true },
      { text: 'uth-', matched: false },
      { text: 'r', matched: true },
      { text: 'efresh', matched: false },
    ])
  })
})
