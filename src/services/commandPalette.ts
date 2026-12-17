import { fuzzyMatch, type FuzzyMatchResult } from '@/services/fuzzyMatch'

export type PaletteItemKind =
  | 'file'
  | 'symbol'
  | 'thread'
  | 'overview'
  | 'checkout'
  | 'action'
  | 'line'

export interface PaletteItem {
  id: string
  kind: PaletteItemKind
  title: string
  subtitle: string
  path?: string
  line?: number
  run?: () => void
  /** Matched 0-based character indices in `title` for fuzzy highlighting. */
  titleIndices?: number[]
  /** Matched 0-based character indices in `subtitle` for fuzzy highlighting. */
  subtitleIndices?: number[]
}

export interface PaletteTitleAlias {
  text: string
  offset: number
}

export interface PalettePathTarget {
  text: string
  subtitleOffset: number
}

export interface PaletteCandidate {
  item: PaletteItem
  /** Whether to fuzzy-match against the full `item.title` (defaults to `true`). */
  matchTitle?: boolean
  /** Optional substrings of `item.title` (e.g. without `"Action: "`) that also earn prefix/exact credit. */
  titleAliases?: PaletteTitleAlias[]
  /** Optional path substring inside `item.subtitle` to match instead of the full subtitle prefix. */
  pathTarget?: PalettePathTarget
  /** Whether to fuzzy-match against `item.subtitle` (defaults to `true` when `pathTarget` is absent). */
  matchSubtitle?: boolean
  /** Extra hidden search strings (e.g. keywords, full comment body, branch name) that match without highlights. */
  extraSearchTexts?: string[]
}

export interface RankedPaletteItem {
  item: PaletteItem
  score: number
  order: number
}

const PATH_MATCH_PENALTY = 25
const SUBTITLE_MATCH_PENALTY = 150
const EXTRA_MATCH_PENALTY = 200

const ACTION_PREFIXES = ['Action: ', 'Switch to PR: ']

export function parseLineJumpQuery(raw: string): { fileQuery: string; line: number } | null {
  const trimmed = raw.trim()
  const match = trimmed.match(/^(.*?):(\d+)$/)
  if (!match) return null
  const line = Number(match[2])
  if (!Number.isFinite(line) || line < 1) return null
  return { fileQuery: match[1].trim(), line }
}

function shiftMatch(res: FuzzyMatchResult | null, offset: number): FuzzyMatchResult | null {
  if (!res) return null
  if (offset === 0) return res
  return {
    score: res.score,
    indices: res.indices.map((i) => i + offset),
  }
}

export function buildTitleAliases(title: string): PaletteTitleAlias[] {
  for (const prefix of ACTION_PREFIXES) {
    if (title.startsWith(prefix) && title.length > prefix.length) {
      return [{ text: title.slice(prefix.length), offset: prefix.length }]
    }
  }
  return []
}

/**
 * Evaluates a single palette candidate against a non-empty `query` using `fuzzyMatch`.
 * Returns `null` if no field matches.
 */
