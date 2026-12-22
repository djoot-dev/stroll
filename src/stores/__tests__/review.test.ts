import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_PR } from '@/data/mockPR'
import {
  computeFileFingerprint,
  loadAllPRProgress,
  loadLastReviewedSha,
  loadRecentPRs,
  loadViewedFiles,
} from '@/services/storage'
import type { PRHeadPulse } from '@/services/github'
import type { PullRequestData } from '@/types/pr'
import { useAuthStore } from '../auth'
import { useReviewStore } from '../review'
import { useSettingsStore } from '../settings'

const fetchPullRequestMock = vi.fn<
  (
    pat: string,
    owner: string,
    repo: string,
    number: number,
    localRepoPath?: string | null,
  ) => Promise<PullRequestData>
>()

const setFileViewedStateMock = vi.fn<
  (pat: string, pullRequestId: string, path: string, viewed: boolean) => Promise<'VIEWED' | 'UNVIEWED'>
>(async (_pat, _prId, _path, viewed) => (viewed ? 'VIEWED' : 'UNVIEWED'))

const createPendingReviewMock = vi.fn(async () => 'review_1')
const submitReviewMock = vi.fn(async () => undefined)
const addReviewThreadMock = vi.fn(async () => ({ threadId: 'thread_line', commentId: 'comment_line' }))
const addFileReviewThreadMock = vi.fn(async () => ({ threadId: 'thread_file', commentId: 'comment_file' }))
const updateReviewCommentMock = vi.fn(async (_pat: string, _id: string, body: string) => body)
const fetchPRHeadPulseMock = vi.fn<() => Promise<PRHeadPulse | null>>()
const fetchCompareDiffFilesMock = vi.fn<
  (pat: string, owner: string, repo: string, baseOid: string, headOid: string) => Promise<PullRequestData['files']>
>()
const updatePullRequestBodyMock = vi.fn<
  (pat: string, pullRequestId: string, body: string) => Promise<string>
>(async (_pat, _id, body) => body)
const updatePullRequestTitleMock = vi.fn<
  (pat: string, pullRequestId: string, title: string) => Promise<string>
>(async (_pat, _id, title) => title)
const updatePullRequestBaseMock = vi.fn<
  (pat: string, pullRequestId: string, baseRefName: string) => Promise<string>
>(async (_pat, _id, baseRefName) => baseRefName)
const requestPullRequestReviewersMock = vi.fn(
  async (_pat: string, _owner: string, _repo: string, _number: number, reviewers: string[]) =>
    reviewers.map((login) => ({ type: 'user' as const, login, avatarUrl: '' })),
)
const removePullRequestReviewersMock = vi.fn<
  (
    pat: string,
    owner: string,
    repo: string,
    number: number,
    reviewers: string[],
    teamReviewers?: string[],
  ) => Promise<void>
>(async () => undefined)
const addPullRequestAssigneesMock = vi.fn(
  async (_pat: string, _owner: string, _repo: string, _number: number, assignees: string[]) =>
    assignees.map((login) => ({ login, avatarUrl: '' })),
)
const removePullRequestAssigneesMock = vi.fn(
  async (_pat: string, _owner: string, _repo: string, _number: number, _assignees: string[]) =>
    [] as Array<{ login: string; avatarUrl: string }>,
)
const fetchOpenRepoPRsForStackMock = vi.fn<
  (pat: string, owner: string, repo: string) => Promise<{ defaultBranch: string; prs: any[] }>
>(async () => ({ defaultBranch: 'main', prs: [] }))
const openExternalUrlMock = vi.fn<(url: string) => Promise<void>>(async () => undefined)
const diskPRCacheMap = new Map<string, PullRequestData>()
const saveDiskPRCacheMock = vi.fn<(data: PullRequestData) => Promise<void>>(async (data) => {
  if (!data.isMock) {
    diskPRCacheMap.set(`${data.owner}/${data.repo}#${data.number}`, data)
  }
})
const loadDiskPRCacheMock = vi.fn<
  (owner: string, repo: string, number: number) => Promise<PullRequestData | null>
>(async (owner, repo, number) => {
  return diskPRCacheMap.get(`${owner}/${repo}#${number}`) ?? null
})
const listDiskPRCacheKeysMock = vi.fn<() => Promise<string[]>>(async () => {
  return Array.from(diskPRCacheMap.keys())
})
const clearDiskPRCacheMock = vi.fn<() => Promise<void>>(async () => {
  diskPRCacheMap.clear()
})

vi.mock('@/services/native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/native')>()
  return {
    ...actual,
    openExternalUrl: (url: string) => openExternalUrlMock(url),
    saveDiskPRCache: (data: PullRequestData) => saveDiskPRCacheMock(data),
    loadDiskPRCache: (owner: string, repo: string, number: number) =>
      loadDiskPRCacheMock(owner, repo, number),
    listDiskPRCacheKeys: () => listDiskPRCacheKeysMock(),
    clearDiskPRCache: () => clearDiskPRCacheMock(),
  }
})

vi.mock('@/services/github', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/github')>()
  return {
    ...actual,
    fetchPullRequest: (
      pat: string,
      owner: string,
      repo: string,
      number: number,
      localRepoPath?: string | null,
    ) => fetchPullRequestMock(pat, owner, repo, number, localRepoPath),
    setFileViewedState: (
      pat: string,
      pullRequestId: string,
      path: string,
      viewed: boolean,
    ) => setFileViewedStateMock(pat, pullRequestId, path, viewed),
    createPendingReview: (...args: unknown[]) => createPendingReviewMock(...(args as [])),
    submitReview: (...args: unknown[]) => submitReviewMock(...(args as [])),
    addReviewThread: (...args: unknown[]) => addReviewThreadMock(...(args as [])),
    addFileReviewThread: (...args: unknown[]) => addFileReviewThreadMock(...(args as [])),
    updateReviewComment: (pat: string, id: string, body: string) =>
      updateReviewCommentMock(pat, id, body),
    fetchPRHeadPulse: () => fetchPRHeadPulseMock(),
    fetchCompareDiffFiles: (
      pat: string,
      owner: string,
      repo: string,
      baseOid: string,
      headOid: string,
    ) => fetchCompareDiffFilesMock(pat, owner, repo, baseOid, headOid),
    updatePullRequestBody: (pat: string, pullRequestId: string, body: string) =>
      updatePullRequestBodyMock(pat, pullRequestId, body),
    updatePullRequestTitle: (pat: string, pullRequestId: string, title: string) =>
      updatePullRequestTitleMock(pat, pullRequestId, title),
    updatePullRequestBase: (pat: string, pullRequestId: string, baseRefName: string) =>
      updatePullRequestBaseMock(pat, pullRequestId, baseRefName),
    requestPullRequestReviewers: (
      pat: string,
      owner: string,
      repo: string,
      number: number,
      reviewers: string[],
    ) => requestPullRequestReviewersMock(pat, owner, repo, number, reviewers),
    removePullRequestReviewers: (
      pat: string,
      owner: string,
      repo: string,
      number: number,
      reviewers: string[],
      teamReviewers?: string[],
    ) => removePullRequestReviewersMock(pat, owner, repo, number, reviewers, teamReviewers),
    addPullRequestAssignees: (
      pat: string,
      owner: string,
      repo: string,
      number: number,
      assignees: string[],
    ) => addPullRequestAssigneesMock(pat, owner, repo, number, assignees),
    removePullRequestAssignees: (
      pat: string,
      owner: string,
      repo: string,
      number: number,
      assignees: string[],
    ) => removePullRequestAssigneesMock(pat, owner, repo, number, assignees),
    fetchOpenRepoPRsForStack: (pat: string, owner: string, repo: string) =>
      fetchOpenRepoPRsForStackMock(pat, owner, repo),
  }
})

function createMemoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
    clear: () => {
      data.clear()
    },
  }
}

function makePR(overrides: Partial<PullRequestData> = {}): PullRequestData {
  return {
    ...structuredClone(MOCK_PR),
    isMock: false,
    ...overrides,
  }
}

describe('useReviewStore viewed files persistence', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
  })

  it('persists viewed files when leaving a PR and restores them on return', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    const firstPath = store.tourSteps[0].file.path
    const secondPath = store.tourSteps[1].file.path

    await store.toggleReviewed(firstPath)
    await store.toggleReviewed(secondPath)
    expect(store.isStepReviewed(firstPath)).toBe(true)
    expect(store.isStepReviewed(secondPath)).toBe(true)
    expect(store.reviewedCount).toBe(2)

    store.backToInbox()

    // Reload in a fresh store instance (simulating leaving & returning or restarting the app)
    setActivePinia(createPinia())
    const reloaded = useReviewStore()
    await reloaded.loadMockPR()

    expect(reloaded.isStepReviewed(firstPath)).toBe(true)
    expect(reloaded.isStepReviewed(secondPath)).toBe(true)
    expect(reloaded.reviewedCount).toBe(2)
  })

  it('persists unmarking a file and removes empty PR entries from storage', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    const path = store.tourSteps[0].file.path
    await store.toggleReviewed(path)
    expect(Object.keys(await loadViewedFiles(store.prKey))).toEqual([path])

    await store.toggleReviewed(path)
    expect(store.isStepReviewed(path)).toBe(false)
    expect(await loadViewedFiles(store.prKey)).toEqual({})
  })

  it('unmarks files that changed when returning to a PR while keeping unchanged files viewed', async () => {
    const initialPR = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 42,
    })
    fetchPullRequestMock.mockResolvedValueOnce(initialPR)

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 42)

    const unchangedPath = initialPR.files[0].path
    const modifiedPatchPath = initialPR.files[1].path
    const modifiedShaPath = initialPR.files[2].path
    const removedPath = initialPR.files[3].path

    await store.toggleReviewed(unchangedPath)
    await store.toggleReviewed(modifiedPatchPath)
    await store.toggleReviewed(modifiedShaPath)
    await store.toggleReviewed(removedPath)
    expect(store.reviewedCount).toBe(4)

    store.backToInbox()

    // Simulate new commits pushed to the PR:
    // - file 0 is unchanged
    // - file 1 has an updated patch/headContent
    // - file 2 has a different blob sha (e.g. binary change)
    // - file 3 was reverted/removed from the PR
    const updatedPR = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 42,
      files: [
        structuredClone(initialPR.files[0]),
        {
          ...structuredClone(initialPR.files[1]),
          patch: `${initialPR.files[1].patch}\n+// new line`,
          headContent: `${initialPR.files[1].headContent ?? ''}\n// new line`,
        },
        {
          ...structuredClone(initialPR.files[2]),
          sha: 'new_blob_sha_999',
        },
        ...initialPR.files.slice(4).map((f) => structuredClone(f)),
      ],
    })
    fetchPullRequestMock.mockResolvedValueOnce(updatedPR)

    await store.loadPRByRepo('acme', 'stroll', 42)

    expect(store.isStepReviewed(unchangedPath)).toBe(true)
    expect(store.isStepReviewed(modifiedPatchPath)).toBe(false)
    expect(store.isStepReviewed(modifiedShaPath)).toBe(false)
    expect(store.isStepReviewed(removedPath)).toBe(false)
    expect(store.reviewedCount).toBe(1)

    // Verify stale entries were pruned from storage
    const saved = await loadViewedFiles('acme/stroll#42')
    expect(saved).toEqual({
      [unchangedPath]: computeFileFingerprint(updatedPR.files[0]),
    })
  })

  it('scopes viewed state per PR so other PRs are unaffected', async () => {
    const prA = makePR({ owner: 'acme', repo: 'stroll', number: 1 })
    const prB = makePR({ owner: 'acme', repo: 'stroll', number: 2 })
    fetchPullRequestMock.mockResolvedValueOnce(prA).mockResolvedValueOnce(prB)

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 1)
    const targetPath = prA.files[0].path
    await store.toggleReviewed(targetPath)
    expect(store.isStepReviewed(targetPath)).toBe(true)

    await store.loadPRByRepo('acme', 'stroll', 2)
    expect(store.isStepReviewed(targetPath)).toBe(false)
    expect(store.reviewedCount).toBe(0)
  })

  it('hydrates viewed state from GitHub viewerViewedState and syncs/reverts toggles', async () => {
    const pr = makePR({ owner: 'acme', repo: 'stroll', number: 12 })
    pr.files[0].viewerViewedState = 'VIEWED'
    pr.files[1].viewerViewedState = 'UNVIEWED'
    fetchPullRequestMock.mockResolvedValueOnce(pr)
    setFileViewedStateMock.mockClear()

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 12)

    expect(store.isStepReviewed(pr.files[0].path)).toBe(true)
    expect(store.isStepReviewed(pr.files[1].path)).toBe(false)

    await store.toggleReviewed(pr.files[1].path)
    expect(setFileViewedStateMock).toHaveBeenCalledWith(
      'ghp_test_token',
      pr.id,
      pr.files[1].path,
      true,
    )
    expect(store.isStepReviewed(pr.files[1].path)).toBe(true)

    setFileViewedStateMock.mockRejectedValueOnce(new Error('Network failed'))
    await store.toggleReviewed(pr.files[1].path)
    expect(store.isStepReviewed(pr.files[1].path)).toBe(true)
    expect(store.refreshError).toContain('Network failed')
  })
})

