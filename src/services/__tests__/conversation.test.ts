import { describe, expect, it } from 'vitest'
import { MOCK_PR } from '@/data/mockPR'
import {
  formatThreadCollapsedSnippet,
  getOverviewConversationCounts,
  getOverviewConversationEmptyMessage,
  matchesOverviewConversationFilter,
  type OverviewConversationFilterableItem,
} from '@/services/conversation'
import type { PullRequestData } from '@/types/pr'

describe('getOverviewConversationCounts', () => {
  it('returns zeroes when no PR is loaded', () => {
    expect(getOverviewConversationCounts(null)).toEqual({
      total: 0,
      unresolved: 0,
      threads: 0,
      general: 0,
    })
  })

  it('counts issue comments, non-pending review bodies, and non-empty threads including unresolved', () => {
    const counts = getOverviewConversationCounts(MOCK_PR)
    expect(counts).toEqual({
      total: 7,
      unresolved: 3,
      threads: 3,
      general: 4,
    })
  })

  it('distinguishes resolved vs unresolved threads and ignores pending or empty reviews and empty threads', () => {
    const pr: PullRequestData = {
      ...MOCK_PR,
      state: 'MERGED',
      issueComments: [MOCK_PR.issueComments[0]],
      reviews: [
        { ...MOCK_PR.reviews[0], state: 'APPROVED', body: 'Looks great!' },
        { ...MOCK_PR.reviews[0], id: 'r-empty', state: 'COMMENTED', body: '   ' },
        { ...MOCK_PR.reviews[0], id: 'r-pending', state: 'PENDING', body: 'Draft review' },
      ],
      threads: [
        { ...MOCK_PR.threads[0], id: 't-open', isResolved: false },
        { ...MOCK_PR.threads[1], id: 't-resolved', isResolved: true },
        { ...MOCK_PR.threads[2], id: 't-empty', isResolved: false, comments: [] },
      ],
    }

    expect(getOverviewConversationCounts(pr)).toEqual({
      total: 4,
      unresolved: 1,
      threads: 2,
      general: 2,
    })
  })
})

describe('matchesOverviewConversationFilter', () => {
  const comment: OverviewConversationFilterableItem = { kind: 'comment' }
  const review: OverviewConversationFilterableItem = { kind: 'review' }
  const unresolvedThread: OverviewConversationFilterableItem = { kind: 'thread', isResolved: false }
  const resolvedThread: OverviewConversationFilterableItem = { kind: 'thread', isResolved: true }

  it('matches every item for "all"', () => {
    expect(matchesOverviewConversationFilter(comment, 'all')).toBe(true)
    expect(matchesOverviewConversationFilter(review, 'all')).toBe(true)
    expect(matchesOverviewConversationFilter(unresolvedThread, 'all')).toBe(true)
    expect(matchesOverviewConversationFilter(resolvedThread, 'all')).toBe(true)
  })

  it('matches only unresolved review threads for "unresolved"', () => {
    expect(matchesOverviewConversationFilter(comment, 'unresolved')).toBe(false)
    expect(matchesOverviewConversationFilter(review, 'unresolved')).toBe(false)
    expect(matchesOverviewConversationFilter(unresolvedThread, 'unresolved')).toBe(true)
    expect(matchesOverviewConversationFilter(resolvedThread, 'unresolved')).toBe(false)
  })

  it('matches both resolved and unresolved review threads for "threads"', () => {
    expect(matchesOverviewConversationFilter(comment, 'threads')).toBe(false)
    expect(matchesOverviewConversationFilter(review, 'threads')).toBe(false)
    expect(matchesOverviewConversationFilter(unresolvedThread, 'threads')).toBe(true)
    expect(matchesOverviewConversationFilter(resolvedThread, 'threads')).toBe(true)
  })

  it('matches only issue comments and review summaries for "general"', () => {
    expect(matchesOverviewConversationFilter(comment, 'general')).toBe(true)
    expect(matchesOverviewConversationFilter(review, 'general')).toBe(true)
    expect(matchesOverviewConversationFilter(unresolvedThread, 'general')).toBe(false)
    expect(matchesOverviewConversationFilter(resolvedThread, 'general')).toBe(false)
  })
})

describe('getOverviewConversationEmptyMessage', () => {
  it('returns filter-specific empty-state messages', () => {
    expect(getOverviewConversationEmptyMessage('unresolved')).toBe('No unresolved review threads.')
    expect(getOverviewConversationEmptyMessage('threads')).toBe('No review threads on this PR.')
    expect(getOverviewConversationEmptyMessage('general')).toBe(
      'No general comments or review summaries yet.',
    )
    expect(getOverviewConversationEmptyMessage('all')).toBe('No conversation on this PR yet.')
  })
})

describe('formatThreadCollapsedSnippet', () => {
  it('replaces fenced code blocks, collapses whitespace, and truncates long text', () => {
    expect(
      formatThreadCollapsedSnippet('Check this:\n```ts\nconst x = 1\n```\nPlease simplify.'),
    ).toBe('Check this: [code] Please simplify.')

    const longText = 'a'.repeat(160)
    expect(formatThreadCollapsedSnippet(longText, 20)).toBe(`${'a'.repeat(20)}…`)
    expect(formatThreadCollapsedSnippet('   ')).toBe('')
  })
})
