import { describe, expect, it } from 'vitest'
import {
  buildLineJumpItems,
  buildTitleAliases,
  matchPaletteCandidate,
  parseLineJumpQuery,
  rankPaletteCandidates,
  type PaletteCandidate,
} from '@/services/commandPalette'
import { splitFuzzySegments } from '@/services/fuzzyMatch'

describe('commandPalette', () => {
  describe('parseLineJumpQuery', () => {
    it('parses bare :line and file:line queries', () => {
      expect(parseLineJumpQuery(':42')).toEqual({ fileQuery: '', line: 42 })
      expect(parseLineJumpQuery('s/ro:15')).toEqual({ fileQuery: 's/ro', line: 15 })
      expect(parseLineJumpQuery('  src/App.vue:100  ')).toEqual({ fileQuery: 'src/App.vue', line: 100 })
    })

    it('rejects non-positive or non-numeric line numbers', () => {
      expect(parseLineJumpQuery(':0')).toBeNull()
      expect(parseLineJumpQuery('file:abc')).toBeNull()
      expect(parseLineJumpQuery('plain query')).toBeNull()
    })
  })

  describe('buildTitleAliases', () => {
    it('strips known action prefixes with accurate offsets', () => {
      expect(buildTitleAliases('Action: Toggle theme')).toEqual([
        { text: 'Toggle theme', offset: 8 },
      ])
      expect(buildTitleAliases('Switch to PR: acme/stroll#42')).toEqual([
        { text: 'acme/stroll#42', offset: 14 },
      ])
      expect(buildTitleAliases('PR Overview')).toEqual([])
    })
  })

  describe('matchPaletteCandidate', () => {
    it('fuzzy-matches action titles across word boundaries and highlights matched chars', () => {
      const candidate: PaletteCandidate = {
        item: {
          id: 'action:toggle-theme',
          kind: 'action',
          title: 'Action: Toggle theme',
          subtitle: 'Switch to Dark',
        },
        titleAliases: buildTitleAliases('Action: Toggle theme'),
      }

      const res = matchPaletteCandidate('tt', candidate)
      expect(res).not.toBeNull()
      expect(res!.item.subtitleIndices).toEqual([])
      const highlighted = splitFuzzySegments(res!.item.title, res!.item.titleIndices ?? [])
        .filter((s) => s.matched)
        .map((s) => s.text)
        .join('')
      expect(highlighted.toLowerCase()).toBe('tt')
    })

    it('boosts action alias prefix matches above loose matches', () => {
      const candidates: PaletteCandidate[] = [
        {
          item: {
            id: 'file:src/utils/refreshInfo.ts',
            kind: 'file',
            title: 'refreshInfo.ts',
            subtitle: 'Step 1 · src/utils/refreshInfo.ts',
          },
          pathTarget: { text: 'src/utils/refreshInfo.ts', subtitleOffset: 9 },
          matchSubtitle: false,
        },
        {
          item: {
            id: 'action:finish-review',
            kind: 'action',
            title: 'Action: Finish review',
            subtitle: 'Open review summary & submit modal',
          },
          titleAliases: buildTitleAliases('Action: Finish review'),
        },
      ]

      const ranked = rankPaletteCandidates(candidates, 'finish')
      expect(ranked[0]?.item.id).toBe('action:finish-review')
      expect(ranked[0]?.item.titleIndices).toEqual([8, 9, 10, 11, 12, 13])
    })

    it('matches file paths via pathTarget without matching the "Step N · " prefix', () => {
      const subtitlePrefix = 'Step 2 · '
      const filePath = 'src/services/readingOrder.ts'
      const candidate: PaletteCandidate = {
        item: {
          id: `file:${filePath}`,
          kind: 'file',
          title: 'readingOrder.ts',
          subtitle: `${subtitlePrefix}${filePath}`,
          path: filePath,
        },
        pathTarget: { text: filePath, subtitleOffset: subtitlePrefix.length },
        matchSubtitle: false,
      }

      // "step" should NOT match because "Step 2 · " is excluded from path matching
      expect(matchPaletteCandidate('step', candidate)).toBeNull()

      // "s/ro" does not match filename alone, so it matches the full path in subtitle
      const pathMatch = matchPaletteCandidate('s/ro', candidate)
      expect(pathMatch).not.toBeNull()
      expect(pathMatch!.item.titleIndices).toEqual([])
      expect(pathMatch!.item.subtitleIndices?.every((idx) => idx >= subtitlePrefix.length)).toBe(true)
      const matchedChars = (pathMatch!.item.subtitleIndices ?? [])
        .map((idx) => pathMatch!.item.subtitle[idx])
        .join('')
      expect(matchedChars.toLowerCase()).toBe('s/ro')
    })

    it('falls back to subtitle and extraSearchTexts when title does not match', () => {
      const themeAction: PaletteCandidate = {
        item: {
          id: 'action:toggle-theme',
          kind: 'action',
          title: 'Action: Toggle theme',
          subtitle: 'Switch to Dark',
        },
        titleAliases: buildTitleAliases('Action: Toggle theme'),
      }
      const subMatch = matchPaletteCandidate('dark', themeAction)
      expect(subMatch).not.toBeNull()
      expect(subMatch!.item.titleIndices).toEqual([])
      expect(subMatch!.item.subtitleIndices).toEqual([10, 11, 12, 13])

      const checkoutAction: PaletteCandidate = {
        item: {
          id: 'checkout',
          kind: 'checkout',
          title: 'Check out pr/42',
          subtitle: 'Fetch and switch /repo to this PR',
        },
        extraSearchTexts: ['checkout', 'branch', 'git', 'feat/auth-refresh'],
      }
      const extraMatch = matchPaletteCandidate('authref', checkoutAction)
      expect(extraMatch).not.toBeNull()
      expect(extraMatch!.item.titleIndices).toEqual([])
      expect(extraMatch!.item.subtitleIndices).toEqual([])
    })
  })

  describe('rankPaletteCandidates', () => {
    it('preserves original order and empty highlights when query is empty', () => {
      const candidates: PaletteCandidate[] = [
        { item: { id: 'a', kind: 'action', title: 'Alpha', subtitle: 'First' } },
        { item: { id: 'b', kind: 'action', title: 'Beta', subtitle: 'Second' } },
      ]
      const ranked = rankPaletteCandidates(candidates, '   ')
      expect(ranked.map((r) => r.item.id)).toEqual(['a', 'b'])
      expect(ranked[0].item.titleIndices).toEqual([])
    })
  })

  describe('buildLineJumpItems', () => {
    const files = [
      'src/types/auth.ts',
      'src/services/readingOrder.ts',
      'src/components/CommandPaletteModal.vue',
    ]

    it('lists current file first for bare :line queries', () => {
      const items = buildLineJumpItems(files, 'src/services/readingOrder.ts', '', 42)
      expect(items[0]?.id).toBe('line:current:42')
      expect(items[0]?.title).toBe('Jump to line 42')
      expect(items.map((i) => i.path)).toEqual([
        'src/services/readingOrder.ts',
        'src/types/auth.ts',
        'src/components/CommandPaletteModal.vue',
      ])
    })

    it('fuzzy-matches filenames and paths for file:line queries without matching line digits', () => {
      const byName = buildLineJumpItems(files, null, 'cpm', 42)
      expect(byName).toHaveLength(1)
      expect(byName[0]?.path).toBe('src/components/CommandPaletteModal.vue')
      expect(byName[0]?.titleIndices?.length).toBe(3)

      const byPath = buildLineJumpItems(files, null, 's/ro', 42)
      expect(byPath).toHaveLength(1)
      expect(byPath[0]?.path).toBe('src/services/readingOrder.ts')
      expect(byPath[0]?.titleIndices).toEqual([])
      expect(byPath[0]?.subtitleIndices?.length).toBe(4)

      // Should not match the ":42" suffix as part of the filename
      const falseDigitMatch = buildLineJumpItems(files, null, 'auth4', 42)
      expect(falseDigitMatch).toHaveLength(0)
    })
  })
})