describe('useReviewStore refreshCurrentPR and PR overview comments', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
  })

  it('refreshes the active PR while preserving current file, drafts, and valid viewed state', async () => {
    const initialPR = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 99,
    })
    fetchPullRequestMock.mockResolvedValueOnce(initialPR)

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 99)

    // Navigate to the 3rd step in the tour so we can verify step-path preservation
    const targetStep = store.tourSteps[2]
    store.goToStep(2)
    expect(store.activeView).toBe('step')
    expect(store.currentStep?.file.path).toBe(targetStep.file.path)

    // Mark two files as viewed: one will remain unchanged, one will change on refresh
    const unchangedPath = store.tourSteps[0].file.path
    const changedPath = store.tourSteps[1].file.path
    await store.toggleReviewed(unchangedPath)
    await store.toggleReviewed(changedPath)

    // Add a local draft comment
    await store.addDraftComment(targetStep.file.path, 10, 'RIGHT', 'Check edge case here')
    expect(store.draftComments).toHaveLength(1)

    // Build refreshed PR where a new config file is added (shifting indices!),
    // changedPath has an updated patch, and a new issue comment arrived
    const updatedFiles = initialPR.files.map((f) => {
      const cloned = structuredClone(f)
      if (cloned.path === changedPath) {
        cloned.patch = `${cloned.patch}\n+// refreshed change`
        cloned.headContent = `${cloned.headContent ?? ''}\n// refreshed change`
      }
      return cloned
    })
    updatedFiles.push({
      path: 'package.json',
      status: 'modified',
      additions: 1,
      deletions: 0,
      language: 'json',
      baseContent: '{}',
      headContent: '{"name":"updated"}',
      patch: '@@ -1 +1 @@\n-{}\n+{"name":"updated"}',
    })

    const refreshedPR = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 99,
      files: updatedFiles,
      issueComments: [
        ...initialPR.issueComments,
        {
          id: 'ic_new',
          author: { login: 'reviewer', avatarUrl: '' },
          body: 'Pushed a follow-up commit.',
          createdAt: '2026-11-19T10:00:00Z',
        },
      ],
    })
    fetchPullRequestMock.mockResolvedValueOnce(refreshedPR)

    const ok = await store.refreshCurrentPR()
    expect(ok).toBe(true)
    expect(store.isRefreshingPR).toBe(false)

    // Active file path and view mode preserved even though a new config file shifted step indices
    expect(store.activeView).toBe('step')
    expect(store.currentStep?.file.path).toBe(targetStep.file.path)

    // Local draft comments preserved
    expect(store.draftComments).toHaveLength(1)
    expect(store.draftComments[0].body).toBe('Check edge case here')

    // Valid viewed fingerprint preserved, changed file unmarked
    expect(store.isStepReviewed(unchangedPath)).toBe(true)
    expect(store.isStepReviewed(changedPath)).toBe(false)
    expect(store.reviewedCount).toBe(1)

    // Refreshed PR metadata/comments applied
    expect(store.pr?.issueComments.some((c) => c.id === 'ic_new')).toBe(true)
  })

  it('handles refreshCurrentPR gracefully in Demo PR mode', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    store.goToStep(1)
    await store.addDraftComment(store.tourSteps[1].file.path, 5, 'RIGHT', 'Demo draft')

    const ok = await store.refreshCurrentPR()
    expect(ok).toBe(true)
    expect(fetchPullRequestMock).not.toHaveBeenCalled()
    expect(store.currentStepIndex).toBe(1)
    expect(store.draftComments).toHaveLength(1)
  })

  it('posts a general PR comment locally in Demo PR mode', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    const initialCount = store.pr?.issueComments.length ?? 0

    // Blank comments are ignored
    expect(await store.postPRComment('   ')).toBeNull()
    expect(store.pr?.issueComments.length).toBe(initialCount)

    const created = await store.postPRComment('Looks great overall, checking the tests next!')
    expect(created).not.toBeNull()
    expect(created?.body).toBe('Looks great overall, checking the tests next!')
    expect(created?.author.login).toBe('you (demo)')
    expect(store.pr?.issueComments.length).toBe(initialCount + 1)
    expect(store.pr?.issueComments[initialCount].body).toBe(
      'Looks great overall, checking the tests next!',
    )
  })

  it('toggles between Overview and Step view without losing currentStepIndex', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    expect(store.activeView).toBe('overview')
    store.goToStep(3)
    expect(store.activeView).toBe('step')
    expect(store.currentStepIndex).toBe(3)

    store.toggleOverview()
    expect(store.activeView).toBe('overview')
    expect(store.currentStepIndex).toBe(3)

    store.toggleOverview()
    expect(store.activeView).toBe('step')
    expect(store.currentStepIndex).toBe(3)
  })

  it('tracks isLoadingPR and loadingPRKey while opening a PR and prevents concurrent loads', async () => {
    let resolveFetch!: (value: PullRequestData) => void
    fetchPullRequestMock.mockImplementationOnce(
      () =>
        new Promise<PullRequestData>((resolve) => {
          resolveFetch = resolve
        }),
    )

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    const pending = store.loadPRByRepo('acme', 'stroll', 77)

    expect(store.isLoadingPR).toBe(true)
    expect(store.loadingPRKey).toBe('acme/stroll#77')

    // Concurrent load is ignored while one is already in progress
    const concurrentResult = await store.loadPRByRepo('acme', 'other', 88)
    expect(concurrentResult).toBe(false)
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(1)
    expect(store.loadingPRKey).toBe('acme/stroll#77')

    resolveFetch(makePR({ owner: 'acme', repo: 'stroll', number: 77 }))
    const ok = await pending

    expect(ok).toBe(true)
    expect(store.isLoadingPR).toBe(false)
    expect(store.loadingPRKey).toBeNull()
  })

  it('clears isLoadingPR and loadingPRKey when loading a PR fails', async () => {
    fetchPullRequestMock.mockRejectedValueOnce(new Error('Network timeout'))

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    const ok = await store.loadPRByRepo('acme', 'stroll', 999)

    expect(ok).toBe(false)
    expect(store.isLoadingPR).toBe(false)
    expect(store.loadingPRKey).toBeNull()
    expect(store.prError).toBe('Network timeout')
  })

  it('discards late fetchPullRequest results after dismissPRLoading is called', async () => {
    let resolveFetch!: (value: PullRequestData) => void
    fetchPullRequestMock.mockImplementationOnce(
      () =>
        new Promise<PullRequestData>((resolve) => {
          resolveFetch = resolve
        }),
    )

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadMockPR()
    const initialPrId = store.pr?.id

    const pending = store.loadPRByRepo('acme', 'stroll', 77)
    expect(store.isLoadingPR).toBe(true)
    expect(store.loadingPRKey).toBe('acme/stroll#77')

    store.dismissPRLoading()
    expect(store.isLoadingPR).toBe(false)
    expect(store.loadingPRKey).toBeNull()

    resolveFetch(makePR({ id: 'pr_77', owner: 'acme', repo: 'stroll', number: 77 }))
    const ok = await pending

    expect(ok).toBe(false)
    expect(store.pr?.id).toBe(initialPrId)
  })

  it('openStackPR opens external URL in demo mode and loads PR in real mode', async () => {
    openExternalUrlMock.mockClear()
    fetchPullRequestMock.mockClear()

    const store = useReviewStore()
    await store.loadMockPR()
    expect(store.prStack).not.toBeNull()

    const nextNode = store.prStack!.descendants[0]
    await store.openStackPR(nextNode)
    expect(openExternalUrlMock).toHaveBeenCalledWith(nextNode.url)
    expect(fetchPullRequestMock).not.toHaveBeenCalled()

    // Real mode
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    store.pr = makePR({ id: 'pr_10', owner: 'acme', repo: 'stroll', number: 10, isMock: false })
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ id: 'pr_11', owner: 'acme', repo: 'stroll', number: 11, isMock: false }),
    )

    await store.openStackPR({
      ...nextNode,
      owner: 'acme',
      repo: 'stroll',
      number: 11,
    })
    expect(fetchPullRequestMock).toHaveBeenCalledWith('ghp_test_token', 'acme', 'stroll', 11, null)
    expect(store.pr?.number).toBe(11)
  })

  it('openStackPR uses cached PR data instead of triggering a full load', async () => {
    fetchPullRequestMock.mockReset()
    diskPRCacheMap.clear()
    loadDiskPRCacheMock.mockClear()

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const pr10 = makePR({ id: 'pr_10', owner: 'acme', repo: 'stroll', number: 10, isMock: false })
    const pr11 = makePR({ id: 'pr_11', owner: 'acme', repo: 'stroll', number: 11, isMock: false })
    fetchPullRequestMock.mockResolvedValueOnce(pr10).mockResolvedValueOnce(pr11)

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 10)
    await store.loadPRByRepo('acme', 'stroll', 11)
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(2)

    const node10 = {
      owner: 'acme',
      repo: 'stroll',
      number: 10,
      title: 'Part 1',
      url: 'https://github.com/acme/stroll/pull/10',
      state: 'OPEN' as const,
      isDraft: false,
      baseRefName: 'main',
      headRefName: 'feat/part-1',
      isCrossRepository: false,
      reviewDecision: null,
      ciState: 'SUCCESS' as const,
      isCurrent: false,
      children: [],
    }
    const node11 = { ...node10, number: 11, title: 'Part 2', url: 'https://github.com/acme/stroll/pull/11' }

    // Switching back to #10 via openStackPR should hit in-memory cache
    const opened10 = await store.openStackPR(node10)
    expect(opened10).toBe(true)
    expect(store.pr?.number).toBe(10)
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(2)

    // Clicking the already-active #10 should be a no-op
    const openedSame = await store.openStackPR(node10)
    expect(openedSame).toBe(true)
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(2)

    // Cold restart (empty in-memory prCache): openStackPR should hit disk cache
    setActivePinia(createPinia())
    useAuthStore().pat = 'ghp_test_token'
    const freshStore = useReviewStore()
    await freshStore.loadPRByRepo('acme', 'stroll', 10, { preferCache: true })
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(2)

    const opened11FromDisk = await freshStore.openStackPR(node11)
    expect(opened11FromDisk).toBe(true)
    expect(freshStore.pr?.number).toBe(11)
    expect(loadDiskPRCacheMock).toHaveBeenCalledWith('acme', 'stroll', 11)
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(2)
  })

  it('clears stale prStack when switching to a PR in another repo whose stack fetch fails', async () => {
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadMockPR()
    expect(store.prStack).not.toBeNull()

    fetchOpenRepoPRsForStackMock.mockRejectedValueOnce(new Error('API error'))
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ id: 'pr_other', owner: 'other', repo: 'repo', number: 5, isMock: false }),
    )

    await store.loadPRByRepo('other', 'repo', 5)
    // Wait a microtask for the stack watcher's async fetch to settle
    await Promise.resolve()
    await Promise.resolve()

    expect(store.prStack).toBeNull()
  })

  it('persists repo stack cache across restarts and revalidates stale entries silently', async () => {
    const storage = createMemoryStorage()
    vi.stubGlobal('localStorage', storage)

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const pr1 = makePR({
      id: 'pr_s1',
      owner: 'acme',
      repo: 'stroll',
      number: 101,
      baseRefName: 'main',
      headRefName: 'feat/part-1',
      isMock: false,
    })
    const pr2 = makePR({
      id: 'pr_s2',
      owner: 'acme',
      repo: 'stroll',
      number: 102,
      baseRefName: 'feat/part-1',
      headRefName: 'feat/part-2',
      isMock: false,
    })
    const stackPRs = [
      {
        owner: 'acme',
        repo: 'stroll',
        number: 101,
        title: 'Part 1',
        url: 'https://github.com/acme/stroll/pull/101',
        state: 'OPEN' as const,
        isDraft: false,
        baseRefName: 'main',
        headRefName: 'feat/part-1',
        isCrossRepository: false,
        reviewDecision: null,
        ciState: null,
      },
      {
        owner: 'acme',
        repo: 'stroll',
        number: 102,
        title: 'Part 2',
        url: 'https://github.com/acme/stroll/pull/102',
        state: 'OPEN' as const,
        isDraft: false,
        baseRefName: 'feat/part-1',
        headRefName: 'feat/part-2',
        isCrossRepository: false,
        reviewDecision: null,
        ciState: null,
      },
    ]

    fetchPullRequestMock.mockResolvedValueOnce(pr2)
    fetchOpenRepoPRsForStackMock.mockResolvedValueOnce({
      defaultBranch: 'main',
      prs: stackPRs,
    })

    const store1 = useReviewStore()
    await store1.init()
    await store1.loadPRByRepo('acme', 'stroll', 102)
    await new Promise((r) => setTimeout(r, 0))

    expect(store1.prStack?.totalCount).toBe(2)
    expect(store1.prStack?.currentPosition).toBe(2)
    expect(fetchOpenRepoPRsForStackMock).toHaveBeenCalledTimes(1)

    // Simulate an app restart with a fresh Pinia instance using the same persisted storage
    setActivePinia(createPinia())
    const freshAuth = useAuthStore()
    freshAuth.pat = 'ghp_test_token'
    const freshStore = useReviewStore()
    await freshStore.init()

    fetchPullRequestMock.mockResolvedValueOnce(pr1)
    await freshStore.loadPRByRepo('acme', 'stroll', 101)
    await Promise.resolve()

    // Served straight from persisted cache without another network call
    expect(freshStore.prStack?.totalCount).toBe(2)
    expect(freshStore.prStack?.currentPosition).toBe(1)
    expect(fetchOpenRepoPRsForStackMock).toHaveBeenCalledTimes(1)

    // Age the persisted entry past the 60s TTL to verify stale-while-revalidate
    const raw = JSON.parse(storage.getItem('stroll_repo_pr_stacks')!)
    raw['acme/stroll'].fetchedAt = Date.now() - 120_000
    storage.setItem('stroll_repo_pr_stacks', JSON.stringify(raw))

    setActivePinia(createPinia())
    const swrAuth = useAuthStore()
    swrAuth.pat = 'ghp_test_token'
    const swrStore = useReviewStore()
    await swrStore.init()

    let resolveRefresh!: (val: { defaultBranch: string; prs: any[] }) => void
    fetchOpenRepoPRsForStackMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve
      }),
    )
    fetchPullRequestMock.mockResolvedValueOnce(pr2)

    await swrStore.loadPRByRepo('acme', 'stroll', 102)
    await Promise.resolve()

    // Stale stack stays visible immediately (no pop-out, no skeleton) while refreshing in background
    expect(swrStore.prStack?.totalCount).toBe(2)
    expect(swrStore.showPRStackSkeleton).toBe(false)
    expect(swrStore.isLoadingPRStack).toBe(true)

    resolveRefresh({
      defaultBranch: 'main',
      prs: [
        ...stackPRs,
        {
          owner: 'acme',
          repo: 'stroll',
          number: 103,
          title: 'Part 3',
          url: 'https://github.com/acme/stroll/pull/103',
          state: 'OPEN' as const,
          isDraft: false,
          baseRefName: 'feat/part-2',
          headRefName: 'feat/part-3',
          isCrossRepository: false,
          reviewDecision: null,
          ciState: null,
        },
      ],
    })
    await new Promise((r) => setTimeout(r, 0))

    expect(swrStore.prStack?.totalCount).toBe(3)
    expect(swrStore.isLoadingPRStack).toBe(false)
  })

  it('seeds stack from inbox PRs on cold miss and gates skeleton on non-default base branch', async () => {
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.init()

    // 1. Cold miss on a PR targeting a non-default branch -> shows skeleton while loading
    let resolveChildFetch!: (val: { defaultBranch: string; prs: any[] }) => void
    fetchOpenRepoPRsForStackMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveChildFetch = resolve
      }),
    )
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({
        id: 'pr_child_cold',
        owner: 'cold',
        repo: 'alpha',
        number: 20,
        baseRefName: 'feat/parent',
        headRefName: 'feat/child',
        isMock: false,
      }),
    )

    await store.loadPRByRepo('cold', 'alpha', 20)
    await Promise.resolve()

    expect(store.prStack).toBeNull()
    expect(store.isLoadingPRStack).toBe(true)
    expect(store.showPRStackSkeleton).toBe(true)

    resolveChildFetch({ defaultBranch: 'main', prs: [] })
    await new Promise((r) => setTimeout(r, 0))
    expect(store.isLoadingPRStack).toBe(false)
    expect(store.showPRStackSkeleton).toBe(false)

    // 2. Cold miss on a PR targeting main -> does NOT show skeleton
    let resolveMainFetch!: (val: { defaultBranch: string; prs: any[] }) => void
    fetchOpenRepoPRsForStackMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveMainFetch = resolve
      }),
    )
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({
        id: 'pr_main_cold',
        owner: 'cold',
        repo: 'beta',
        number: 21,
        baseRefName: 'main',
        headRefName: 'feat/standalone',
        isMock: false,
      }),
    )

    await store.loadPRByRepo('cold', 'beta', 21)
    await Promise.resolve()

    expect(store.isLoadingPRStack).toBe(true)
    expect(store.showPRStackSkeleton).toBe(false)

    resolveMainFetch({ defaultBranch: 'main', prs: [] })
    await new Promise((r) => setTimeout(r, 0))

    // 3. Cold miss when inbox already contains stack siblings -> seeded immediately, no skeleton
    auth.requestedPRs = [
      {
        id: 'inbox_1',
        owner: 'cold',
        repo: 'gamma',
        number: 30,
        title: 'Gamma root',
        url: 'https://github.com/cold/gamma/pull/30',
        author: { login: 'alice', avatarUrl: '' },
        updatedAt: '2026-01-01T00:00:00Z',
        additions: 10,
        deletions: 2,
        changedFiles: 1,
        isDraft: false,
        reviewDecision: null,
        ciState: null,
        totalCommentsCount: 0,
        baseRefName: 'main',
        headRefName: 'feat/gamma-1',
        isCrossRepository: false,
      },
      {
        id: 'inbox_2',
        owner: 'cold',
        repo: 'gamma',
        number: 31,
        title: 'Gamma child',
        url: 'https://github.com/cold/gamma/pull/31',
        author: { login: 'alice', avatarUrl: '' },
        updatedAt: '2026-01-01T00:00:00Z',
        additions: 10,
        deletions: 2,
        changedFiles: 1,
        isDraft: false,
        reviewDecision: null,
        ciState: null,
        totalCommentsCount: 0,
        baseRefName: 'feat/gamma-1',
        headRefName: 'feat/gamma-2',
        isCrossRepository: false,
      },
    ]

    let resolveGammaFetch!: (val: { defaultBranch: string; prs: any[] }) => void
    fetchOpenRepoPRsForStackMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGammaFetch = resolve
      }),
    )
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({
        id: 'pr_gamma_child',
        owner: 'cold',
        repo: 'gamma',
        number: 31,
        baseRefName: 'feat/gamma-1',
        headRefName: 'feat/gamma-2',
        isMock: false,
      }),
    )

    await store.loadPRByRepo('cold', 'gamma', 31)
    await Promise.resolve()

    expect(store.prStack?.totalCount).toBe(2)
    expect(store.prStack?.currentPosition).toBe(2)
    expect(store.showPRStackSkeleton).toBe(false)

    resolveGammaFetch({ defaultBranch: 'main', prs: [] })
    await new Promise((r) => setTimeout(r, 0))
  })
})

