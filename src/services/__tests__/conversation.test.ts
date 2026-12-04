import { describe, expect, it } from 'vitest'
import { MOCK_PR } from '@/data/mockPR'
import { getOverviewConversationCounts } from '@/services/conversation'

describe('getOverviewConversationCounts', () => {
  it('returns zeroes when no PR is loaded', () => {
    expect(getOverviewConversationCounts(null)).toEqual({ total: 0, unresolved: 0 })
  })

  it('counts issue comments, non-pending review bodies, and non-empty threads including unresolved', () => {
    const counts = getOverviewConversationCounts(MOCK_PR)
    expect(counts.total).toBe(7)
    expect(counts.unresolved).toBe(3)
  })
})
