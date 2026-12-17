export interface FuzzyMatchResult {
  score: number
  /** Sorted 0-based character indices in `target` that matched `query`. */
  indices: number[]
}

export interface FuzzySegment {
  text: string
  matched: boolean
}

const SEPARATOR_RE = /[/\-_.\s]/

/**
 * Performs case-insensitive fuzzy subsequence matching of `query` against `target`.
 * Returns `null` when `target` does not contain all characters of `query` in order.
 * Prefers exact matches, prefixes, contiguous substrings, and path/word boundary hits
 * (e.g. `f/ar` matching `feat/auth-refresh`).
 */
export function fuzzyMatch(query: string, target: string): FuzzyMatchResult | null {
  const q = query.trim().toLowerCase()
  if (!q) return { score: 0, indices: [] }

  const t = target.toLowerCase()
  if (t.length < q.length) return null

  // Fast exact / substring bonuses
  if (t === q) {
    return {
      score: 10_000,
      indices: Array.from({ length: t.length }, (_, i) => i),
    }
  }

  const substrIdx = t.indexOf(q)
  if (substrIdx !== -1) {
    const isPrefix = substrIdx === 0
    const isBoundary = isPrefix || SEPARATOR_RE.test(t[substrIdx - 1] ?? '')
    const score =
      (isPrefix ? 2000 : isBoundary ? 1200 : 800) -
      substrIdx * 2 -
      (t.length - q.length)
    return {
      score,
      indices: Array.from({ length: q.length }, (_, i) => substrIdx + i),
    }
  }

  // Greedy subsequence match preferring boundary positions when available
  const indices: number[] = []
  let tIdx = 0
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]
    let found = -1
    let boundaryFound = -1

    for (let i = tIdx; i < t.length; i++) {
      if (t[i] === ch) {
        if (found === -1) found = i
        if (i === 0 || SEPARATOR_RE.test(t[i - 1] ?? '')) {
          boundaryFound = i
          break
        }
      }
    }

    const pick = boundaryFound !== -1 ? boundaryFound : found
    if (pick === -1) return null
    indices.push(pick)
    tIdx = pick + 1
  }

  // Score the subsequence match
  let score = 0
  let consecutive = 0
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]
    const prev = i > 0 ? indices[i - 1] : -2

    if (idx === prev + 1) {
      consecutive += 1
      score += 18 + consecutive * 4
    } else {
      consecutive = 0
      if (i > 0) {
        score -= Math.min(idx - prev - 1, 15)
      }
    }

    if (idx === 0) {
      score += 35
    } else if (SEPARATOR_RE.test(t[idx - 1] ?? '')) {
      score += 28
    }
  }

  // Favor tighter overall spans and shorter targets
  const span = indices[indices.length - 1] - indices[0] + 1
  score -= span
  score -= (t.length - q.length) * 0.5

  return { score, indices }
}

/**
 * Filters and ranks `items` by fuzzy match against `query`.
 * Preserves original item order when `query` is empty.
 */
export function filterAndRankFuzzy<T>(
  items: readonly T[],
  query: string,
  getText: (item: T) => string,
): Array<{ item: T; indices: number[]; score: number }> {
  const trimmed = query.trim()
  if (!trimmed) {
    return items.map((item) => ({ item, indices: [], score: 0 }))
  }

  const matched: Array<{ item: T; indices: number[]; score: number; order: number }> = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const res = fuzzyMatch(trimmed, getText(item))
    if (res) {
      matched.push({ item, indices: res.indices, score: res.score, order: i })
    }
  }

  matched.sort((a, b) => b.score - a.score || a.order - b.order)
  return matched.map(({ item, indices, score }) => ({ item, indices, score }))
}

/**
 * Splits `text` into matched / unmatched segments for safe highlight rendering.
 */
export function splitFuzzySegments(text: string, indices: readonly number[]): FuzzySegment[] {
  if (!text || indices.length === 0) {
    return text ? [{ text, matched: false }] : []
  }

  const set = new Set(indices)
  const segments: FuzzySegment[] = []
  let current = ''
  let currentMatched = set.has(0)

  for (let i = 0; i < text.length; i++) {
    const isMatched = set.has(i)
    if (isMatched === currentMatched) {
      current += text[i]
    } else {
      if (current) segments.push({ text: current, matched: currentMatched })
      current = text[i]
      currentMatched = isMatched
    }
  }
  if (current) segments.push({ text: current, matched: currentMatched })
  return segments
}