describe('useReviewStore per-file commits', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
  })

  it('resolves commits with full messages for the current and upcoming files in Demo PR mode', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    await store.ensureFileCommitsForStep(0)

    for (const step of store.tourSteps) {
      expect(store.fileCommits[step.file.path]).toBeDefined()
    }
    const typesCommits = store.fileCommits['src/types/webhook.ts']
    expect(typesCommits.map((c) => c.oid)).toEqual(['e4f5a6b', 'c111111'])
    expect(typesCommits[0].messageHeadline).toContain('EndpointRateLimiter')
    expect(typesCommits[0].messageBody).toContain('exponential backoff')
    expect(typesCommits[0].isMerge).toBe(false)
  })
})

describe('useReviewStore file-level comments', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    createPendingReviewMock.mockClear()
    submitReviewMock.mockClear()
    addReviewThreadMock.mockClear()
    addFileReviewThreadMock.mockClear()
  })

  it('queues a file-level draft and turns it into a FILE thread in Demo PR mode', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    const path = store.tourSteps[0].file.path

    await store.addFileDraftComment(path, '   ')
    expect(store.draftComments).toHaveLength(0)

    await store.addFileDraftComment(path, '  Consider splitting this file.  ')
    expect(store.draftComments).toHaveLength(1)
    expect(store.draftComments[0]).toMatchObject({
      path,
      subjectType: 'FILE',
      line: 0,
      body: 'Consider splitting this file.',
    })

    const ok = await store.submitCompleteReview('COMMENT', '')
    expect(ok).toBe(true)
    const created = store.pr?.threads.find(
      (t) => t.path === path && t.subjectType === 'FILE',
    )
    expect(created?.comments[0].body).toBe('Consider splitting this file.')
  })

  it('submits file-level drafts via addFileReviewThread and line drafts via addReviewThread', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 7, pendingReviewId: null }),
    )
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 7)
    const path = store.tourSteps[0].file.path

    await store.addFileDraftComment(path, 'File-wide note')
    await store.addDraftComment(path, 3, 'RIGHT', 'Line note')

    const ok = await store.submitCompleteReview('COMMENT', 'summary')
    expect(ok).toBe(true)
    expect(addFileReviewThreadMock).toHaveBeenCalledTimes(1)
    expect(addFileReviewThreadMock).toHaveBeenCalledWith(
      'ghp_test_token',
      store.pr?.id,
      'review_1',
      path,
      'File-wide note',
    )
    expect(addReviewThreadMock).toHaveBeenCalledTimes(1)
    expect(store.draftComments).toHaveLength(0)
  })
})

