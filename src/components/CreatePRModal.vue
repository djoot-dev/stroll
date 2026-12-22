<script setup lang="ts">
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  GitPullRequestDraft,
  Layers,
  ListChecks,
  Loader2,
  Plus,
  RefreshCw,
  Tag,
  Upload,
  UserCheck,
  Users,
  X,
} from '@lucide/vue'
import { computed, nextTick, ref, watch } from 'vue'
import LabelPicker from '@/components/LabelPicker.vue'
import MarkdownEditor from '@/components/MarkdownEditor.vue'
import ReviewerPicker from '@/components/ReviewerPicker.vue'
import SelectDropdown from '@/components/SelectDropdown.vue'
import {
  addPullRequestAssignees,
  addPullRequestLabels,
  createPullRequest,
  fetchRepoCreateContext,
  fetchRepoLabels,
  fetchRepoReviewerCandidates,
  requestPullRequestReviewers,
  type RepoOpenPRRef,
  type ReviewerCandidate,
} from '@/services/github'
import {
  copyToClipboard,
  gitInspectPrBranch,
  gitPushBranch,
  gitStageAndCommit,
  isTauriRuntime,
  type LocalPrBranchInfo,
} from '@/services/native'
import {
  appendMarkdownSection,
  createDemoBranchInfo,
  formatCommitListMarkdown,
  formatTourBreakdownMarkdown,
  groupChangedFilesByLayer,
  suggestPRBody,
  suggestPRTitle,
} from '@/services/prCreate'
import { useAuthStore } from '@/stores/auth'
import { useCheckoutStore } from '@/stores/checkout'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import { useToastStore } from '@/stores/toast'
import type { PRLabel } from '@/types/pr'

const auth = useAuthStore()
const checkout = useCheckoutStore()
const review = useReviewStore()
const settings = useSettingsStore()
const toast = useToastStore()

const DEMO_REVIEWERS: ReviewerCandidate[] = [
  { login: 'maya-chen', name: 'Maya Chen', avatarUrl: '', suggested: true },
  { login: 'alex-rivera', name: 'Alex Rivera', avatarUrl: '', suggested: false },
  { login: 'sam-patel', name: 'Sam Patel', avatarUrl: '', suggested: false },
]

