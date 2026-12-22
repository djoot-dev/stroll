import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import {
  MOCK_COMMIT_BODIES,
  MOCK_FILE_COMMIT_OIDS,
  MOCK_PR,
  MOCK_REPO_LABELS,
  MOCK_REVIEWER_CANDIDATES,
  MOCK_STACK_CANDIDATES,
} from '@/data/mockPR'
import {
  addPRComment,
  addPullRequestAssignees,
  addPullRequestLabels,
  addFileReviewThread,
  addReviewThread,
  closePullRequest,
  commitFileContentToBranch,
  createPendingReview,
  deleteIssueComment as apiDeleteIssueComment,
  deleteReviewComment as apiDeleteReviewComment,
  fetchCommitDiffFiles,
  fetchCompareDiffFiles,
  fetchFileCommitHistory,
  fetchOpenRepoPRsForStack,
  fetchPRHeadPulse,
  fetchPullRequest,
  fetchRepoLabels,
  fetchReviewerCandidates,
  mergePullRequest,
  mergeReviewerCandidates,
  parsePRUrl,
  removePullRequestAssignees,
  removePullRequestLabel,
  removePullRequestReviewers,
  reopenPullRequest,
  replyToReviewThread,
  requestPullRequestReviewers,
  setFileViewedState,
  setPullRequestDraft,
  setReviewThreadResolved,
  submitReview,
  toggleReaction as apiToggleReaction,
  updateIssueComment as apiUpdateIssueComment,
  updatePullRequestBase,
  updatePullRequestBody,
  updatePullRequestTitle,
  updateReviewComment as apiUpdateReviewComment,
} from '@/services/github'
import type { PRHeadPulse, ReviewerCandidate } from '@/services/github'
import { inferPRStack, type InferredPRStack, type PRStackCandidate } from '@/services/prStack'
import {
  computeRebaseAwareDeltaFiles,
  findLatestSubmittedReview,
} from '@/services/rebaseDelta'
import { applySuggestionToContent, hasRepoWriteAccess } from '@/services/suggestions'
import {
  baselineFromPR,
  baselineFromPulse,
  completeBaseline,
  detectPulseChange,
  type PulseBaseline,
} from '@/services/prPulse'
import {
  prRefKey,
  recordRecentPR,
  removeRecentPR as removeRecentPRItem,
  summarizePullRequest,
  togglePinRecentPR as togglePinRecentPRItem,
} from '@/services/inbox'
import { detectMovedCode } from '@/services/movedCode'
import {
  analyzeFileEquivalence,
  isAstEquivalenceSupported,
  type FileEquivalenceResult,
} from '@/services/astEquivalence'
import { buildDiffSegments } from '@/services/diffParser'
import {
  clearDiskPRCache,
  listDiskPRCacheKeys,
  loadDiskPRCache,
  openExternalUrl,
  saveDiskPRCache,
} from '@/services/native'
import { buildReadingOrder } from '@/services/readingOrder'
import {
  clearReviewCache,
  computeFileFingerprint,
  loadDraftComments,
  loadLastReviewedSha,
  loadOpenTabs,
  loadReadingPosition,
  loadRecentPRs,
  loadRepoPaths,
  loadRepoStackCache,
  loadRepoStackCacheSync,
  loadViewedFiles,
  saveDraftComments,
  saveLastReviewedSha,
  saveOpenTabs,
  saveReadingPosition,
  saveRecentPRs,
  saveRepoPaths,
  saveRepoStackCacheEntry,
  saveViewedFiles,
  type CachedRepoPRStack,
  type ViewedFilesMap,
} from '@/services/storage'
import type {
  DiffSide,
  DraftComment,
  OpenPRTab,
  PRFile,
  PRFileCommit,
  PRIssueComment,
  PRMergeMethod,
  PRReadingPosition,
  PRSummary,
  PullRequestData,
  ReactionContent,
  ReactionGroup,
  RecentPRItem,
  ReviewEvent,
  ReviewThread,
  TourDirection,
  TourStep,
} from '@/types/pr'
import { useAuthStore } from './auth'
import { useSettingsStore } from './settings'
import { useToastStore } from './toast'

export type AppScreen = 'splash' | 'onboarding' | 'inbox' | 'review' | 'submitted'

export type ReviewViewMode = 'overview' | 'step'

export type CommentPulloutScope = 'file' | 'pr'

export interface SubmittedReviewSummary {
  prRef: string
  prTitle: string
  event: ReviewEvent
  commentCount: number
}