describe('useReviewStore pending comment editing & focus', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    createPendingReviewMock.mockClear()
    submitReviewMock.mockReset()
    submitReviewMock.mockResolvedValue(undefined)
    addReviewThreadMock.mockClear()
    updateReviewCommentMock.mockClear()
  })

  it('edits a local draft body without calling the API', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    const path = store.tourSteps[0].file.path
    await store.addDraftComment(path, 3, 'RIGHT', 'Original')
    const id = store.draftComments[0].id

    await store.updateDraftComment(id, '   ')
    expect(store.draftComments[0].body).toBe('Original')

    await store.updateDraftComment(id, '  Revised  ')
    expect(store.draftComments[0]).toMatchObject({ id, line: 3, side: 'RIGHT', body: 'Revised' })
    expect(updateReviewCommentMock).not.toHaveBeenCalled()
  })

  it('pushes edits of drafts already synced to the pending remote review', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 9, pendingReviewId: null }),
    )
    useAuthStore().pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 9)
    const path = store.tourSteps[0].file.path
    await store.addDraftComment(path, 3, 'RIGHT', 'Original')

    // Threads get created, then the final submit fails, leaving the draft synced.
    submitReviewMock.mockRejectedValueOnce(new Error('boom'))
    expect(await store.submitCompleteReview('COMMENT', '')).toBe(false)
    const id = store.draftComments[0].id
    expect(store.draftComments[0].syncedCommentId).toBe('comment_line')

    await store.updateDraftComment(id, 'Revised')
    expect(updateReviewCommentMock).toHaveBeenCalledWith('ghp_test_token', 'comment_line', 'Revised')
    expect(store.draftComments[0].body).toBe('Revised')

    // Retrying the submit must not create a duplicate thread.
    expect(await store.submitCompleteReview('COMMENT', '')).toBe(true)
    expect(addReviewThreadMock).toHaveBeenCalledTimes(1)
  })

  it('focusDraftComment closes the modal and navigates to the draft file', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    const target = store.tourSteps[2].file.path
    await store.addDraftComment(target, 1, 'RIGHT', 'Look here')
    const id = store.draftComments[0].id
    store.showFinishModal = true

    store.focusDraftComment(id)
    expect(store.showFinishModal).toBe(false)
    expect(store.activeView).toBe('step')
    expect(store.currentStep?.file.path).toBe(target)
    expect(store.focusedDraftId).toBe(id)
  })

  it('focusDraftComment unhides a hidden file so the draft can be shown', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    const target = store.tourSteps[1].file.path
    await store.addDraftComment(target, 1, 'RIGHT', 'Hidden file note')
    store.toggleHideStep(target)
    expect(store.tourSteps.some((s) => s.file.path === target)).toBe(false)

    store.focusDraftComment(store.draftComments[0].id)
    expect(store.currentStep?.file.path).toBe(target)
  })
})

describe('useReviewStore remote update banner', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    fetchPRHeadPulseMock.mockReset()
  })

  async function loadLivePR() {
    const pr = makePR({ owner: 'acme', repo: 'stroll', number: 5 })
    fetchPullRequestMock.mockResolvedValueOnce(pr)
    useAuthStore().pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 5)
    return { store, pr }
  }

  function pulseFor(pr: PullRequestData, overrides: Partial<PRHeadPulse> = {}): PRHeadPulse {
    return {
      headRefOid: pr.headRefOid,
      updatedAt: pr.updatedAt,
      // Remote totals exceed the loaded (filtered/capped) lists, e.g. outdated threads
      commentCount: pr.issueComments.length + 60,
      threadCount: pr.threads.length + 3,
      ...overrides,
    }
  }

  it('does not show the banner when remote totals exceed loaded lists but nothing changed', async () => {
    const { store, pr } = await loadLivePR()
    fetchPRHeadPulseMock.mockResolvedValue(pulseFor(pr))

    await store.checkForRemotePRUpdates()
    await store.checkForRemotePRUpdates()

    expect(store.prHasRemoteUpdates).toBe(false)
  })

  it('shows the banner for new commits when viewing a diff step', async () => {
    const { store, pr } = await loadLivePR()
    store.startTour()
    fetchPRHeadPulseMock.mockResolvedValue(pulseFor(pr, { headRefOid: 'newsha' }))

    await store.checkForRemotePRUpdates()

    expect(store.prHasRemoteUpdates).toBe(true)
    expect(store.remoteUpdateSummary).toMatch(/New commits/)
  })

  it('shows the banner when a comment arrives after the first poll on a diff step', async () => {
    const { store, pr } = await loadLivePR()
    store.startTour()
    const base = pulseFor(pr)
    fetchPRHeadPulseMock.mockResolvedValueOnce(base)
    await store.checkForRemotePRUpdates()
    expect(store.prHasRemoteUpdates).toBe(false)

    fetchPRHeadPulseMock.mockResolvedValueOnce({ ...base, commentCount: base.commentCount + 1 })
    await store.checkForRemotePRUpdates()

    expect(store.prHasRemoteUpdates).toBe(true)
    expect(store.remoteUpdateSummary).toMatch(/comments or activity/)
  })

  it('keeps the banner dismissed until something new happens', async () => {
    const { store, pr } = await loadLivePR()
    store.startTour()
    const later = new Date(Date.parse(pr.updatedAt) + 60_000).toISOString()
    const changed = pulseFor(pr, { updatedAt: later })
    fetchPRHeadPulseMock.mockResolvedValue(changed)

    await store.checkForRemotePRUpdates()
    expect(store.prHasRemoteUpdates).toBe(true)

    store.dismissRemoteUpdates()
    await store.checkForRemotePRUpdates()
    expect(store.prHasRemoteUpdates).toBe(false)

    fetchPRHeadPulseMock.mockResolvedValue({ ...changed, threadCount: changed.threadCount + 1 })
    await store.checkForRemotePRUpdates()
    expect(store.prHasRemoteUpdates).toBe(true)
  })

  it('auto-refreshes without showing a banner when on the PR overview page', async () => {
    const { store, pr } = await loadLivePR()
    const updatedPR = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 5,
      headRefOid: 'newsha',
      title: 'Updated PR Title',
    })
    fetchPRHeadPulseMock.mockResolvedValueOnce(pulseFor(pr, { headRefOid: 'newsha' }))
    fetchPullRequestMock.mockResolvedValueOnce(updatedPR)

    await store.checkForRemotePRUpdates()

    expect(fetchPullRequestMock).toHaveBeenCalledTimes(2)
    expect(store.pr?.title).toBe('Updated PR Title')
    expect(store.prHasRemoteUpdates).toBe(false)
    expect(store.remoteUpdateSummary).toBeNull()
  })

  it('does not surface refreshError on transient background auto-refresh failure', async () => {
    const { store, pr } = await loadLivePR()
    fetchPRHeadPulseMock.mockResolvedValueOnce(pulseFor(pr, { headRefOid: 'newsha' }))
    fetchPullRequestMock.mockRejectedValueOnce(new Error('Network blip'))

    await store.checkForRemotePRUpdates()

    expect(store.refreshError).toBeNull()
    expect(store.prHasRemoteUpdates).toBe(false)
  })

  it('auto-refreshes when opening overview if remote updates were pending', async () => {
    const { store, pr } = await loadLivePR()
    store.startTour()
    fetchPRHeadPulseMock.mockResolvedValueOnce(pulseFor(pr, { headRefOid: 'newsha' }))
    await store.checkForRemotePRUpdates()
    expect(store.prHasRemoteUpdates).toBe(true)

    const updatedPR = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 5,
      headRefOid: 'newsha',
      title: 'Fresh Overview Title',
    })
    fetchPullRequestMock.mockResolvedValueOnce(updatedPR)

    store.openOverview()
    await vi.waitFor(() => {
      expect(store.pr?.title).toBe('Fresh Overview Title')
    })

    expect(store.prHasRemoteUpdates).toBe(false)
  })
})

describe('useReviewStore editPRDescription', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    updatePullRequestBodyMock.mockClear()
  })

  it('updates the description locally in demo mode without calling GitHub', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    await store.editPRDescription('New **demo** description\n\n')

    expect(store.pr?.body).toBe('New **demo** description')
    expect(updatePullRequestBodyMock).not.toHaveBeenCalled()
  })

  it('sends the new description to GitHub and stores the returned body', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ id: 'PR_node_1', owner: 'acme', repo: 'stroll', number: 5 }),
    )
    updatePullRequestBodyMock.mockResolvedValueOnce('Server-normalized body')

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 5)

    await store.editPRDescription('Updated body  ')

    expect(updatePullRequestBodyMock).toHaveBeenCalledWith('ghp_test_token', 'PR_node_1', 'Updated body')
    expect(store.pr?.body).toBe('Server-normalized body')
  })

  it('allows clearing the description', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(makePR({ owner: 'acme', repo: 'stroll', number: 6 }))
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 6)

    await store.editPRDescription('   ')

    expect(updatePullRequestBodyMock).toHaveBeenCalledWith('ghp_test_token', expect.any(String), '')
    expect(store.pr?.body).toBe('')
  })

  it('keeps the previous description when GitHub rejects the update', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 7, body: 'Original' }),
    )
    updatePullRequestBodyMock.mockRejectedValueOnce(new Error('Resource not accessible by integration'))
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 7)

    await expect(store.editPRDescription('Nope')).rejects.toThrow('Resource not accessible')
    expect(store.pr?.body).toBe('Original')
  })
})

describe('useReviewStore editPRTitle', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    updatePullRequestTitleMock.mockClear()
  })

  it('updates the title locally in demo mode without calling GitHub and syncs the open tab', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    await store.editPRTitle('  Updated demo title  ')

    expect(store.pr?.title).toBe('Updated demo title')
    expect(store.openTabs[0]?.title).toBe('Updated demo title')
    expect(updatePullRequestTitleMock).not.toHaveBeenCalled()
  })

  it('sends the trimmed title to GitHub and syncs the tab, recent PRs, and cache', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ id: 'PR_node_title_1', owner: 'acme', repo: 'stroll', number: 15, title: 'Old title' }),
    )
    updatePullRequestTitleMock.mockResolvedValueOnce('Server-normalized title')

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 15)

    await store.editPRTitle('  New title  ')

    expect(updatePullRequestTitleMock).toHaveBeenCalledWith(
      'ghp_test_token',
      'PR_node_title_1',
      'New title',
    )
    expect(store.pr?.title).toBe('Server-normalized title')
    expect(store.openTabs.find((t) => t.key === 'acme/stroll#15')?.title).toBe(
      'Server-normalized title',
    )
    expect(store.recentPRs.find((r) => r.summary.number === 15)?.summary.title).toBe(
      'Server-normalized title',
    )
  })

  it('rejects empty or whitespace-only titles without calling GitHub', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 16, title: 'Keep me' }),
    )
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 16)

    await expect(store.editPRTitle('   ')).rejects.toThrow('PR title cannot be empty')
    expect(updatePullRequestTitleMock).not.toHaveBeenCalled()
    expect(store.pr?.title).toBe('Keep me')
  })

  it('skips calling GitHub when the trimmed title is unchanged', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 17, title: 'Same title' }),
    )
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 17)

    await store.editPRTitle('  Same title  ')

    expect(updatePullRequestTitleMock).not.toHaveBeenCalled()
    expect(store.pr?.title).toBe('Same title')
  })

  it('keeps the previous title when GitHub rejects the update', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 18, title: 'Original title' }),
    )
    updatePullRequestTitleMock.mockRejectedValueOnce(new Error('Resource not accessible by integration'))
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 18)

    await expect(store.editPRTitle('Denied title')).rejects.toThrow('Resource not accessible')
    expect(store.pr?.title).toBe('Original title')
  })
})