const DEMO_LABELS: PRLabel[] = [
  { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
  { name: 'ui/ux', color: 'd4c5f9', description: 'Interface and experience polish' },
  { name: 'bug', color: 'd73a4a', description: 'Something is not working' },
]

const isDemoMode = computed(() => !isTauriRuntime())

const linkedRepoEntries = computed(() =>
  Object.entries(review.repoPaths).map(([ownerRepo, path]) => ({ ownerRepo, path })),
)

const selectedRepoKey = ref('')
const branchInfo = ref<LocalPrBranchInfo | null>(null)
const remoteBranches = ref<string[]>([])
const openPRs = ref<RepoOpenPRRef[]>([])
const baseBranch = ref('main')

const isLoadingBranch = ref(false)
const loadError = ref<string | null>(null)

// Form state
const title = ref('')
const titleTouched = ref(false)
const body = ref('')
const bodyTouched = ref(false)
const isDraft = ref(false)
const titleInputRef = ref<HTMLInputElement | null>(null)

// Uncommitted changes state
const uncommittedExpanded = ref(true)
const selectedUncommittedPaths = ref<string[]>([])
const commitMessage = ref('')
const commitWithPR = ref(false)
const isCommitting = ref(false)

// Tour preview accordion
const filesPreviewOpen = ref(false)

// Reviewers, Assignees & Labels
const selectedReviewers = ref<string[]>([])
const showReviewerPicker = ref(false)
const selectedAssignees = ref<string[]>([])
const showAssigneePicker = ref(false)
const selectedLabels = ref<PRLabel[]>([])
const showLabelPicker = ref(false)
const cachedRepoLabels = ref<PRLabel[] | null>(null)

// Submission state
const isSubmitting = ref(false)
const submitStage = ref<string | null>(null)
const submitError = ref<string | null>(null)

const parsedOwnerRepo = computed(() => {
  const key = selectedRepoKey.value || branchInfo.value?.ownerRepo || ''
  const parts = key.split('/')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  return { owner: parts[0], repo: parts[1] }
})

const availableBaseBranches = computed(() => {
  const set = new Set<string>()
  if (branchInfo.value?.defaultBranch) set.add(branchInfo.value.defaultBranch)
  if (baseBranch.value) set.add(baseBranch.value)
  for (const b of branchInfo.value?.remoteBranches ?? []) set.add(b)
  for (const b of remoteBranches.value) set.add(b)
  if (branchInfo.value?.headBranch) {
    set.delete(branchInfo.value.headBranch)
  }
  return [...set].sort((a, b) => {
    if (a === branchInfo.value?.defaultBranch) return -1
    if (b === branchInfo.value?.defaultBranch) return 1
    return a.localeCompare(b)
  })
})

const baseBranchOptions = computed(() =>
  availableBaseBranches.value.map((b) => ({ value: b, label: b })),
)

const repoOptions = computed(() =>
  linkedRepoEntries.value.map((entry) => ({ value: entry.ownerRepo, label: entry.ownerRepo })),
)

const existingOpenPR = computed<RepoOpenPRRef | null>(() => {
  const head = branchInfo.value?.headBranch
  if (!head) return null
  return openPRs.value.find((pr) => pr.headRefName === head) ?? null
})

const stackedParentPR = computed<RepoOpenPRRef | null>(() => {
  if (!baseBranch.value) return null
  return openPRs.value.find((pr) => pr.headRefName === baseBranch.value) ?? null
})

const layerGroups = computed(() =>
  groupChangedFilesByLayer(branchInfo.value?.changedFiles ?? []),
)

const totalAdditions = computed(() =>
  (branchInfo.value?.changedFiles ?? []).reduce((s, f) => s + f.additions, 0),
)

const totalDeletions = computed(() =>
  (branchInfo.value?.changedFiles ?? []).reduce((s, f) => s + f.deletions, 0),
)

const hasUncommitted = computed(
  () => (branchInfo.value?.uncommittedFiles.length ?? 0) > 0,
)

const willCommitOnSubmit = computed(
  () =>
    hasUncommitted.value &&
    commitWithPR.value &&
    selectedUncommittedPaths.value.length > 0 &&
    commitMessage.value.trim().length > 0,
)

const needsPush = computed(() => {
  if (!branchInfo.value) return false
  return !branchInfo.value.hasUpstream || branchInfo.value.aheadOfUpstream > 0 || willCommitOnSubmit.value
})

const hasCommitsOrPendingCommit = computed(
  () => (branchInfo.value?.commits.length ?? 0) > 0 || willCommitOnSubmit.value,
)

const isSameAsBase = computed(
  () => Boolean(branchInfo.value?.headBranch && branchInfo.value.headBranch === baseBranch.value),
)

const canSubmit = computed(() => {
  if (isSubmitting.value || isCommitting.value || isLoadingBranch.value) return false
  if (!branchInfo.value?.headBranch) return false
  if (isSameAsBase.value) return false
  if (existingOpenPR.value) return false
  if (!title.value.trim()) return false
  if (!hasCommitsOrPendingCommit.value) return false
  if (!isDemoMode.value && !auth.pat) return false
  if (!parsedOwnerRepo.value) return false
  return true
})

const primaryActionLabel = computed(() => {
  if (isSubmitting.value && submitStage.value) return submitStage.value
  const prKind = isDraft.value ? 'Draft PR' : 'PR'
  if (willCommitOnSubmit.value) return `Commit, Push & Open ${prKind}`
  if (needsPush.value) return `Push & Open ${prKind}`
  return `Open ${prKind}`
})

function pickInitialRepoKey(): string {
  if (review.createPRRepoKey && review.repoPaths[review.createPRRepoKey]) {
    return review.createPRRepoKey
  }
  if (review.pr) {
    const activeKey = `${review.pr.owner}/${review.pr.repo}`
    if (review.repoPaths[activeKey]) return activeKey
  }
  const first = linkedRepoEntries.value[0]
  if (first) return first.ownerRepo
  return isDemoMode.value ? 'acme/stroll-demo' : ''
}

function applyDeterministicAutofill(info: LocalPrBranchInfo, force = false) {
  if (force || !titleTouched.value) {
    title.value = suggestPRTitle(info.headBranch ?? '', info.commits)
  }
  if (force || !bodyTouched.value) {
    body.value = suggestPRBody(info.prTemplate, info.commits)
  }
}

function resetModalState() {
  loadError.value = null
  submitError.value = null
  submitStage.value = null
  titleTouched.value = false
  bodyTouched.value = false
  selectedReviewers.value = []
  selectedAssignees.value = []
  selectedLabels.value = []
  showReviewerPicker.value = false
  showAssigneePicker.value = false
  showLabelPicker.value = false
  cachedRepoLabels.value = null
  commitMessage.value = ''
  commitWithPR.value = false
  filesPreviewOpen.value = false
  openPRs.value = []
  remoteBranches.value = []
}

async function inspectSelectedRepo(requestedBase?: string | null, forceAutofill = false) {
  loadError.value = null
  submitError.value = null

  if (isDemoMode.value) {
    const demo = createDemoBranchInfo(selectedRepoKey.value || 'acme/stroll-demo')
    if (requestedBase) {
      demo.baseBranch = requestedBase
    }
    branchInfo.value = demo
    baseBranch.value = demo.baseBranch
    remoteBranches.value = demo.remoteBranches
    selectedUncommittedPaths.value = demo.uncommittedFiles.map((f) => f.path)
    applyDeterministicAutofill(demo, forceAutofill)
    return
  }

  const repoPath = review.repoPaths[selectedRepoKey.value]
  if (!repoPath) {
    branchInfo.value = null
    return
  }

  isLoadingBranch.value = true
  try {
    const info = await gitInspectPrBranch(repoPath, requestedBase ?? null)
    branchInfo.value = info
    baseBranch.value = info.baseBranch
    selectedUncommittedPaths.value = info.uncommittedFiles.map((f) => f.path)
    applyDeterministicAutofill(info, forceAutofill)

    if (auth.pat && parsedOwnerRepo.value) {
      try {
        const ctx = await fetchRepoCreateContext(
          auth.pat,
          parsedOwnerRepo.value.owner,
          parsedOwnerRepo.value.repo,
        )
        remoteBranches.value = ctx.branches
        openPRs.value = ctx.openPRs
      } catch {
        // Remote context is a convenience; local inspection still works offline.
      }
    }
  } catch (err) {
    branchInfo.value = null
    loadError.value = err instanceof Error ? err.message : String(err)
  } finally {
    isLoadingBranch.value = false
  }
}

watch(
  () => review.showCreatePRModal,
  async (isOpen) => {
    if (!isOpen) return
    resetModalState()
    selectedRepoKey.value = pickInitialRepoKey()
    await inspectSelectedRepo(null, true)
    await nextTick()
    if (!title.value) {
      titleInputRef.value?.focus()
    }
  },
)

function closeModal() {
  if (isSubmitting.value || isCommitting.value) return
  review.closeCreatePRModal()
}

async function handleRepoChange(nextRepo: string) {
  selectedRepoKey.value = nextRepo
  resetModalState()
  await inspectSelectedRepo(null, true)
}

async function handleBaseBranchChange(nextBase: string) {
  baseBranch.value = nextBase
  await inspectSelectedRepo(nextBase, false)
}

function toggleUncommittedPath(path: string) {
  if (selectedUncommittedPaths.value.includes(path)) {
    selectedUncommittedPaths.value = selectedUncommittedPaths.value.filter((p) => p !== path)
  } else {
    selectedUncommittedPaths.value = [...selectedUncommittedPaths.value, path]
  }
}

function toggleSelectAllUncommitted() {
  const all = (branchInfo.value?.uncommittedFiles ?? []).map((f) => f.path)
  if (selectedUncommittedPaths.value.length === all.length) {
    selectedUncommittedPaths.value = []
  } else {
    selectedUncommittedPaths.value = all
  }
}

async function handleStageAndCommitNow() {
  if (!branchInfo.value || isCommitting.value) return
  const msg = commitMessage.value.trim()
  if (!msg || selectedUncommittedPaths.value.length === 0) return

  submitError.value = null
  isCommitting.value = true
  try {
    if (isDemoMode.value) {
      const committedPaths = new Set(selectedUncommittedPaths.value)
      const nextCommit = {
        oid: 'c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
        shortOid: 'c3d4e5f',
        subject: msg.split('\n')[0] ?? msg,
        body: msg.split('\n').slice(1).join('\n').trim(),
      }
      const nextChanged = [...branchInfo.value.changedFiles]
      for (const path of committedPaths) {
        if (!nextChanged.some((f) => f.path === path)) {
          nextChanged.push({ path, status: 'modified', additions: 18, deletions: 4 })
        }
      }
      branchInfo.value = {
        ...branchInfo.value,
        commits: [...branchInfo.value.commits, nextCommit],
        changedFiles: nextChanged,
        uncommittedFiles: branchInfo.value.uncommittedFiles.filter(
          (f) => !committedPaths.has(f.path),
        ),
        aheadOfUpstream: branchInfo.value.aheadOfUpstream + 1,
      }
      selectedUncommittedPaths.value = branchInfo.value.uncommittedFiles.map((f) => f.path)
      commitMessage.value = ''
      commitWithPR.value = false
      applyDeterministicAutofill(branchInfo.value, false)
      toast.show(`Committed ${committedPaths.size} file${committedPaths.size === 1 ? '' : 's'} (${nextCommit.shortOid})`, {
        tone: 'pine',
      })
      return
    }

    const repoPath = review.repoPaths[selectedRepoKey.value]
    if (!repoPath) return
    const result = await gitStageAndCommit(repoPath, selectedUncommittedPaths.value, msg)
    commitMessage.value = ''
    commitWithPR.value = false
    toast.show(`Committed ${result.shortOid}`, { tone: 'pine' })
    await inspectSelectedRepo(baseBranch.value, false)
  } catch (err) {
    submitError.value = err instanceof Error ? err.message : String(err)
  } finally {
    isCommitting.value = false
  }
}

function handleInsertCommits() {
  if (!branchInfo.value) return
  const snippet = formatCommitListMarkdown(branchInfo.value.commits)
  if (!snippet) return
  bodyTouched.value = true
  body.value = appendMarkdownSection(body.value, `### Commits\n\n${snippet}`)
}

function handleInsertTourBreakdown() {
  if (!branchInfo.value) return
  const snippet = formatTourBreakdownMarkdown(branchInfo.value.changedFiles)
  if (!snippet) return
  bodyTouched.value = true
  body.value = appendMarkdownSection(body.value, snippet)
}

function handleInsertTemplate() {
  if (!branchInfo.value?.prTemplate) return
  bodyTouched.value = true
  body.value = appendMarkdownSection(body.value, branchInfo.value.prTemplate)
}

async function searchReviewers(query: string): Promise<ReviewerCandidate[]> {
  const exclude = [...selectedReviewers.value]
  if (auth.viewer?.login) exclude.push(auth.viewer.login)

  if (isDemoMode.value) {
    const q = query.trim().toLowerCase()
    return DEMO_REVIEWERS.filter(
      (r) =>
        !exclude.includes(r.login) &&
        (!q || r.login.toLowerCase().includes(q) || (r.name?.toLowerCase().includes(q) ?? false)),
    )
  }
  if (!auth.pat || !parsedOwnerRepo.value) return []
  return await fetchRepoReviewerCandidates(
    auth.pat,
    parsedOwnerRepo.value.owner,
    parsedOwnerRepo.value.repo,
    query,
    exclude,
  )
}

function handleAddReviewer(login: string) {
  const clean = login.trim().replace(/^@/, '')
  if (clean && !selectedReviewers.value.includes(clean)) {
    selectedReviewers.value = [...selectedReviewers.value, clean]
  }
  showReviewerPicker.value = false
}

function handleRemoveReviewer(login: string) {
  selectedReviewers.value = selectedReviewers.value.filter((l) => l !== login)
}

async function searchAssignees(query: string): Promise<ReviewerCandidate[]> {
  const exclude = [...selectedAssignees.value]

  if (isDemoMode.value) {
    const q = query.trim().toLowerCase()
    const candidates = [
      ...(auth.viewer
        ? [{ login: auth.viewer.login, name: auth.viewer.name ?? null, avatarUrl: auth.viewer.avatarUrl, suggested: false }]
        : []),
      ...DEMO_REVIEWERS,
    ]
    return candidates.filter(
      (r) =>
        !exclude.includes(r.login) &&
        (!q || r.login.toLowerCase().includes(q) || (r.name?.toLowerCase().includes(q) ?? false)),
    )
  }
  if (!auth.pat || !parsedOwnerRepo.value) return []
  return await fetchRepoReviewerCandidates(
    auth.pat,
    parsedOwnerRepo.value.owner,
    parsedOwnerRepo.value.repo,
    query,
    exclude,
  )
}

function handleAddAssignee(login: string) {
  const clean = login.trim().replace(/^@/, '')
  if (clean && !selectedAssignees.value.includes(clean)) {
    selectedAssignees.value = [...selectedAssignees.value, clean]
  }
  showAssigneePicker.value = false
}

function handleRemoveAssignee(login: string) {
  selectedAssignees.value = selectedAssignees.value.filter((l) => l !== login)
}

async function loadAvailableLabels(): Promise<PRLabel[]> {
  if (isDemoMode.value) return DEMO_LABELS
  if (cachedRepoLabels.value) return cachedRepoLabels.value
  if (!auth.pat || !parsedOwnerRepo.value) return []
  const labels = await fetchRepoLabels(
    auth.pat,
    parsedOwnerRepo.value.owner,
    parsedOwnerRepo.value.repo,
  )
  cachedRepoLabels.value = labels
  return labels
}

function handlePickLabel(name: string) {
  if (selectedLabels.value.some((l) => l.name.toLowerCase() === name.toLowerCase())) return
  const pool = isDemoMode.value ? DEMO_LABELS : (cachedRepoLabels.value ?? [])
  const match = pool.find((l) => l.name.toLowerCase() === name.toLowerCase())
  selectedLabels.value = [
    ...selectedLabels.value,
    match ?? { name, color: '8b949e', description: null },
  ]
}

function handleRemoveLabel(name: string) {
  selectedLabels.value = selectedLabels.value.filter((l) => l.name !== name)
}

function labelDotStyle(hex: string) {
  const clean = hex.replace(/^#/, '')
  return { backgroundColor: /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean}` : '#8b949e' }
}

async function handleOpenExistingPR() {
  if (!existingOpenPR.value || !parsedOwnerRepo.value) return
  const { owner, repo } = parsedOwnerRepo.value
  const num = existingOpenPR.value.number
  review.closeCreatePRModal()
  await review.loadPRByRepo(owner, repo, num)
}

async function handleSubmit() {
  if (!canSubmit.value || !branchInfo.value?.headBranch || !parsedOwnerRepo.value) return

  submitError.value = null
  isSubmitting.value = true

  const { owner, repo } = parsedOwnerRepo.value
  const head = branchInfo.value.headBranch
  const base = baseBranch.value

  try {
    if (isDemoMode.value) {
      if (willCommitOnSubmit.value) {
        submitStage.value = 'Committing changes…'
        await new Promise((r) => setTimeout(r, 200))
      }
      if (needsPush.value) {
        submitStage.value = 'Pushing branch…'
        await new Promise((r) => setTimeout(r, 200))
      }
      submitStage.value = 'Opening pull request…'
      await new Promise((r) => setTimeout(r, 250))
      review.closeCreatePRModal()
      toast.show(`Demo PR opened: ${title.value.trim()} (${base} ← ${head})`, {
        tone: 'pine',
        durationMs: 4500,
      })
      return
    }

    const repoPath = review.repoPaths[selectedRepoKey.value]
    if (!repoPath || !auth.pat) return

    if (willCommitOnSubmit.value) {
      submitStage.value = 'Committing changes…'
      await gitStageAndCommit(repoPath, selectedUncommittedPaths.value, commitMessage.value.trim())
    }

    if (needsPush.value) {
      submitStage.value = 'Pushing branch…'
      await gitPushBranch(repoPath, head, !branchInfo.value.hasUpstream)
    }

    submitStage.value = 'Opening pull request…'
    const created = await createPullRequest(auth.pat, {
      owner,
      repo,
      title: title.value.trim(),
      body: body.value,
      head,
      base,
      draft: isDraft.value,
    })

    if (
      selectedReviewers.value.length > 0 ||
      selectedAssignees.value.length > 0 ||
      selectedLabels.value.length > 0
    ) {
      submitStage.value = 'Applying metadata…'
      const tasks: Promise<unknown>[] = []
      if (selectedReviewers.value.length > 0) {
        tasks.push(
          requestPullRequestReviewers(auth.pat, owner, repo, created.number, selectedReviewers.value),
        )
      }
      if (selectedAssignees.value.length > 0) {
        tasks.push(
          addPullRequestAssignees(auth.pat, owner, repo, created.number, selectedAssignees.value),
        )
      }
      if (selectedLabels.value.length > 0) {
        tasks.push(
          addPullRequestLabels(
            auth.pat,
            owner,
            repo,
            created.number,
            selectedLabels.value.map((l) => l.name),
          ),
        )
      }
      await Promise.allSettled(tasks)
    }

    void checkout.refreshStatus(owner, repo)
    void auth.refreshRequestedPRs()

    review.closeCreatePRModal()
    toast.show(`Opened ${owner}/${repo}#${created.number}`, {
      tone: 'pine',
      durationMs: 5000,
      action: {
        label: 'Copy Link',
        onClick: () => {
          void copyToClipboard(created.url)
        },
      },
    })
    await review.loadPRByRepo(owner, repo, created.number)
  } catch (err) {
    submitError.value = err instanceof Error ? err.message : String(err)
  } finally {
    isSubmitting.value = false
    submitStage.value = null
  }
}
</script>

