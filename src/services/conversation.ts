import type { PullRequestData } from '@/types/pr'

export type OverviewConversationFilter = 'all' | 'unresolved' | 'threads' | 'general'

export interface OverviewConversationCounts {
  total: number
  unresolved: number
  threads: number
  general: number
}

export interface OverviewConversationFilterableItem {
  kind: 'comment' | 'review' | 'thread'
  isResolved?: boolean
}

/**
 * Counts all items rendered in the Overview Conversation feed (general issue
 * comments, non-pending review summaries with bodies, and non-empty review
 * threads—including inline and orphaned/removed-file threads) plus breakdowns
 * for unresolved threads, all threads, and general items.
 */
export function getOverviewConversationCounts(
  pr: PullRequestData | null | undefined,
): OverviewConversationCounts {
  if (!pr) return { total: 0, unresolved: 0, threads: 0, general: 0 }
  const reviewBodies = pr.reviews.filter(
    (r) => r.state !== 'PENDING' && r.body.trim().length > 0,
  ).length
  const general = pr.issueComments.length + reviewBodies
  const nonEmptyThreads = pr.threads.filter((t) => t.comments.length > 0)
  const threads = nonEmptyThreads.length
  const unresolved = nonEmptyThreads.filter((t) => !t.isResolved).length
  return {
    total: general + threads,
    unresolved,
    threads,
    general,
  }
}

export function matchesOverviewConversationFilter(
  item: OverviewConversationFilterableItem,
  filter: OverviewConversationFilter,
): boolean {
  switch (filter) {
    case 'unresolved':
      return item.kind === 'thread' && !item.isResolved
    case 'threads':
      return item.kind === 'thread'
    case 'general':
      return item.kind === 'comment' || item.kind === 'review'
    case 'all':
    default:
      return true
  }
}

export function getOverviewConversationEmptyMessage(
  filter: OverviewConversationFilter,
): string {
  switch (filter) {
    case 'unresolved':
      return 'No unresolved review threads.'
    case 'threads':
      return 'No review threads on this PR.'
    case 'general':
      return 'No general comments or review summaries yet.'
    case 'all':
    default:
      return 'No conversation on this PR yet.'
  }
}

/**
 * Single-line plain text snippet used when a resolved review thread is
 * collapsed in the PR Overview conversation feed.
 */
export function formatThreadCollapsedSnippet(body: string, maxLength = 140): string {
  const plain = body
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return ''
  return plain.length > maxLength ? `${plain.slice(0, maxLength)}…` : plain
}