describe('useReviewStore changePRBase', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    updatePullRequestBaseMock.mockClear()
  })

  it('updates the base branch locally in demo mode without calling GitHub', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    await store.changePRBase('  develop  ')

    expect(store.pr?.baseRefName).toBe('develop')
    expect(updatePullRequestBaseMock).not.toHaveBeenCalled()
  })

  it('calls GitHub, updates recent PRs, and reloads the PR against the new base', async () => {
    const initial = makePR({
      id: 'PR_node_base_1',
      owner: 'acme',
      repo: 'stroll',
      number: 25,
      baseRefName: 'main',
      headRefName: 'feat/retarget',
      baseRefOid: 'old-base',
    })
    const reloaded = makePR({
      id: 'PR_node_base_1',
      owner: 'acme',
      repo: 'stroll',
      number: 25,
      baseRefName: 'develop',
      headRefName: 'feat/retarget',
      baseRefOid: 'new-base',
    })
    fetchPullRequestMock.mockResolvedValueOnce(initial).mockResolvedValueOnce(reloaded)
    updatePullRequestBaseMock.mockResolvedValueOnce('develop')

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 25)

    await store.changePRBase('develop')

    expect(updatePullRequestBaseMock).toHaveBeenCalledWith(
      'ghp_test_token',
      'PR_node_base_1',
      'develop',
    )
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(2)
    expect(store.pr?.baseRefName).toBe('develop')
    expect(store.pr?.baseRefOid).toBe('new-base')
    expect(store.recentPRs.find((r) => r.summary.number === 25)?.summary.baseRefName).toBe(
      'develop',
    )
  })

  it('skips calling GitHub when the base branch is unchanged', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 26, baseRefName: 'main' }),
    )
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 26)

    await store.changePRBase('  main  ')

    expect(updatePullRequestBaseMock).not.toHaveBeenCalled()
    expect(fetchPullRequestMock).toHaveBeenCalledTimes(1)
  })

  it('rejects changing base on closed PRs or matching head branch in the same repo', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({
        owner: 'acme',
        repo: 'stroll',
        number: 27,
        state: 'CLOSED',
        baseRefName: 'main',
      }),
    )
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 27)

    await expect(store.changePRBase('develop')).rejects.toThrow('open pull requests')
    expect(updatePullRequestBaseMock).not.toHaveBeenCalled()

    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({
        owner: 'acme',
        repo: 'stroll',
        number: 28,
        state: 'OPEN',
        baseRefName: 'main',
        headRefName: 'feat/same',
        isCrossRepository: false,
      }),
    )
    await store.loadPRByRepo('acme', 'stroll', 28)

    await expect(store.changePRBase('feat/same')).rejects.toThrow('cannot match the head branch')
    expect(updatePullRequestBaseMock).not.toHaveBeenCalled()
  })

  it('keeps the previous base branch when GitHub rejects the update', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({ owner: 'acme', repo: 'stroll', number: 29, baseRefName: 'main' }),
    )
    updatePullRequestBaseMock.mockRejectedValueOnce(new Error('Base ref does not exist'))
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 29)

    await expect(store.changePRBase('missing')).rejects.toThrow('Base ref does not exist')
    expect(store.pr?.baseRefName).toBe('main')
  })
})

describe('useReviewStore tour start state', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
  })

  function otherDirection(dir: string): 'top-down' | 'bottom-up' {
    return dir === 'bottom-up' ? 'top-down' : 'bottom-up'
  }

  it('stays on the first step when the direction changes before the tour starts', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    expect(store.tourStarted).toBe(false)

    await store.setTourDirection(otherDirection(store.tourDirection))
    expect(store.currentStepIndex).toBe(0)
    expect(store.tourStarted).toBe(false)

    await store.setTourDirection(otherDirection(store.tourDirection))
    expect(store.currentStepIndex).toBe(0)
    expect(store.tourStarted).toBe(false)
  })

  it('stays on the first step when steps are reordered before the tour starts', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    const lastPath = store.tourSteps[store.tourSteps.length - 1].file.path

    store.togglePinStep(lastPath)
    expect(store.currentStepIndex).toBe(0)
    store.moveStep(store.tourSteps[0].file.path, 1)
    expect(store.currentStepIndex).toBe(0)
    store.toggleHideStep(store.tourSteps[0].file.path)
    expect(store.currentStepIndex).toBe(0)
    store.resetTourCustomization()
    expect(store.currentStepIndex).toBe(0)
    expect(store.tourStarted).toBe(false)
  })

  it('keeps following the active file across direction changes once the tour has started', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    store.startTour()
    expect(store.tourStarted).toBe(true)

    const activePath = store.tourSteps[0].file.path
    store.openOverview()
    await store.setTourDirection(otherDirection(store.tourDirection))
    expect(store.tourStarted).toBe(true)
    expect(store.tourSteps[store.currentStepIndex].file.path).toBe(activePath)
  })

  it('resets the started state when a PR is activated again', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    store.startTour()
    store.backToInbox()
    await store.loadMockPR()
    expect(store.tourStarted).toBe(false)
  })

  it('sets focusedLine and switches to the target step via goToFileLine', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    const targetPath = store.tourSteps[2].file.path

    store.goToFileLine(targetPath, 42)
    expect(store.activeView).toBe('step')
    expect(store.currentStepIndex).toBe(2)
    expect(store.focusedLine).toEqual({ path: targetPath, line: 42 })
  })

  it('orders navigable unresolved threads by tour order and steps across files with wrap-around', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    // Mock PR has 3 threads: 2 on files in the tour (docs/webhooks.md precedes rateLimiter.ts
    // in bottom-up tour order) + 1 orphaned (src/legacy/oldDispatcher.ts)
    expect(store.orderedUnresolvedThreads.map((t) => t.id)).toEqual([
      'thread-mock-docs',
      'thread-mock-1',
    ])
    expect(store.activeUnresolvedThreadIndex).toBe(-1)

    // Stepping forward from Overview lands on first navigable unresolved thread
    store.nextUnresolvedThread()
    expect(store.activeView).toBe('step')
    expect(store.currentStep?.file.path).toBe('docs/webhooks.md')
    expect(store.activeThreadId).toBe('thread-mock-docs')
    expect(store.activeUnresolvedThreadIndex).toBe(0)
    expect(store.focusedLine).toEqual({
      path: 'docs/webhooks.md',
      line: 13,
      side: 'RIGHT',
    })

    // Next advances to second unresolved thread in another file
    store.nextUnresolvedThread()
    expect(store.currentStep?.file.path).toBe('src/services/rateLimiter.ts')
    expect(store.activeThreadId).toBe('thread-mock-1')
    expect(store.activeUnresolvedThreadIndex).toBe(1)

    // Next wraps around to the first unresolved thread
    store.nextUnresolvedThread()
    expect(store.activeThreadId).toBe('thread-mock-docs')
    expect(store.activeUnresolvedThreadIndex).toBe(0)

    // Prev wraps backwards to the last unresolved thread
    store.prevUnresolvedThread()
    expect(store.activeThreadId).toBe('thread-mock-1')
    expect(store.activeUnresolvedThreadIndex).toBe(1)

    // Pullout state helpers
    expect(store.commentPulloutOpen).toBe(false)
    expect(store.commentPulloutScope).toBe('file')
    store.openCommentPullout('pr')
    expect(store.commentPulloutOpen).toBe(true)
    expect(store.commentPulloutScope).toBe('pr')
    store.toggleCommentPullout()
    expect(store.commentPulloutOpen).toBe(false)
  })

  it('initializes ignoreWhitespace from settings.ignoreWhitespaceDefault and clears cache', async () => {
    const settings = useSettingsStore()
    await settings.init()
    await settings.setIgnoreWhitespaceDefault(true)

    const store = useReviewStore()
    await store.loadMockPR()
    expect(store.ignoreWhitespace).toBe(true)

    const path = store.tourSteps[0].file.path
    await store.toggleReviewed(path)
    await store.addDraftComment(path, 3, 'RIGHT', 'test draft')
    expect(store.reviewedCount).toBe(1)
    expect(store.draftComments.length).toBe(1)

    await store.clearAllCachedReviewData()
    expect(store.reviewedCount).toBe(0)
    expect(store.draftComments).toEqual([])
  })
})

describe('useReviewStore reviewers management', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    requestPullRequestReviewersMock.mockClear()
    removePullRequestReviewersMock.mockClear()
  })

  it('re-requests a review and removes user or team reviewers in mock mode', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    await store.addReviewer('marcus-chen')
    const reRequested = store.pr?.requestedReviewers.find((r) => r.login === 'marcus-chen')
    expect(reRequested).toEqual({
      type: 'user',
      login: 'marcus-chen',
      avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4',
    })

    await store.removeReviewer('platform-reliability', true)
    expect(
      store.pr?.requestedReviewers.some(
        (r) => r.type === 'team' && r.login === 'platform-reliability',
      ),
    ).toBe(false)

    await store.removeReviewer('priya-nair', false)
    expect(store.pr?.requestedReviewers.some((r) => r.login === 'priya-nair')).toBe(false)
  })

  it('calls GitHub API with reviewers or team_reviewers when removing a reviewer', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({
        owner: 'acme',
        repo: 'stroll',
        number: 12,
        requestedReviewers: [
          { type: 'user', login: 'alice', avatarUrl: '' },
          { type: 'team', login: 'core-team', name: 'Core Team', avatarUrl: '' },
        ],
      }),
    )
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 12)

    await store.removeReviewer('alice', false)
    expect(removePullRequestReviewersMock).toHaveBeenCalledWith(
      'ghp_test_token',
      'acme',
      'stroll',
      12,
      ['alice'],
      [],
    )

    await store.removeReviewer('core-team', true)
    expect(removePullRequestReviewersMock).toHaveBeenCalledWith(
      'ghp_test_token',
      'acme',
      'stroll',
      12,
      [],
      ['core-team'],
    )
    expect(store.pr?.requestedReviewers).toEqual([])
  })
})