<template>
  <Transition name="modal-pop">
    <div
      v-if="review.showCreatePRModal"
      class="stroll-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      @click.self="closeModal"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New Pull Request"
        class="stroll-elevated relative flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-canvas-subtle"
      >
        <!-- Header -->
        <div class="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <div class="flex min-w-0 items-center gap-2.5">
            <GitPullRequest class="h-4 w-4 shrink-0 text-terra" />
            <h2 class="text-sm font-semibold text-ink">New Pull Request</h2>

            <SelectDropdown
              v-if="linkedRepoEntries.length > 1"
              :model-value="selectedRepoKey"
              :options="repoOptions"
              ariaLabel="Select repository"
              size="xs"
              align="left"
              searchable
              search-placeholder="Find repository…"
              empty-text="No matching repositories"
              label-class="font-mono"
              menu-class="w-64"
              :disabled="isSubmitting || isLoadingBranch"
              @update:model-value="handleRepoChange"
            />
            <span
              v-else-if="selectedRepoKey"
              class="truncate rounded-md border border-border-muted bg-canvas-inset px-2 py-0.5 font-mono text-[11px] text-ink-secondary"
            >
              {{ selectedRepoKey }}
            </span>

            <span
              v-if="isDemoMode"
              class="rounded-full border border-ochre-border bg-ochre-soft px-2 py-0.5 text-[10px] font-medium text-ochre-text"
            >
              Demo Preview
            </span>
          </div>

          <div class="flex items-center gap-1.5">
            <button
              v-if="branchInfo && !isDemoMode"
              type="button"
              class="rounded-lg p-1 text-ink-muted hover:bg-canvas-elevated hover:text-ink disabled:opacity-40"
              title="Refresh local git status"
              :disabled="isLoadingBranch || isSubmitting"
              @click="inspectSelectedRepo(baseBranch, false)"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isLoadingBranch }" />
            </button>
            <button
              type="button"
              aria-label="Close"
              title="Close (Esc)"
              class="rounded-lg p-1 text-ink-muted hover:bg-canvas-elevated hover:text-ink disabled:opacity-40"
              :disabled="isSubmitting || isCommitting"
              @click="closeModal"
            >
              <X class="h-4 w-4" />
            </button>
          </div>
        </div>

        <!-- Body -->
        <div class="flex-1 overflow-y-auto p-5">
          <!-- No linked repos (desktop) -->
          <div
            v-if="!isDemoMode && linkedRepoEntries.length === 0"
            class="flex flex-col items-center justify-center gap-3 py-10 text-center"
          >
            <div class="flex h-11 w-11 items-center justify-center rounded-2xl border border-border bg-canvas-inset text-pine">
              <FolderGit2 class="h-5 w-5" />
            </div>
            <div class="max-w-sm space-y-1">
              <p class="text-sm font-semibold text-ink">Link a local repository first</p>
              <p class="text-xs text-ink-muted">
                Stroll inspects your local branch, commits, PR template, and diff layers to open PRs in one click.
              </p>
            </div>
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-xl bg-terra px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-terra-hover"
              @click="
                review.closeCreatePRModal();
                settings.openSettings('repositories')
              "
            >
              <FolderGit2 class="h-3.5 w-3.5" />
              <span>Link Local Repository…</span>
            </button>
          </div>

          <!-- Loading -->
          <div
            v-else-if="isLoadingBranch && !branchInfo"
            class="flex items-center justify-center gap-2 py-12 text-xs text-ink-muted"
          >
            <Loader2 class="h-4 w-4 animate-spin text-terra" />
            <span>Inspecting local branch…</span>
          </div>

          <!-- Load error -->
          <div
            v-else-if="loadError"
            class="rounded-xl border border-crimson-border bg-crimson-soft/50 p-4 text-xs text-crimson-text"
          >
            {{ loadError }}
          </div>

          <!-- Main composer -->
          <div v-else-if="branchInfo" class="space-y-4">
            <!-- Already open PR banner -->
            <div
              v-if="existingOpenPR"
              class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-pine-border bg-pine-soft/60 px-3.5 py-2.5 text-xs text-pine-text"
            >
              <div class="flex items-center gap-2">
                <GitPullRequest class="h-4 w-4 shrink-0" />
                <span>
                  PR <span class="font-mono font-semibold">#{{ existingOpenPR.number }}</span> is already open for
                  <span class="font-mono">{{ branchInfo.headBranch }}</span>.
                </span>
              </div>
              <button
                type="button"
                class="rounded-lg bg-pine px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-pine-hover"
                @click="handleOpenExistingPR"
              >
                Open #{{ existingOpenPR.number }} in Stroll
              </button>
            </div>

            <!-- Detached HEAD or same branch warning -->
            <div
              v-else-if="!branchInfo.headBranch || isSameAsBase"
              class="flex items-center gap-2 rounded-xl border border-ochre-border bg-ochre-soft/50 px-3.5 py-2.5 text-xs text-ochre-text"
            >
              <AlertCircle class="h-4 w-4 shrink-0" />
              <span v-if="!branchInfo.headBranch">
                HEAD is detached. Check out a feature branch locally before opening a pull request.
              </span>
              <span v-else>
                Current branch <span class="font-mono font-semibold">{{ branchInfo.headBranch }}</span> matches the base branch. Switch to a feature branch or pick a different base.
              </span>
            </div>

            <!-- Branch Flow Bar -->
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-canvas-inset px-3.5 py-2">
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="text-[11px] font-medium text-ink-muted">base:</span>
                <SelectDropdown
                  :model-value="baseBranch"
                  :options="baseBranchOptions"
                  ariaLabel="Base branch"
                  size="xs"
                  align="left"
                  searchable
                  search-placeholder="Find branch…"
                  empty-text="No matching branches"
                  label-class="font-mono"
                  menu-class="w-64"
                  :disabled="isSubmitting || isLoadingBranch"
                  @update:model-value="handleBaseBranchChange"
                >
                  <template #leading>
                    <GitBranch class="h-3 w-3 shrink-0 text-ink-muted" />
                  </template>
                </SelectDropdown>

                <ArrowLeft class="h-3.5 w-3.5 text-ink-faint" />

                <span class="inline-flex items-center gap-1 rounded-lg border border-terra-border bg-terra-soft/70 px-2 py-0.5 font-mono text-xs font-medium text-terra-text">
                  <GitBranch class="h-3 w-3" />
                  {{ branchInfo.headBranch ?? 'detached' }}
                </span>

                <span
                  v-if="stackedParentPR"
                  class="rounded-full border border-plum-border bg-plum-soft px-2 py-0.5 text-[10px] font-medium text-plum-text"
                  :title="stackedParentPR.title"
                >
                  Stacked on #{{ stackedParentPR.number }}
                </span>
              </div>

              <div class="flex items-center gap-2 text-[11px] text-ink-muted">
                <span class="font-mono">
                  {{ branchInfo.commits.length }} commit{{ branchInfo.commits.length === 1 ? '' : 's' }}
                </span>
                <span class="text-ink-faint">·</span>
                <span v-if="!branchInfo.hasUpstream" class="inline-flex items-center gap-1 text-terra-text">
                  <Upload class="h-3 w-3" />
                  Not pushed yet
                </span>
                <span v-else-if="branchInfo.aheadOfUpstream > 0" class="inline-flex items-center gap-1 text-terra-text">
                  <Upload class="h-3 w-3" />
                  {{ branchInfo.aheadOfUpstream }} to push
                </span>
                <span v-else class="inline-flex items-center gap-1 text-pine-text">
                  <Check class="h-3 w-3" />
                  Synced
                </span>
              </div>
            </div>

            <!-- Conditional Uncommitted Changes Panel -->
            <section
              v-if="hasUncommitted"
              class="overflow-hidden rounded-xl border border-ochre-border bg-ochre-soft/30"
            >
              <div class="flex items-center justify-between gap-2 px-3.5 py-2">
                <button
                  type="button"
                  class="flex items-center gap-1.5 text-xs font-medium text-ochre-text"
                  @click="uncommittedExpanded = !uncommittedExpanded"
                >
                  <ChevronDown v-if="uncommittedExpanded" class="h-3.5 w-3.5" />
                  <ChevronRight v-else class="h-3.5 w-3.5" />
                  <GitCommitHorizontal class="h-3.5 w-3.5" />
                  <span>
                    {{ branchInfo.uncommittedFiles.length }} uncommitted
                    {{ branchInfo.uncommittedFiles.length === 1 ? 'file' : 'files' }}
                  </span>
                </button>
                <button
                  v-if="uncommittedExpanded"
                  type="button"
                  class="text-[11px] font-medium text-ink-muted hover:text-ink"
                  @click="toggleSelectAllUncommitted"
                >
                  {{
                    selectedUncommittedPaths.length === branchInfo.uncommittedFiles.length
                      ? 'Deselect all'
                      : 'Select all'
                  }}
                </button>
              </div>

              <div v-if="uncommittedExpanded" class="space-y-2.5 border-t border-ochre-border/60 px-3.5 py-2.5">
                <div class="max-h-28 space-y-1 overflow-y-auto pr-1">
                  <label
                    v-for="file in branchInfo.uncommittedFiles"
                    :key="file.path"
                    class="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-1.5 py-0.5 text-xs hover:bg-canvas-elevated/60"
                  >
                    <span class="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        class="accent-terra"
                        :checked="selectedUncommittedPaths.includes(file.path)"
                        :disabled="isCommitting || isSubmitting"
                        @change="toggleUncommittedPath(file.path)"
                      />
                      <span class="truncate font-mono text-[11px] text-ink">{{ file.path }}</span>
                    </span>
                    <span class="shrink-0 font-mono text-[10px] uppercase text-ink-muted">
                      {{ file.status }}
                    </span>
                  </label>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                  <input
                    v-model="commitMessage"
                    type="text"
                    :disabled="isCommitting || isSubmitting"
                    placeholder="Commit message for selected files…"
                    class="min-w-48 flex-1 rounded-lg border border-border bg-canvas-inset px-2.5 py-1.5 text-xs text-ink placeholder-ink-faint focus:border-terra focus:outline-none"
                    @keydown.enter.prevent="handleStageAndCommitNow"
                  />
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-canvas-subtle px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-canvas-elevated disabled:opacity-40"
                    :disabled="isCommitting || isSubmitting || !commitMessage.trim() || selectedUncommittedPaths.length === 0"
                    @click="handleStageAndCommitNow"
                  >
                    <Loader2 v-if="isCommitting" class="h-3 w-3 animate-spin" />
                    <span>Stage & Commit</span>
                  </button>
                </div>

                <label class="flex cursor-pointer items-center gap-2 text-[11px] text-ink-secondary">
                  <input
                    v-model="commitWithPR"
                    type="checkbox"
                    class="accent-terra"
                    :disabled="isCommitting || isSubmitting"
                  />
                  <span>Commit selected files automatically when opening PR</span>
                </label>
              </div>
            </section>

            <!-- 2-column form -->
            <div class="grid gap-5 md:grid-cols-[1fr_228px]">
              <!-- Left Column: Title, Description, Tour Preview -->
              <div class="min-w-0 space-y-4">
                <div class="space-y-1.5">
                  <label for="create-pr-title" class="block text-xs font-medium text-ink-secondary">
                    Title
                  </label>
                  <input
                    id="create-pr-title"
                    ref="titleInputRef"
                    v-model="title"
                    type="text"
                    :disabled="isSubmitting"
                    placeholder="Concise summary of this change"
                    class="w-full rounded-xl border border-border bg-canvas-inset px-3 py-2 text-xs text-ink placeholder-ink-faint focus:border-terra focus:outline-none disabled:opacity-60"
                    @input="titleTouched = true"
                  />
                </div>

                <div class="space-y-1.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <label class="text-xs font-medium text-ink-secondary">Description</label>
                    <div class="flex flex-wrap items-center gap-1.5">
                      <button
                        v-if="branchInfo.commits.length > 0"
                        type="button"
                        class="inline-flex items-center gap-1 rounded-md border border-border bg-canvas-inset px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary transition-colors hover:border-terra-border hover:text-ink"
                        @click="handleInsertCommits"
                      >
                        <ListChecks class="h-3 w-3 text-terra" />
                        <span>+ Commits</span>
                      </button>
                      <button
                        v-if="branchInfo.changedFiles.length > 0"
                        type="button"
                        class="inline-flex items-center gap-1 rounded-md border border-border bg-canvas-inset px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary transition-colors hover:border-terra-border hover:text-ink"
                        @click="handleInsertTourBreakdown"
                      >
                        <Layers class="h-3 w-3 text-pine" />
                        <span>+ Tour breakdown</span>
                      </button>
                      <button
                        v-if="branchInfo.prTemplate"
                        type="button"
                        class="inline-flex items-center gap-1 rounded-md border border-border bg-canvas-inset px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary transition-colors hover:border-terra-border hover:text-ink"
                        @click="handleInsertTemplate"
                      >
                        <FileText class="h-3 w-3 text-ink-muted" />
                        <span>+ Template</span>
                      </button>
                    </div>
                  </div>

                  <MarkdownEditor
                    v-model="body"
                    :rows="6"
                    placeholder="Describe what changed and why…"
                    :autocomplete="false"
                    @input="bodyTouched = true"
                    @submit="handleSubmit"
                  />
                </div>

                <!-- Guided Tour File Preview -->
                <div
                  v-if="branchInfo.changedFiles.length > 0"
                  class="overflow-hidden rounded-xl border border-border bg-canvas-inset/60"
                >
                  <button
                    type="button"
                    class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-canvas-elevated/40"
                    @click="filesPreviewOpen = !filesPreviewOpen"
                  >
                    <span class="flex items-center gap-1.5 font-medium text-ink-secondary">
                      <ChevronDown v-if="filesPreviewOpen" class="h-3.5 w-3.5 text-ink-muted" />
                      <ChevronRight v-else class="h-3.5 w-3.5 text-ink-muted" />
                      <span>
                        {{ branchInfo.changedFiles.length }}
                        {{ branchInfo.changedFiles.length === 1 ? 'file' : 'files' }} in this tour
                      </span>
                      <span class="font-mono text-[11px] text-pine-text">+{{ totalAdditions }}</span>
                      <span class="font-mono text-[11px] text-crimson-text">-{{ totalDeletions }}</span>
                    </span>

                    <span class="flex flex-wrap items-center gap-1">
                      <span
                        v-for="group in layerGroups"
                        :key="group.layer"
                        class="rounded border px-1.5 py-0.25 font-mono text-[9.5px] font-semibold"
                        :class="group.badgeClass"
                      >
                        {{ group.shortLabel }} {{ group.files.length }}
                      </span>
                    </span>
                  </button>

                  <div
                    v-if="filesPreviewOpen"
                    class="max-h-44 space-y-2.5 overflow-y-auto border-t border-border px-3 py-2.5"
                  >
                    <div v-for="group in layerGroups" :key="group.layer" class="space-y-1">
                      <div class="flex items-center gap-1.5 text-[10.5px] font-semibold text-ink-muted">
                        <span
                          class="rounded border px-1 py-0.25 font-mono text-[9px]"
                          :class="group.badgeClass"
                        >
                          {{ group.shortLabel }}
                        </span>
                        <span>{{ group.label }}</span>
                      </div>
                      <ul class="space-y-0.5 pl-1">
                        <li
                          v-for="file in group.files"
                          :key="file.path"
                          class="flex items-center justify-between gap-2 font-mono text-[11px]"
                        >
                          <span class="truncate text-ink">{{ file.path }}</span>
                          <span class="shrink-0 text-[10px]">
                            <span class="text-pine-text">+{{ file.additions }}</span>
                            <span class="ml-1 text-crimson-text">-{{ file.deletions }}</span>
                          </span>
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Right Rail: Reviewers, Assignees, Labels, Draft -->
              <div class="space-y-4">
                <!-- Reviewers -->
                <div class="space-y-2 rounded-xl border border-border bg-canvas-inset/50 p-3">
                  <div class="flex items-center justify-between">
                    <span class="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
                      <Users class="h-3.5 w-3.5 text-ink-muted" />
                      Reviewers
                    </span>
                    <button
                      type="button"
                      class="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-terra-text hover:bg-terra-soft/70"
                      :disabled="isSubmitting"
                      @click="showReviewerPicker = !showReviewerPicker"
                    >
                      <Plus class="h-3 w-3" />
                      <span>Add</span>
                    </button>
                  </div>

                  <ReviewerPicker
                    v-if="showReviewerPicker"
                    :search="searchReviewers"
                    :submitting="isSubmitting"
                    @submit="handleAddReviewer"
                    @cancel="showReviewerPicker = false"
                  />

                  <div v-if="selectedReviewers.length > 0" class="flex flex-wrap gap-1.5">
                    <span
                      v-for="login in selectedReviewers"
                      :key="login"
                      class="inline-flex items-center gap-1 rounded-full border border-border bg-canvas-subtle px-2 py-0.5 text-[11px] text-ink"
                    >
                      <span>@{{ login }}</span>
                      <button
                        type="button"
                        class="text-ink-muted hover:text-ink"
                        :aria-label="`Remove reviewer ${login}`"
                        @click="handleRemoveReviewer(login)"
                      >
                        <X class="h-3 w-3" />
                      </button>
                    </span>
                  </div>
                  <p v-else-if="!showReviewerPicker" class="text-[11px] text-ink-faint">
                    No reviewers selected
                  </p>
                </div>

                <!-- Assignees -->
                <div class="space-y-2 rounded-xl border border-border bg-canvas-inset/50 p-3">
                  <div class="flex items-center justify-between">
                    <span class="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
                      <UserCheck class="h-3.5 w-3.5 text-ink-muted" />
                      Assignees
                    </span>
                    <button
                      type="button"
                      class="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-terra-text hover:bg-terra-soft/70"
                      :disabled="isSubmitting"
                      @click="showAssigneePicker = !showAssigneePicker"
                    >
                      <Plus class="h-3 w-3" />
                      <span>Add</span>
                    </button>
                  </div>

                  <ReviewerPicker
                    v-if="showAssigneePicker"
                    :search="searchAssignees"
                    :submitting="isSubmitting"
                    submit-label="Assign"
                    submitting-label="Assigning…"
                    empty-action-label="assign"
                    @submit="handleAddAssignee"
                    @cancel="showAssigneePicker = false"
                  />

                  <div v-if="selectedAssignees.length > 0" class="flex flex-wrap gap-1.5">
                    <span
                      v-for="login in selectedAssignees"
                      :key="login"
                      class="inline-flex items-center gap-1 rounded-full border border-border bg-canvas-subtle px-2 py-0.5 text-[11px] text-ink"
                    >
                      <span>@{{ login }}</span>
                      <button
                        type="button"
                        class="text-ink-muted hover:text-ink"
                        :aria-label="`Remove assignee ${login}`"
                        @click="handleRemoveAssignee(login)"
                      >
                        <X class="h-3 w-3" />
                      </button>
                    </span>
                  </div>
                  <p v-else-if="!showAssigneePicker" class="text-[11px] text-ink-faint">
                    No assignees selected
                  </p>
                </div>

                <!-- Labels -->
                <div class="space-y-2 rounded-xl border border-border bg-canvas-inset/50 p-3">
                  <div class="flex items-center justify-between">
                    <span class="flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
                      <Tag class="h-3.5 w-3.5 text-ink-muted" />
                      Labels
                    </span>
                    <button
                      type="button"
                      class="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-terra-text hover:bg-terra-soft/70"
                      :disabled="isSubmitting"
                      @pointerdown.stop
                      @click="showLabelPicker = !showLabelPicker"
                    >
                      <Plus class="h-3 w-3" />
                      <span>Add</span>
                    </button>
                  </div>

                  <LabelPicker
                    v-if="showLabelPicker"
                    :applied-labels="selectedLabels"
                    :load-labels="loadAvailableLabels"
                    @pick="handlePickLabel"
                    @close="showLabelPicker = false"
                  />

                  <div v-if="selectedLabels.length > 0" class="flex flex-wrap gap-1.5">
                    <span
                      v-for="label in selectedLabels"
                      :key="label.name"
                      class="inline-flex items-center gap-1.5 rounded-full border border-border bg-canvas-subtle px-2 py-0.5 text-[11px] text-ink"
                    >
                      <span
                        class="h-2 w-2 shrink-0 rounded-full"
                        :style="labelDotStyle(label.color)"
                      />
                      <span>{{ label.name }}</span>
                      <button
                        type="button"
                        class="text-ink-muted hover:text-ink"
                        :aria-label="`Remove label ${label.name}`"
                        @click="handleRemoveLabel(label.name)"
                      >
                        <X class="h-3 w-3" />
                      </button>
                    </span>
                  </div>
                  <p v-else-if="!showLabelPicker" class="text-[11px] text-ink-faint">
                    No labels selected
                  </p>
                </div>

                <!-- Draft toggle -->
                <label class="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-canvas-inset/50 p-3 text-xs">
                  <input
                    v-model="isDraft"
                    type="checkbox"
                    class="mt-0.5 accent-terra"
                    :disabled="isSubmitting"
                  />
                  <span class="space-y-0.5">
                    <span class="flex items-center gap-1.5 font-medium text-ink">
                      <GitPullRequestDraft class="h-3.5 w-3.5 text-ink-muted" />
                      Create as Draft
                    </span>
                    <span class="block text-[11px] text-ink-muted">
                      Open without triggering review notifications yet.
                    </span>
                  </span>
                </label>
              </div>
            </div>
          </div>
        </div>

        <!-- Footer -->
        <div
          v-if="branchInfo"
          class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-canvas-subtle px-5 py-3.5"
        >
          <p v-if="submitError" class="max-w-md text-xs text-crimson-text">
            {{ submitError }}
          </p>
          <p v-else-if="!isDemoMode && !auth.pat" class="text-xs text-ochre-text">
            Connect GitHub in Settings to publish this pull request.
          </p>
          <p v-else-if="!hasCommitsOrPendingCommit" class="text-xs text-ink-muted">
            Commit at least one change ahead of <span class="font-mono">{{ baseBranch }}</span> to open a PR.
          </p>
          <span v-else class="text-[11px] text-ink-muted">
            Opens directly in Stroll after creation
          </span>

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="rounded-xl border border-border bg-canvas px-3.5 py-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-canvas-elevated disabled:opacity-40"
              :disabled="isSubmitting || isCommitting"
              @click="closeModal"
            >
              Cancel
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors disabled:opacity-40"
              :class="isDraft ? 'bg-pine hover:bg-pine-hover' : 'bg-terra hover:bg-terra-hover'"
              :disabled="!canSubmit"
              :aria-busy="isSubmitting"
              @click="handleSubmit"
            >
              <Loader2 v-if="isSubmitting" class="h-3.5 w-3.5 animate-spin" />
              <GitPullRequestDraft v-else-if="isDraft" class="h-3.5 w-3.5" />
              <GitPullRequest v-else class="h-3.5 w-3.5" />
              <span>{{ primaryActionLabel }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