export const useReviewStore = defineStore('review', () => {
  const screen = ref<AppScreen>('splash')
  const activeView = ref<ReviewViewMode>('overview')
  const pr = ref<PullRequestData | null>(null)
  const tourDirection = ref<TourDirection>('bottom-up')
  const currentStepIndex = ref(0)
  /**
   * Whether the reviewer has entered the step view for the current PR. Until then,
   * `currentStepIndex` is just the default (0) rather than a position the reviewer chose,
   * so reorders keep the tour anchored at the first step instead of tracking a file.
   */
  const tourStarted = ref(false)
  watch(
    activeView,
    (view) => {
      if (view === 'step') tourStarted.value = true
    },
    { flush: 'sync' },
  )
  const reviewedPaths = ref<Set<string>>(new Set())
  let fileFingerprints = new Map<string, string>()
  const MAX_CACHED_PRS = 10
  const prCache = new Map<string, PullRequestData>()
  const diskCachedKeys = ref<Set<string>>(new Set())
  const stepScrollTops = new Map<string, number>()
  let isHydratingPR = false
  const draftComments = ref<DraftComment[]>([])
  const repoPaths = ref<Record<string, string>>({})
  const recentPRs = ref<RecentPRItem[]>([])
  const openTabs = ref<OpenPRTab[]>([])
  const inboxPeekOpen = ref(false)
  const lastSubmitted = ref<SubmittedReviewSummary | null>(null)

  const isLoadingPR = ref(false)
  const loadingPRKey = ref<string | null>(null)
  let loadRequestToken = 0
  const refreshingPRKeys = ref<Set<string>>(new Set())
  const prHasRemoteUpdates = ref(false)
  const remoteUpdateSummary = ref<string | null>(null)
  let pulseBaseline: PulseBaseline | null = null
  let latestPulse: PRHeadPulse | null = null
  const prError = ref<string | null>(null)
  const refreshError = ref<string | null>(null)
  const isSubmittingReview = ref(false)
  const submitError = ref<string | null>(null)
  const submitSuccessMessage = ref<string | null>(null)

  const sidebarOpen = ref(true)
  const commentPulloutOpen = ref(false)
  const commentPulloutScope = ref<CommentPulloutScope>('file')
  const activeThreadId = ref<string | null>(null)
  const focusedFileComments = ref<{ path: string; nonce: number } | null>(null)
  let focusedFileCommentsSeq = 0
  const zenMode = ref(false)
  const ignoreWhitespace = ref(false)
  const showUnresolvedOnly = ref(false)
  const commitFilter = ref<string>('all')
  const filteredFiles = ref<PRFile[] | null>(null)
  const isLoadingCommitFilter = ref(false)
  const recordedLastReviewedSha = ref<string | null>(null)
  const sinceLastReviewPaths = ref<Set<string> | null>(null)
  const sinceLastReviewDeltaFiles = ref<Record<string, PRFile>>({})
  const sinceLastReviewDeltaLoaded = ref(false)
  const sinceLastReviewDeltaLoading = ref(false)
  const sinceLastReviewDeltaError = ref<string | null>(null)
  let sinceLastReviewDeltaKey: string | null = null
  const pinnedPaths = ref<Set<string>>(new Set())
  const hiddenPaths = ref<Set<string>>(new Set())
  const customOrderPaths = ref<string[]>([])
  const showLoaderModal = ref(false)
  const showCreatePRModal = ref(false)
  const createPRRepoKey = ref<string | null>(null)
  const showFinishModal = ref(false)

  function openCreatePRModal(repoKey?: string | null) {
    createPRRepoKey.value = repoKey ?? null
    showCreatePRModal.value = true
  }

  function closeCreatePRModal() {
    showCreatePRModal.value = false
    createPRRepoKey.value = null
  }
  const tourCompleteBannerVisible = ref(false)
  const tourCompletionSequence = ref(0)
  /** PR commits that touched each file path, loaded lazily per tour step. */
  const fileCommits = ref<Record<string, PRFileCommit[]>>({})
  const fileCommitsLoading = ref<Set<string>>(new Set())
  const fileCommitsError = ref<string | null>(null)
  let fileCommitsHeadOid: string | null = null

  const prKey = computed(() =>
    pr.value ? `${pr.value.owner}/${pr.value.repo}#${pr.value.number}` : '',
  )

  const isRefreshingPR = computed(() =>
    Boolean(prKey.value && refreshingPRKeys.value.has(prKey.value)),
  )

  const currentRepoPath = computed<string | null>(() => {
    if (!pr.value) return null
    return repoPaths.value[`${pr.value.owner}/${pr.value.repo}`] ?? null
  })

  const latestSubmittedReview = computed(() => {
    if (!pr.value) return null
    const auth = useAuthStore()
    return findLatestSubmittedReview(pr.value.reviews, auth.viewer?.login)
  })

  const commitBasedFallbackOid = computed<string | null>(() => {
    if (!pr.value) return null
    const review = latestSubmittedReview.value
    if (!review) return null
    if (review.commitOid && review.commitOid !== pr.value.headRefOid) {
      return review.commitOid
    }
    if (pr.value.commits.length < 2) return null
    const latestReviewAt = review.submittedAt
    if (!latestReviewAt) return null

    let lastCommitBeforeReview: string | null = null
    let hasNewerCommit = false
    for (const c of pr.value.commits) {
      if (c.committedDate <= latestReviewAt) {
        lastCommitBeforeReview = c.oid
      } else {
        hasNewerCommit = true
      }
    }
    return hasNewerCommit ? lastCommitBeforeReview : null
  })

  const lastReviewedCommitOid = computed<string | null>(() => {
    if (!pr.value) return null
    if (recordedLastReviewedSha.value) {
      return recordedLastReviewedSha.value === pr.value.headRefOid
        ? null
        : recordedLastReviewedSha.value
    }
    return commitBasedFallbackOid.value
  })

  async function recordLastReviewedSha(sha: string): Promise<void> {
    recordedLastReviewedSha.value = sha
    sinceLastReviewPaths.value = null
    sinceLastReviewDeltaFiles.value = {}
    sinceLastReviewDeltaLoaded.value = false
    sinceLastReviewDeltaError.value = null
    sinceLastReviewDeltaKey = null
    if (prKey.value) {
      await saveLastReviewedSha(prKey.value, sha)
    }
  }

  async function markHeadReviewed(): Promise<void> {
    if (!pr.value) return
    await recordLastReviewedSha(pr.value.headRefOid)
    if (commitFilter.value === 'since-last-review') {
      commitFilter.value = 'all'
      filteredFiles.value = null
    }
  }

  const movedCodeIndex = computed(() =>
    detectMovedCode(filteredFiles.value ?? pr.value?.files ?? []),
  )

  const equivalenceByPath = ref<Map<string, FileEquivalenceResult>>(new Map())
  const EQUIVALENCE_BATCH_SIZE = 4
  let equivalenceSeq = 0
  let equivalencePendingPaths = new Set<string>()
  let equivalenceTimer: ReturnType<typeof setTimeout> | null = null

  function isEquivalenceEligible(file: PRFile): boolean {
    return (
      !file.isBinary &&
      Boolean(file.baseContent) &&
      Boolean(file.headContent) &&
      isAstEquivalenceSupported(file.path)
    )
  }

  async function computeAndStoreEquivalence(file: PRFile, seq: number): Promise<void> {
    if (seq !== equivalenceSeq || !isEquivalenceEligible(file)) return
    const segments = buildDiffSegments(file)
    const res = await analyzeFileEquivalence(file, segments)
    if (seq !== equivalenceSeq || !res.supported) return
    const next = new Map(equivalenceByPath.value)
    next.set(file.path, res)
    equivalenceByPath.value = next
  }

  watch(
    () => filteredFiles.value ?? pr.value?.files ?? [],
    (files) => {
      const seq = ++equivalenceSeq
      if (equivalenceTimer !== null) {
        clearTimeout(equivalenceTimer)
        equivalenceTimer = null
      }
      equivalenceByPath.value = new Map()
      const eligible = files.filter(isEquivalenceEligible)
      equivalencePendingPaths = new Set(eligible.map((f) => f.path))
      if (eligible.length === 0) return

      let cursor = 0
      const scheduleNextBatch = () => {
        equivalenceTimer = setTimeout(() => {
          equivalenceTimer = null
          if (seq !== equivalenceSeq) return

          const batch: PRFile[] = []
          while (cursor < eligible.length && batch.length < EQUIVALENCE_BATCH_SIZE) {
            const candidate = eligible[cursor++]!
            if (equivalencePendingPaths.delete(candidate.path)) {
              batch.push(candidate)
            }
          }

          if (batch.length === 0) return
          void Promise.all(batch.map((file) => computeAndStoreEquivalence(file, seq))).then(() => {
            if (seq === equivalenceSeq && cursor < eligible.length) {
              scheduleNextBatch()
            }
          })
        }, 0)
      }

      scheduleNextBatch()
    },
    { immediate: true },
  )

  const tourSteps = computed<TourStep[]>(() => {
    if (!pr.value) return []
    const settings = useSettingsStore()
    const files = filteredFiles.value ?? pr.value.files
    let steps = buildReadingOrder(files, tourDirection.value, {
      ignorePatterns: settings.tourIgnorePatterns,
    }).filter((s) => !hiddenPaths.value.has(s.file.path))

    if (customOrderPaths.value.length > 0) {
      const orderMap = new Map(customOrderPaths.value.map((p, i) => [p, i]))
      steps = [...steps].sort((a, b) => {
        const ia = orderMap.get(a.file.path) ?? Number.MAX_SAFE_INTEGER
        const ib = orderMap.get(b.file.path) ?? Number.MAX_SAFE_INTEGER
        return ia - ib
      })
    }

    if (pinnedPaths.value.size > 0) {
      const pinned = steps.filter((s) => pinnedPaths.value.has(s.file.path))
      const rest = steps.filter((s) => !pinnedPaths.value.has(s.file.path))
      steps = [...pinned, ...rest]
    }

    return steps.map((s, idx) => ({ ...s, stepIndex: idx }))
  })

  const currentStep = computed<TourStep | null>(
    () => tourSteps.value[currentStepIndex.value] ?? null,
  )

  watch([activeView, currentStep], ([view, step]) => {
    if (view !== 'step' || !step) return
    if (equivalencePendingPaths.delete(step.file.path)) {
      void computeAndStoreEquivalence(step.file, equivalenceSeq)
    }
  })

  const reviewedCount = computed(() => {
    const validPaths = new Set(tourSteps.value.map((s) => s.file.path))
    let count = 0
    for (const p of reviewedPaths.value) {
      if (validPaths.has(p)) count += 1
    }
    return count
  })

  const progressPercent = computed(() => {
    if (tourSteps.value.length === 0) return 0
    return Math.round(((currentStepIndex.value + 1) / tourSteps.value.length) * 100)
  })

  const hasUnreviewedSteps = computed(() =>
    tourSteps.value.some((s) => !reviewedPaths.value.has(s.file.path)),
  )

  const isTourComplete = computed(() => tourSteps.value.length > 0 && !hasUnreviewedSteps.value)
  const showTourCompleteBanner = computed(
    () => tourCompleteBannerVisible.value && isTourComplete.value,
  )

  watch(showFinishModal, (open) => {
    if (open) {
      tourCompleteBannerVisible.value = false
    }
  })

  function dismissTourCompleteBanner(): void {
    tourCompleteBannerVisible.value = false
  }

  function openFinishReview(): void {
    tourCompleteBannerVisible.value = false
    showFinishModal.value = true
  }

  async function init(): Promise<void> {
    const settings = useSettingsStore()
    await settings.init()
    tourDirection.value = settings.defaultTourDirection
    ignoreWhitespace.value = settings.ignoreWhitespaceDefault
    const [paths, recent, cachedKeys, savedTabs, savedStacks] = await Promise.all([
      loadRepoPaths(),
      loadRecentPRs(),
      listDiskPRCacheKeys(),
      loadOpenTabs(),
      loadRepoStackCache(),
    ])
    repoPaths.value = paths
    recentPRs.value = recent
    diskCachedKeys.value = new Set(cachedKeys)
    openTabs.value = savedTabs
    hydrateRepoStackCache(savedStacks)
  }

  async function togglePinRecentPR(item: Pick<PRSummary, 'owner' | 'repo' | 'number'>): Promise<void> {
    recentPRs.value = togglePinRecentPRItem(recentPRs.value, prRefKey(item))
    await saveRecentPRs(recentPRs.value)
  }

  async function removeRecentPR(item: Pick<PRSummary, 'owner' | 'repo' | 'number'>): Promise<void> {
    recentPRs.value = removeRecentPRItem(recentPRs.value, prRefKey(item))
    await saveRecentPRs(recentPRs.value)
  }

  async function clearRecentPRs(): Promise<void> {
    recentPRs.value = recentPRs.value.filter((item) => item.pinned)
    await saveRecentPRs(recentPRs.value)
  }

  async function linkRepoPath(ownerRepo: string, localPath: string): Promise<void> {
    const key = ownerRepo.trim()
    const val = localPath.trim()
    if (!key || !val) return
    repoPaths.value = { ...repoPaths.value, [key]: val }
    await saveRepoPaths(repoPaths.value)
  }

  async function unlinkRepoPath(ownerRepo: string): Promise<void> {
    const next = { ...repoPaths.value }
    delete next[ownerRepo]
    repoPaths.value = next
    await saveRepoPaths(repoPaths.value)
  }

  function cachePR(
    key: string,
    data: PullRequestData,
    options?: { persistToDisk?: boolean },
  ): void {
    if (data.isMock) return
    if (prCache.has(key)) prCache.delete(key)
    prCache.set(key, data)
    while (prCache.size > MAX_CACHED_PRS) {
      const oldestKey = prCache.keys().next().value
      if (!oldestKey) break
      prCache.delete(oldestKey)
    }
    if (options?.persistToDisk) {
      if (!diskCachedKeys.value.has(key)) {
        const next = new Set(diskCachedKeys.value)
        next.add(key)
        diskCachedKeys.value = next
      }
      void saveDiskPRCache(data)
    }
  }

  function hasCachedPR(key: string): boolean {
    return prCache.has(key) || diskCachedKeys.value.has(key)
  }

  /**
   * Keeps the in-memory `prCache` and on-disk PR cache synchronized after a
   * mutation to a PR payload, without altering `prCache` LRU order.
   */
  function syncCachedPR(targetPr: PullRequestData | null): void {
    if (!targetPr || targetPr.isMock) return
    const key = `${targetPr.owner}/${targetPr.repo}#${targetPr.number}`
    if (prCache.has(key)) {
      prCache.set(key, targetPr)
    }
    void saveDiskPRCache(targetPr)
  }

  function setStepScrollTop(filePath: string, scrollTop: number): void {
    if (!pr.value || !filePath) return
    stepScrollTops.set(`${prKey.value}::${filePath}`, Math.max(0, Math.round(scrollTop)))
  }

  function getStepScrollTop(filePath: string): number {
    if (!pr.value || !filePath) return 0
    return stepScrollTops.get(`${prKey.value}::${filePath}`) ?? 0
  }

  function buildCurrentReadingPosition(): PRReadingPosition | null {
    if (!pr.value) return null
    const settings = useSettingsStore()
    const hasCustomizations =
      pinnedPaths.value.size > 0 ||
      hiddenPaths.value.size > 0 ||
      customOrderPaths.value.length > 0 ||
      commitFilter.value !== 'all' ||
      ignoreWhitespace.value !== settings.ignoreWhitespaceDefault

    if (activeView.value !== 'step' && !hasCustomizations) {
      return null
    }

    const activePath = currentStep.value?.file.path ?? null
    const scrollTop = activePath ? stepScrollTops.get(`${prKey.value}::${activePath}`) : undefined
    return {
      activeView: activeView.value,
      filePath: activePath,
      stepIndex: currentStepIndex.value,
      totalSteps: tourSteps.value.length,
      ...(scrollTop && scrollTop > 0 ? { scrollTop } : {}),
      tourDirection: tourDirection.value,
      ...(pinnedPaths.value.size > 0 ? { pinnedPaths: Array.from(pinnedPaths.value) } : {}),
      ...(hiddenPaths.value.size > 0 ? { hiddenPaths: Array.from(hiddenPaths.value) } : {}),
      ...(customOrderPaths.value.length > 0
        ? { customOrderPaths: [...customOrderPaths.value] }
        : {}),
      ...(commitFilter.value !== 'all' ? { commitFilter: commitFilter.value } : {}),
      ...(ignoreWhitespace.value !== settings.ignoreWhitespaceDefault
        ? { ignoreWhitespace: ignoreWhitespace.value }
        : {}),
      updatedAt: new Date().toISOString(),
    }
  }

  function persistOpenTabs(): void {
    const nonMock = openTabs.value.filter((t) => !t.isMock)
    void saveOpenTabs(nonMock)
  }

  function upsertOpenTabFromData(data: PullRequestData): void {
    const key = `${data.owner}/${data.repo}#${data.number}`
    const nextTab: OpenPRTab = {
      key,
      owner: data.owner,
      repo: data.repo,
      number: data.number,
      title: data.title,
      state: data.state,
      isDraft: data.isDraft,
      isMock: data.isMock,
      hasPendingReview: draftComments.value.length > 0,
      activeView: activeView.value,
      stepIndex: currentStepIndex.value,
      totalSteps: tourSteps.value.length,
    }
    const idx = openTabs.value.findIndex((t) => t.key === key)
    if (idx >= 0) {
      openTabs.value[idx] = nextTab
    } else {
      openTabs.value.push(nextTab)
    }
    persistOpenTabs()
  }

  function syncActiveTabMetadata(): void {
    if (!pr.value || screen.value !== 'review') return
    const key = prKey.value
    const idx = openTabs.value.findIndex((t) => t.key === key)
    if (idx < 0) return
    openTabs.value[idx] = {
      ...openTabs.value[idx],
      title: pr.value.title,
      state: pr.value.state,
      isDraft: pr.value.isDraft,
      hasPendingReview: draftComments.value.length > 0,
      activeView: activeView.value,
      stepIndex: currentStepIndex.value,
      totalSteps: tourSteps.value.length,
    }
  }

  function refreshInboxIfIdle(): void {
    const auth = useAuthStore()
    if (auth.isAuthenticated && !auth.isLoading) {
      void auth.refreshRequestedPRs()
    }
  }

  function toggleInboxPeek(value?: boolean): void {
    const wasOpen = inboxPeekOpen.value
    const next = value ?? !wasOpen
    inboxPeekOpen.value = next
    if (!wasOpen && next) {
      refreshInboxIfIdle()
    }
  }

  function openPRInBackgroundTab(summary: PRSummary): void {
    const key = prRefKey(summary)
    if (openTabs.value.some((t) => t.key === key)) return
    openTabs.value.push({
      key,
      owner: summary.owner,
      repo: summary.repo,
      number: summary.number,
      title: summary.title,
      state: 'OPEN',
      isDraft: summary.isDraft,
      activeView: 'overview',
      stepIndex: 0,
      totalSteps: summary.changedFiles,
    })
    persistOpenTabs()
  }

  async function switchToTab(key: string): Promise<boolean> {
    const tab = openTabs.value.find((t) => t.key === key)
    if (!tab) return false
    inboxPeekOpen.value = false
    if (key === prKey.value && screen.value === 'review') {
      return true
    }
    persistReadingPosition()
    if (tab.isMock) {
      await loadMockPR()
      return true
    }
    return loadPRByRepo(tab.owner, tab.repo, tab.number, { preferCache: true })
  }

  async function closeTab(key: string): Promise<void> {
    const idx = openTabs.value.findIndex((t) => t.key === key)
    if (idx < 0) return
    const isClosingActive = key === prKey.value
    openTabs.value.splice(idx, 1)
    persistOpenTabs()

    if (!isClosingActive) return
    if (openTabs.value.length > 0) {
      const nextTab = openTabs.value[Math.min(idx, openTabs.value.length - 1)]
      await switchToTab(nextTab.key)
    } else {
      backToInbox()
    }
  }

  function persistReadingPosition(): void {
    if (isHydratingPR || !pr.value || pr.value.isMock) return
    const key = prKey.value
    if (!key) return
    void saveReadingPosition(key, buildCurrentReadingPosition())
  }

  watch(
    [
      activeView,
      currentStepIndex,
      tourDirection,
      pinnedPaths,
      hiddenPaths,
      customOrderPaths,
      ignoreWhitespace,
      commitFilter,
    ],
    () => {
      if (isHydratingPR || screen.value !== 'review') return
      persistReadingPosition()
      syncActiveTabMetadata()
    },
  )

  async function activatePR(
    data: PullRequestData,
    options?: { persistToDisk?: boolean },
  ): Promise<void> {
    const settings = useSettingsStore()
    isHydratingPR = true
    try {
      pr.value = data
      activeView.value = 'overview'
      currentStepIndex.value = 0
      tourStarted.value = false
      commitFilter.value = 'all'
      filteredFiles.value = null
      recordedLastReviewedSha.value = null
      sinceLastReviewPaths.value = null
      pinnedPaths.value = new Set()
      hiddenPaths.value = new Set()
      customOrderPaths.value = []
      reviewedPaths.value = new Set()
      tourCompleteBannerVisible.value = false
      tourCompletionSequence.value = 0
      fileFingerprints = new Map(
        data.files.map((file) => [file.path, computeFileFingerprint(file)]),
      )
      sidebarOpen.value = settings.sidebarDefaultOpen
      ignoreWhitespace.value = settings.ignoreWhitespaceDefault
      prHasRemoteUpdates.value = false
      remoteUpdateSummary.value = null
      pulseBaseline = baselineFromPR(data)
      latestPulse = null
      refreshError.value = null
      submitError.value = null
      submitSuccessMessage.value = null
      const key = `${data.owner}/${data.repo}#${data.number}`
      const [savedDrafts, savedViewed, savedLastReviewedSha, savedPosition] = await Promise.all([
        loadDraftComments(key),
        loadViewedFiles(key),
        loadLastReviewedSha(key),
        data.isMock ? Promise.resolve(null) : loadReadingPosition(key),
      ])
      draftComments.value = savedDrafts
      recordedLastReviewedSha.value = savedLastReviewedSha

      const restoredPaths = new Set<string>()
      const validViewed: ViewedFilesMap = {}
      for (const file of data.files) {
        const fingerprint = fileFingerprints.get(file.path) ?? computeFileFingerprint(file)
        const isViewed =
          file.viewerViewedState !== undefined
            ? file.viewerViewedState === 'VIEWED'
            : savedViewed[file.path] === fingerprint
        if (isViewed) {
          restoredPaths.add(file.path)
          validViewed[file.path] = fingerprint
        }
      }
      reviewedPaths.value = restoredPaths

      if (Object.keys(validViewed).length !== Object.keys(savedViewed).length) {
        await saveViewedFiles(key, validViewed)
      }

      if (savedPosition) {
        const validFilePaths = new Set(data.files.map((f) => f.path))
        if (savedPosition.tourDirection) {
          tourDirection.value = savedPosition.tourDirection
        }
        if (savedPosition.pinnedPaths?.length) {
          pinnedPaths.value = new Set(savedPosition.pinnedPaths.filter((p) => validFilePaths.has(p)))
        }
        if (savedPosition.hiddenPaths?.length) {
          hiddenPaths.value = new Set(savedPosition.hiddenPaths.filter((p) => validFilePaths.has(p)))
        }
        if (savedPosition.customOrderPaths?.length) {
          customOrderPaths.value = savedPosition.customOrderPaths.filter((p) => validFilePaths.has(p))
        }
        if (savedPosition.ignoreWhitespace !== undefined) {
          ignoreWhitespace.value = savedPosition.ignoreWhitespace
        }

        if (savedPosition.activeView === 'step' && tourSteps.value.length > 0) {
          const targetIdx = savedPosition.filePath
            ? tourSteps.value.findIndex((s) => s.file.path === savedPosition.filePath)
            : -1
          if (targetIdx >= 0) {
            currentStepIndex.value = targetIdx
            activeView.value = 'step'
            tourStarted.value = true
            if (savedPosition.scrollTop && savedPosition.filePath) {
              stepScrollTops.set(`${key}::${savedPosition.filePath}`, savedPosition.scrollTop)
            }
          } else {
            const firstUnreviewed = tourSteps.value.findIndex(
              (s) => !restoredPaths.has(s.file.path),
            )
            if (firstUnreviewed >= 0) {
              currentStepIndex.value = firstUnreviewed
              activeView.value = 'step'
              tourStarted.value = true
            }
          }
        }
      }

      if (!data.isMock) {
        cachePR(key, data, { persistToDisk: options?.persistToDisk })
        recentPRs.value = recordRecentPR(recentPRs.value, summarizePullRequest(data))
        void saveRecentPRs(recentPRs.value)
      }

      screen.value = 'review'
      upsertOpenTabFromData(data)
      inboxPeekOpen.value = false
    } finally {
      isHydratingPR = false
    }
  }

  function backToInbox(): void {
    persistReadingPosition()
    showFinishModal.value = false
    zenMode.value = false
    prError.value = null
    screen.value = 'inbox'

    refreshInboxIfIdle()
  }

  function resumeActivePR(): boolean {
    if (!pr.value) return false
    prError.value = null
    screen.value = 'review'
    if (!pr.value.isMock) {
      void checkForRemotePRUpdates()
    }
    return true
  }

  function toggleZenMode(value?: boolean): void {
    zenMode.value = value ?? !zenMode.value
  }

  async function loadMockPR(): Promise<void> {
    const settings = useSettingsStore()
    void settings.completeOnboarding()
    await activatePR(structuredClone(MOCK_PR))
  }

  async function loadPRByUrl(url: string): Promise<boolean> {
    const settings = useSettingsStore()
    const parsed = parsePRUrl(url, settings.githubHost)
    if (!parsed) {
      prError.value = `Invalid GitHub PR URL. Expected format: https://${settings.githubHost}/owner/repo/pull/123`
      return false
    }
    return loadPRByRepo(parsed.owner, parsed.repo, parsed.number, { preferCache: true })
  }

  async function loadPRByRepo(
    owner: string,
    repo: string,
    number: number,
    options?: { preferCache?: boolean },
  ): Promise<boolean> {
    if (isLoadingPR.value) return false
    const auth = useAuthStore()
    const settings = useSettingsStore()
    if (!auth.pat) {
      prError.value = 'Please configure a GitHub Personal Access Token in Settings first.'
      settings.openSettings('github')
      return false
    }

    const key = `${owner}/${repo}#${number}`
    const token = ++loadRequestToken
    if (options?.preferCache) {
      const memCached = prCache.get(key)
      if (memCached) {
        cachePR(key, memCached)
        prError.value = null
        await activatePR(memCached)
        showLoaderModal.value = false
        void checkForRemotePRUpdates()
        return true
      }
      const diskCached = await loadDiskPRCache(owner, repo, number)
      if (token !== loadRequestToken) return false
      if (diskCached) {
        prError.value = null
        await activatePR(diskCached)
        showLoaderModal.value = false
        void checkForRemotePRUpdates()
        return true
      }
    }

    isLoadingPR.value = true
    loadingPRKey.value = key
    prError.value = null
    try {
      const localRepoPath = repoPaths.value[`${owner}/${repo}`] ?? null
      const data = await fetchPullRequest(auth.pat, owner, repo, number, localRepoPath)
      if (token !== loadRequestToken) return false
      await activatePR(data, { persistToDisk: true })
      showLoaderModal.value = false
      return true
    } catch (err) {
      if (token === loadRequestToken) {
        prError.value = err instanceof Error ? err.message : 'Failed to load Pull Request'
      }
      return false
    } finally {
      if (token === loadRequestToken) {
        isLoadingPR.value = false
        loadingPRKey.value = null
      }
    }
  }

  function dismissPRLoading(): void {
    loadRequestToken++
    isLoadingPR.value = false
    loadingPRKey.value = null
  }

  async function openStackPR(node: PRStackCandidate): Promise<boolean> {
    if (isLoadingPR.value) return false
    if (pr.value?.isMock) {
      await openExternalUrl(node.url)
      return true
    }
    const key = `${node.owner}/${node.repo}#${node.number}`
    if (key === prKey.value && screen.value === 'review') {
      return true
    }
    persistReadingPosition()
    return loadPRByRepo(node.owner, node.repo, node.number, { preferCache: true })
  }

  /**
   * After the tour order changes, keep the reviewer on the file they were viewing. Before the
   * tour has started there is no such file, so stay on the (new) first step.
   */
  function restoreActiveStep(activePath: string | undefined): void {
    if (!tourStarted.value) {
      currentStepIndex.value = 0
      return
    }
    if (!activePath) return
    const idx = tourSteps.value.findIndex((s) => s.file.path === activePath)
    if (idx >= 0) currentStepIndex.value = idx
  }

  async function setTourDirection(direction: TourDirection): Promise<void> {
    const settings = useSettingsStore()
    const activePath = currentStep.value?.file.path
    tourDirection.value = direction
    await settings.setDefaultTourDirection(direction)
    restoreActiveStep(activePath)
  }

  async function refreshCurrentPR(options?: { silent?: boolean }): Promise<boolean> {
    const silent = options?.silent ?? false
    if (!pr.value) return false
    if (pr.value.isMock) {
      if (!silent) refreshError.value = null
      return true
    }

    const auth = useAuthStore()
    if (!auth.pat) {
      if (!silent) {
        refreshError.value = 'GitHub PAT is required to refresh Pull Request.'
      }
      return false
    }

    const { owner, repo, number } = pr.value
    const key = `${owner}/${repo}#${number}`
    if (refreshingPRKeys.value.has(key)) return false

    const prevFingerprints = new Map(fileFingerprints)
    const prevReviewed = new Set(reviewedPaths.value)
    const prevHeadRefOid = pr.value.headRefOid
    const localRepoPath = currentRepoPath.value

    const nextRefreshing = new Set(refreshingPRKeys.value)
    nextRefreshing.add(key)
    refreshingPRKeys.value = nextRefreshing
    if (!silent) refreshError.value = null
    try {
      const data = await fetchPullRequest(auth.pat, owner, repo, number, localRepoPath)
      const isStillActive = prKey.value === key

      const sourceFingerprints = isStillActive ? fileFingerprints : prevFingerprints
      const sourceReviewed = isStillActive ? reviewedPaths.value : prevReviewed
      const sourceHeadRefOid = isStillActive && pr.value ? pr.value.headRefOid : prevHeadRefOid

      const nextFingerprints = new Map(
        data.files.map((file) => [file.path, computeFileFingerprint(file)]),
      )

      const restoredPaths = new Set<string>()
      const validViewed: ViewedFilesMap = {}
      for (const file of data.files) {
        const nextFp = nextFingerprints.get(file.path) ?? computeFileFingerprint(file)
        const isViewed =
          file.viewerViewedState !== undefined
            ? file.viewerViewedState === 'VIEWED'
            : sourceReviewed.has(file.path) && sourceFingerprints.get(file.path) === nextFp
        if (isViewed) {
          restoredPaths.add(file.path)
          validViewed[file.path] = nextFp
        }
      }

      cachePR(key, data, { persistToDisk: true })
      await saveViewedFiles(key, validViewed)

      if (!isStillActive) {
        const tabIdx = openTabs.value.findIndex((t) => t.key === key)
        if (tabIdx >= 0) {
          openTabs.value[tabIdx] = {
            ...openTabs.value[tabIdx],
            title: data.title,
            state: data.state,
            isDraft: data.isDraft,
            totalSteps: data.files.length,
          }
          persistOpenTabs()
        }
        return true
      }

      const activePath = currentStep.value?.file.path ?? null
      const prevStepIndex = currentStepIndex.value

      pr.value = data
      if (data.headRefOid !== sourceHeadRefOid) {
        sinceLastReviewPaths.value = null
        if (commitFilter.value !== 'all') {
          commitFilter.value = 'all'
          filteredFiles.value = null
        }
      }
      prHasRemoteUpdates.value = false
      remoteUpdateSummary.value = null
      refreshError.value = null
      pulseBaseline = baselineFromPR(data)
      latestPulse = null
      fileFingerprints = nextFingerprints
      reviewedPaths.value = restoredPaths

      if (activePath) {
        const mappedIdx = tourSteps.value.findIndex((s) => s.file.path === activePath)
        if (mappedIdx >= 0) {
          currentStepIndex.value = mappedIdx
        } else {
          currentStepIndex.value = Math.min(prevStepIndex, Math.max(0, tourSteps.value.length - 1))
        }
      } else {
        currentStepIndex.value = Math.min(prevStepIndex, Math.max(0, tourSteps.value.length - 1))
      }

      if (tourSteps.value.length === 0 && activeView.value === 'step') {
        activeView.value = 'overview'
      }
      syncActiveTabMetadata()
      void refreshPRStack({ force: true })
      return true
    } catch (err) {
      if (!silent && prKey.value === key) {
        refreshError.value = err instanceof Error ? err.message : 'Failed to refresh Pull Request'
      }
      return false
    } finally {
      const nextDone = new Set(refreshingPRKeys.value)
      nextDone.delete(key)
      refreshingPRKeys.value = nextDone
    }
  }

  function dismissRemoteUpdates(): void {
    prHasRemoteUpdates.value = false
    remoteUpdateSummary.value = null
    // Treat whatever triggered the banner as seen, so it doesn't reappear on the next poll.
    if (latestPulse) pulseBaseline = baselineFromPulse(latestPulse)
  }

  async function checkForRemotePRUpdates(): Promise<void> {
    if (screen.value !== 'review' || !pr.value || pr.value.isMock || isRefreshingPR.value) {
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) return
    const polledKey = prKey.value
    const polledBaseline = pulseBaseline
    try {
      const pulse = await fetchPRHeadPulse(
        auth.pat,
        pr.value.owner,
        pr.value.repo,
        pr.value.number,
      )
      // Skip if the PR was switched or reloaded while the poll was in flight.
      if (
        !pulse ||
        !pulseBaseline ||
        prKey.value !== polledKey ||
        pulseBaseline !== polledBaseline ||
        isRefreshingPR.value
      ) {
        return
      }
      latestPulse = pulse
      const change = detectPulseChange(pulseBaseline, pulse)
      pulseBaseline = completeBaseline(pulseBaseline, pulse)
      if (change && activeView.value === 'overview') {
        // Keep the PR overview up to date automatically without showing a banner.
        await refreshCurrentPR({ silent: true })
        return
      }
      if (change === 'commits') {
        prHasRemoteUpdates.value = true
        remoteUpdateSummary.value = 'New commits have been pushed to this Pull Request.'
      } else if (change === 'activity' && !prHasRemoteUpdates.value) {
        prHasRemoteUpdates.value = true
        remoteUpdateSummary.value = 'New comments or activity arrived on GitHub.'
      }
    } catch {
      // Background poll failures are non-fatal
    }
  }

  function openOverview(): void {
    activeView.value = 'overview'
    if (prHasRemoteUpdates.value) {
      prHasRemoteUpdates.value = false
      remoteUpdateSummary.value = null
      void refreshCurrentPR({ silent: true })
    } else {
      void checkForRemotePRUpdates()
    }
  }

  function toggleOverview(): void {
    if (activeView.value === 'overview') {
      if (tourSteps.value.length > 0) {
        activeView.value = 'step'
      }
    } else {
      openOverview()
    }
  }

  function startTour(): void {
    if (tourSteps.value.length > 0) {
      activeView.value = 'step'
    }
  }

  function goToStep(index: number): void {
    if (index < 0 || index >= tourSteps.value.length) return
    currentStepIndex.value = index
    activeView.value = 'step'
  }

  const focusedLine = ref<{ path: string; line: number; side?: DiffSide } | null>(null)

  watch(prKey, () => {
    activeThreadId.value = null
    focusedFileComments.value = null
  })

  const orderedUnresolvedThreads = computed<ReviewThread[]>(() => {
    const threads = pr.value?.threads ?? []
    if (threads.length === 0 || tourSteps.value.length === 0) return []
    const stepOrder = new Map<string, number>()
    tourSteps.value.forEach((step, idx) => stepOrder.set(step.file.path, idx))

    return threads
      .filter((t) => !t.isResolved && stepOrder.has(t.path))
      .sort((a, b) => {
        const stepA = stepOrder.get(a.path) ?? Number.MAX_SAFE_INTEGER
        const stepB = stepOrder.get(b.path) ?? Number.MAX_SAFE_INTEGER
        if (stepA !== stepB) return stepA - stepB
        const aFile = a.subjectType === 'FILE'
        const bFile = b.subjectType === 'FILE'
        if (aFile !== bFile) return aFile ? -1 : 1
        const aLine = a.startLine ?? a.line
        const bLine = b.startLine ?? b.line
        if (aLine !== bLine) return aLine - bLine
        if (a.side !== b.side) return a.side === 'LEFT' ? -1 : 1
        return a.id.localeCompare(b.id)
      })
  })

  const activeUnresolvedThreadIndex = computed<number>(() => {
    if (activeView.value !== 'step' || !activeThreadId.value) return -1
    const currentPath = currentStep.value?.file.path
    if (!currentPath) return -1
    return orderedUnresolvedThreads.value.findIndex(
      (t) => t.id === activeThreadId.value && t.path === currentPath,
    )
  })

  function toggleCommentPullout(force?: boolean): void {
    commentPulloutOpen.value = typeof force === 'boolean' ? force : !commentPulloutOpen.value
  }

  function setCommentPulloutScope(scope: CommentPulloutScope): void {
    commentPulloutScope.value = scope
  }

  function openCommentPullout(scope?: CommentPulloutScope): void {
    if (scope) {
      commentPulloutScope.value = scope
    }
    commentPulloutOpen.value = true
  }

  function goToFile(path: string): void {
    const idx = tourSteps.value.findIndex((s) => s.file.path === path)
    if (idx >= 0) {
      currentStepIndex.value = idx
      activeView.value = 'step'
    }
  }

  function goToFileLine(path: string, line: number, side?: DiffSide): void {
    const targetLine = Math.max(1, Math.floor(line))
    focusedLine.value = { path, line: targetLine, side }
    goToFile(path)
  }

  function goToThread(thread: ReviewThread): void {
    const idx = tourSteps.value.findIndex((s) => s.file.path === thread.path)
    if (idx < 0) return
    activeThreadId.value = thread.id
    if (thread.subjectType === 'FILE') {
      focusedFileComments.value = { path: thread.path, nonce: ++focusedFileCommentsSeq }
      goToFile(thread.path)
      return
    }
    goToFileLine(thread.path, thread.line, thread.side)
  }

  function nextUnresolvedThread(): void {
    const list = orderedUnresolvedThreads.value
    if (list.length === 0) return
    const activeIdx = activeUnresolvedThreadIndex.value
    if (activeIdx >= 0) {
      goToThread(list[(activeIdx + 1) % list.length]!)
      return
    }
    if (activeView.value === 'overview') {
      goToThread(list[0]!)
      return
    }
    const stepOrder = new Map<string, number>()
    tourSteps.value.forEach((step, idx) => stepOrder.set(step.file.path, idx))
    const currentIdx = currentStepIndex.value
    const nextMatch = list.find((t) => (stepOrder.get(t.path) ?? -1) >= currentIdx)
    goToThread(nextMatch ?? list[0]!)
  }

  function prevUnresolvedThread(): void {
    const list = orderedUnresolvedThreads.value
    if (list.length === 0) return
    const activeIdx = activeUnresolvedThreadIndex.value
    if (activeIdx >= 0) {
      goToThread(list[(activeIdx - 1 + list.length) % list.length]!)
      return
    }
    if (activeView.value === 'overview') {
      goToThread(list[list.length - 1]!)
      return
    }
    const stepOrder = new Map<string, number>()
    tourSteps.value.forEach((step, idx) => stepOrder.set(step.file.path, idx))
    const currentIdx = currentStepIndex.value
    let prevMatch: ReviewThread | undefined
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const candidate = list[i]!
      if ((stepOrder.get(candidate.path) ?? Number.MAX_SAFE_INTEGER) <= currentIdx) {
        prevMatch = candidate
        break
      }
    }
    goToThread(prevMatch ?? list[list.length - 1]!)
  }

  async function clearAllCachedReviewData(): Promise<void> {
    await Promise.all([clearReviewCache(), clearDiskPRCache()])
    prCache.clear()
    repoStackCache.clear()
    diskCachedKeys.value = new Set()
    stepScrollTops.clear()
    openTabs.value = []
    await saveOpenTabs([])
    draftComments.value = []
    reviewedPaths.value = new Set()
    tourCompleteBannerVisible.value = false
    recordedLastReviewedSha.value = null
    sinceLastReviewPaths.value = null
  }

  function nextStep(): void {
    if (activeView.value === 'overview') {
      if (tourSteps.value.length > 0) {
        activeView.value = 'step'
      }
      return
    }
    if (currentStepIndex.value < tourSteps.value.length - 1) {
      currentStepIndex.value += 1
    }
  }

  function prevStep(): void {
    if (activeView.value === 'overview') return
    if (currentStepIndex.value > 0) {
      currentStepIndex.value -= 1
    }
  }

  function nextUnreviewedStep(): void {
    const steps = tourSteps.value
    if (steps.length === 0) return
    const startAfter = activeView.value === 'overview' ? -1 : currentStepIndex.value
    const afterIdx = steps.findIndex(
      (s, idx) => idx > startAfter && !reviewedPaths.value.has(s.file.path),
    )
    if (afterIdx >= 0) {
      currentStepIndex.value = afterIdx
      activeView.value = 'step'
      return
    }
    const wrapIdx = steps.findIndex((s) => !reviewedPaths.value.has(s.file.path))
    if (wrapIdx >= 0) {
      currentStepIndex.value = wrapIdx
      activeView.value = 'step'
    }
  }

  async function toggleReviewed(path?: string): Promise<void> {
    const activePr = pr.value
    const activeKey = prKey.value
    const target = path ?? currentStep.value?.file.path
    if (!target) return
    const wasAllReviewed = isTourComplete.value
    const next = new Set(reviewedPaths.value)
    const markingReviewed = !next.has(target)
    if (markingReviewed) {
      next.add(target)
    } else {
      next.delete(target)
    }
    reviewedPaths.value = next

    const targetFile = activePr?.files.find((f) => f.path === target)
    const prevViewerViewedState = targetFile?.viewerViewedState
    if (targetFile && targetFile.viewerViewedState !== undefined) {
      targetFile.viewerViewedState = markingReviewed ? 'VIEWED' : 'UNVIEWED'
    }

    const isNowAllReviewed = isTourComplete.value
    const justCompletedTour = markingReviewed && !wasAllReviewed && isNowAllReviewed
    if (justCompletedTour) {
      tourCompleteBannerVisible.value = true
      tourCompletionSequence.value += 1
    } else if (!isNowAllReviewed) {
      tourCompleteBannerVisible.value = false
    }

    const settings = useSettingsStore()
    const toast = useToastStore()
    if (justCompletedTour) {
      toast.show('All files reviewed! Ready to finish.', {
        tone: 'pine',
        durationMs: 4500,
        action: {
          label: 'Finish Review',
          onClick: () => {
            showFinishModal.value = true
          },
        },
      })
    } else if (
      markingReviewed &&
      !settings.autoAdvanceOnReview &&
      !isNowAllReviewed &&
      target === currentStep.value?.file.path
    ) {
      toast.show('Marked reviewed', {
        tone: 'pine',
        durationMs: 2600,
        action: {
          label: 'Next unreviewed',
          onClick: () => nextUnreviewedStep(),
        },
      })
    }
    if (markingReviewed && settings.autoAdvanceOnReview && target === currentStep.value?.file.path) {
      const steps = tourSteps.value
      const nextUnreviewed = steps.findIndex(
        (s, idx) => idx > currentStepIndex.value && !next.has(s.file.path),
      )
      if (nextUnreviewed >= 0) {
        currentStepIndex.value = nextUnreviewed
      } else {
        const firstUnreviewed = steps.findIndex((s) => !next.has(s.file.path))
        if (firstUnreviewed >= 0) {
          currentStepIndex.value = firstUnreviewed
        } else if (currentStepIndex.value < steps.length - 1) {
          currentStepIndex.value += 1
        }
      }
    }

    const buildViewedMap = (
      paths: Set<string>,
      targetPr: PullRequestData | null,
    ): ViewedFilesMap => {
      const viewedMap: ViewedFilesMap = {}
      if (!targetPr) return viewedMap
      for (const file of targetPr.files) {
        if (paths.has(file.path)) {
          viewedMap[file.path] =
            (targetPr === pr.value ? fileFingerprints.get(file.path) : undefined) ??
            computeFileFingerprint(file)
        }
      }
      return viewedMap
    }

    if (activePr && activeKey) {
      await saveViewedFiles(activeKey, buildViewedMap(next, activePr))
    }

    const auth = useAuthStore()
    if (activePr && !activePr.isMock && auth.pat) {
      try {
        await setFileViewedState(auth.pat, activePr.id, target, markingReviewed)
      } catch (err) {
        if (targetFile && prevViewerViewedState !== undefined) {
          targetFile.viewerViewedState = prevViewerViewedState
        }
        if (prKey.value === activeKey) {
          const reverted = new Set(reviewedPaths.value)
          if (markingReviewed) {
            reverted.delete(target)
          } else {
            reverted.add(target)
          }
          reviewedPaths.value = reverted
          if (tourSteps.value.some((s) => !reverted.has(s.file.path))) {
            tourCompleteBannerVisible.value = false
          }
          if (activePr && activeKey) {
            await saveViewedFiles(activeKey, buildViewedMap(reverted, activePr))
          }
        } else if (activeKey) {
          const saved = await loadViewedFiles(activeKey)
          if (markingReviewed) {
            delete saved[target]
          } else if (targetFile) {
            saved[target] = computeFileFingerprint(targetFile)
          }
          await saveViewedFiles(activeKey, saved)
        }
        if (!activePr.isMock) {
          syncCachedPR(activePr)
        }
        refreshError.value =
          err instanceof Error ? err.message : 'Failed to sync viewed state with GitHub'
        return
      }
    }

    if (activePr && !activePr.isMock) {
      syncCachedPR(activePr)
    }

    if (
      markingReviewed &&
      activePr &&
      pr.value === activePr &&
      recordedLastReviewedSha.value === null &&
      commitBasedFallbackOid.value === null
    ) {
      await recordLastReviewedSha(activePr.headRefOid)
    }
  }

  function isStepReviewed(path: string): boolean {
    return reviewedPaths.value.has(path)
  }

  function toggleIgnoreWhitespace(): void {
    ignoreWhitespace.value = !ignoreWhitespace.value
  }

  function toggleShowUnresolvedOnly(): void {
    showUnresolvedOnly.value = !showUnresolvedOnly.value
  }

  function togglePinStep(path: string): void {
    const activePath = currentStep.value?.file.path
    const next = new Set(pinnedPaths.value)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    pinnedPaths.value = next
    restoreActiveStep(activePath)
  }

  function toggleHideStep(path: string): void {
    const activePath = currentStep.value?.file.path
    const next = new Set(hiddenPaths.value)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    hiddenPaths.value = next
    if (tourSteps.value.length === 0) {
      activeView.value = 'overview'
      currentStepIndex.value = 0
      return
    }
    if (!tourStarted.value) {
      currentStepIndex.value = 0
    } else if (activePath === path) {
      currentStepIndex.value = Math.min(currentStepIndex.value, tourSteps.value.length - 1)
    } else if (activePath) {
      const idx = tourSteps.value.findIndex((s) => s.file.path === activePath)
      if (idx >= 0) currentStepIndex.value = idx
    }
  }

  function moveStep(path: string, delta: -1 | 1): void {
    const activePath = currentStep.value?.file.path
    const currentOrder = tourSteps.value.map((s) => s.file.path)
    const idx = currentOrder.indexOf(path)
    const targetIdx = idx + delta
    if (idx < 0 || targetIdx < 0 || targetIdx >= currentOrder.length) return
    const next = [...currentOrder]
    ;[next[idx], next[targetIdx]] = [next[targetIdx], next[idx]]
    customOrderPaths.value = next
    restoreActiveStep(activePath)
  }

  function hideGeneratedSteps(): void {
    const generated = tourSteps.value.filter((s) => s.isGenerated).map((s) => s.file.path)
    if (generated.length === 0) return
    const activePath = currentStep.value?.file.path
    const next = new Set(hiddenPaths.value)
    for (const p of generated) next.add(p)
    hiddenPaths.value = next
    if (tourSteps.value.length === 0) {
      activeView.value = 'overview'
      currentStepIndex.value = 0
      return
    }
    if (!tourStarted.value) {
      currentStepIndex.value = 0
    } else if (activePath && next.has(activePath)) {
      currentStepIndex.value = Math.min(currentStepIndex.value, tourSteps.value.length - 1)
    } else if (activePath) {
      const idx = tourSteps.value.findIndex((s) => s.file.path === activePath)
      if (idx >= 0) currentStepIndex.value = idx
    }
  }

  function resetTourCustomization(): void {
    const activePath = currentStep.value?.file.path
    pinnedPaths.value = new Set()
    hiddenPaths.value = new Set()
    customOrderPaths.value = []
    restoreActiveStep(activePath)
  }

  /** Files after the current step whose commit history is loaded along with it. */
  const FILE_COMMITS_PREFETCH = 8

  function resetFileCommitsIfStale(): void {
    const headOid = pr.value?.headRefOid ?? null
    if (headOid === fileCommitsHeadOid) return
    fileCommitsHeadOid = headOid
    fileCommits.value = {}
    fileCommitsLoading.value = new Set()
    fileCommitsError.value = null
  }

  /**
   * Ensures the PR commits touching the file at `index` (and a few files after
   * it in tour order) are loaded. Results are cached per PR head commit.
   */
  async function ensureFileCommitsForStep(index: number = currentStepIndex.value): Promise<void> {
    if (!pr.value) return
    resetFileCommitsIfStale()
    const files = tourSteps.value
      .slice(Math.max(0, index), Math.max(0, index) + 1 + FILE_COMMITS_PREFETCH)
      .map((s) => s.file)
      .filter((f) => !(f.path in fileCommits.value) && !fileCommitsLoading.value.has(f.path))
    if (files.length === 0) return

    if (pr.value.isMock) {
      const next = { ...fileCommits.value }
      for (const file of files) {
        const oids = MOCK_FILE_COMMIT_OIDS[file.path] ?? []
        next[file.path] = oids.flatMap((oid) => {
          const c = pr.value?.commits.find((pc) => pc.oid === oid)
          return c ? [{ ...c, messageBody: MOCK_COMMIT_BODIES[oid] ?? '', isMerge: false }] : []
        })
      }
      fileCommits.value = next
      return
    }

    const auth = useAuthStore()
    if (!auth.pat) return

    const { owner, repo, headRefOid } = pr.value
    const prCommitOids = new Set(pr.value.commits.map((c) => c.oid))
    const paths = files.map((f) => f.path)
    fileCommitsLoading.value = new Set([...fileCommitsLoading.value, ...paths])
    try {
      const result = await fetchFileCommitHistory(
        auth.pat,
        owner,
        repo,
        headRefOid,
        files.map((f) => ({ path: f.path, previousPath: f.previousPath })),
        prCommitOids,
      )
      if (fileCommitsHeadOid !== headRefOid) return
      const next = { ...fileCommits.value }
      for (const path of paths) next[path] = result.get(path) ?? []
      fileCommits.value = next
      fileCommitsError.value = null
    } catch (err) {
      if (fileCommitsHeadOid !== headRefOid) return
      fileCommitsError.value =
        err instanceof Error ? err.message : 'Failed to load file commit history'
    } finally {
      if (fileCommitsHeadOid === headRefOid) {
        const loading = new Set(fileCommitsLoading.value)
        for (const path of paths) loading.delete(path)
        fileCommitsLoading.value = loading
      }
    }
  }

  function resetSinceLastReviewDeltaIfStale(): void {
    const baseOid = lastReviewedCommitOid.value
    const headOid = pr.value?.headRefOid ?? null
    const nextKey = baseOid && headOid ? `${baseOid}..${headOid}` : null
    if (nextKey === sinceLastReviewDeltaKey) return
    sinceLastReviewDeltaKey = nextKey
    sinceLastReviewDeltaFiles.value = {}
    sinceLastReviewDeltaLoaded.value = false
    sinceLastReviewDeltaLoading.value = false
    sinceLastReviewDeltaError.value = null
  }

  function applySinceLastReviewDeltaFiles(deltaFiles: PRFile[], key: string | null): void {
    const byPath: Record<string, PRFile> = {}
    for (const f of deltaFiles) {
      byPath[f.path] = f
    }
    sinceLastReviewDeltaKey = key
    sinceLastReviewDeltaFiles.value = byPath
    sinceLastReviewDeltaLoaded.value = true
    sinceLastReviewDeltaError.value = null
    sinceLastReviewPaths.value = new Set(deltaFiles.map((f) => f.path))
  }

  /**
   * Computes and caches the rebase-aware material delta since the reviewer's
   * last submitted review (or recorded reviewed SHA), filtering out upstream
   * merge/rebase noise.
   */
  async function ensureSinceLastReviewDelta(): Promise<void> {
    if (!pr.value) return
    const baseOid = lastReviewedCommitOid.value
    if (!baseOid) {
      resetSinceLastReviewDeltaIfStale()
      return
    }
    resetSinceLastReviewDeltaIfStale()
    if (sinceLastReviewDeltaLoaded.value || sinceLastReviewDeltaLoading.value) return

    const key = `${baseOid}..${pr.value.headRefOid}`
    if (pr.value.isMock) {
      const files = pr.value.files.slice(-2)
      applySinceLastReviewDeltaFiles(files, key)
      return
    }

    const auth = useAuthStore()
    if (!auth.pat) return

    const { owner, repo, headRefOid } = pr.value
    const prFiles = pr.value.files
    sinceLastReviewDeltaLoading.value = true
    try {
      const compareFiles = await fetchCompareDiffFiles(auth.pat, owner, repo, baseOid, headRefOid)
      if (sinceLastReviewDeltaKey !== key) return
      const deltaFiles = computeRebaseAwareDeltaFiles(compareFiles, prFiles)
      applySinceLastReviewDeltaFiles(deltaFiles, key)
    } catch (err) {
      if (sinceLastReviewDeltaKey !== key) return
      sinceLastReviewDeltaError.value =
        err instanceof Error ? err.message : 'Failed to compute delta since last review'
    } finally {
      if (sinceLastReviewDeltaKey === key) {
        sinceLastReviewDeltaLoading.value = false
      }
    }
  }

  async function setCommitFilter(mode: string): Promise<void> {
    if (!pr.value) return
    commitFilter.value = mode
    if (mode === 'all') {
      filteredFiles.value = null
      currentStepIndex.value = 0
      return
    }
    if (pr.value.isMock) {
      if (mode === 'since-last-review') {
        const files = pr.value.files.slice(-2)
        filteredFiles.value = files
        applySinceLastReviewDeltaFiles(
          files,
          lastReviewedCommitOid.value
            ? `${lastReviewedCommitOid.value}..${pr.value.headRefOid}`
            : null,
        )
      } else {
        const idx = pr.value.commits.findIndex((c) => c.oid === mode)
        if (idx >= 0) {
          const start = idx % pr.value.files.length
          filteredFiles.value = pr.value.files.slice(start, start + 2)
        } else {
          filteredFiles.value = pr.value.files.slice(-2)
        }
      }
      currentStepIndex.value = 0
      return
    }

    const auth = useAuthStore()
    if (!auth.pat) {
      refreshError.value = 'GitHub PAT is required to filter by commit.'
      commitFilter.value = 'all'
      filteredFiles.value = null
      return
    }

    isLoadingCommitFilter.value = true
    refreshError.value = null
    try {
      const { owner, repo, headRefOid } = pr.value
      if (mode === 'since-last-review') {
        const baseOid = lastReviewedCommitOid.value
        if (!baseOid) {
          filteredFiles.value = null
          commitFilter.value = 'all'
          return
        }
        const compareFiles = await fetchCompareDiffFiles(auth.pat, owner, repo, baseOid, headRefOid)
        const deltaFiles = computeRebaseAwareDeltaFiles(compareFiles, pr.value.files)
        filteredFiles.value = deltaFiles
        applySinceLastReviewDeltaFiles(deltaFiles, `${baseOid}..${headRefOid}`)
      } else {
        filteredFiles.value = await fetchCommitDiffFiles(auth.pat, owner, repo, mode)
      }
      currentStepIndex.value = 0
    } catch (err) {
      refreshError.value = err instanceof Error ? err.message : 'Failed to load commit diff'
      commitFilter.value = 'all'
      filteredFiles.value = null
    } finally {
      isLoadingCommitFilter.value = false
    }
  }

  async function addDraftComment(
    path: string,
    line: number,
    side: DiffSide,
    body: string,
    startLine?: number,
    startSide?: DiffSide,
  ): Promise<void> {
    if (!pr.value || !body.trim()) return
    const isMultiline = startLine !== undefined && startLine !== line
    const draft: DraftComment = {
      id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      prKey: prKey.value,
      path,
      line,
      side,
      ...(isMultiline ? { startLine, startSide: startSide ?? side } : {}),
      body: body.trim(),
      createdAt: new Date().toISOString(),
    }
    draftComments.value = [...draftComments.value, draft]
    await saveDraftComments(prKey.value, draftComments.value)
  }

  /** Queues a pending comment on the file as a whole rather than a line. */
  async function addFileDraftComment(path: string, body: string): Promise<void> {
    if (!pr.value || !body.trim()) return
    const draft: DraftComment = {
      id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      prKey: prKey.value,
      path,
      subjectType: 'FILE',
      line: 0,
      side: 'RIGHT',
      body: body.trim(),
      createdAt: new Date().toISOString(),
    }
    draftComments.value = [...draftComments.value, draft]
    await saveDraftComments(prKey.value, draftComments.value)
  }

  async function deleteDraftComment(id: string): Promise<void> {
    if (!pr.value) return
    draftComments.value = draftComments.value.filter((d) => d.id !== id)
    await saveDraftComments(prKey.value, draftComments.value)
  }

  async function updateDraftComment(id: string, body: string): Promise<void> {
    if (!pr.value || !body.trim()) return
    const trimmed = body.trim()
    const draft = draftComments.value.find((d) => d.id === id)
    if (!draft || draft.body === trimmed) return

    // A failed submit can leave drafts already pushed into the pending GitHub
    // review; keep that copy in sync so the edit isn't lost on the next submit.
    if (draft.syncedCommentId && !pr.value.isMock) {
      const auth = useAuthStore()
      if (!auth.pat) {
        throw new Error('GitHub PAT is required to edit a pending comment.')
      }
      await apiUpdateReviewComment(auth.pat, draft.syncedCommentId, trimmed)
    }

    draftComments.value = draftComments.value.map((d) =>
      d.id === id ? { ...d, body: trimmed } : d,
    )
    await saveDraftComments(prKey.value, draftComments.value)
  }

  /** Draft the diff viewer should scroll to and highlight once it renders. */
  const focusedDraftId = ref<string | null>(null)

  /** Closes the finish modal and navigates to a pending comment in its file. */
  function focusDraftComment(id: string): void {
    const draft = draftComments.value.find((d) => d.id === id)
    if (!draft) return
    const inTour = () => tourSteps.value.some((s) => s.file.path === draft.path)
    if (!inTour() && commitFilter.value !== 'all') {
      commitFilter.value = 'all'
      filteredFiles.value = null
    }
    if (!inTour() && hiddenPaths.value.has(draft.path)) {
      toggleHideStep(draft.path)
    }
    if (!inTour()) return
    showFinishModal.value = false
    focusedDraftId.value = id
    goToFile(draft.path)
  }

  async function submitCompleteReview(event: ReviewEvent, summary: string): Promise<boolean> {
    if (!pr.value) return false
    const auth = useAuthStore()

    isSubmittingReview.value = true
    submitError.value = null
    submitSuccessMessage.value = null

    try {
      // Demo / mock PR mode: simulate review submission locally
      if (pr.value.isMock) {
        const syncedThreads = draftComments.value.map((d) => ({
          id: `mock_thread_${d.id}`,
          path: d.path,
          subjectType: d.subjectType ?? 'LINE',
          line: d.line,
          side: d.side,
          startLine: d.startLine,
          startSide: d.startSide,
          isResolved: false,
          isOutdated: false,
          comments: [
            {
              id: `mock_c_${d.id}`,
              author: auth.viewer ?? {
                login: 'you (demo)',
                avatarUrl: 'https://avatars.githubusercontent.com/u/0?v=4',
              },
              body: d.body,
              createdAt: d.createdAt,
              isPending: false,
            },
          ],
        }))
        pr.value = {
          ...pr.value,
          threads: [...pr.value.threads, ...syncedThreads],
        }
        draftComments.value = []
        await saveDraftComments(prKey.value, [])
        await markHeadReviewed()
        lastSubmitted.value = {
          prRef: prKey.value,
          prTitle: pr.value.title,
          event,
          commentCount: syncedThreads.length,
        }
        submitSuccessMessage.value = `Demo review submitted (${event}) with ${syncedThreads.length} inline comment(s).`
        showFinishModal.value = false
        screen.value = 'submitted'
        return true
      }

      if (!auth.pat) {
        throw new Error('GitHub PAT is required to submit a review.')
      }

      let reviewId = pr.value.pendingReviewId
      if (!reviewId) {
        reviewId = await createPendingReview(auth.pat, pr.value.id)
        pr.value.pendingReviewId = reviewId
      }

      // Push all unsynced local draft comments into the pending GitHub review
      for (const draft of draftComments.value) {
        if (!draft.syncedThreadId) {
          const added =
            draft.subjectType === 'FILE'
              ? await addFileReviewThread(auth.pat, pr.value.id, reviewId, draft.path, draft.body)
              : await addReviewThread(
                  auth.pat,
                  pr.value.id,
                  reviewId,
                  draft.path,
                  draft.line,
                  draft.side,
                  draft.body,
                  draft.startLine,
                  draft.startSide,
                )
          draft.syncedThreadId = added.threadId
          draft.syncedCommentId = added.commentId
        }
      }

      await submitReview(auth.pat, pr.value.id, reviewId, event, summary.trim())

      const count = draftComments.value.length
      draftComments.value = []
      await saveDraftComments(prKey.value, [])
      await saveReadingPosition(prKey.value, null)
      pr.value.pendingReviewId = null
      syncCachedPR(pr.value)
      await markHeadReviewed()
      lastSubmitted.value = {
        prRef: prKey.value,
        prTitle: pr.value.title,
        event,
        commentCount: count,
      }
      submitSuccessMessage.value = `Review submitted (${event}) with ${count} inline comment(s).`
      showFinishModal.value = false
      screen.value = 'submitted'
      return true
    } catch (err) {
      submitError.value = err instanceof Error ? err.message : 'Failed to submit review'
      return false
    } finally {
      isSubmittingReview.value = false
    }
  }

  async function replyToThread(threadId: string, body: string): Promise<void> {
    if (!pr.value || !body.trim()) return
    const auth = useAuthStore()
    const target = pr.value.threads.find((t) => t.id === threadId)
    if (!target) return

    if (pr.value.isMock) {
      target.comments.push({
        id: `mock_reply_${Date.now()}`,
        author: auth.viewer ?? {
          login: 'you (demo)',
          avatarUrl: 'https://avatars.githubusercontent.com/u/0?v=4',
        },
        body: body.trim(),
        createdAt: new Date().toISOString(),
      })
      return
    }

    if (!auth.pat) {
      throw new Error('GitHub PAT is required to reply to a review thread.')
    }

    const comment = await replyToReviewThread(auth.pat, threadId, body.trim())
    target.comments.push(comment)
    syncCachedPR(pr.value)
  }

  const canApplySuggestions = computed(() =>
    Boolean(
      pr.value &&
        pr.value.state === 'OPEN' &&
        (pr.value.isMock || hasRepoWriteAccess(pr.value.viewerPermission)),
    ),
  )

  async function applySuggestion(threadId: string, suggestionCode: string): Promise<void> {
    if (!pr.value) return
    const auth = useAuthStore()
    const target = pr.value.threads.find((t) => t.id === threadId)
    if (!target) throw new Error('Review thread not found.')
    if (target.subjectType === 'FILE' || target.side !== 'RIGHT') {
      throw new Error('Only line-anchored suggestions on the head side can be applied.')
    }
    const file = pr.value.files.find((f) => f.path === target.path)
    if (!file || file.headContent === null) {
      throw new Error('Full file content is required to apply this suggestion.')
    }

    const startLine = target.startLine ?? target.line
    const endLine = target.line
    const updatedContent = applySuggestionToContent(
      file.headContent,
      startLine,
      endLine,
      suggestionCode,
    )

    if (pr.value.isMock) {
      file.headContent = updatedContent
      target.isResolved = true
      return
    }

    if (!auth.pat) {
      throw new Error('GitHub PAT is required to apply a suggestion.')
    }
    if (!hasRepoWriteAccess(pr.value.viewerPermission)) {
      throw new Error('Write access to the repository is required to apply suggestions.')
    }

    const author = target.comments[0]?.author.login
    const message = author
      ? `Apply suggestion from @${author}`
      : `Apply suggested change to ${file.path}`

    await commitFileContentToBranch(
      auth.pat,
      pr.value.owner,
      pr.value.repo,
      file.path,
      pr.value.headRefName,
      message,
      updatedContent,
    )
    file.headContent = updatedContent
    syncCachedPR(pr.value)
  }

  async function toggleThreadResolved(threadId: string): Promise<void> {
    if (!pr.value) return
    const auth = useAuthStore()
    const target = pr.value.threads.find((t) => t.id === threadId)
    if (!target) return

    const nextState = !target.isResolved
    if (pr.value.isMock) {
      target.isResolved = nextState
      return
    }

    if (!auth.pat) {
      throw new Error('GitHub PAT is required to resolve a review thread.')
    }

    target.isResolved = await setReviewThreadResolved(auth.pat, threadId, nextState)
    syncCachedPR(pr.value)
  }

  async function postPRComment(body: string): Promise<PRIssueComment | null> {
    if (!pr.value || !body.trim()) return null
    const auth = useAuthStore()
    const trimmed = body.trim()

    if (pr.value.isMock) {
      const comment: PRIssueComment = {
        id: `mock_pr_comment_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        author: auth.viewer ?? {
          login: 'you (demo)',
          avatarUrl: 'https://avatars.githubusercontent.com/u/0?v=4',
        },
        body: trimmed,
        createdAt: new Date().toISOString(),
      }
      pr.value = {
        ...pr.value,
        issueComments: [...pr.value.issueComments, comment],
      }
      return comment
    }

    if (!auth.pat) {
      throw new Error('GitHub PAT is required to comment on a Pull Request.')
    }

    const comment = await addPRComment(auth.pat, pr.value.id, trimmed)
    pr.value = {
      ...pr.value,
      issueComments: [...pr.value.issueComments, comment],
    }
    syncCachedPR(pr.value)
    return comment
  }

  async function editReviewComment(
    threadId: string,
    commentId: string,
    body: string,
  ): Promise<void> {
    if (!pr.value || !body.trim()) return
    const trimmed = body.trim()
    const thread = pr.value.threads.find((t) => t.id === threadId)
    const comment = thread?.comments.find((c) => c.id === commentId)
    if (!comment) return

    if (pr.value.isMock) {
      comment.body = trimmed
      return
    }

    const auth = useAuthStore()
    if (!auth.pat) {
      throw new Error('GitHub PAT is required to edit a review comment.')
    }
    comment.body = await apiUpdateReviewComment(auth.pat, commentId, trimmed)
    syncCachedPR(pr.value)
  }

  async function deleteReviewComment(threadId: string, commentId: string): Promise<void> {
    if (!pr.value) return
    const thread = pr.value.threads.find((t) => t.id === threadId)
    if (!thread) return

    if (!pr.value.isMock) {
      const auth = useAuthStore()
      if (!auth.pat) {
        throw new Error('GitHub PAT is required to delete a review comment.')
      }
      await apiDeleteReviewComment(auth.pat, commentId)
    }

    thread.comments = thread.comments.filter((c) => c.id !== commentId)
    if (thread.comments.length === 0) {
      pr.value = {
        ...pr.value,
        threads: pr.value.threads.filter((t) => t.id !== threadId),
      }
    }
    syncCachedPR(pr.value)
  }

  async function editIssueComment(commentId: string, body: string): Promise<void> {
    if (!pr.value || !body.trim()) return
    const trimmed = body.trim()
    const comment = pr.value.issueComments.find((c) => c.id === commentId)
    if (!comment) return

    if (pr.value.isMock) {
      comment.body = trimmed
      return
    }

    const auth = useAuthStore()
    if (!auth.pat) {
      throw new Error('GitHub PAT is required to edit a comment.')
    }
    comment.body = await apiUpdateIssueComment(auth.pat, commentId, trimmed)
    syncCachedPR(pr.value)
  }

  async function deleteIssueComment(commentId: string): Promise<void> {
    if (!pr.value) return
    if (!pr.value.isMock) {
      const auth = useAuthStore()
      if (!auth.pat) {
        throw new Error('GitHub PAT is required to delete a comment.')
      }
      await apiDeleteIssueComment(auth.pat, commentId)
    }
    pr.value = {
      ...pr.value,
      issueComments: pr.value.issueComments.filter((c) => c.id !== commentId),
    }
    syncCachedPR(pr.value)
  }

  function findReactionTarget(
    subjectId: string,
  ): { reactions?: ReactionGroup[] } | null {
    if (!pr.value) return null
    for (const thread of pr.value.threads) {
      const c = thread.comments.find((item) => item.id === subjectId)
      if (c) return c
    }
    const ic = pr.value.issueComments.find((item) => item.id === subjectId)
    if (ic) return ic
    const rev = pr.value.reviews.find((item) => item.id === subjectId)
    if (rev) return rev
    return null
  }

  async function toggleCommentReaction(
    subjectId: string,
    content: ReactionContent,
  ): Promise<void> {
    if (!pr.value) return
    const target = findReactionTarget(subjectId)
    if (!target) return

    const auth = useAuthStore()
    const viewerLogin = auth.viewer?.login ?? (pr.value.isMock ? 'you (demo)' : undefined)
    const prev = target.reactions
      ? target.reactions.map((r) => ({
          ...r,
          reactors: r.reactors ? [...r.reactors] : undefined,
        }))
      : []
    const existing = prev.find((r) => r.content === content)
    const adding = !(existing?.viewerHasReacted ?? false)

    const next: ReactionGroup[] = existing
      ? prev
          .map((r) => {
            if (r.content !== content) return r
            let nextReactors = r.reactors ? [...r.reactors] : undefined
            if (viewerLogin) {
              if (adding) {
                if (!nextReactors) nextReactors = [viewerLogin]
                else if (!nextReactors.includes(viewerLogin)) nextReactors.push(viewerLogin)
              } else if (nextReactors) {
                nextReactors = nextReactors.filter((login) => login !== viewerLogin)
              }
            }
            return {
              ...r,
              count: Math.max(0, r.count + (adding ? 1 : -1)),
              viewerHasReacted: adding,
              ...(nextReactors && nextReactors.length > 0 ? { reactors: nextReactors } : {}),
            }
          })
          .filter((r) => r.count > 0)
      : [
          ...prev,
          {
            content,
            count: 1,
            viewerHasReacted: true,
            ...(viewerLogin ? { reactors: [viewerLogin] } : {}),
          },
        ]

    target.reactions = next

    if (pr.value.isMock) return

    if (!auth.pat) {
      target.reactions = prev
      throw new Error('GitHub PAT is required to react to a comment.')
    }

    try {
      await apiToggleReaction(auth.pat, subjectId, content, adding)
      syncCachedPR(pr.value)
    } catch (err) {
      target.reactions = prev
      throw err
    }
  }

  async function mergePR(method: PRMergeMethod, commitHeadline?: string): Promise<void> {
    if (!pr.value) return
    if (pr.value.isMock) {
      pr.value = { ...pr.value, state: 'MERGED' }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to merge a Pull Request.')
    const nextState = await mergePullRequest(auth.pat, pr.value.id, method, commitHeadline)
    pr.value = { ...pr.value, state: nextState }
    syncCachedPR(pr.value)
  }

  async function closePR(): Promise<void> {
    if (!pr.value) return
    if (pr.value.isMock) {
      pr.value = { ...pr.value, state: 'CLOSED' }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to close a Pull Request.')
    const nextState = await closePullRequest(auth.pat, pr.value.id)
    pr.value = { ...pr.value, state: nextState }
    syncCachedPR(pr.value)
  }

  async function reopenPR(): Promise<void> {
    if (!pr.value) return
    if (pr.value.isMock) {
      pr.value = { ...pr.value, state: 'OPEN' }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to reopen a Pull Request.')
    const nextState = await reopenPullRequest(auth.pat, pr.value.id)
    pr.value = { ...pr.value, state: nextState }
    syncCachedPR(pr.value)
  }

  async function editPRDescription(body: string): Promise<void> {
    if (!pr.value) return
    const next = body.trimEnd()
    if (pr.value.isMock) {
      pr.value = { ...pr.value, body: next }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to edit the PR description.')
    const saved = await updatePullRequestBody(auth.pat, pr.value.id, next)
    pr.value = { ...pr.value, body: saved }
    syncCachedPR(pr.value)
  }

  function applyPRTitleUpdate(saved: string): void {
    if (!pr.value) return
    pr.value = { ...pr.value, title: saved }
    syncActiveTabMetadata()
    if (!pr.value.isMock) {
      syncCachedPR(pr.value)
      persistOpenTabs()
      const key = prKey.value
      let recentChanged = false
      const nextRecent = recentPRs.value.map((item) => {
        if (prRefKey(item.summary) === key && item.summary.title !== saved) {
          recentChanged = true
          return { ...item, summary: { ...item.summary, title: saved } }
        }
        return item
      })
      if (recentChanged) {
        recentPRs.value = nextRecent
        void saveRecentPRs(recentPRs.value)
      }
    }
    if (prStack.value && prStack.value.current.number === pr.value.number) {
      prStack.value.current.title = saved
    }
  }

  async function editPRTitle(title: string): Promise<void> {
    if (!pr.value) return
    const next = title.trim()
    if (!next) throw new Error('PR title cannot be empty.')
    if (next === pr.value.title) return
    if (pr.value.isMock) {
      applyPRTitleUpdate(next)
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to edit the PR title.')
    const saved = await updatePullRequestTitle(auth.pat, pr.value.id, next)
    applyPRTitleUpdate(saved)
  }

  function applyPRBaseUpdate(saved: string): void {
    if (!pr.value) return
    pr.value = { ...pr.value, baseRefName: saved }
    if (!pr.value.isMock) {
      syncCachedPR(pr.value)
      const key = prKey.value
      let recentChanged = false
      const nextRecent = recentPRs.value.map((item) => {
        if (prRefKey(item.summary) === key && item.summary.baseRefName !== saved) {
          recentChanged = true
          return { ...item, summary: { ...item.summary, baseRefName: saved } }
        }
        return item
      })
      if (recentChanged) {
        recentPRs.value = nextRecent
        void saveRecentPRs(recentPRs.value)
      }
    }
  }

  async function changePRBase(baseRefName: string): Promise<void> {
    if (!pr.value) return
    if (pr.value.state !== 'OPEN') {
      throw new Error('Base branch can only be changed on open pull requests.')
    }
    const next = baseRefName.trim()
    if (!next) throw new Error('Base branch cannot be empty.')
    if (next === pr.value.baseRefName) return
    if (!pr.value.isCrossRepository && next === pr.value.headRefName) {
      throw new Error('Base branch cannot match the head branch.')
    }
    if (pr.value.isMock) {
      applyPRBaseUpdate(next)
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to change the PR base branch.')
    const saved = await updatePullRequestBase(auth.pat, pr.value.id, next)
    applyPRBaseUpdate(saved)
    await refreshCurrentPR({ silent: true })
  }

  async function setPRDraft(isDraft: boolean): Promise<void> {
    if (!pr.value) return
    if (pr.value.isMock) {
      pr.value = { ...pr.value, isDraft }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to update draft status.')
    const nextDraft = await setPullRequestDraft(auth.pat, pr.value.id, isDraft)
    pr.value = { ...pr.value, isDraft: nextDraft }
    syncCachedPR(pr.value)
  }

  /**
   * Reviewer autocomplete lookup. Excludes the PR author and users who are
   * already requested; falls back to mock candidates in offline demo mode.
   */
  async function searchReviewerCandidates(query: string): Promise<ReviewerCandidate[]> {
    if (!pr.value) return []
    const exclude = [
      pr.value.author.login,
      ...pr.value.requestedReviewers.filter((r) => r.type === 'user').map((r) => r.login),
    ]
    if (pr.value.isMock) {
      return mergeReviewerCandidates(
        MOCK_REVIEWER_CANDIDATES.suggested,
        MOCK_REVIEWER_CANDIDATES.assignable,
        { query, exclude },
      )
    }
    const auth = useAuthStore()
    if (!auth.pat) return []
    const { owner, repo, number } = pr.value
    return fetchReviewerCandidates(auth.pat, owner, repo, number, query, exclude)
  }

  async function addReviewer(login: string): Promise<void> {
    const clean = login.trim().replace(/^@/, '')
    if (!pr.value || !clean) return
    if (pr.value.isMock) {
      if (!pr.value.requestedReviewers.some((r) => r.type === 'user' && r.login === clean)) {
        const knownAvatar =
          pr.value.reviews.find((r) => r.author.login === clean)?.author.avatarUrl ?? ''
        pr.value = {
          ...pr.value,
          requestedReviewers: [
            ...pr.value.requestedReviewers,
            { type: 'user', login: clean, avatarUrl: knownAvatar },
          ],
        }
      }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to request reviewers.')
    const { owner, repo, number } = pr.value
    const reviewers = await requestPullRequestReviewers(auth.pat, owner, repo, number, [clean])
    const teams = pr.value.requestedReviewers.filter((r) => r.type === 'team')
    pr.value = { ...pr.value, requestedReviewers: [...reviewers, ...teams] }
    syncCachedPR(pr.value)
  }

  async function removeReviewer(login: string, isTeam = false): Promise<void> {
    if (!pr.value) return
    if (!pr.value.isMock) {
      const auth = useAuthStore()
      if (!auth.pat) throw new Error('GitHub PAT is required to remove reviewers.')
      const { owner, repo, number } = pr.value
      await removePullRequestReviewers(
        auth.pat,
        owner,
        repo,
        number,
        isTeam ? [] : [login],
        isTeam ? [login] : [],
      )
    }
    pr.value = {
      ...pr.value,
      requestedReviewers: pr.value.requestedReviewers.filter(
        (r) => !(r.login === login && (r.type === 'team') === isTeam),
      ),
    }
    syncCachedPR(pr.value)
  }

  /**
   * Assignee autocomplete lookup. Excludes users who are already assigned;
   * allows assigning the PR author and falls back to mock candidates offline.
   */
  async function searchAssigneeCandidates(query: string): Promise<ReviewerCandidate[]> {
    if (!pr.value) return []
    const exclude = (pr.value.assignees ?? []).map((u) => u.login)
    if (pr.value.isMock) {
      return mergeReviewerCandidates([], MOCK_REVIEWER_CANDIDATES.assignable, { query, exclude })
    }
    const auth = useAuthStore()
    if (!auth.pat) return []
    const { owner, repo, number } = pr.value
    return fetchReviewerCandidates(auth.pat, owner, repo, number, query, exclude)
  }

  async function addAssignee(login: string): Promise<void> {
    const clean = login.trim().replace(/^@/, '')
    if (!pr.value || !clean) return
    if (pr.value.isMock) {
      const current = pr.value.assignees ?? []
      if (!current.some((u) => u.login.toLowerCase() === clean.toLowerCase())) {
        const candidate = MOCK_REVIEWER_CANDIDATES.assignable.find(
          (c) => c.login.toLowerCase() === clean.toLowerCase(),
        )
        const knownAvatar =
          candidate?.avatarUrl ??
          (pr.value.author.login.toLowerCase() === clean.toLowerCase()
            ? pr.value.author.avatarUrl
            : '')
        pr.value = {
          ...pr.value,
          assignees: [
            ...current,
            { login: candidate?.login ?? clean, name: candidate?.name ?? null, avatarUrl: knownAvatar },
          ],
        }
      }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to assign users.')
    const { owner, repo, number } = pr.value
    const assignees = await addPullRequestAssignees(auth.pat, owner, repo, number, [clean])
    pr.value = { ...pr.value, assignees }
    if (pulseBaseline) {
      pulseBaseline = {
        ...pulseBaseline,
        assigneeLogins: [...new Set(assignees.map((u) => u.login.toLowerCase()))].sort(),
      }
    }
    syncCachedPR(pr.value)
  }

  async function removeAssignee(login: string): Promise<void> {
    if (!pr.value) return
    if (pr.value.isMock) {
      pr.value = {
        ...pr.value,
        assignees: (pr.value.assignees ?? []).filter(
          (u) => u.login.toLowerCase() !== login.toLowerCase(),
        ),
      }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to unassign users.')
    const { owner, repo, number } = pr.value
    const assignees = await removePullRequestAssignees(auth.pat, owner, repo, number, [login])
    pr.value = { ...pr.value, assignees }
    if (pulseBaseline) {
      pulseBaseline = {
        ...pulseBaseline,
        assigneeLogins: [...new Set(assignees.map((u) => u.login.toLowerCase()))].sort(),
      }
    }
    syncCachedPR(pr.value)
  }

  const STACK_CACHE_TTL_MS = 60_000
  const prStack = ref<InferredPRStack | null>(null)
  const isLoadingPRStack = ref(false)
  const repoStackCache = new Map<string, CachedRepoPRStack>()
  let repoStackCacheHydrated = false
  let repoStackHydrationPromise: Promise<void> | null = null
  let stackLoadSeq = 0

  function hydrateRepoStackCache(saved: Record<string, CachedRepoPRStack>): void {
    for (const [key, entry] of Object.entries(saved)) {
      const existing = repoStackCache.get(key)
      if (!existing || entry.fetchedAt > existing.fetchedAt) {
        repoStackCache.set(key, entry)
      }
    }
    repoStackCacheHydrated = true
  }

  const syncSavedStacks = loadRepoStackCacheSync()
  if (syncSavedStacks) {
    hydrateRepoStackCache(syncSavedStacks)
  }

  async function ensureRepoStackCacheHydrated(): Promise<void> {
    if (repoStackCacheHydrated) return
    if (!repoStackHydrationPromise) {
      repoStackHydrationPromise = loadRepoStackCache()
        .then((saved) => {
          hydrateRepoStackCache(saved)
        })
        .catch(() => {
          repoStackCacheHydrated = true
        })
        .finally(() => {
          repoStackHydrationPromise = null
        })
    }
    await repoStackHydrationPromise
  }

  function inferStackFromInbox(
    current: PullRequestData,
    defaultBranch?: string,
  ): InferredPRStack | null {
    if (current.isCrossRepository) return null
    const auth = useAuthStore()
    const ownerLower = current.owner.toLowerCase()
    const repoLower = current.repo.toLowerCase()
    const candidates: PRStackCandidate[] = []
    for (const item of auth.requestedPRs) {
      if (
        item.isCrossRepository ||
        !item.baseRefName ||
        item.owner.toLowerCase() !== ownerLower ||
        item.repo.toLowerCase() !== repoLower
      ) {
        continue
      }
      candidates.push({
        owner: item.owner,
        repo: item.repo,
        number: item.number,
        title: item.title,
        url: item.url,
        state: 'OPEN',
        isDraft: item.isDraft,
        baseRefName: item.baseRefName,
        headRefName: item.headRefName,
        isCrossRepository: item.isCrossRepository,
        reviewDecision: item.reviewDecision,
        ciState: item.ciState,
      })
    }
    if (candidates.length === 0) return null
    return inferPRStack(current, candidates, defaultBranch ?? 'main')
  }

  const showPRStackSkeleton = computed<boolean>(() => {
    if (prStack.value || !isLoadingPRStack.value) return false
    const current = pr.value
    if (!current || current.isMock || current.isCrossRepository) return false
    const key = `${current.owner.toLowerCase()}/${current.repo.toLowerCase()}`
    const knownDefault = repoStackCache.get(key)?.defaultBranch
    if (knownDefault) {
      return current.baseRefName !== knownDefault
    }
    return current.baseRefName !== 'main' && current.baseRefName !== 'master'
  })

  async function refreshPRStack(options?: { force?: boolean }) {
    const current = pr.value
    const seq = ++stackLoadSeq
    if (!current) {
      prStack.value = null
      isLoadingPRStack.value = false
      return
    }
    if (current.isMock) {
      prStack.value = inferPRStack(current, MOCK_STACK_CANDIDATES, 'main')
      isLoadingPRStack.value = false
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) {
      prStack.value = null
      isLoadingPRStack.value = false
      return
    }

    if (!repoStackCacheHydrated) {
      await ensureRepoStackCacheHydrated()
      if (seq !== stackLoadSeq || pr.value?.id !== current.id) return
    }

    const key = `${current.owner.toLowerCase()}/${current.repo.toLowerCase()}`
    const cached = repoStackCache.get(key)
    const now = Date.now()
    if (cached && !options?.force && now - cached.fetchedAt < STACK_CACHE_TTL_MS) {
      prStack.value = inferPRStack(current, cached.prs, cached.defaultBranch)
      isLoadingPRStack.value = false
      return
    }

    if (cached) {
      // Stale-while-revalidate: render cached stack immediately and refresh silently in background
      prStack.value = inferPRStack(current, cached.prs, cached.defaultBranch)
    } else {
      // Cold miss: seed optimistically from inbox if available, otherwise clear stale stack
      prStack.value = inferStackFromInbox(current)
    }

    isLoadingPRStack.value = true
    try {
      const { defaultBranch, prs } = await fetchOpenRepoPRsForStack(
        auth.pat,
        current.owner,
        current.repo,
      )
      const entry: CachedRepoPRStack = { defaultBranch, prs, fetchedAt: Date.now() }
      repoStackCache.set(key, entry)
      void saveRepoStackCacheEntry(key, entry)
      if (seq === stackLoadSeq && pr.value?.id === current.id) {
        prStack.value = inferPRStack(pr.value, prs, defaultBranch)
      }
    } catch {
      // Best-effort stack inference
    } finally {
      if (seq === stackLoadSeq) {
        isLoadingPRStack.value = false
      }
    }
  }

  watch(
    () => (pr.value ? `${pr.value.id}:${pr.value.baseRefName}:${pr.value.headRefName}` : null),
    () => {
      void refreshPRStack()
    },
    { immediate: true },
  )

  const repoLabelsCache = new Map<string, import('@/types/pr').PRLabel[]>()

  async function loadRepoLabels(): Promise<import('@/types/pr').PRLabel[]> {
    if (!pr.value) return []
    if (pr.value.isMock) return MOCK_REPO_LABELS
    const key = `${pr.value.owner}/${pr.value.repo}`.toLowerCase()
    const cached = repoLabelsCache.get(key)
    if (cached) return cached
    const auth = useAuthStore()
    if (!auth.pat) return []
    const labels = await fetchRepoLabels(auth.pat, pr.value.owner, pr.value.repo)
    repoLabelsCache.set(key, labels)
    return labels
  }

  async function addLabels(names: string[]): Promise<void> {
    const cleaned = names.map((n) => n.trim()).filter(Boolean)
    if (!pr.value || cleaned.length === 0) return
    if (pr.value.isMock) {
      const existing = new Set(pr.value.labels.map((l) => l.name))
      const added = cleaned
        .filter((n) => !existing.has(n))
        .map((name) => {
          const match = MOCK_REPO_LABELS.find((l) => l.name.toLowerCase() === name.toLowerCase())
          return match ?? { name, color: '8b949e' }
        })
      pr.value = { ...pr.value, labels: [...pr.value.labels, ...added] }
      return
    }
    const auth = useAuthStore()
    if (!auth.pat) throw new Error('GitHub PAT is required to add labels.')
    const { owner, repo, number } = pr.value
    const labels = await addPullRequestLabels(auth.pat, owner, repo, number, cleaned)
    pr.value = { ...pr.value, labels }
    syncCachedPR(pr.value)
  }

  async function removeLabel(name: string): Promise<void> {
    if (!pr.value) return
    if (!pr.value.isMock) {
      const auth = useAuthStore()
      if (!auth.pat) throw new Error('GitHub PAT is required to remove labels.')
      const { owner, repo, number } = pr.value
      await removePullRequestLabel(auth.pat, owner, repo, number, name)
    }
    pr.value = {
      ...pr.value,
      labels: pr.value.labels.filter((l) => l.name !== name),
    }
    syncCachedPR(pr.value)
  }

  return {
    screen,
    activeView,
    pr,
    prStack,
    isLoadingPRStack,
    showPRStackSkeleton,
    lastSubmitted,
    tourDirection,
    currentStepIndex,
    tourStarted,
    reviewedPaths,
    draftComments,
    repoPaths,
    recentPRs,
    openTabs,
    inboxPeekOpen,
    toggleInboxPeek,
    openPRInBackgroundTab,
    switchToTab,
    closeTab,
    currentRepoPath,
    isLoadingPR,
    loadingPRKey,
    isRefreshingPR,
    prHasRemoteUpdates,
    remoteUpdateSummary,
    prError,
    refreshError,
    isSubmittingReview,
    submitError,
    submitSuccessMessage,
    sidebarOpen,
    commentPulloutOpen,
    commentPulloutScope,
    activeThreadId,
    focusedFileComments,
    orderedUnresolvedThreads,
    activeUnresolvedThreadIndex,
    toggleCommentPullout,
    setCommentPulloutScope,
    openCommentPullout,
    zenMode,
    toggleZenMode,
    ignoreWhitespace,
    showUnresolvedOnly,
    commitFilter,
    isLoadingCommitFilter,
    recordedLastReviewedSha,
    latestSubmittedReview,
    lastReviewedCommitOid,
    sinceLastReviewPaths,
    sinceLastReviewDeltaFiles,
    sinceLastReviewDeltaLoaded,
    sinceLastReviewDeltaLoading,
    sinceLastReviewDeltaError,
    ensureSinceLastReviewDelta,
    markHeadReviewed,
    pinnedPaths,
    hiddenPaths,
    customOrderPaths,
    showLoaderModal,
    showCreatePRModal,
    createPRRepoKey,
    openCreatePRModal,
    closeCreatePRModal,
    showFinishModal,
    prKey,
    movedCodeIndex,
    equivalenceByPath,
    tourSteps,
    currentStep,
    reviewedCount,
    progressPercent,
    hasUnreviewedSteps,
    isTourComplete,
    showTourCompleteBanner,
    tourCompletionSequence,
    dismissTourCompleteBanner,
    openFinishReview,
    init,
    linkRepoPath,
    unlinkRepoPath,
    togglePinRecentPR,
    removeRecentPR,
    clearRecentPRs,
    loadMockPR,
    loadPRByUrl,
    loadPRByRepo,
    dismissPRLoading,
    openStackPR,
    refreshCurrentPR,
    checkForRemotePRUpdates,
    dismissRemoteUpdates,
    backToInbox,
    resumeActivePR,
    hasCachedPR,
    setStepScrollTop,
    getStepScrollTop,
    setTourDirection,
    openOverview,
    toggleOverview,
    startTour,
    goToStep,
    goToFile,
    goToFileLine,
    goToThread,
    nextUnresolvedThread,
    prevUnresolvedThread,
    focusedLine,
    clearAllCachedReviewData,
    nextStep,
    prevStep,
    nextUnreviewedStep,
    toggleReviewed,
    isStepReviewed,
    toggleIgnoreWhitespace,
    toggleShowUnresolvedOnly,
    setCommitFilter,
    fileCommits,
    fileCommitsLoading,
    fileCommitsError,
    ensureFileCommitsForStep,
    togglePinStep,
    toggleHideStep,
    moveStep,
    hideGeneratedSteps,
    resetTourCustomization,
    addDraftComment,
    addFileDraftComment,
    updateDraftComment,
    deleteDraftComment,
    focusedDraftId,
    focusDraftComment,
    replyToThread,
    canApplySuggestions,
    applySuggestion,
    toggleThreadResolved,
    postPRComment,
    editReviewComment,
    deleteReviewComment,
    editIssueComment,
    deleteIssueComment,
    toggleCommentReaction,
    mergePR,
    closePR,
    reopenPR,
    setPRDraft,
    editPRDescription,
    editPRTitle,
    changePRBase,
    addReviewer,
    searchReviewerCandidates,
    removeReviewer,
    addAssignee,
    searchAssigneeCandidates,
    removeAssignee,
    addLabels,
    loadRepoLabels,
    removeLabel,
    submitCompleteReview,
  }
})