describe('useReviewStore assignees management', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    addPullRequestAssigneesMock.mockClear()
    removePullRequestAssigneesMock.mockClear()
  })

  it('adds and removes assignees in mock mode, including the PR author', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    const candidates = await store.searchAssigneeCandidates('')
    expect(candidates.some((c) => c.login === 'elena-rostova')).toBe(false)

    await store.removeAssignee('elena-rostova')
    expect(store.pr?.assignees?.some((u) => u.login === 'elena-rostova')).toBe(false)

    await store.addAssignee('elena-rostova')
    expect(store.pr?.assignees?.some((u) => u.login === 'elena-rostova')).toBe(true)
  })

  it('calls GitHub API when adding and removing assignees', async () => {
    fetchPullRequestMock.mockResolvedValueOnce(
      makePR({
        owner: 'acme',
        repo: 'stroll',
        number: 15,
        assignees: [{ login: 'alice', avatarUrl: '' }],
      }),
    )
    addPullRequestAssigneesMock.mockResolvedValueOnce([
      { login: 'alice', avatarUrl: '' },
      { login: 'bob', avatarUrl: '' },
    ])
    removePullRequestAssigneesMock.mockResolvedValueOnce([{ login: 'bob', avatarUrl: '' }])

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 15)

    await store.addAssignee('bob')
    expect(addPullRequestAssigneesMock).toHaveBeenCalledWith(
      'ghp_test_token',
      'acme',
      'stroll',
      15,
      ['bob'],
    )
    expect(store.pr?.assignees?.map((u) => u.login)).toEqual(['alice', 'bob'])

    await store.removeAssignee('alice')
    expect(removePullRequestAssigneesMock).toHaveBeenCalledWith(
      'ghp_test_token',
      'acme',
      'stroll',
      15,
      ['alice'],
    )
    expect(store.pr?.assignees?.map((u) => u.login)).toEqual(['bob'])
  })
})

describe('useReviewStore recent PRs & inbox progress', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
  })

  it('records non-mock PRs in recentPRs, supports pinning/removing, and reports local progress', async () => {
    const auth = useAuthStore()
    auth.pat = 'ghp_test'
    const pr = makePR({ owner: 'acme', repo: 'stroll', number: 99, title: 'Recent PR' })
    fetchPullRequestMock.mockResolvedValueOnce(pr)

    const store = useReviewStore()
    await store.init()
    expect(store.recentPRs).toEqual([])

    const loaded = await store.loadPRByRepo('acme', 'stroll', 99)
    expect(loaded).toBe(true)
    expect(store.recentPRs).toHaveLength(1)
    expect(store.recentPRs[0].summary.number).toBe(99)
    expect(store.recentPRs[0].pinned).toBe(false)

    await store.togglePinRecentPR(store.recentPRs[0].summary)
    expect(store.recentPRs[0].pinned).toBe(true)
    expect((await loadRecentPRs())[0].pinned).toBe(true)

    await store.addDraftComment(pr.files[0].path, 1, 'RIGHT', 'Nit: rename variable')
    await store.toggleReviewed(pr.files[0].path)

    const progress = await loadAllPRProgress()
    expect(progress['acme/stroll#99']).toEqual({ draftCount: 1, reviewedCount: 1 })

    await store.removeRecentPR(store.recentPRs[0].summary)
    expect(store.recentPRs).toEqual([])
  })
})

describe('useReviewStore navigation and customization', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('nextUnreviewedStep skips reviewed steps and wraps around', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    store.goToStep(0)

    const first = store.tourSteps[0].file.path
    const second = store.tourSteps[1].file.path
    const third = store.tourSteps[2].file.path

    await store.toggleReviewed(second)
    expect(store.hasUnreviewedSteps).toBe(true)

    // From step 0, next unreviewed should skip step 1 (reviewed) and land on step 2.
    store.nextUnreviewedStep()
    expect(store.activeView).toBe('step')
    expect(store.currentStep?.file.path).toBe(third)

    // Mark remaining steps after third as reviewed, then wrap to step 0 (first).
    for (let i = 2; i < store.tourSteps.length; i++) {
      await store.toggleReviewed(store.tourSteps[i].file.path)
    }
    store.nextUnreviewedStep()
    expect(store.currentStep?.file.path).toBe(first)

    // Mark first reviewed too -> hasUnreviewedSteps becomes false.
    await store.toggleReviewed(first)
    expect(store.hasUnreviewedSteps).toBe(false)
  })

  it('hideGeneratedSteps hides generated files from the tour', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    if (store.pr) {
      store.pr.files[0].isGenerated = true
    }
    const genPath = store.pr!.files[0].path
    expect(store.tourSteps.some((s) => s.file.path === genPath)).toBe(true)

    store.hideGeneratedSteps()
    expect(store.hiddenPaths.has(genPath)).toBe(true)
    expect(store.tourSteps.some((s) => s.file.path === genPath)).toBe(false)
  })
})

