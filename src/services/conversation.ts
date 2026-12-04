import type { PullRequestData } from '@/types/pr'

export interface OverviewConversationCounts {
  total: number
  unresolved: number
}

/**
 * Counts all items rendered in the Overview Conversation feed (general issue
 * comments, non-pending review summaries with bodies, and non-empty review
 * threads—including inline and orphaned/removed-file threads) plus how many
 * of those threads remain unresolved.
 */
export function getOverviewConversationCounts(
  pr: PullRequestData | null | undefined,
): OverviewConversationCounts {
  if (!pr) return { total: 0, unresolved: 0 }
  const reviewBodies = pr.reviews.filter(
    (r) => r.state !== 'PENDING' && r.body.trim().length > 0,
  ).length
  const nonEmptyThreads = pr.threads.filter((t) => t.comments.length > 0)
  const unresolved = nonEmptyThreads.filter((t) => !t.isResolved).length
  return {
    total: pr.issueComments.length + reviewBodies + nonEmptyThreads.length,
    unresolved,
  }
}