export function matchPaletteCandidate(
  query: string,
  candidate: PaletteCandidate,
): { item: PaletteItem; score: number } | null {
  const { item, titleAliases, pathTarget, extraSearchTexts } = candidate
  const shouldMatchTitle = candidate.matchTitle ?? true
  const shouldMatchSubtitle = candidate.matchSubtitle ?? !pathTarget

  let bestTitle: FuzzyMatchResult | null = shouldMatchTitle ? fuzzyMatch(query, item.title) : null
  if (titleAliases) {
    for (const alias of titleAliases) {
      const aliasMatch = shiftMatch(fuzzyMatch(query, alias.text), alias.offset)
      if (aliasMatch && (!bestTitle || aliasMatch.score > bestTitle.score)) {
        bestTitle = aliasMatch
      }
    }
  }

  let bestSubtitle: { score: number; indices: number[] } | null = null
  if (pathTarget) {
    const pathRes = shiftMatch(fuzzyMatch(query, pathTarget.text), pathTarget.subtitleOffset)
    if (pathRes) {
      bestSubtitle = {
        score: pathRes.score - PATH_MATCH_PENALTY,
        indices: pathRes.indices,
      }
    }
  }
  if (shouldMatchSubtitle) {
    const subRes = fuzzyMatch(query, item.subtitle)
    if (subRes) {
      const penalizedScore = subRes.score - SUBTITLE_MATCH_PENALTY
      if (!bestSubtitle || penalizedScore > bestSubtitle.score) {
        bestSubtitle = { score: penalizedScore, indices: subRes.indices }
      }
    }
  }

  let bestExtraScore = -Infinity
  if (extraSearchTexts) {
    for (const extra of extraSearchTexts) {
      if (!extra) continue
      const extraRes = fuzzyMatch(query, extra)
      if (extraRes) {
        const penalizedScore = extraRes.score - EXTRA_MATCH_PENALTY
        if (penalizedScore > bestExtraScore) {
          bestExtraScore = penalizedScore
        }
      }
    }
  }

  const titleScore = bestTitle ? bestTitle.score : -Infinity
  const subtitleScore = bestSubtitle ? bestSubtitle.score : -Infinity
  const bestScore = Math.max(titleScore, subtitleScore, bestExtraScore)

  if (!Number.isFinite(bestScore)) return null

  const titleIndices = bestTitle && titleScore >= subtitleScore && titleScore >= bestExtraScore
    ? bestTitle.indices
    : []
  const subtitleIndices =
    titleIndices.length === 0 && bestSubtitle && subtitleScore >= bestExtraScore
      ? bestSubtitle.indices
      : []

  return {
    score: bestScore,
    item: {
      ...item,
      titleIndices,
      subtitleIndices,
    },
  }
}

/**
 * Filters and ranks palette candidates by fuzzy match score (descending),
 * preserving original order on ties.
 */
export function rankPaletteCandidates(
  candidates: readonly PaletteCandidate[],
  query: string,
  limit?: number,
): RankedPaletteItem[] {
  const trimmed = query.trim()
  if (!trimmed) {
    const sliced = limit !== undefined ? candidates.slice(0, limit) : candidates
    return sliced.map((c, idx) => ({
      item: { ...c.item, titleIndices: [], subtitleIndices: [] },
      score: 0,
      order: idx,
    }))
  }

  const matched: RankedPaletteItem[] = []
  for (let i = 0; i < candidates.length; i++) {
    const res = matchPaletteCandidate(trimmed, candidates[i])
    if (res) {
      matched.push({ item: res.item, score: res.score, order: i })
    }
  }

  matched.sort((a, b) => b.score - a.score || a.order - b.order)
  return limit !== undefined ? matched.slice(0, limit) : matched
}

/**
 * Builds and ranks `:line` / `file:line` jump items using fuzzy matching on file names and paths.
 */
export function buildLineJumpItems(
  filePaths: readonly string[],
  currentFilePath: string | null,
  fileQuery: string,
  line: number,
  limit = 20,
): PaletteItem[] {
  if (!fileQuery) {
    const results: PaletteItem[] = []
    if (currentFilePath) {
      results.push({
        id: `line:current:${line}`,
        kind: 'line',
        title: `Jump to line ${line}`,
        subtitle: currentFilePath,
        path: currentFilePath,
        line,
        titleIndices: [],
        subtitleIndices: [],
      })
    }
    for (const filePath of filePaths) {
      if (filePath === currentFilePath) continue
      const fileName = filePath.split('/').pop() ?? filePath
      results.push({
        id: `line:${filePath}:${line}`,
        kind: 'line',
        title: `${fileName}:${line}`,
        subtitle: `Jump to line ${line} in ${filePath}`,
        path: filePath,
        line,
        titleIndices: [],
        subtitleIndices: [],
      })
    }
    return results.slice(0, limit)
  }

  const subtitlePrefix = `Jump to line ${line} in `
  const candidates: PaletteCandidate[] = filePaths.map((filePath) => {
    const fileName = filePath.split('/').pop() ?? filePath
    return {
      item: {
        id: `line:${filePath}:${line}`,
        kind: 'line',
        title: `${fileName}:${line}`,
        subtitle: `${subtitlePrefix}${filePath}`,
        path: filePath,
        line,
      },
      matchTitle: false,
      titleAliases: [{ text: fileName, offset: 0 }],
      pathTarget: { text: filePath, subtitleOffset: subtitlePrefix.length },
      matchSubtitle: false,
    }
  })

  return rankPaletteCandidates(candidates, fileQuery, limit).map((r) => r.item)
}
