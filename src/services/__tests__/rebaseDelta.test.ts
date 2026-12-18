import { describe, expect, it } from 'vitest'
import {
  computeFileMaterialDelta,
  computeRebaseAwareDeltaFiles,
  filterMaterialCommits,
  filterRebaseNoiseFromPatch,
  findLatestSubmittedReview,
  isMergeOrRebaseNoiseCommit,
} from '@/services/rebaseDelta'
import type { PRFile, PRFileCommit, PRReview } from '@/types/pr'

function makeCommit(overrides: Partial<PRFileCommit> = {}): PRFileCommit {
  return {
    oid: 'abc1234',
    shortOid: 'abc1234',
    messageHeadline: 'feat: add delta helper',
    messageBody: '',
    authorName: 'Alice',
    committedDate: '2026-12-01T10:00:00Z',
    isMerge: false,
    ...overrides,
  }
}

function makeFile(overrides: Partial<PRFile> = {}): PRFile {
  return {
    path: 'src/app.ts',
    status: 'modified',
    language: 'typescript',
    additions: 1,
    deletions: 0,
    patch: '@@ -1,2 +1,3 @@\n const a = 1\n+const b = 2',
    baseContent: null,
    headContent: null,
    ...overrides,
  }
}

describe('rebaseDelta', () => {
  it('identifies merge and automated rebase noise commits without flagging feature commits', () => {
    expect(isMergeOrRebaseNoiseCommit(makeCommit({ isMerge: true }))).toBe(true)
    expect(
      isMergeOrRebaseNoiseCommit(makeCommit({ messageHeadline: "Merge branch 'main' into feat/x" })),
    ).toBe(true)
    expect(
      isMergeOrRebaseNoiseCommit(
        makeCommit({ messageHeadline: 'Merge pull request #123 from org/main' }),
      ),
    ).toBe(true)
    expect(
      isMergeOrRebaseNoiseCommit(makeCommit({ messageHeadline: 'Auto-merge main into feature' })),
    ).toBe(true)
    expect(
      isMergeOrRebaseNoiseCommit(makeCommit({ messageHeadline: 'fix: handle rebase edge case' })),
    ).toBe(false)
  })

  it('filters noise commits and reports noiseCount', () => {
    const c1 = makeCommit({ oid: 'c1', shortOid: 'c1', messageHeadline: 'feat: real change' })
    const c2 = makeCommit({ oid: 'c2', shortOid: 'c2', isMerge: true, messageHeadline: 'Merge main' })
    const c3 = makeCommit({
      oid: 'c3',
      shortOid: 'c3',
      messageHeadline: "Merge remote-tracking branch 'origin/main'",
    })

    const res = filterMaterialCommits([c1, c2, c3])
    expect(res.commits).toEqual([c1])
    expect(res.noiseCount).toBe(2)
  })

  it('finds the latest non-PENDING submitted review for the viewer', () => {
    const reviews: PRReview[] = [
      {
        id: 'r1',
        author: { login: 'alice', avatarUrl: '' },
        state: 'COMMENTED',
        body: 'old',
        submittedAt: '2026-12-01T10:00:00Z',
      },
      {
        id: 'r2',
        author: { login: 'bob', avatarUrl: '' },
        state: 'APPROVED',
        body: 'other reviewer',
        submittedAt: '2026-12-03T10:00:00Z',
      },
      {
        id: 'r3',
        author: { login: 'alice', avatarUrl: '' },
        state: 'PENDING',
        body: 'pending',
        submittedAt: null,
      },
      {
        id: 'r4',
        author: { login: 'alice', avatarUrl: '' },
        state: 'CHANGES_REQUESTED',
        body: 'latest',
        submittedAt: '2026-12-02T10:00:00Z',
        commitOid: 'sha_r4',
      },
    ]

    const latest = findLatestSubmittedReview(reviews, 'alice')
    expect(latest?.id).toBe('r4')
    expect(latest?.commitOid).toBe('sha_r4')
    expect(findLatestSubmittedReview(reviews, null)).toBeNull()
  })

  it('strips upstream merge/rebase noise hunks and upstream-only files from compare diff', () => {
    const prFile = makeFile({
      path: 'src/app.ts',
      additions: 1,
      deletions: 0,
      patch: '@@ -20,2 +20,3 @@\n const x = 1\n+const prNew = true',
    })

    const compareWithNoise = makeFile({
      path: 'src/app.ts',
      additions: 2,
      deletions: 1,
      patch: [
        '@@ -1,3 +1,3 @@',
        '-const upstreamOld = 1',
        '+const upstreamNew = 2',
        ' const keep = 3',
        '@@ -20,2 +20,3 @@',
        ' const x = 1',
        '+const prNew = true',
      ].join('\n'),
    })

    const upstreamOnlyFile = makeFile({
      path: 'src/unrelated-main.ts',
      additions: 3,
      deletions: 0,
      patch: '@@ -1,1 +1,4 @@\n+line1\n+line2\n+line3',
    })

    const rebasedUnchangedFile = makeFile({
      path: 'src/rebased-only.ts',
      additions: 1,
      deletions: 0,
      patch: '@@ -50,2 +50,3 @@\n const a = 1\n+const alreadyReviewed = 2',
    })

    const compareRebasedOnlyFile = makeFile({
      path: 'src/rebased-only.ts',
      additions: 1,
      deletions: 0,
      patch: '@@ -1,2 +1,3 @@\n const upstreamLine = 0\n+const fromMain = 1',
    })

    const result = computeRebaseAwareDeltaFiles(
      [compareWithNoise, upstreamOnlyFile, compareRebasedOnlyFile],
      [prFile, rebasedUnchangedFile],
    )

    expect(result).toHaveLength(1)
    expect(result[0]!.path).toBe('src/app.ts')
    expect(result[0]!.additions).toBe(1)
    expect(result[0]!.deletions).toBe(0)
    expect(result[0]!.patch).toContain('+const prNew = true')
    expect(result[0]!.patch).not.toContain('upstreamNew')
  })

  it('filterRebaseNoiseFromPatch returns empty when compare patch has only upstream changes', () => {
    const res = filterRebaseNoiseFromPatch(
      '@@ -1,1 +1,2 @@\n a\n+mainOnly',
      '@@ -10,1 +10,2 @@\n b\n+prOnly',
    )
    expect(res).toEqual({ patch: '', additions: 0, deletions: 0 })
  })

  it('computes per-file material delta and detects rebase-only commits', () => {
    const preReview = makeCommit({
      oid: 'pre1',
      shortOid: 'pre1',
      committedDate: '2026-12-01T10:00:00Z',
    })
    const rebasedPostReview = makeCommit({
      oid: 'reb1',
      shortOid: 'reb1',
      committedDate: '2026-12-03T10:00:00Z',
    })
    const mergeNoise = makeCommit({
      oid: 'mrg1',
      shortOid: 'mrg1',
      isMerge: true,
      committedDate: '2026-12-03T11:00:00Z',
    })

    const delta = computeFileMaterialDelta({
      rawCommits: [mergeNoise, rebasedPostReview, preReview],
      hasBaseline: true,
      latestReviewSubmittedAt: '2026-12-02T10:00:00Z',
      deltaFile: null,
      deltaLoaded: true,
    })

    expect(delta.isRebaseOnly).toBe(true)
    expect(delta.sinceReviewCommits).toEqual([])
    expect(delta.noiseFilteredCount).toBe(2)
  })
})