describe('useReviewStore incremental re-review (since last review)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    fetchPullRequestMock.mockReset()
    fetchCompareDiffFilesMock.mockReset()
    setFileViewedStateMock.mockClear()
    createPendingReviewMock.mockClear()
    submitReviewMock.mockClear()
  })

  it('records headRefOid on first review, detects newer headRefOid on refresh, and filters since-last-review', async () => {
    const prV1 = makePR({ owner: 'acme', repo: 'stroll', number: 42, headRefOid: 'sha_v1' })
    fetchPullRequestMock.mockResolvedValueOnce(prV1)
    useAuthStore().pat = 'ghp_test_token'
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 42)

    expect(store.lastReviewedCommitOid).toBeNull()

    // Marking a file reviewed records sha_v1 as the reviewed baseline
    await store.toggleReviewed(prV1.files[0].path)
    expect(store.recordedLastReviewedSha).toBe('sha_v1')
    expect(await loadLastReviewedSha('acme/stroll#42')).toBe('sha_v1')
    // Same headRefOid -> nothing new since last review
    expect(store.lastReviewedCommitOid).toBeNull()

    // Author pushes new commits -> refresh loads sha_v2
    const prV2 = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 42,
      headRefOid: 'sha_v2',
      files: [
        ...prV1.files,
        {
          path: 'src/fix.ts',
          status: 'added',
          language: 'typescript',
          additions: 5,
          deletions: 0,
          patch: '@@ -0,0 +1,5 @@\n+export const fix = true',
          baseContent: null,
          headContent: 'export const fix = true',
        },
      ],
    })
    fetchPullRequestMock.mockResolvedValueOnce(prV2)
    await store.refreshCurrentPR()

    expect(store.lastReviewedCommitOid).toBe('sha_v1')

    // Filtering to since-last-review compares sha_v1..sha_v2
    const compareFiles = [prV2.files[prV2.files.length - 1]]
    fetchCompareDiffFilesMock.mockResolvedValueOnce(compareFiles)
    await store.setCommitFilter('since-last-review')

    expect(fetchCompareDiffFilesMock).toHaveBeenCalledWith(
      'ghp_test_token',
      'acme',
      'stroll',
      'sha_v1',
      'sha_v2',
    )
    expect(store.commitFilter).toBe('since-last-review')
    expect(store.tourSteps.map((s) => s.file.path)).toEqual(['src/fix.ts'])
    expect(store.sinceLastReviewPaths).toEqual(new Set(['src/fix.ts']))

    // Submitting a review updates baseline to sha_v2 and clears active since-last-review filter
    const ok = await store.submitCompleteReview('APPROVE', 'LGTM')
    expect(ok).toBe(true)
    expect(store.recordedLastReviewedSha).toBe('sha_v2')
    expect(await loadLastReviewedSha('acme/stroll#42')).toBe('sha_v2')
    expect(store.lastReviewedCommitOid).toBeNull()
    expect(store.commitFilter).toBe('all')
    expect(store.sinceLastReviewPaths).toBeNull()
  })

  it('filters out merge/rebase noise in since-last-review delta and uses review commitOid after rebase', async () => {
    useAuthStore().pat = 'ghp_test_token'
    useAuthStore().viewer = { login: 'reviewer', avatarUrl: '' }

    const pr = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 99,
      headRefOid: 'sha_rebased',
      commits: [
        {
          oid: 'sha_rebased',
          shortOid: 'sha_reb',
          messageHeadline: 'feat: rebased commit',
          authorName: 'Author',
          committedDate: '2026-12-05T12:00:00Z',
        },
      ],
      reviews: [
        {
          id: 'rev_1',
          author: { login: 'reviewer', avatarUrl: '' },
          state: 'CHANGES_REQUESTED',
          body: 'Please fix',
          submittedAt: '2026-12-01T12:00:00Z',
          commitOid: 'sha_old_before_rebase',
        },
      ],
    })
    fetchPullRequestMock.mockResolvedValueOnce(pr)
    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 99)

    // Even though all commits in pr.commits have newer committedDate after rebase,
    // review.commitOid identifies the pre-rebase reviewed SHA.
    expect(store.lastReviewedCommitOid).toBe('sha_old_before_rebase')

    const prFile = pr.files[0]!
    fetchCompareDiffFilesMock.mockResolvedValueOnce([
      {
        ...prFile,
        additions: 2,
        deletions: 0,
        patch: `${prFile.patch}\n@@ -90,1 +90,2 @@\n upstream\n+mainNoise`,
      },
      {
        path: 'src/upstream-only.ts',
        status: 'modified',
        language: 'typescript',
        additions: 4,
        deletions: 1,
        patch: '@@ -1,1 +1,4 @@\n+upstream change',
        baseContent: null,
        headContent: null,
      },
    ])

    await store.setCommitFilter('since-last-review')
    expect(store.tourSteps.map((s) => s.file.path)).toEqual([prFile.path])
    expect(store.sinceLastReviewDeltaFiles[prFile.path]?.patch).not.toContain('mainNoise')
    expect(store.sinceLastReviewDeltaFiles['src/upstream-only.ts']).toBeUndefined()
  })

  it('clears recordedLastReviewedSha when clearAllCachedReviewData is called', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    await store.toggleReviewed(store.tourSteps[0].file.path)
    expect(store.recordedLastReviewedSha).toBe(store.pr?.headRefOid)

    await store.clearAllCachedReviewData()
    expect(store.recordedLastReviewedSha).toBeNull()
    expect(await loadLastReviewedSha(store.prKey)).toBeNull()
  })

  it('toggles non-persisted zenMode without overwriting sidebarOpen or showShortcutsBar', async () => {
    const store = useReviewStore()
    const settings = useSettingsStore()
    await store.loadMockPR()

    expect(store.zenMode).toBe(false)
    store.sidebarOpen = false
    settings.showShortcutsBar = false

    store.toggleZenMode()
    expect(store.zenMode).toBe(true)
    expect(store.sidebarOpen).toBe(false)
    expect(settings.showShortcutsBar).toBe(false)

    store.toggleZenMode(false)
    expect(store.zenMode).toBe(false)
    expect(store.sidebarOpen).toBe(false)
    expect(settings.showShortcutsBar).toBe(false)

    // Preserves true states as well and resets on backToInbox
    store.sidebarOpen = true
    settings.showShortcutsBar = true
    store.toggleZenMode(true)
    expect(store.zenMode).toBe(true)
    expect(store.sidebarOpen).toBe(true)
    expect(settings.showShortcutsBar).toBe(true)

    // Non-persisted across fresh Pinia / store init
    setActivePinia(createPinia())
    const freshStore = useReviewStore()
    await freshStore.init()
    expect(freshStore.zenMode).toBe(false)

    freshStore.toggleZenMode(true)
    freshStore.backToInbox()
    expect(freshStore.zenMode).toBe(false)
  })

  it('signals completion and shows the banner only when marking the final unreviewed step', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    expect(store.tourSteps.length).toBeGreaterThan(1)
    expect(store.showTourCompleteBanner).toBe(false)

    // Mark all steps except the last one
    for (let i = 0; i < store.tourSteps.length - 1; i++) {
      await store.toggleReviewed(store.tourSteps[i].file.path)
      expect(store.showTourCompleteBanner).toBe(false)
      expect(store.tourCompletionSequence).toBe(0)
    }

    // Mark the final unreviewed step reviewed
    const lastPath = store.tourSteps[store.tourSteps.length - 1].file.path
    await store.toggleReviewed(lastPath)
    expect(store.showTourCompleteBanner).toBe(true)
    expect(store.tourCompletionSequence).toBe(1)

    // Unmarking a step hides the banner
    await store.toggleReviewed(store.tourSteps[0].file.path)
    expect(store.showTourCompleteBanner).toBe(false)
    expect(store.tourCompletionSequence).toBe(1)

    // Re-marking that remaining step shows the banner again
    await store.toggleReviewed(store.tourSteps[0].file.path)
    expect(store.showTourCompleteBanner).toBe(true)
    expect(store.tourCompletionSequence).toBe(2)

    // Dismissing hides the banner
    store.dismissTourCompleteBanner()
    expect(store.showTourCompleteBanner).toBe(false)
  })

  it('hides the tour complete banner when opening the finish review modal or reloading a PR', async () => {
    const store = useReviewStore()
    await store.loadMockPR()

    for (const step of store.tourSteps) {
      await store.toggleReviewed(step.file.path)
    }
    expect(store.showTourCompleteBanner).toBe(true)

    store.openFinishReview()
    expect(store.showTourCompleteBanner).toBe(false)
    expect(store.showFinishModal).toBe(true)

    // Reloading a PR also resets banner state
    store.showFinishModal = false
    await store.loadMockPR()
    expect(store.isTourComplete).toBe(true)
    expect(store.tourCompletionSequence).toBe(0)
    expect(store.showTourCompleteBanner).toBe(false)
  })

  it('refreshes the PR inbox immediately on backToInbox when authenticated and idle', () => {
    const auth = useAuthStore()
    const refreshSpy = vi.spyOn(auth, 'refreshRequestedPRs').mockResolvedValue(true)
    const store = useReviewStore()

    // Unauthenticated: does not refresh
    store.backToInbox()
    expect(store.screen).toBe('inbox')
    expect(refreshSpy).not.toHaveBeenCalled()

    // Authenticated & already loading: does not trigger a duplicate refresh
    auth.pat = 'ghp_test_token'
    auth.viewer = { login: 'octocat', avatarUrl: '' }
    auth.isLoading = true
    store.backToInbox()
    expect(refreshSpy).not.toHaveBeenCalled()

    // Authenticated & idle: triggers an immediate inbox refresh
    auth.isLoading = false
    store.backToInbox()
    expect(refreshSpy).toHaveBeenCalledTimes(1)
  })

  it('persists and restores per-PR reading position, customizations, and scrollTop across switches', async () => {
    const prA = makePR({ owner: 'acme', repo: 'stroll', number: 101 })
    const prB = makePR({ owner: 'acme', repo: 'stroll', number: 102 })
    fetchPullRequestMock.mockResolvedValueOnce(prA).mockResolvedValueOnce(prB)

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 101)

    const targetPath = store.tourSteps[2].file.path
    const pinnedPath = store.tourSteps[4].file.path
    store.goToFile(targetPath)
    store.togglePinStep(pinnedPath)
    store.setStepScrollTop(targetPath, 420)
    expect(store.activeView).toBe('step')
    expect(store.currentStep?.file.path).toBe(targetPath)

    store.backToInbox()
    expect(store.screen).toBe('inbox')

    // Switch to another PR
    await store.loadPRByRepo('acme', 'stroll', 102)
    expect(store.prKey).toBe('acme/stroll#102')
    expect(store.activeView).toBe('overview')

    // Switch back to PR 101 using preferCache: should not re-fetch and should restore position
    const fetchCallsBefore = fetchPullRequestMock.mock.calls.length
    await store.loadPRByRepo('acme', 'stroll', 101, { preferCache: true })
    expect(fetchPullRequestMock.mock.calls.length).toBe(fetchCallsBefore)
    expect(store.activeView).toBe('step')
    expect(store.tourStarted).toBe(true)
    expect(store.currentStep?.file.path).toBe(targetPath)
    expect(store.pinnedPaths.has(pinnedPath)).toBe(true)
    expect(store.getStepScrollTop(targetPath)).toBe(420)

    // Even in a fresh Pinia store (cold restart, no in-memory cache), storage restores position
    setActivePinia(createPinia())
    useAuthStore().pat = 'ghp_test_token'
    fetchPullRequestMock.mockResolvedValueOnce(prA)
    const freshStore = useReviewStore()
    await freshStore.loadPRByRepo('acme', 'stroll', 101)
    expect(freshStore.activeView).toBe('step')
    expect(freshStore.currentStep?.file.path).toBe(targetPath)
    expect(freshStore.pinnedPaths.has(pinnedPath)).toBe(true)
    expect(freshStore.getStepScrollTop(targetPath)).toBe(420)
  })

  it('resumes the active PR from inbox with resumeActivePR', async () => {
    const store = useReviewStore()
    await store.loadMockPR()
    store.goToStep(2)
    const activePath = store.currentStep?.file.path

    store.backToInbox()
    expect(store.screen).toBe('inbox')
    expect(store.resumeActivePR()).toBe(true)
    expect(store.screen).toBe('review')
    expect(store.activeView).toBe('step')
    expect(store.currentStep?.file.path).toBe(activePath)
  })

  it('persists PR data to disk cache across cold restarts and clears it on clearAllCachedReviewData', async () => {
    diskPRCacheMap.clear()
    saveDiskPRCacheMock.mockClear()
    loadDiskPRCacheMock.mockClear()
    listDiskPRCacheKeysMock.mockClear()
    clearDiskPRCacheMock.mockClear()
    fetchPRHeadPulseMock.mockReset()

    const pr = makePR({ owner: 'acme', repo: 'stroll', number: 202 })
    fetchPullRequestMock.mockResolvedValueOnce(pr)
    fetchPRHeadPulseMock.mockResolvedValue({
      headRefOid: pr.headRefOid,
      updatedAt: pr.updatedAt,
      commentCount: pr.issueComments.length,
      threadCount: pr.threads.length,
    })

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 202)
    expect(saveDiskPRCacheMock).toHaveBeenCalledWith(pr)

    const targetPath = store.tourSteps[1].file.path
    store.goToFile(targetPath)
    expect(store.activeView).toBe('step')

    // Simulate cold restart with a fresh Pinia instance (empty in-memory prCache)
    setActivePinia(createPinia())
    useAuthStore().pat = 'ghp_test_token'
    const freshStore = useReviewStore()
    await freshStore.init()
    expect(listDiskPRCacheKeysMock).toHaveBeenCalled()
    expect(freshStore.hasCachedPR('acme/stroll#202')).toBe(true)

    const fetchCallsBefore = fetchPullRequestMock.mock.calls.length
    const loaded = await freshStore.loadPRByRepo('acme', 'stroll', 202, { preferCache: true })
    expect(loaded).toBe(true)
    expect(loadDiskPRCacheMock).toHaveBeenCalledWith('acme', 'stroll', 202)
    expect(fetchPullRequestMock.mock.calls.length).toBe(fetchCallsBefore)
    expect(freshStore.activeView).toBe('step')
    expect(freshStore.currentStep?.file.path).toBe(targetPath)
    expect(fetchPRHeadPulseMock).toHaveBeenCalled()

    await freshStore.clearAllCachedReviewData()
    expect(clearDiskPRCacheMock).toHaveBeenCalled()
    expect(freshStore.hasCachedPR('acme/stroll#202')).toBe(false)
  })

  it('tracks open PR tabs, supports background tabs, switching, and closing', async () => {
    const store = useReviewStore()
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const pr101 = {
      ...structuredClone(MOCK_PR),
      owner: 'acme',
      repo: 'stroll',
      number: 101,
      title: 'PR 101',
      isMock: false,
    }
    const pr202 = {
      ...structuredClone(MOCK_PR),
      owner: 'acme',
      repo: 'stroll',
      number: 202,
      title: 'PR 202',
      isMock: false,
    }

    fetchPullRequestMock.mockResolvedValueOnce(pr101)
    await store.loadPRByRepo('acme', 'stroll', 101)
    expect(store.openTabs.map((t) => t.key)).toEqual(['acme/stroll#101'])
    store.goToStep(1)

    store.openPRInBackgroundTab({
      id: 'pr-202',
      owner: 'acme',
      repo: 'stroll',
      number: 202,
      title: 'PR 202',
      url: 'https://github.com/acme/stroll/pull/202',
      author: { login: 'alice', avatarUrl: '' },
      updatedAt: '2026-01-01T00:00:00Z',
      additions: 10,
      deletions: 2,
      changedFiles: 3,
      isDraft: false,
      reviewDecision: null,
      ciState: 'SUCCESS',
      totalCommentsCount: 0,
      headRefName: 'feat/202',
      isCrossRepository: false,
    })
    expect(store.openTabs.map((t) => t.key)).toEqual(['acme/stroll#101', 'acme/stroll#202'])
    expect(store.prKey).toBe('acme/stroll#101')

    fetchPullRequestMock.mockResolvedValueOnce(pr202)
    await store.switchToTab('acme/stroll#202')
    expect(store.prKey).toBe('acme/stroll#202')

    // Switch back to 101 from cache and preserve reading position
    await store.switchToTab('acme/stroll#101')
    expect(store.prKey).toBe('acme/stroll#101')
    expect(store.activeView).toBe('step')
    expect(store.currentStepIndex).toBe(1)

    // Close active tab -> switches to remaining tab
    await store.closeTab('acme/stroll#101')
    expect(store.openTabs.map((t) => t.key)).toEqual(['acme/stroll#202'])
    expect(store.prKey).toBe('acme/stroll#202')

    // Close last tab -> returns to inbox
    await store.closeTab('acme/stroll#202')
    expect(store.openTabs).toEqual([])
    expect(store.screen).toBe('inbox')
  })

  it('toggles inboxPeekOpen state', () => {
    const store = useReviewStore()
    expect(store.inboxPeekOpen).toBe(false)
    store.toggleInboxPeek()
    expect(store.inboxPeekOpen).toBe(true)
    store.toggleInboxPeek(false)
    expect(store.inboxPeekOpen).toBe(false)
  })

  it('refreshes the PR inbox when opening inbox peek while authenticated and idle', () => {
    const auth = useAuthStore()
    const refreshSpy = vi.spyOn(auth, 'refreshRequestedPRs').mockResolvedValue(true)
    const store = useReviewStore()

    // Unauthenticated: does not refresh
    store.toggleInboxPeek(true)
    expect(store.inboxPeekOpen).toBe(true)
    expect(refreshSpy).not.toHaveBeenCalled()
    store.toggleInboxPeek(false)

    // Authenticated & already loading: does not trigger a duplicate refresh
    auth.pat = 'ghp_test_token'
    auth.viewer = { login: 'octocat', avatarUrl: '' }
    auth.isLoading = true
    store.toggleInboxPeek(true)
    expect(refreshSpy).not.toHaveBeenCalled()
    store.toggleInboxPeek(false)

    // Authenticated & idle: triggers refresh when opening
    auth.isLoading = false
    store.toggleInboxPeek()
    expect(store.inboxPeekOpen).toBe(true)
    expect(refreshSpy).toHaveBeenCalledTimes(1)

    // Calling toggleInboxPeek(true) while already open does not re-trigger refresh
    store.toggleInboxPeek(true)
    expect(refreshSpy).toHaveBeenCalledTimes(1)

    // Closing does not trigger refresh
    store.toggleInboxPeek(false)
    expect(store.inboxPeekOpen).toBe(false)
    expect(refreshSpy).toHaveBeenCalledTimes(1)
  })

  it('persists reviewed state into memory and disk PR caches across PR switches and cold restarts', async () => {
    diskPRCacheMap.clear()
    saveDiskPRCacheMock.mockClear()
    loadDiskPRCacheMock.mockClear()
    setFileViewedStateMock.mockClear()
    fetchPRHeadPulseMock.mockReset()

    const pr1 = makePR({ owner: 'acme', repo: 'stroll', number: 301 })
    for (const file of pr1.files) {
      file.viewerViewedState = 'UNVIEWED'
    }
    pr1.files[0].viewerViewedState = 'VIEWED'

    const pr2 = makePR({ owner: 'acme', repo: 'stroll', number: 302 })
    for (const file of pr2.files) {
      file.viewerViewedState = 'UNVIEWED'
    }

    fetchPullRequestMock.mockResolvedValueOnce(pr1).mockResolvedValueOnce(pr2)
    fetchPRHeadPulseMock.mockResolvedValue({
      headRefOid: pr1.headRefOid,
      updatedAt: pr1.updatedAt,
      commentCount: pr1.issueComments.length,
      threadCount: pr1.threads.length,
    })

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 301)

    const newlyReviewedPath = pr1.files[1].path
    const anotherReviewedPath = pr1.files[2].path
    const unmarkedPath = pr1.files[0].path

    await store.toggleReviewed(newlyReviewedPath)
    await store.toggleReviewed(anotherReviewedPath)
    await store.toggleReviewed(unmarkedPath)

    expect(store.isStepReviewed(newlyReviewedPath)).toBe(true)
    expect(store.isStepReviewed(anotherReviewedPath)).toBe(true)
    expect(store.isStepReviewed(unmarkedPath)).toBe(false)

    // Switch to another PR, then switch back via in-memory cache
    await store.loadPRByRepo('acme', 'stroll', 302)
    expect(store.prKey).toBe('acme/stroll#302')

    const fetchCallsBefore = fetchPullRequestMock.mock.calls.length
    await store.loadPRByRepo('acme', 'stroll', 301, { preferCache: true })
    expect(fetchPullRequestMock.mock.calls.length).toBe(fetchCallsBefore)
    expect(store.isStepReviewed(newlyReviewedPath)).toBe(true)
    expect(store.isStepReviewed(anotherReviewedPath)).toBe(true)
    expect(store.isStepReviewed(unmarkedPath)).toBe(false)

    // Cold restart: load from disk cache and verify reviewed state persisted
    setActivePinia(createPinia())
    useAuthStore().pat = 'ghp_test_token'
    const freshStore = useReviewStore()
    await freshStore.init()

    const loaded = await freshStore.loadPRByRepo('acme', 'stroll', 301, { preferCache: true })
    expect(loaded).toBe(true)
    expect(freshStore.isStepReviewed(newlyReviewedPath)).toBe(true)
    expect(freshStore.isStepReviewed(anotherReviewedPath)).toBe(true)
    expect(freshStore.isStepReviewed(unmarkedPath)).toBe(false)
  })

  it('syncs PR mutations (description, reviewers) to memory and disk caches', async () => {
    diskPRCacheMap.clear()
    saveDiskPRCacheMock.mockClear()

    const pr1 = makePR({ owner: 'acme', repo: 'stroll', number: 401 })
    const pr2 = makePR({ owner: 'acme', repo: 'stroll', number: 402 })

    fetchPullRequestMock.mockResolvedValueOnce(pr1).mockResolvedValueOnce(pr2)
    fetchPRHeadPulseMock.mockResolvedValue({
      headRefOid: pr1.headRefOid,
      updatedAt: pr1.updatedAt,
      commentCount: pr1.issueComments.length,
      threadCount: pr1.threads.length,
    })

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const store = useReviewStore()
    await store.loadPRByRepo('acme', 'stroll', 401)

    await store.editPRDescription('Updated cached description')
    await store.addReviewer('bob')

    // Switch to another PR, then back via in-memory cache
    await store.loadPRByRepo('acme', 'stroll', 402)
    await store.loadPRByRepo('acme', 'stroll', 401, { preferCache: true })

    expect(store.pr?.body).toBe('Updated cached description')
    expect(store.pr?.requestedReviewers.some((r) => r.login === 'bob')).toBe(true)

    // Cold restart: load from disk cache
    setActivePinia(createPinia())
    useAuthStore().pat = 'ghp_test_token'
    const freshStore = useReviewStore()
    await freshStore.init()

    const loaded = await freshStore.loadPRByRepo('acme', 'stroll', 401, { preferCache: true })
    expect(loaded).toBe(true)
    expect(freshStore.pr?.body).toBe('Updated cached description')
    expect(freshStore.pr?.requestedReviewers.some((r) => r.login === 'bob')).toBe(true)
  })

  it('does not switch back to the previous PR when a background refresh finishes after switching tabs', async () => {
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()

    const pr101 = makePR({ owner: 'acme', repo: 'stroll', number: 101, title: 'PR 101' })
    const pr202 = makePR({ owner: 'acme', repo: 'stroll', number: 202, title: 'PR 202' })

    fetchPullRequestMock.mockResolvedValueOnce(pr101)
    await store.loadPRByRepo('acme', 'stroll', 101)
    fetchPullRequestMock.mockResolvedValueOnce(pr202)
    await store.loadPRByRepo('acme', 'stroll', 202)

    // Switch back to 101 and start refreshing it
    await store.switchToTab('acme/stroll#101')
    expect(store.prKey).toBe('acme/stroll#101')

    let resolveRefresh!: (data: PullRequestData) => void
    fetchPullRequestMock.mockImplementationOnce(
      () =>
        new Promise<PullRequestData>((resolve) => {
          resolveRefresh = resolve
        }),
    )

    const refreshPromise = store.refreshCurrentPR()
    expect(store.isRefreshingPR).toBe(true)

    // Switch to 202 while 101's refresh is still in flight
    await store.switchToTab('acme/stroll#202')
    expect(store.prKey).toBe('acme/stroll#202')
    expect(store.isRefreshingPR).toBe(false)

    // Complete 101's refresh in the background
    const refreshed101 = makePR({
      owner: 'acme',
      repo: 'stroll',
      number: 101,
      title: 'PR 101 Updated',
      headRefOid: 'new_sha_101',
    })
    resolveRefresh(refreshed101)
    const ok = await refreshPromise
    expect(ok).toBe(true)

    // Active PR must stay on 202
    expect(store.prKey).toBe('acme/stroll#202')
    expect(store.pr?.title).toBe('PR 202')

    // Background tab metadata and cache for 101 should be updated
    const tab101 = store.openTabs.find((t) => t.key === 'acme/stroll#101')
    expect(tab101?.title).toBe('PR 101 Updated')

    await store.switchToTab('acme/stroll#101')
    expect(store.prKey).toBe('acme/stroll#101')
    expect(store.pr?.title).toBe('PR 101 Updated')
    expect(store.isRefreshingPR).toBe(false)
  })

  it('does not leak refreshError onto the active PR when a background refresh fails', async () => {
    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    const store = useReviewStore()

    const pr101 = makePR({ owner: 'acme', repo: 'stroll', number: 101, title: 'PR 101' })
    const pr202 = makePR({ owner: 'acme', repo: 'stroll', number: 202, title: 'PR 202' })

    fetchPullRequestMock.mockResolvedValueOnce(pr101)
    await store.loadPRByRepo('acme', 'stroll', 101)
    fetchPullRequestMock.mockResolvedValueOnce(pr202)
    await store.loadPRByRepo('acme', 'stroll', 202)

    await store.switchToTab('acme/stroll#101')

    let rejectRefresh!: (err: Error) => void
    fetchPullRequestMock.mockImplementationOnce(
      () =>
        new Promise<PullRequestData>((_resolve, reject) => {
          rejectRefresh = reject
        }),
    )

    const refreshPromise = store.refreshCurrentPR()
    await store.switchToTab('acme/stroll#202')
    expect(store.prKey).toBe('acme/stroll#202')

    rejectRefresh(new Error('Background refresh failed'))
    const ok = await refreshPromise
    expect(ok).toBe(false)
    expect(store.prKey).toBe('acme/stroll#202')
    expect(store.refreshError).toBeNull()
  })

  it('toggles thread resolved state locally in Demo Mode without requiring a PAT', async () => {
    const auth = useAuthStore()
    auth.pat = ''
    const store = useReviewStore()
    await store.loadMockPR()

    const docsThread = store.pr?.threads.find((t) => t.path === 'docs/webhooks.md')
    expect(docsThread).toBeDefined()
    expect(docsThread!.isResolved).toBe(false)

    await store.toggleThreadResolved(docsThread!.id)
    expect(docsThread!.isResolved).toBe(true)

    await store.toggleThreadResolved(docsThread!.id)
    expect(docsThread!.isResolved).toBe(false)
  })

  it('throws a clear error when toggling thread resolved on a non-mock PR without a PAT', async () => {
    const auth = useAuthStore()
    auth.pat = ''
    const store = useReviewStore()
    const pr = makePR({
      isMock: false,
      threads: [
        {
          id: 'thread-1',
          path: 'src/a.ts',
          line: 10,
          side: 'RIGHT',
          isResolved: false,
          isOutdated: false,
          comments: [
            {
              id: 'c-1',
              author: { login: 'alice', avatarUrl: '' },
              body: 'Nit',
              createdAt: '2026-01-01T00:00:00Z',
            },
          ],
        },
      ],
    })
    store.pr = pr

    await expect(store.toggleThreadResolved('thread-1')).rejects.toThrow(
      'GitHub PAT is required to resolve a review thread.',
    )
    expect(pr.threads[0].isResolved).toBe(false)
  })

  it('updates reaction reactors optimistically when toggling reactions in mock mode', async () => {
    const auth = useAuthStore()
    auth.viewer = { login: 'octocat', avatarUrl: '' }
    const store = useReviewStore()
    store.pr = makePR({
      isMock: true,
      issueComments: [
        {
          id: 'ic-1',
          author: { login: 'alice', avatarUrl: '' },
          body: 'Looks good',
          createdAt: '2026-01-01T00:00:00Z',
          reactions: [
            {
              content: 'THUMBS_UP',
              count: 1,
              viewerHasReacted: false,
              reactors: ['alice'],
            },
          ],
        },
      ],
    })

    await store.toggleCommentReaction('ic-1', 'THUMBS_UP')
    expect(store.pr.issueComments[0].reactions).toEqual([
      {
        content: 'THUMBS_UP',
        count: 2,
        viewerHasReacted: true,
        reactors: ['alice', 'octocat'],
      },
    ])

    await store.toggleCommentReaction('ic-1', 'THUMBS_UP')
    expect(store.pr.issueComments[0].reactions).toEqual([
      {
        content: 'THUMBS_UP',
        count: 1,
        viewerHasReacted: false,
        reactors: ['alice'],
      },
    ])

    await store.toggleCommentReaction('ic-1', 'ROCKET')
    expect(store.pr.issueComments[0].reactions).toHaveLength(2)
    expect(store.pr.issueComments[0].reactions?.[1]).toEqual({
      content: 'ROCKET',
      count: 1,
      viewerHasReacted: true,
      reactors: ['octocat'],
    })
  })
})
