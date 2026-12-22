<script setup lang="ts">
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownWideNarrow,
  ArrowRight,
  ArrowUpNarrowWide,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  FileCode,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  ListChecks,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Quote,
  RotateCcw,
  RotateCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  X,
  XCircle,
} from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  formatThreadCollapsedSnippet,
  getOverviewConversationCounts,
  getOverviewConversationEmptyMessage,
  matchesOverviewConversationFilter,
  type OverviewConversationFilter,
} from '@/services/conversation'
import {
  parseChecklistProgress,
  renderSafeMarkdown,
  toggleChecklistItem,
} from '@/services/markdown'
import { openExternalUrl } from '@/services/native'
import { mergeGate } from '@/services/mergeGate'
import { appendQuoteToDraft, getCommentQuoteText } from '@/services/quoteReply'
import { getReviewDecisionDisplay } from '@/services/reviewDecision'
import { computeRemainingReviewEstimate } from '@/services/reviewEstimate'
import { fetchRepoCreateContext } from '@/services/github'
import { formatShortcut } from '@/services/shortcuts'
import { hasRepoWriteAccess } from '@/services/suggestions'
import type { CheckoutTarget } from '@/services/localCheckout'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import type {
  PRMergeMethod,
  PRReviewState,
  PRStatusCheck,
  ReactionGroup,
  ReviewComment,
  ReviewSubjectType,
} from '@/types/pr'
import LocalCheckoutPanel from './LocalCheckoutPanel.vue'
import LabelPicker from './LabelPicker.vue'
import MarkdownContent from './MarkdownContent.vue'
import MarkdownEditor from './MarkdownEditor.vue'
import ReactionBar from './ReactionBar.vue'
import PRStackBranch from './PRStackBranch.vue'
import PRStackConnector from './PRStackConnector.vue'
import PRStackNodeButton from './PRStackNodeButton.vue'
import SelectDropdown from './SelectDropdown.vue'
import StrollSteppingTrail from './StrollSteppingTrail.vue'
import ReviewerPicker from './ReviewerPicker.vue'

const modEnter = formatShortcut('Mod+Enter')

const auth = useAuthStore()
const review = useReviewStore()
const settings = useSettingsStore()
const pr = computed(() => review.pr)

const checkoutTarget = computed<CheckoutTarget | null>(() => {
  const p = review.pr
  if (!p || p.isMock || p.state !== 'OPEN') return null
  return {
    owner: p.owner,
    repo: p.repo,
    number: p.number,
    headRefName: p.headRefName,
    isCrossRepository: p.isCrossRepository,
    headRefOid: p.headRefOid,
  }
})

const commitsExpanded = ref(false)

const STACK_COLLAPSED_MAX_HEIGHT = 160
const stackBodyRef = ref<HTMLElement | null>(null)
const isStackExpanded = ref(false)
const isStackOverflowing = ref(false)
let stackResizeObserver: ResizeObserver | null = null

function updateStackOverflow() {
  const el = stackBodyRef.value
  if (!el) {
    isStackOverflowing.value = false
    return
  }
  isStackOverflowing.value = el.scrollHeight > STACK_COLLAPSED_MAX_HEIGHT + 2
}

function scrollCurrentStackNodeIntoView() {
  const el = stackBodyRef.value
  if (!el || typeof el.querySelector !== 'function') return
  const currentEl = el.querySelector('[aria-current="true"]')
  if (currentEl && typeof currentEl.scrollIntoView === 'function') {
    currentEl.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

watch(
  stackBodyRef,
  (el) => {
    stackResizeObserver?.disconnect()
    stackResizeObserver = null
    if (!el) {
      isStackOverflowing.value = false
      return
    }
    updateStackOverflow()
    if (typeof ResizeObserver !== 'undefined') {
      stackResizeObserver = new ResizeObserver(updateStackOverflow)
      stackResizeObserver.observe(el)
    }
  },
  { flush: 'post' },
)

watch(
  () => review.prStack,
  async () => {
    isStackExpanded.value = false
    await nextTick()
    updateStackOverflow()
    scrollCurrentStackNodeIntoView()
  },
  { flush: 'post' },
)

onBeforeUnmount(() => {
  stackResizeObserver?.disconnect()
})

const historyNewestFirst = computed(() => settings.historyOrder === 'newest')
const historyOrderLabel = computed(() =>
  historyNewestFirst.value ? 'Newest first' : 'Oldest first',
)

/** PR commits arrive oldest-first (GitHub PR order); flip for newest-first. */
const orderedCommits = computed(() => {
  const commits = pr.value?.commits ?? []
  return historyNewestFirst.value ? [...commits].reverse() : commits
})
const commentDraft = ref('')
const commentPreviewMode = ref(false)
const commentEditorRef = ref<InstanceType<typeof MarkdownEditor> | null>(null)
function setCommentEditorRef(el: unknown) {
  commentEditorRef.value = (el as InstanceType<typeof MarkdownEditor> | null) ?? null
}
const conversationBodyRefs = new Map<string, HTMLElement>()
function setConversationBodyRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) conversationBodyRefs.set(id, el)
  else conversationBodyRefs.delete(id)
}

function handleQuoteConversationItem(item: ConversationItem) {
  const quoteText = getCommentQuoteText(item.body, conversationBodyRefs.get(item.id))
  if (item.kind === 'thread') {
    threadReplyBody.value = appendQuoteToDraft(threadReplyBody.value, quoteText)
    replyingThreadId.value = item.rawId
    return
  }
  commentDraft.value = appendQuoteToDraft(commentDraft.value, quoteText)
  void commentEditorRef.value?.focusWrite(commentDraft.value.length, true)
}
const isPostingComment = ref(false)
const commentError = ref<string | null>(null)
const editingCommentId = ref<string | null>(null)
const editCommentBody = ref('')
const isSavingCommentEdit = ref(false)
const deletingCommentId = ref<string | null>(null)
const confirmDeleteCommentId = ref<string | null>(null)
const confirmLifecycleAction = ref<'merge' | 'merge-bypass' | 'close' | null>(null)
const mergeMenuOpen = ref(false)
const mergeMethod = ref<PRMergeMethod>('SQUASH')
const isUpdatingLifecycle = ref(false)
const lifecycleError = ref<string | null>(null)
const isAddingLabel = ref(false)
const isAddingReviewer = ref(false)
const isRequestingReviewer = ref(false)
const pendingReviewerLogin = ref<string | null>(null)
const isAddingAssignee = ref(false)
const isAssigningUser = ref(false)
const pendingAssigneeLogin = ref<string | null>(null)

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return ''
  const diffMs = Date.now() - ts
  if (diffMs < 60_000) return 'just now'
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return new Date(ts).toLocaleDateString()
}

const stateBadge = computed(() => {
  if (!pr.value) return { label: 'Open', class: 'border-pine-border bg-pine-soft text-pine-text', icon: GitPullRequest }
  if (pr.value.state === 'MERGED') {
    return { label: 'Merged', class: 'border-plum-border bg-plum-soft text-plum-text', icon: GitMerge }
  }
  if (pr.value.state === 'CLOSED') {
    return { label: 'Closed', class: 'border-crimson-border bg-crimson-soft text-crimson-text', icon: GitPullRequestClosed }
  }
  if (pr.value.isDraft) {
    return { label: 'Draft', class: 'border-border bg-canvas-elevated text-ink-muted', icon: GitPullRequestDraft }
  }
  return { label: 'Open', class: 'border-pine-border bg-pine-soft text-pine-text', icon: GitPullRequest }
})

const reviewDecisionBadge = computed(() => {
  const display = getReviewDecisionDisplay(
    pr.value?.reviewDecision ?? null,
    pr.value?.author.login,
    auth.viewer?.login,
  )
  if (!display) return null
  const icon =
    display.kind === 'approved'
      ? ShieldCheck
      : display.kind === 'changes_requested'
        ? ShieldAlert
        : Clock
  return { label: display.label, class: display.badgeClass, icon }
})

const mergeGateState = computed(() => (pr.value ? mergeGate(pr.value) : null))

let unknownMergePollTimer: ReturnType<typeof setTimeout> | null = null
let unknownMergePollCount = 0

watch(
  () => [pr.value?.id, mergeGateState.value?.pending] as const,
  ([prId, isPending], prev) => {
    if (unknownMergePollTimer) {
      clearTimeout(unknownMergePollTimer)
      unknownMergePollTimer = null
    }
    if (prId !== prev?.[0]) {
      unknownMergePollCount = 0
    }
    if (isPending && pr.value && !pr.value.isMock && pr.value.state === 'OPEN' && unknownMergePollCount < 3) {
      unknownMergePollTimer = setTimeout(() => {
        unknownMergePollCount += 1
        if (!review.isRefreshingPR) {
          void review.refreshCurrentPR()
        }
      }, 2500)
    }
  },
  { immediate: true },
)

const mergeableBadge = computed(() => {
  const state = pr.value?.mergeable
  if (state === 'MERGEABLE') {
    return { label: 'Mergeable', class: 'border-pine-border bg-pine-soft text-pine-text' }
  }
  if (state === 'CONFLICTING') {
    return { label: 'Merge conflicts', class: 'border-crimson-border bg-crimson-soft text-crimson-text' }
  }
  return { label: 'Merge status pending', class: 'border-border bg-canvas-elevated text-ink-muted' }
})

const diffTotals = computed(() => {
  const files = pr.value?.files ?? []
  let additions = 0
  let deletions = 0
  for (const f of files) {
    additions += f.additions
    deletions += f.deletions
  }
  return { additions, deletions, fileCount: files.length }
})

const hasDescription = computed(() =>
  Boolean(pr.value?.body && renderSafeMarkdown(pr.value.body)),
)

function isCheckPassed(check: PRStatusCheck): boolean {
  const c = (check.conclusion ?? check.status).toUpperCase()
  return c === 'SUCCESS' || c === 'NEUTRAL' || c === 'SKIPPED'
}

function isCheckFailed(check: PRStatusCheck): boolean {
  const c = (check.conclusion ?? check.status).toUpperCase()
  return (
    c === 'FAILURE' ||
    c === 'ERROR' ||
    c === 'TIMED_OUT' ||
    c === 'ACTION_REQUIRED' ||
    c === 'CANCELLED'
  )
}

function checkStatusLabel(check: PRStatusCheck): string {
  const raw = check.conclusion ?? check.status
  return raw.toLowerCase().replace(/_/g, ' ')
}

const checksSummary = computed(() => {
  const rollup = pr.value?.statusCheckRollup
  const checks = rollup?.checks ?? []
  const total = checks.length
  const passed = checks.filter(isCheckPassed).length
  const failed = checks.filter(isCheckFailed).length
  const pending = Math.max(0, total - passed - failed)

  let headline = 'No CI checks reported'
  if (total > 0) {
    if (failed > 0) {
      headline = `${failed} of ${total} check${total === 1 ? '' : 's'} failed`
    } else if (pending > 0) {
      headline = `${passed}/${total} checks passed · ${pending} in progress`
    } else {
      headline = `All ${total} check${total === 1 ? '' : 's'} passed`
    }
  } else if (rollup?.state) {
    headline = `Checks: ${rollup.state.toLowerCase()}`
  }

  return {
    state: rollup?.state ?? null,
    checks,
    total,
    passed,
    failed,
    pending,
    headline,
  }
})

interface ReviewerSummary {
  key: string
  login: string
  displayName: string
  avatarUrl: string
  isTeam: boolean
  status: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'REQUESTED'
  isPending?: boolean
}

const reviewerSummaries = computed<ReviewerSummary[]>(() => {
  if (!pr.value) return []

  const byLogin = new Map<string, ReviewerSummary>()

  // Process submitted reviews chronologically so the latest state per reviewer wins
  const submitted = [...pr.value.reviews]
    .filter((r) => r.state !== 'PENDING')
    .sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? ''))

  for (const r of submitted) {
    const existing = byLogin.get(r.author.login)
    // Preserve an earlier APPROVED/CHANGES_REQUESTED if a later review is just COMMENTED
    const nextStatus =
      r.state === 'COMMENTED' &&
      existing &&
      (existing.status === 'APPROVED' || existing.status === 'CHANGES_REQUESTED')
        ? existing.status
        : (r.state as ReviewerSummary['status'])

    byLogin.set(r.author.login, {
      key: `user:${r.author.login}`,
      login: r.author.login,
      displayName: `@${r.author.login}`,
      avatarUrl: r.author.avatarUrl,
      isTeam: false,
      status: nextStatus,
    })
  }

  for (const req of pr.value.requestedReviewers) {
    if (req.type === 'user') {
      // Requested reviewer overrides prior state to show pending re-review
      byLogin.set(req.login, {
        key: `user:${req.login}`,
        login: req.login,
        displayName: `@${req.login}`,
        avatarUrl: req.avatarUrl,
        isTeam: false,
        status: 'REQUESTED',
      })
    } else {
      byLogin.set(`team:${req.login}`, {
        key: `team:${req.login}`,
        login: req.login,
        displayName: req.name || req.login,
        avatarUrl: req.avatarUrl,
        isTeam: true,
        status: 'REQUESTED',
      })
    }
  }

  const pendingLogin = pendingReviewerLogin.value
  if (pendingLogin) {
    const existing = byLogin.get(pendingLogin)
    if (existing) {
      byLogin.set(pendingLogin, { ...existing, isPending: true })
    } else {
      byLogin.set(pendingLogin, {
        key: `pending:${pendingLogin}`,
        login: pendingLogin,
        displayName: `@${pendingLogin}`,
        avatarUrl: '',
        isTeam: false,
        status: 'REQUESTED',
        isPending: true,
      })
    }
  }

  return Array.from(byLogin.values())
})

function reviewStatusMeta(status: ReviewerSummary['status'] | PRReviewState): {
  label: string
  class: string
} {
  switch (status) {
    case 'APPROVED':
      return { label: 'Approved', class: 'border-pine-border bg-pine-soft text-pine-text' }
    case 'CHANGES_REQUESTED':
      return { label: 'Changes requested', class: 'border-crimson-border bg-crimson-soft text-crimson-text' }
    case 'COMMENTED':
      return { label: 'Commented', class: 'border-border bg-canvas-elevated text-ink-secondary' }
    case 'DISMISSED':
      return { label: 'Dismissed', class: 'border-border bg-canvas-elevated text-ink-faint' }
    default:
      return { label: 'Review requested', class: 'border-ochre-border bg-ochre-soft text-ochre-text' }
  }
}

interface ConversationItem {
  id: string
  rawId: string
  kind: 'comment' | 'review' | 'thread'
  author: { login: string; avatarUrl: string }
  body: string
  createdAt: string
  reviewState?: PRReviewState
  reactions?: ReactionGroup[]
  threadPath?: string
  threadLine?: number
  threadSubjectType?: ReviewSubjectType
  isResolved?: boolean
  isOutdated?: boolean
  threadDiffHunk?: string | null
  threadOrphaned?: boolean
  openingCommentId?: string
  replies?: ReviewComment[]
}

const conversationFilter = ref<OverviewConversationFilter>('all')
const threadCollapsedOverrides = ref<Record<string, boolean>>({})
const togglingThreadId = ref<string | null>(null)
const replyingThreadId = ref<string | null>(null)
const threadReplyBody = ref('')
const isReplyingThread = ref(false)

function isThreadCollapsed(item: ConversationItem): boolean {
  if (item.kind !== 'thread') return false
  if (item.rawId in threadCollapsedOverrides.value) {
    return threadCollapsedOverrides.value[item.rawId]
  }
  return Boolean(item.isResolved)
}

function setThreadCollapsed(threadId: string, collapsed: boolean) {
  threadCollapsedOverrides.value = {
    ...threadCollapsedOverrides.value,
    [threadId]: collapsed,
  }
}

function threadLocationLabel(item: ConversationItem): string {
  if (!item.threadPath) return ''
  return item.threadSubjectType === 'FILE'
    ? `${item.threadPath} · file`
    : `${item.threadPath}:${item.threadLine}`
}

function navigateToThread(item: ConversationItem) {
  if (!item.threadPath) return
  if (item.threadSubjectType !== 'FILE' && item.threadLine) {
    review.goToFileLine(item.threadPath, item.threadLine)
  } else {
    review.goToFile(item.threadPath)
  }
}

watch(
  () => (pr.value?.threads ?? []).map((t) => `${t.id}:${t.isResolved ? '1' : '0'}`).join('|'),
  (nextSig, prevSig) => {
    if (!prevSig || nextSig === prevSig) return
    const prevMap = new Map(
      prevSig
        .split('|')
        .filter(Boolean)
        .map((entry) => entry.split(':') as [string, string]),
    )
    let changed = false
    const nextOverrides = { ...threadCollapsedOverrides.value }
    for (const t of pr.value?.threads ?? []) {
      const prevVal = prevMap.get(t.id)
      const nextVal = t.isResolved ? '1' : '0'
      if (prevVal !== undefined && prevVal !== nextVal && t.id in nextOverrides) {
        delete nextOverrides[t.id]
        changed = true
      }
    }
    if (changed) threadCollapsedOverrides.value = nextOverrides
  },
)

const conversationItems = computed<ConversationItem[]>(() => {
  if (!pr.value) return []
  const items: ConversationItem[] = []

  for (const c of pr.value.issueComments) {
    items.push({
      id: `comment:${c.id}`,
      rawId: c.id,
      kind: 'comment',
      author: c.author,
      body: c.body,
      createdAt: c.createdAt,
      reactions: c.reactions,
    })
  }

  for (const r of pr.value.reviews) {
    if (r.state === 'PENDING') continue
    if (!r.body.trim()) continue
    items.push({
      id: `review:${r.id}`,
      rawId: r.id,
      kind: 'review',
      author: r.author,
      body: r.body,
      createdAt: r.submittedAt ?? pr.value.updatedAt,
      reviewState: r.state,
      reactions: r.reactions,
    })
  }

  const currentPaths = new Set(pr.value.files.map((f) => f.path))
  for (const t of pr.value.threads) {
    const first = t.comments[0]
    if (!first) continue
    items.push({
      id: `thread:${t.id}`,
      rawId: t.id,
      kind: 'thread',
      author: first.author,
      body: first.body,
      createdAt: first.createdAt,
      reactions: first.reactions,
      threadPath: t.path,
      threadLine: t.line,
      threadSubjectType: t.subjectType,
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      threadDiffHunk: t.diffHunk ?? null,
      threadOrphaned: !currentPaths.has(t.path),
      openingCommentId: first.id,
      replies: t.comments.slice(1),
    })
  }

  items.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return historyNewestFirst.value ? items.reverse() : items
})

const conversationCounts = computed(() => getOverviewConversationCounts(pr.value))

const conversationFilterTabs = computed<
  Array<{ id: OverviewConversationFilter; label: string; count: number }>
>(() => [
  { id: 'all', label: 'All', count: conversationCounts.value.total },
  { id: 'unresolved', label: 'Unresolved', count: conversationCounts.value.unresolved },
  { id: 'threads', label: 'Threads', count: conversationCounts.value.threads },
  { id: 'general', label: 'General', count: conversationCounts.value.general },
])

const filteredConversationItems = computed(() =>
  conversationItems.value.filter((item) =>
    matchesOverviewConversationFilter(item, conversationFilter.value),
  ),
)

const conversationEmptyMessage = computed(() =>
  getOverviewConversationEmptyMessage(conversationFilter.value),
)

async function handleToggleThreadResolved(threadId: string) {
  if (togglingThreadId.value) return
  togglingThreadId.value = threadId
  commentError.value = null
  try {
    await review.toggleThreadResolved(threadId)
    if (threadId in threadCollapsedOverrides.value) {
      const nextOverrides = { ...threadCollapsedOverrides.value }
      delete nextOverrides[threadId]
      threadCollapsedOverrides.value = nextOverrides
    }
  } catch (err) {
    commentError.value = err instanceof Error ? err.message : 'Failed to update thread state'
  } finally {
    togglingThreadId.value = null
  }
}

async function handleReplyToThread(threadId: string) {
  if (!threadReplyBody.value.trim() || isReplyingThread.value) return
  isReplyingThread.value = true
  commentError.value = null
  try {
    await review.replyToThread(threadId, threadReplyBody.value)
    threadReplyBody.value = ''
    replyingThreadId.value = null
  } catch (err) {
    commentError.value = err instanceof Error ? err.message : 'Failed to post reply'
  } finally {
    isReplyingThread.value = false
  }
}

function canModifyIssueComment(item: ConversationItem): boolean {
  if (item.kind !== 'comment') return false
  if (pr.value?.isMock) return true
  return Boolean(auth.viewer?.login && auth.viewer.login === item.author.login)
}

function startEditIssueComment(item: ConversationItem) {
  editingCommentId.value = item.rawId
  editCommentBody.value = item.body
  commentError.value = null
}

async function handleSaveIssueCommentEdit(commentId: string) {
  if (!editCommentBody.value.trim() || isSavingCommentEdit.value) return
  isSavingCommentEdit.value = true
  commentError.value = null
  try {
    await review.editIssueComment(commentId, editCommentBody.value)
    editingCommentId.value = null
    editCommentBody.value = ''
  } catch (err) {
    commentError.value = err instanceof Error ? err.message : 'Failed to update comment'
  } finally {
    isSavingCommentEdit.value = false
  }
}

async function handleDeleteIssueComment(commentId: string) {
  if (deletingCommentId.value) return
  deletingCommentId.value = commentId
  commentError.value = null
  try {
    await review.deleteIssueComment(commentId)
  } catch (err) {
    commentError.value = err instanceof Error ? err.message : 'Failed to delete comment'
  } finally {
    deletingCommentId.value = null
  }
}

const isEditingTitle = ref(false)
const titleDraft = ref('')
const isSavingTitle = ref(false)
const titleError = ref<string | null>(null)
const titleInputRef = ref<HTMLInputElement | null>(null)

const isEditingDescription = ref(false)
const descriptionDraft = ref('')
const isSavingDescription = ref(false)
const isTogglingChecklist = ref(false)
const descriptionError = ref<string | null>(null)
const reviewerActionKey = ref<string | null>(null)
const reviewerError = ref<string | null>(null)
const assigneeActionLogin = ref<string | null>(null)
const assigneeError = ref<string | null>(null)

const checklistProgress = computed(() =>
  pr.value?.body ? parseChecklistProgress(pr.value.body) : { total: 0, completed: 0 },
)

const canToggleChecklist = computed(() => {
  if (!pr.value) return false
  if (pr.value.isMock) return true
  return Boolean(auth.viewer?.login && auth.viewer.login === pr.value.author.login)
})

const DEMO_BASE_BRANCHES = ['main', 'develop', 'release/v1.2', 'feat/auth-refactor']

const canChangeBase = computed(() => {
  if (!pr.value || pr.value.state !== 'OPEN') return false
  if (pr.value.isMock) return true
  const isAuthor = Boolean(auth.viewer?.login && auth.viewer.login === pr.value.author.login)
  return isAuthor || hasRepoWriteAccess(pr.value.viewerPermission)
})

const baseBranches = ref<string[]>([])
const defaultBaseBranch = ref<string | null>(null)
const hasLoadedBaseBranches = ref(false)
const isLoadingBaseBranches = ref(false)
const baseBranchLoadError = ref<string | null>(null)
const pendingBaseBranch = ref<string | null>(null)
const isChangingBase = ref(false)
const baseBranchError = ref<string | null>(null)

const availableBaseBranches = computed(() => {
  const current = pr.value
  const set = new Set<string>()
  if (defaultBaseBranch.value) set.add(defaultBaseBranch.value)
  if (current?.baseRefName) set.add(current.baseRefName)
  for (const b of baseBranches.value) set.add(b)
  if (current && !current.isCrossRepository && current.headRefName) {
    set.delete(current.headRefName)
  }
  return [...set].sort((a, b) => {
    if (a === defaultBaseBranch.value) return -1
    if (b === defaultBaseBranch.value) return 1
    return a.localeCompare(b)
  })
})

const baseBranchOptions = computed(() =>
  availableBaseBranches.value.map((b) => ({ value: b, label: b })),
)

watch(
  () => review.prKey,
  () => {
    baseBranches.value = []
    defaultBaseBranch.value = null
    hasLoadedBaseBranches.value = false
    isLoadingBaseBranches.value = false
    baseBranchLoadError.value = null
    pendingBaseBranch.value = null
    isChangingBase.value = false
    baseBranchError.value = null
  },
)

async function loadBaseBranchOptions() {
  const current = pr.value
  if (!current || hasLoadedBaseBranches.value || isLoadingBaseBranches.value) return
  if (current.isMock) {
    defaultBaseBranch.value = 'main'
    baseBranches.value = DEMO_BASE_BRANCHES
    hasLoadedBaseBranches.value = true
    return
  }
  if (!auth.pat) {
    baseBranchLoadError.value = 'GitHub PAT is required to load branches.'
    return
  }
  const targetKey = review.prKey
  isLoadingBaseBranches.value = true
  baseBranchLoadError.value = null
  try {
    const ctx = await fetchRepoCreateContext(auth.pat, current.owner, current.repo)
    if (review.prKey !== targetKey) return
    defaultBaseBranch.value = ctx.defaultBranch
    baseBranches.value = ctx.branches
    hasLoadedBaseBranches.value = true
  } catch (err) {
    if (review.prKey !== targetKey) return
    baseBranchLoadError.value = err instanceof Error ? err.message : 'Failed to load branches.'
  } finally {
    if (review.prKey === targetKey) {
      isLoadingBaseBranches.value = false
    }
  }
}

function handleSelectBaseBranch(nextBase: string) {
  const current = pr.value
  if (!current || !nextBase || nextBase === current.baseRefName) {
    pendingBaseBranch.value = null
    baseBranchError.value = null
    return
  }
  baseBranchError.value = null
  pendingBaseBranch.value = nextBase
}

function cancelChangeBase() {
  if (isChangingBase.value) return
  pendingBaseBranch.value = null
  baseBranchError.value = null
}

async function confirmChangeBase() {
  const nextBase = pendingBaseBranch.value
  if (!pr.value || !nextBase || isChangingBase.value) return
  isChangingBase.value = true
  baseBranchError.value = null
  try {
    await review.changePRBase(nextBase)
    pendingBaseBranch.value = null
  } catch (err) {
    baseBranchError.value = err instanceof Error ? err.message : 'Failed to change base branch.'
  } finally {
    isChangingBase.value = false
  }
}

watch(
  () => (pr.value ? `${pr.value.owner}/${pr.value.repo}#${pr.value.number}` : null),
  () => {
    isEditingTitle.value = false
    titleDraft.value = ''
    titleError.value = null
    isEditingDescription.value = false
    descriptionDraft.value = ''
    descriptionError.value = null
    conversationFilter.value = 'all'
    threadCollapsedOverrides.value = {}
    isAddingReviewer.value = false
    isRequestingReviewer.value = false
    pendingReviewerLogin.value = null
    reviewerActionKey.value = null
    reviewerError.value = null
    isAddingAssignee.value = false
    isAssigningUser.value = false
    pendingAssigneeLogin.value = null
    assigneeActionLogin.value = null
    assigneeError.value = null
  },
)

async function startEditTitle() {
  if (!pr.value) return
  titleDraft.value = pr.value.title
  titleError.value = null
  isEditingTitle.value = true
  await nextTick()
  titleInputRef.value?.focus()
}

function cancelEditTitle() {
  if (isSavingTitle.value) return
  isEditingTitle.value = false
  titleDraft.value = ''
  titleError.value = null
}

async function handleSaveTitle() {
  if (!pr.value || isSavingTitle.value) return
  const trimmed = titleDraft.value.trim()
  if (!trimmed) {
    titleError.value = 'PR title cannot be empty.'
    return
  }
  if (trimmed === pr.value.title) {
    isEditingTitle.value = false
    titleDraft.value = ''
    titleError.value = null
    return
  }
  isSavingTitle.value = true
  titleError.value = null
  try {
    await review.editPRTitle(trimmed)
    isEditingTitle.value = false
    titleDraft.value = ''
  } catch (err) {
    titleError.value = err instanceof Error ? err.message : 'Failed to update title'
  } finally {
    isSavingTitle.value = false
  }
}

async function handleToggleChecklistItem(index: number) {
  if (
    !pr.value ||
    !canToggleChecklist.value ||
    isTogglingChecklist.value ||
    isSavingDescription.value
  ) {
    return
  }
  const nextBody = toggleChecklistItem(pr.value.body, index)
  if (nextBody === pr.value.body) return
  isTogglingChecklist.value = true
  descriptionError.value = null
  try {
    await review.editPRDescription(nextBody)
  } catch (err) {
    descriptionError.value = err instanceof Error ? err.message : 'Failed to update checklist'
  } finally {
    isTogglingChecklist.value = false
  }
}

function startEditDescription() {
  if (!pr.value) return
  descriptionDraft.value = pr.value.body ?? ''
  descriptionError.value = null
  isEditingDescription.value = true
}

function cancelEditDescription() {
  if (isSavingDescription.value) return
  isEditingDescription.value = false
  descriptionDraft.value = ''
  descriptionError.value = null
}

async function handleSaveDescription() {
  if (!pr.value || isSavingDescription.value) return
  isSavingDescription.value = true
  descriptionError.value = null
  try {
    await review.editPRDescription(descriptionDraft.value)
    isEditingDescription.value = false
    descriptionDraft.value = ''
  } catch (err) {
    descriptionError.value = err instanceof Error ? err.message : 'Failed to update description'
  } finally {
    isSavingDescription.value = false
  }
}

function labelBadgeStyle(hexColor: string): Record<string, string> {
  const clean = hexColor.replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return {}
  return {
    borderColor: `#${clean}55`,
    backgroundColor: `#${clean}1f`,
  }
}

function labelDotStyle(hexColor: string): Record<string, string> {
  const clean = hexColor.replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return {}
  return {
    backgroundColor: `#${clean}`,
  }
}

async function handlePostComment() {
  if (!commentDraft.value.trim() || isPostingComment.value) return
  isPostingComment.value = true
  commentError.value = null
  try {
    await review.postPRComment(commentDraft.value)
    commentDraft.value = ''
    commentPreviewMode.value = false
  } catch (err) {
    commentError.value = err instanceof Error ? err.message : 'Failed to post comment'
  } finally {
    isPostingComment.value = false
  }
}

const tourCtaLabel = computed(() =>
  review.reviewedCount > 0 || review.tourStarted
    ? 'Continue Tour'
    : 'Start Tour',
)

const remainingEstimate = computed(() =>
  computeRemainingReviewEstimate(review.tourSteps, review.isStepReviewed),
)

async function handleMerge(method: PRMergeMethod) {
  if (isUpdatingLifecycle.value) return
  isUpdatingLifecycle.value = true
  lifecycleError.value = null
  mergeMenuOpen.value = false
  try {
    await review.mergePR(method)
  } catch (err) {
    lifecycleError.value = err instanceof Error ? err.message : 'Failed to merge Pull Request'
  } finally {
    isUpdatingLifecycle.value = false
  }
}

async function handleToggleClose() {
  if (!pr.value || isUpdatingLifecycle.value) return
  isUpdatingLifecycle.value = true
  lifecycleError.value = null
  try {
    if (pr.value.state === 'OPEN') {
      await review.closePR()
    } else if (pr.value.state === 'CLOSED') {
      await review.reopenPR()
    }
  } catch (err) {
    lifecycleError.value = err instanceof Error ? err.message : 'Failed to update PR state'
  } finally {
    isUpdatingLifecycle.value = false
  }
}

async function handleToggleDraft() {
  if (!pr.value || isUpdatingLifecycle.value) return
  isUpdatingLifecycle.value = true
  lifecycleError.value = null
  try {
    await review.setPRDraft(!pr.value.isDraft)
  } catch (err) {
    lifecycleError.value = err instanceof Error ? err.message : 'Failed to update draft state'
  } finally {
    isUpdatingLifecycle.value = false
  }
}

async function handleAddSingleLabel(name: string) {
  if (!name.trim()) return
  lifecycleError.value = null
  try {
    await review.addLabels([name.trim()])
  } catch (err) {
    lifecycleError.value = err instanceof Error ? err.message : 'Failed to add label'
  }
}

async function handleRemoveLabel(name: string) {
  lifecycleError.value = null
  try {
    await review.removeLabel(name)
  } catch (err) {
    lifecycleError.value = err instanceof Error ? err.message : 'Failed to remove label'
  }
}

async function handleAddReviewer(login: string) {
  const clean = login.trim().replace(/^@/, '')
  if (!clean || isRequestingReviewer.value) return
  isRequestingReviewer.value = true
  pendingReviewerLogin.value = clean
  reviewerError.value = null
  try {
    await review.addReviewer(clean)
    isAddingReviewer.value = false
  } catch (err) {
    reviewerError.value = err instanceof Error ? err.message : 'Failed to request reviewer'
  } finally {
    isRequestingReviewer.value = false
    pendingReviewerLogin.value = null
  }
}

async function handleRemoveReviewer(reviewer: ReviewerSummary) {
  if (reviewerActionKey.value) return
  reviewerActionKey.value = reviewer.key
  reviewerError.value = null
  try {
    await review.removeReviewer(reviewer.login, reviewer.isTeam)
  } catch (err) {
    reviewerError.value = err instanceof Error ? err.message : 'Failed to remove reviewer'
  } finally {
    reviewerActionKey.value = null
  }
}

interface AssigneeSummary {
  login: string
  displayName: string
  avatarUrl: string
  isPending?: boolean
}

const assigneeSummaries = computed<AssigneeSummary[]>(() => {
  if (!pr.value) return []
  const items: AssigneeSummary[] = (pr.value.assignees ?? []).map((u) => ({
    login: u.login,
    displayName: u.name ? `${u.name} (@${u.login})` : `@${u.login}`,
    avatarUrl: u.avatarUrl,
  }))
  const pendingLogin = pendingAssigneeLogin.value
  if (pendingLogin && !items.some((u) => u.login.toLowerCase() === pendingLogin.toLowerCase())) {
    items.push({
      login: pendingLogin,
      displayName: `@${pendingLogin}`,
      avatarUrl: '',
      isPending: true,
    })
  }
  return items
})

async function handleAddAssignee(login: string) {
  const clean = login.trim().replace(/^@/, '')
  if (!clean || isAssigningUser.value) return
  isAssigningUser.value = true
  pendingAssigneeLogin.value = clean
  assigneeError.value = null
  try {
    await review.addAssignee(clean)
    isAddingAssignee.value = false
  } catch (err) {
    assigneeError.value = err instanceof Error ? err.message : 'Failed to assign user'
  } finally {
    isAssigningUser.value = false
    pendingAssigneeLogin.value = null
  }
}

async function handleRemoveAssignee(login: string) {
  if (assigneeActionLogin.value) return
  assigneeActionLogin.value = login
  assigneeError.value = null
  try {
    await review.removeAssignee(login)
  } catch (err) {
    assigneeError.value = err instanceof Error ? err.message : 'Failed to remove assignee'
  } finally {
    assigneeActionLogin.value = null
  }
}

async function handleRerequestReviewer(reviewer: ReviewerSummary) {
  if (reviewerActionKey.value || reviewer.isTeam) return
  reviewerActionKey.value = reviewer.key
  reviewerError.value = null
  try {
    await review.addReviewer(reviewer.login)
  } catch (err) {
    reviewerError.value = err instanceof Error ? err.message : 'Failed to re-request review'
  } finally {
    reviewerActionKey.value = null
  }
}
</script>

<template>
  <div v-if="pr" class="mx-auto max-w-5xl space-y-5 px-5 py-6 pb-14">
    <!-- Refresh Error Banner -->
    <div
      v-if="review.refreshError"
      class="flex items-center gap-2 rounded-xl border border-crimson-border bg-crimson-soft px-4 py-2.5 text-xs text-crimson-text"
    >
      <AlertCircle class="h-4 w-4 shrink-0" />
      <span class="min-w-0 flex-1 break-words">{{ review.refreshError }}</span>
    </div>

    <!-- Header & Status Strip -->
    <section class="stroll-card @container rounded-2xl border border-border bg-canvas-subtle p-5">
      <!-- Status Badges Row -->
      <div class="mb-2.5 flex flex-wrap items-center gap-1.5">
        <span
          class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold"
          :class="stateBadge.class"
        >
          <component :is="stateBadge.icon" class="h-3.5 w-3.5" />
          {{ stateBadge.label }}
        </span>

        <span class="min-w-0 truncate font-mono text-xs text-ink-muted" :title="`${pr.owner}/${pr.repo}#${pr.number}`">
          {{ pr.owner }}/{{ pr.repo }}#{{ pr.number }}
        </span>

        <span
          v-if="reviewDecisionBadge"
          class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium"
          :class="reviewDecisionBadge.class"
        >
          <component :is="reviewDecisionBadge.icon" class="h-3 w-3" />
          {{ reviewDecisionBadge.label }}
        </span>

        <span
          class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium"
          :class="mergeableBadge.class"
        >
          <AlertTriangle v-if="pr.mergeable === 'CONFLICTING'" class="h-3 w-3" />
          {{ mergeableBadge.label }}
        </span>
      </div>

      <div class="flex flex-col gap-4 @[680px]:flex-row @[680px]:items-start @[680px]:justify-between">
        <div class="min-w-0 flex-1 space-y-2.5">
          <!-- PR Title -->
          <form
            v-if="isEditingTitle"
            class="space-y-1.5"
            @submit.prevent="handleSaveTitle"
          >
            <div class="flex flex-wrap items-center gap-2">
              <input
                ref="titleInputRef"
                v-model="titleDraft"
                type="text"
                aria-label="Pull request title"
                placeholder="Pull request title…"
                :disabled="isSavingTitle"
                class="min-w-0 flex-1 rounded-lg border border-terra-border bg-canvas px-2.5 py-1 text-lg font-bold tracking-tight text-ink focus:outline-none focus:ring-2 focus:ring-terra/30 disabled:opacity-60"
                @keydown.esc.prevent="cancelEditTitle"
              />
              <div class="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  class="rounded-lg border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary transition-colors hover:bg-canvas-elevated disabled:opacity-40"
                  :disabled="isSavingTitle"
                  @click="cancelEditTitle"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  class="inline-flex items-center gap-1 rounded-lg bg-terra px-3 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-terra-hover disabled:opacity-40"
                  :disabled="isSavingTitle || !titleDraft.trim()"
                >
                  <Loader2 v-if="isSavingTitle" class="h-3 w-3 animate-spin" />
                  <span>{{ isSavingTitle ? 'Saving…' : 'Save' }}</span>
                </button>
              </div>
            </div>
            <p class="text-[11px] text-ink-faint">
              {{ pr.isMock ? 'Demo mode: title will be updated locally.' : 'Enter to save · Esc to cancel' }}
            </p>
            <p v-if="titleError" role="alert" class="text-xs text-crimson-text">
              {{ titleError }}
            </p>
          </form>
          <div v-else class="group flex items-start gap-2">
            <h1 class="min-w-0 flex-1 break-words text-xl font-bold tracking-tight text-ink">
              {{ pr.title }}
            </h1>
            <button
              type="button"
              title="Edit title"
              aria-label="Edit title"
              class="mt-1 shrink-0 rounded p-1 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="startEditTitle"
            >
              <Pencil class="h-3.5 w-3.5" />
            </button>
          </div>

          <!-- Author, Timestamps, Branch Pill & Diff Stats -->
          <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-ink-muted">
            <span class="inline-flex max-w-full min-w-0 items-center gap-1.5 font-medium text-ink-secondary">
              <img
                v-if="pr.author.avatarUrl"
                :src="pr.author.avatarUrl"
                :alt="pr.author.login"
                class="h-4 w-4 shrink-0 rounded-full border border-border object-cover"
              />
              <span class="truncate">@{{ pr.author.login }}</span>
            </span>

            <span v-if="pr.createdAt" class="whitespace-nowrap">opened {{ formatRelativeTime(pr.createdAt) }}</span>
            <span v-if="pr.updatedAt" class="text-ink-faint">·</span>
            <span v-if="pr.updatedAt" class="whitespace-nowrap">updated {{ formatRelativeTime(pr.updatedAt) }}</span>

            <span
              class="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-canvas py-0.5 text-[11px] font-mono text-ink-secondary"
              :class="canChangeBase ? 'pr-0.5 pl-2' : 'px-2'"
              :title="`${pr.headRefName} → ${pr.baseRefName}`"
            >
              <GitBranch class="h-3 w-3 shrink-0 text-ink-faint" />
              <span class="min-w-0 truncate">{{ pr.headRefName }}</span>
              <ArrowRight
                class="h-3.5 w-3.5 shrink-0 text-ink-muted"
                aria-hidden="true"
              />
              <SelectDropdown
                v-if="canChangeBase"
                class="shrink-0"
                :model-value="pendingBaseBranch ?? pr.baseRefName"
                :options="baseBranchOptions"
                ariaLabel="Base branch"
                size="xs"
                surface="canvas"
                align="left"
                searchable
                search-placeholder="Find branch…"
                :empty-text="
                  isLoadingBaseBranches
                    ? 'Loading branches…'
                    : baseBranchLoadError ?? 'No matching branches'
                "
                :busy="isLoadingBaseBranches || isChangingBase"
                :disabled="isChangingBase"
                label-class="font-mono"
                menu-class="w-60"
                @open="loadBaseBranchOptions"
                @update:model-value="handleSelectBaseBranch"
              />
              <span v-else class="min-w-0 truncate">{{ pr.baseRefName }}</span>
            </span>

            <span class="font-mono text-[11px]">
              <span class="text-pine-text">+{{ diffTotals.additions }}</span>
              <span class="mx-1 text-ink-faint">/</span>
              <span class="text-crimson-text">-{{ diffTotals.deletions }}</span>
              <span class="ml-1.5 text-ink-muted">
                · {{ diffTotals.fileCount }} file{{ diffTotals.fileCount === 1 ? '' : 's' }}
              </span>
            </span>
          </div>

          <div
            v-if="pendingBaseBranch"
            class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-border bg-amber-soft/60 px-3 py-2 text-xs text-ink"
            data-testid="confirm-change-base"
          >
            <div class="min-w-0 space-y-0.5">
              <p class="font-medium">
                Change base from
                <code class="font-mono text-ink-secondary">{{ pr.baseRefName }}</code>
                →
                <code class="font-mono font-semibold text-ink">{{ pendingBaseBranch }}</code>?
              </p>
              <p class="text-[11px] text-ink-muted">
                This retargets the pull request on GitHub and reloads the diff.
              </p>
              <p v-if="baseBranchError" class="text-[11px] text-crimson-text">
                {{ baseBranchError }}
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                class="rounded-md border border-border bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:text-ink disabled:opacity-50"
                :disabled="isChangingBase"
                @click="cancelChangeBase"
              >
                Cancel
              </button>
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-md bg-terra px-2.5 py-1 text-[11px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                :disabled="isChangingBase"
                @click="confirmChangeBase"
              >
                <Loader2 v-if="isChangingBase" class="h-3 w-3 animate-spin" />
                <span>Change base</span>
              </button>
            </div>
          </div>

          <p v-else-if="baseBranchLoadError" class="text-[11px] text-crimson-text">
            {{ baseBranchLoadError }}
          </p>

          <LocalCheckoutPanel v-if="checkoutTarget" :target="checkoutTarget" />

          <!-- Labels -->
          <div class="flex flex-wrap items-center gap-1.5 pt-1">
            <span
              v-for="label in pr.labels"
              :key="label.name"
              class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary"
              :style="labelBadgeStyle(label.color)"
            >
              <span
                class="h-2 w-2 shrink-0 rounded-full"
                :style="labelDotStyle(label.color)"
              />
              <span class="min-w-0 truncate">{{ label.name }}</span>
              <button
                type="button"
                title="Remove label"
                class="ml-0.5 shrink-0 rounded-full p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
                @click="handleRemoveLabel(label.name)"
              >
                <X class="h-2.5 w-2.5" />
              </button>
            </span>

            <LabelPicker
              v-if="isAddingLabel"
              :applied-labels="pr.labels"
              :load-labels="review.loadRepoLabels"
              @pick="handleAddSingleLabel"
              @close="isAddingLabel = false"
            />
            <button
              v-else
              type="button"
              class="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2 py-0.5 text-[10.5px] text-ink-muted transition-colors hover:border-terra-border hover:text-terra-text"
              @click="isAddingLabel = true"
            >
              <Plus class="h-2.5 w-2.5" />
              <span>Label</span>
            </button>
          </div>
        </div>

        <!-- Primary CTA & Lifecycle Actions -->
        <div class="flex shrink-0 flex-col items-start gap-2 @[680px]:items-end">
          <button
            class="group/cta inline-flex items-center gap-2 rounded-xl bg-terra px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-all hover:bg-terra-hover active:scale-[0.98] disabled:opacity-40"
            :disabled="review.tourSteps.length === 0"
            @click="review.startTour()"
          >
            <StrollSteppingTrail
              variant="footprint"
              class="h-3.5 w-3.5 opacity-90 transition-transform duration-150 group-hover/cta:-rotate-6 group-hover/cta:scale-110"
            />
            <span>{{ tourCtaLabel }}</span>
            <ArrowRight class="h-4 w-4 transition-transform duration-150 group-hover/cta:translate-x-0.5" />
          </button>
          <span class="text-[11px] text-ink-faint">
            {{ review.reviewedCount }} of {{ review.tourSteps.length }} steps reviewed
          </span>
          <span
            v-if="remainingEstimate"
            data-testid="overview-remaining-estimate"
            class="inline-flex items-center gap-1 text-[11px]"
            :class="remainingEstimate.remainingFiles === 0 ? 'text-pine-text' : 'text-ink-muted'"
          >
            <Clock class="h-3 w-3 shrink-0 opacity-80" />
            <span>{{ remainingEstimate.summary }}</span>
          </span>

          <div class="relative flex flex-wrap items-center justify-end gap-1.5 pt-1">
            <template v-if="pr.state === 'OPEN'">
              <div
                v-if="confirmLifecycleAction"
                class="flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px]"
                :class="
                  confirmLifecycleAction === 'close'
                    ? 'border-crimson-border bg-crimson-soft text-crimson-text'
                    : 'border-pine-border bg-pine-soft text-pine-text'
                "
              >
                <span class="font-medium">
                  {{
                    confirmLifecycleAction === 'close'
                      ? 'Close this PR?'
                      : confirmLifecycleAction === 'merge-bypass'
                        ? `Bypass rules and ${mergeMethod.toLowerCase()} merge?`
                        : `Confirm ${mergeMethod.toLowerCase()} merge?`
                  }}
                </span>
                <button
                  type="button"
                  class="rounded px-2 py-0.5 font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                  :class="
                    confirmLifecycleAction === 'close'
                      ? 'bg-crimson'
                      : confirmLifecycleAction === 'merge-bypass'
                        ? 'bg-ochre-text'
                        : 'bg-pine'
                  "
                  :disabled="isUpdatingLifecycle"
                  @click="
                    const action = confirmLifecycleAction;
                    confirmLifecycleAction = null;
                    action === 'close' ? handleToggleClose() : handleMerge(mergeMethod)
                  "
                >
                  Confirm
                </button>
                <button
                  type="button"
                  class="rounded border border-border bg-canvas px-2 py-0.5 text-ink-secondary hover:bg-canvas-elevated"
                  @click="confirmLifecycleAction = null"
                >
                  Cancel
                </button>
              </div>

              <template v-else>
                <div class="relative inline-flex">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-l-lg border border-pine-border bg-pine-soft px-2.5 py-1 text-[11px] font-semibold text-pine-text transition-colors hover:bg-pine/20 disabled:opacity-40"
                    :disabled="isUpdatingLifecycle || !mergeGateState?.enabled"
                    :aria-busy="isUpdatingLifecycle"
                    :title="mergeGateState && !mergeGateState.enabled ? mergeGateState.tooltip : `Merge using ${mergeMethod}`"
                    @click="confirmLifecycleAction = 'merge'; mergeMenuOpen = false"
                  >
                    <Loader2 v-if="isUpdatingLifecycle || mergeGateState?.pending" class="h-3 w-3 animate-spin" />
                    <GitMerge v-else class="h-3 w-3" />
                    <span>{{ mergeMethod === 'SQUASH' ? 'Squash & merge' : mergeMethod === 'REBASE' ? 'Rebase & merge' : 'Merge PR' }}</span>
                  </button>
                  <button
                    type="button"
                    aria-haspopup="menu"
                    :aria-expanded="mergeMenuOpen"
                    aria-label="Choose merge method"
                    class="inline-flex items-center rounded-r-lg border border-l-0 border-pine-border bg-pine-soft px-1.5 py-1 text-pine-text transition-colors hover:bg-pine/20 disabled:opacity-40"
                    :disabled="isUpdatingLifecycle"
                    :aria-busy="isUpdatingLifecycle"
                    @click="mergeMenuOpen = !mergeMenuOpen"
                  >
                    <ChevronDown class="h-3 w-3" />
                  </button>

                  <div
                    v-if="mergeMenuOpen"
                    role="menu"
                    class="animate-pop-in absolute right-0 top-full z-20 mt-1 w-44 rounded-xl border border-border bg-canvas-subtle p-1 shadow-lg"
                  >
                    <button
                      v-for="opt in [
                        { value: 'SQUASH' as PRMergeMethod, label: 'Squash and merge' },
                        { value: 'MERGE' as PRMergeMethod, label: 'Create a merge commit' },
                        { value: 'REBASE' as PRMergeMethod, label: 'Rebase and merge' },
                      ]"
                      :key="opt.value"
                      type="button"
                      role="menuitem"
                      class="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-canvas-elevated"
                      :class="mergeMethod === opt.value ? 'font-semibold text-terra-text' : 'text-ink-secondary'"
                      @click="mergeMethod = opt.value; mergeMenuOpen = false"
                    >
                      <span>{{ opt.label }}</span>
                      <CheckCircle2 v-if="mergeMethod === opt.value" class="h-3 w-3" />
                    </button>
                    <template v-if="mergeGateState && !mergeGateState.enabled && mergeGateState.canBypassAsAdmin">
                      <div class="my-1 border-t border-border-muted" />
                      <button
                        type="button"
                        role="menuitem"
                        class="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-ochre-text transition-colors hover:bg-ochre-soft"
                        @click="confirmLifecycleAction = 'merge-bypass'; mergeMenuOpen = false"
                      >
                        <ShieldAlert class="h-3 w-3 shrink-0" />
                        <span>Merge without waiting for requirements (bypass rules)</span>
                      </button>
                    </template>
                  </div>
                </div>

                <button
                  type="button"
                  class="rounded-lg border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary transition-colors hover:bg-canvas-elevated disabled:opacity-40"
                  :disabled="isUpdatingLifecycle"
                  :aria-busy="isUpdatingLifecycle"
                  @click="handleToggleDraft"
                >
                  {{ pr.isDraft ? 'Ready for review' : 'Convert to draft' }}
                </button>

                <button
                  type="button"
                  class="rounded-lg border border-crimson-border/60 bg-canvas px-2.5 py-1 text-[11px] text-crimson-text transition-colors hover:bg-crimson-soft disabled:opacity-40"
                  :disabled="isUpdatingLifecycle"
                  :aria-busy="isUpdatingLifecycle"
                  @click="confirmLifecycleAction = 'close'; mergeMenuOpen = false"
                >
                  Close PR
                </button>
              </template>
            </template>

            <button
              v-else-if="pr.state === 'CLOSED'"
              type="button"
              class="rounded-lg border border-pine-border bg-pine-soft px-2.5 py-1 text-[11px] font-semibold text-pine-text transition-colors hover:bg-pine/20 disabled:opacity-40"
              :disabled="isUpdatingLifecycle"
              :aria-busy="isUpdatingLifecycle"
              @click="handleToggleClose"
            >
              Reopen PR
            </button>
          </div>

          <p v-if="lifecycleError" class="max-w-xs text-right text-[11px] text-crimson-text">
            {{ lifecycleError }}
          </p>
        </div>
      </div>
    </section>

    <!-- Inferred PR Stack Card -->
    <section
      v-if="review.prStack || review.showPRStackSkeleton"
      class="animate-stack-reveal stroll-card overflow-hidden rounded-2xl border border-border bg-canvas-subtle px-5"
      :class="review.prStack?.isBranching ? 'py-2.5' : 'py-3.5'"
      :aria-busy="review.showPRStackSkeleton ? 'true' : undefined"
      :aria-label="review.showPRStackSkeleton ? 'Loading PR stack' : undefined"
    >
        <template v-if="review.prStack">
          <div
            class="flex flex-wrap items-center justify-between gap-2"
            :class="review.prStack.isBranching ? 'pb-1.5' : 'pb-2.5'"
          >
            <div class="flex items-center gap-2">
              <GitBranch class="h-4 w-4 text-terra" />
              <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                PR Stack
              </h2>
              <span class="rounded-full border border-border bg-canvas-elevated px-2 py-0.5 font-mono text-[10px] font-medium text-ink-secondary">
                {{ review.prStack.isBranching
                  ? `${review.prStack.totalCount} PRs`
                  : `${review.prStack.currentPosition} / ${review.prStack.totalCount}` }}
              </span>
            </div>
            <div class="flex items-center gap-2">
              <span
                v-if="review.prStack.baseIsNotDefault"
                class="max-w-full min-w-0 truncate text-[11px] text-ink-faint"
                :title="`Diff targets ${pr.baseRefName}`"
              >
                Diff targets <code class="font-mono text-ink-secondary">{{ pr.baseRefName }}</code>
              </span>
              <button
                v-if="isStackOverflowing"
                type="button"
                :aria-expanded="isStackExpanded"
                aria-controls="pr-stack-body"
                class="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-canvas px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition-colors hover:border-terra-border hover:text-ink focus-visible:outline focus-visible:outline-terra"
                @click="isStackExpanded = !isStackExpanded"
              >
                <ChevronUp v-if="isStackExpanded" class="h-3 w-3" />
                <ChevronDown v-else class="h-3 w-3" />
                <span>{{ isStackExpanded ? 'Collapse' : 'Expand' }}</span>
              </button>
            </div>
          </div>

          <div
            v-if="review.prStack.isBranching"
            id="pr-stack-body"
            ref="stackBodyRef"
            role="region"
            aria-label="PR dependency tree"
            tabindex="0"
            class="rounded-lg focus-visible:outline focus-visible:outline-terra"
            :class="isStackExpanded ? 'overflow-x-auto' : 'max-h-40 overflow-auto'"
          >
            <div class="flex w-max min-w-full items-center justify-center px-1">
              <span class="rounded-lg border border-border bg-canvas-inset px-2 py-1 font-mono text-[11px] text-ink-muted">
                {{ review.prStack.rootBaseRef }}
              </span>
              <PRStackConnector class="w-7" />
              <ul role="list">
                <PRStackBranch :node="review.prStack.ancestors[0] ?? review.prStack.current" />
              </ul>
            </div>
          </div>
          <div
            v-else
            id="pr-stack-body"
            ref="stackBodyRef"
            class="flex flex-wrap items-center justify-center gap-1.5 text-xs"
            :class="{ 'max-h-40 overflow-y-auto pr-1': !isStackExpanded }"
          >
            <span class="max-w-full truncate rounded-lg border border-border bg-canvas-inset px-2 py-1 font-mono text-[11px] text-ink-muted" :title="review.prStack.rootBaseRef">
              {{ review.prStack.rootBaseRef }}
            </span>
            <template v-for="node in review.prStack.flatChain" :key="node.number">
              <span class="inline-flex max-w-full items-center gap-1.5">
                <PRStackConnector class="w-6" />
                <PRStackNodeButton :node="node" />
              </span>
            </template>
          </div>
          <div
            v-if="review.prError"
            role="alert"
            class="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-crimson-border bg-crimson-soft px-3 py-1.5 text-xs text-crimson-text"
          >
            <span>{{ review.prError }}</span>
            <button
              type="button"
              class="shrink-0 rounded p-0.5 hover:bg-crimson/10"
              title="Dismiss error"
              aria-label="Dismiss error"
              @click="review.prError = null"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        </template>
        <template v-else>
          <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5" data-testid="overview-stack-skeleton">
            <div class="flex items-center gap-2">
              <GitBranch class="h-4 w-4 text-terra" />
              <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                PR Stack
              </h2>
              <span class="inline-block h-[18px] w-10 animate-pulse rounded-full border border-border bg-canvas-elevated" />
            </div>
            <span
              class="max-w-full min-w-0 truncate text-[11px] text-ink-faint"
              :title="`Diff targets ${pr.baseRefName}`"
            >
              Diff targets <code class="font-mono text-ink-secondary">{{ pr.baseRefName }}</code>
            </span>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-1.5 text-xs">
            <span class="inline-block h-[26px] w-14 animate-pulse rounded-lg border border-border bg-canvas-inset" />
            <PRStackConnector class="w-6 opacity-50" />
            <span class="inline-block h-[30px] w-32 animate-pulse rounded-lg border border-border bg-canvas-elevated" />
            <PRStackConnector class="w-6 opacity-50" />
            <span class="inline-flex max-w-[14rem] items-center gap-1.5 rounded-lg border border-terra-border bg-terra-soft px-2.5 py-1 text-[11px] font-medium text-terra-text">
              <span class="shrink-0 font-mono font-semibold">#{{ pr.number }}</span>
              <span class="truncate">{{ pr.title }}</span>
            </span>
          </div>
        </template>
      </section>

    <!-- PR Description -->
    <section class="stroll-card rounded-2xl border border-border bg-canvas-subtle p-5">
      <div class="mb-3 flex items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2.5">
          <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
            Description
          </h2>
          <span
            v-if="checklistProgress.total > 0"
            class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
            :class="
              checklistProgress.completed === checklistProgress.total
                ? 'border-pine-border bg-pine-soft text-pine-text'
                : 'border-border bg-canvas-elevated text-ink-secondary'
            "
            :title="
              canToggleChecklist
                ? 'Click checkboxes below to update checklist progress'
                : 'Checklist progress'
            "
          >
            <ListChecks class="h-3 w-3" />
            <span>
              {{ checklistProgress.completed }}/{{ checklistProgress.total }} checklist
              item{{ checklistProgress.total === 1 ? '' : 's' }}
            </span>
          </span>
        </div>
        <button
          v-if="pr && !isEditingDescription"
          type="button"
          title="Edit description"
          class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
          @click="startEditDescription"
        >
          <Pencil class="h-3 w-3" />
        </button>
      </div>
      <div v-if="isEditingDescription" class="space-y-2">
        <MarkdownEditor
          v-model="descriptionDraft"
          :rows="10"
          autofocus
          auto-resize
          textarea-class="font-mono leading-relaxed"
          placeholder="Describe this Pull Request…"
          @submit="handleSaveDescription"
          @cancel="cancelEditDescription"
        >
          <template #footer>
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] text-ink-faint">
                {{ pr?.isMock ? 'Demo mode: description will be updated locally.' : `Markdown supported · ${modEnter} to save · Esc to cancel` }}
              </span>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="rounded-lg border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary hover:bg-canvas-elevated disabled:opacity-40"
                  :disabled="isSavingDescription"
                  @click="cancelEditDescription"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-lg bg-terra px-3 py-1 text-[11px] font-semibold text-white hover:bg-terra-hover disabled:opacity-40"
                  :disabled="isSavingDescription"
                  :aria-busy="isSavingDescription"
                  @click="handleSaveDescription"
                >
                  <Loader2 v-if="isSavingDescription" class="h-3 w-3 animate-spin" />
                  <span>Save</span>
                </button>
              </div>
            </div>
          </template>
        </MarkdownEditor>
        <p v-if="descriptionError" class="text-[11px] text-crimson-text">
          {{ descriptionError }}
        </p>
      </div>
      <template v-else-if="hasDescription && pr">
        <MarkdownContent
          :content="pr.body"
          :interactive-checklist="canToggleChecklist && !isTogglingChecklist"
          class="text-[13px] leading-relaxed text-ink-secondary"
          @toggle-task="handleToggleChecklistItem"
        />
        <p v-if="descriptionError" class="mt-2 text-[11px] text-crimson-text">
          {{ descriptionError }}
        </p>
      </template>
      <p v-else class="text-xs italic text-ink-faint">
        No description provided.
      </p>
    </section>

    <!-- CI Checks & Reviewers Grid -->
    <div class="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <!-- CI / Checks Card -->
      <section class="stroll-card overflow-hidden rounded-2xl border border-border bg-canvas-subtle">
        <div class="flex items-center justify-between gap-3 border-b border-border-muted px-5 py-3.5">
          <div class="flex min-w-0 items-center gap-2.5">
            <XCircle
              v-if="checksSummary.failed > 0 || checksSummary.state === 'FAILURE' || checksSummary.state === 'ERROR'"
              class="h-4 w-4 shrink-0 text-crimson"
            />
            <CheckCircle2
              v-else-if="checksSummary.total > 0 && checksSummary.pending === 0"
              class="h-4 w-4 shrink-0 text-pine"
            />
            <Loader2
              v-else-if="checksSummary.total > 0"
              class="h-4 w-4 shrink-0 animate-spin text-ochre-text"
            />
            <Clock v-else class="h-4 w-4 shrink-0 text-ink-faint" />

            <div class="min-w-0">
              <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Checks
              </h2>
              <p class="truncate text-xs font-medium text-ink">
                {{ checksSummary.headline }}
              </p>
            </div>
          </div>
        </div>

        <div v-if="checksSummary.checks.length === 0" class="px-5 py-4 text-xs text-ink-faint">
          No status checks found on the latest commit.
        </div>
        <ul v-else class="divide-y divide-border-muted">
          <li
            v-for="check in checksSummary.checks"
            :key="check.id"
            class="flex items-center justify-between gap-3 px-5 py-2.5 text-xs"
          >
            <div class="flex min-w-0 items-center gap-2.5">
              <CheckCircle2
                v-if="isCheckPassed(check)"
                class="h-3.5 w-3.5 shrink-0 text-pine"
              />
              <XCircle
                v-else-if="isCheckFailed(check)"
                class="h-3.5 w-3.5 shrink-0 text-crimson"
              />
              <Loader2
                v-else
                class="h-3.5 w-3.5 shrink-0 animate-spin text-ochre-text"
              />

              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="truncate font-medium text-ink">{{ check.name }}</span>
                  <span
                    v-if="check.isRequired"
                    class="shrink-0 rounded border border-ochre-border bg-ochre-soft px-1.5 py-0 text-[9.5px] font-semibold uppercase tracking-wide text-ochre-text"
                    title="Required by branch protection"
                  >
                    Required
                  </span>
                </div>
                <div class="truncate text-[11px] text-ink-faint">
                  {{ check.description || checkStatusLabel(check) }}
                </div>
              </div>
            </div>

            <button
              v-if="check.url"
              class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-1 text-[11px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
              title="Open check details in browser"
              @click="openExternalUrl(check.url)"
            >
              <span>Details</span>
              <ExternalLink class="h-3 w-3" />
            </button>
          </li>
        </ul>
      </section>

      <!-- Reviewers & Assignees Column -->
      <div class="flex flex-col gap-5">
        <!-- Reviewers & Activity Card -->
        <section class="stroll-card overflow-hidden rounded-2xl border border-border bg-canvas-subtle">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border-muted px-5 py-3.5">
          <div class="flex min-w-0 items-center gap-2">
            <Users class="h-4 w-4 shrink-0 text-ink-muted" />
            <div class="min-w-0">
              <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Reviewers
              </h2>
              <p class="text-xs font-medium text-ink">
                {{ reviewerSummaries.length }} participant{{ reviewerSummaries.length === 1 ? '' : 's' }}
              </p>
            </div>
          </div>

          <ReviewerPicker
            v-if="isAddingReviewer"
            :search="review.searchReviewerCandidates"
            :submitting="isRequestingReviewer"
            @submit="handleAddReviewer"
            @cancel="isAddingReviewer = false"
          />
          <button
            v-else
            type="button"
            class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-canvas px-2 py-1 text-[11px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
            @click="isAddingReviewer = true"
          >
            <Plus class="h-3 w-3" />
            <span>Request</span>
          </button>
        </div>

        <div v-if="reviewerSummaries.length === 0" class="px-5 py-4 text-xs text-ink-faint">
          No reviewers requested or submitted yet.
        </div>

        <ul v-else class="divide-y divide-border-muted">
          <li
            v-for="reviewer in reviewerSummaries"
            :key="reviewer.key"
            class="flex items-center justify-between gap-3 px-5 py-2.5 text-xs transition-opacity"
            :class="{ 'opacity-65': reviewer.isPending }"
          >
            <div class="flex min-w-0 items-center gap-2.5">
              <img
                v-if="reviewer.avatarUrl"
                :src="reviewer.avatarUrl"
                :alt="reviewer.login"
                class="h-5 w-5 shrink-0 rounded-full border border-border object-cover"
              />
              <span
                v-else
                class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-canvas-elevated text-[10px] font-semibold text-ink-muted"
              >
                <Users v-if="reviewer.isTeam" class="h-3 w-3" />
                <template v-else>{{ reviewer.login.slice(0, 1).toUpperCase() }}</template>
              </span>
              <span class="truncate font-medium text-ink">{{ reviewer.displayName }}</span>
            </div>

            <div class="flex shrink-0 items-center gap-1.5">
              <span
                v-if="reviewer.isPending"
                class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border bg-canvas-elevated px-2 py-0.5 text-[10.5px] font-medium text-ink-muted"
              >
                <Loader2 class="h-3 w-3 animate-spin" />
                <span>Requesting…</span>
              </span>
              <template v-else>
                <span
                  class="shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                  :class="reviewStatusMeta(reviewer.status).class"
                >
                  {{ reviewStatusMeta(reviewer.status).label }}
                </span>
                <button
                  v-if="reviewer.status === 'REQUESTED'"
                  type="button"
                  title="Remove reviewer request"
                  :disabled="reviewerActionKey === reviewer.key"
                  :aria-busy="reviewerActionKey === reviewer.key"
                  class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink disabled:opacity-40"
                  @click="handleRemoveReviewer(reviewer)"
                >
                  <Loader2
                    v-if="reviewerActionKey === reviewer.key"
                    class="h-3 w-3 animate-spin"
                  />
                  <X v-else class="h-3 w-3" />
                </button>
                <button
                  v-else-if="
                    !reviewer.isTeam &&
                    reviewer.login !== pr.author.login &&
                    pr.state === 'OPEN'
                  "
                  type="button"
                  title="Re-request review"
                  :disabled="reviewerActionKey === reviewer.key"
                  :aria-busy="reviewerActionKey === reviewer.key"
                  class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-terra-text disabled:opacity-40"
                  @click="handleRerequestReviewer(reviewer)"
                >
                  <Loader2
                    v-if="reviewerActionKey === reviewer.key"
                    class="h-3 w-3 animate-spin"
                  />
                  <RotateCw v-else class="h-3 w-3" />
                </button>
              </template>
            </div>
          </li>
        </ul>

        <p
          v-if="reviewerError"
          class="border-t border-border-muted px-5 py-2.5 text-[11px] text-crimson-text"
        >
          {{ reviewerError }}
        </p>
      </section>

        <!-- Assignees Card -->
        <section class="stroll-card overflow-hidden rounded-2xl border border-border bg-canvas-subtle">
          <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border-muted px-5 py-3.5">
            <div class="flex min-w-0 items-center gap-2">
              <UserCheck class="h-4 w-4 shrink-0 text-ink-muted" />
              <div class="min-w-0">
                <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Assignees
                </h2>
                <p class="text-xs font-medium text-ink">
                  {{ assigneeSummaries.length }} assignee{{ assigneeSummaries.length === 1 ? '' : 's' }}
                </p>
              </div>
            </div>

            <ReviewerPicker
              v-if="isAddingAssignee"
              :search="review.searchAssigneeCandidates"
              :submitting="isAssigningUser"
              submit-label="Assign"
              submitting-label="Assigning…"
              empty-action-label="assign"
              @submit="handleAddAssignee"
              @cancel="isAddingAssignee = false"
            />
            <button
              v-else
              type="button"
              class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-canvas px-2 py-1 text-[11px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
              @click="isAddingAssignee = true"
            >
              <Plus class="h-3 w-3" />
              <span>Assign</span>
            </button>
          </div>

          <div v-if="assigneeSummaries.length === 0" class="px-5 py-4 text-xs text-ink-faint">
            No one assigned yet.
          </div>

          <ul v-else class="divide-y divide-border-muted">
            <li
              v-for="assignee in assigneeSummaries"
              :key="assignee.login"
              class="flex items-center justify-between gap-3 px-5 py-2.5 text-xs transition-opacity"
              :class="{ 'opacity-65': assignee.isPending }"
            >
              <div class="flex min-w-0 items-center gap-2.5">
                <img
                  v-if="assignee.avatarUrl"
                  :src="assignee.avatarUrl"
                  :alt="assignee.login"
                  class="h-5 w-5 shrink-0 rounded-full border border-border object-cover"
                />
                <span
                  v-else
                  class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-canvas-elevated text-[10px] font-semibold text-ink-muted"
                >
                  {{ assignee.login.slice(0, 1).toUpperCase() }}
                </span>
                <span class="truncate font-medium text-ink">{{ assignee.displayName }}</span>
              </div>

              <div class="flex shrink-0 items-center gap-1.5">
                <span
                  v-if="assignee.isPending"
                  class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border bg-canvas-elevated px-2 py-0.5 text-[10.5px] font-medium text-ink-muted"
                >
                  <Loader2 class="h-3 w-3 animate-spin" />
                  <span>Assigning…</span>
                </span>
                <button
                  v-else
                  type="button"
                  title="Remove assignee"
                  :disabled="assigneeActionLogin === assignee.login"
                  :aria-busy="assigneeActionLogin === assignee.login"
                  class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink disabled:opacity-40"
                  @click="handleRemoveAssignee(assignee.login)"
                >
                  <Loader2
                    v-if="assigneeActionLogin === assignee.login"
                    class="h-3 w-3 animate-spin"
                  />
                  <X v-else class="h-3 w-3" />
                </button>
              </div>
            </li>
          </ul>

          <p
            v-if="assigneeError"
            class="border-t border-border-muted px-5 py-2.5 text-[11px] text-crimson-text"
          >
            {{ assigneeError }}
          </p>
        </section>
      </div>
    </div>

    <!-- Commits List -->
    <section class="stroll-card overflow-hidden rounded-2xl border border-border bg-canvas-subtle">
      <div class="flex items-center gap-2 pr-5 transition-colors hover:bg-canvas-elevated/40">
        <button
          class="flex min-w-0 flex-1 items-center justify-between gap-3 py-3.5 pl-5 text-left"
          :aria-expanded="commitsExpanded"
          @click="commitsExpanded = !commitsExpanded"
        >
          <div class="flex items-center gap-2">
            <GitCommitHorizontal class="h-4 w-4 text-ink-muted" />
            <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              Commits
            </h2>
            <span class="rounded-full bg-canvas-elevated px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary">
              {{ pr.commits.length }}
            </span>
          </div>

          <ChevronDown v-if="commitsExpanded" class="h-4 w-4 text-ink-muted" />
          <ChevronRight v-else class="h-4 w-4 text-ink-muted" />
        </button>
        <button
          type="button"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-1 text-[11px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
          :title="`Showing ${historyOrderLabel.toLowerCase()} — click to flip`"
          :aria-label="`History order: ${historyOrderLabel}. Click to flip.`"
          @click="settings.toggleHistoryOrder()"
        >
          <ArrowDownWideNarrow v-if="historyNewestFirst" class="h-3 w-3" />
          <ArrowUpNarrowWide v-else class="h-3 w-3" />
          <span>{{ historyOrderLabel }}</span>
        </button>
      </div>

      <div v-if="commitsExpanded" class="border-t border-border-muted">
        <div v-if="pr.commits.length === 0" class="px-5 py-4 text-xs text-ink-faint">
          No commits loaded.
        </div>
        <ul v-else class="divide-y divide-border-muted">
          <li
            v-for="commit in orderedCommits"
            :key="commit.oid"
            role="button"
            tabindex="0"
            class="flex cursor-pointer items-center justify-between gap-3 px-5 py-2.5 text-xs transition-colors hover:bg-canvas-elevated/40 focus:outline-none focus-visible:bg-canvas-elevated/60"
            title="Filter tour to this commit and open diff"
            @click="review.setCommitFilter(commit.oid).then(() => review.startTour())"
            @keydown.enter.prevent="review.setCommitFilter(commit.oid).then(() => review.startTour())"
            @keydown.space.prevent="review.setCommitFilter(commit.oid).then(() => review.startTour())"
          >
            <div class="flex min-w-0 items-center gap-2.5">
              <code class="shrink-0 rounded bg-canvas-elevated px-1.5 py-0.5 font-mono text-[11px] text-terra-text">
                {{ commit.shortOid }}
              </code>
              <span class="truncate font-medium text-ink">
                {{ commit.messageHeadline }}
              </span>
            </div>

            <div class="flex shrink-0 items-center gap-2 text-[11px] text-ink-faint">
              <span class="hidden sm:inline">{{ commit.authorName }}</span>
              <span>{{ formatRelativeTime(commit.committedDate) }}</span>
            </div>
          </li>
        </ul>
      </div>
    </section>

    <!-- Conversation Feed -->
    <section class="stroll-card overflow-hidden rounded-2xl border border-border bg-canvas-subtle">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border-muted px-5 py-3.5">
        <div class="flex items-center gap-2">
          <MessageSquare class="h-4 w-4 text-ink-muted" />
          <h2 class="text-xs font-semibold uppercase tracking-wider text-ink-muted">
            Conversation
          </h2>
          <span class="rounded-full bg-canvas-elevated px-2 py-0.5 font-mono text-[10.5px] text-ink-secondary">
            {{ filteredConversationItems.length }}
          </span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Filter conversation"
            class="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border bg-canvas p-0.5"
          >
            <button
              v-for="tab in conversationFilterTabs"
              :key="tab.id"
              type="button"
              role="tab"
              :aria-selected="conversationFilter === tab.id"
              class="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] transition-colors"
              :class="
                conversationFilter === tab.id
                  ? tab.id === 'unresolved' && tab.count > 0
                    ? 'bg-ochre-soft font-semibold text-ochre-text'
                    : 'bg-canvas-elevated font-semibold text-ink'
                  : tab.id === 'unresolved' && tab.count > 0
                    ? 'text-ochre-text hover:bg-ochre-soft/50'
                    : 'text-ink-secondary hover:bg-canvas-elevated/60 hover:text-ink'
              "
              @click="conversationFilter = tab.id"
            >
              <span>{{ tab.label }}</span>
              <span
                class="rounded-full px-1.5 py-0.2 font-mono text-[10px]"
                :class="
                  tab.id === 'unresolved' && tab.count > 0
                    ? 'bg-ochre/20 text-ochre-text'
                    : conversationFilter === tab.id
                      ? 'bg-canvas text-ink-secondary'
                      : 'bg-canvas-elevated text-ink-muted'
                "
              >
                {{ tab.count }}
              </span>
            </button>
          </div>
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-1 text-[11px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
            :title="`Showing ${historyOrderLabel.toLowerCase()} — click to flip`"
            :aria-label="`History order: ${historyOrderLabel}. Click to flip.`"
            @click="settings.toggleHistoryOrder()"
          >
            <ArrowDownWideNarrow v-if="historyNewestFirst" class="h-3 w-3" />
            <ArrowUpNarrowWide v-else class="h-3 w-3" />
            <span>{{ historyOrderLabel }}</span>
          </button>
        </div>
      </div>

      <div class="flex flex-col">
        <template
          v-for="section in historyNewestFirst ? (['composer', 'list'] as const) : (['list', 'composer'] as const)"
          :key="section"
        >
        <div
          v-if="section === 'list' && filteredConversationItems.length === 0"
          class="px-5 py-5 text-xs text-ink-faint"
        >
          {{ conversationEmptyMessage }}
        </div>

        <div
          v-else-if="section === 'list'"
          class="divide-y divide-border-muted"
        >
        <article
          v-for="item in filteredConversationItems"
          :key="item.id"
        >
          <!-- Collapsed Thread Row -->
          <div
            v-if="item.kind === 'thread' && isThreadCollapsed(item)"
            class="flex cursor-pointer items-center justify-between gap-2 bg-canvas-elevated/20 px-5 py-2.5 text-xs transition-colors hover:bg-canvas-elevated/40"
            @click="setThreadCollapsed(item.rawId, false)"
          >
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <button
                type="button"
                title="Expand thread"
                aria-label="Expand thread"
                :aria-expanded="false"
                class="inline-flex shrink-0 items-center justify-center rounded p-0.5 text-ink-muted transition-colors hover:bg-canvas hover:text-ink"
                @click.stop="setThreadCollapsed(item.rawId, false)"
              >
                <ChevronRight class="h-3.5 w-3.5" />
              </button>
              <span class="max-w-36 shrink-0 truncate font-semibold text-ink-secondary">@{{ item.author.login }}</span>
              <template v-if="item.threadPath">
                <span
                  v-if="item.threadOrphaned"
                  :title="`${threadLocationLabel(item)} — This file is no longer in the PR`"
                  class="inline-flex min-w-0 max-w-52 items-center gap-1 rounded-md border border-border bg-canvas-inset px-1.5 py-0.5 font-mono text-[10.5px] text-ink-muted sm:max-w-72"
                >
                  <FileCode class="h-3 w-3 shrink-0 text-ink-faint" />
                  <span class="min-w-0 truncate line-through opacity-80">
                    {{ threadLocationLabel(item) }}
                  </span>
                  <span class="shrink-0 font-sans text-[9.5px] text-ink-faint">(removed)</span>
                </span>
                <button
                  v-else
                  type="button"
                  :title="`${threadLocationLabel(item)} — Jump to thread in tour`"
                  class="inline-flex min-w-0 max-w-52 items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10.5px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text sm:max-w-72"
                  @click.stop="navigateToThread(item)"
                >
                  <FileCode class="h-3 w-3 shrink-0 text-ink-faint" />
                  <span class="min-w-0 truncate">
                    {{ threadLocationLabel(item) }}
                  </span>
                </button>
              </template>
              <span
                class="shrink-0 rounded-full border px-2 py-0.2 text-[10px] font-medium"
                :class="
                  item.isResolved
                    ? 'border-pine-border bg-pine-soft text-pine-text'
                    : 'border-ochre-border bg-ochre-soft text-ochre-text'
                "
              >
                {{ item.isResolved ? 'Resolved' : 'Unresolved' }}
              </span>
              <span
                v-if="item.isOutdated"
                class="shrink-0 rounded-full border border-border bg-canvas-elevated px-2 py-0.2 text-[10px] text-ink-faint"
              >
                Outdated
              </span>
              <span
                v-if="item.replies && item.replies.length > 0"
                class="shrink-0 rounded bg-canvas-elevated px-1.5 py-0.2 font-mono text-[10px] text-ink-muted"
              >
                {{ item.replies.length }} {{ item.replies.length === 1 ? 'reply' : 'replies' }}
              </span>
              <span
                v-if="formatThreadCollapsedSnippet(item.body)"
                class="min-w-0 flex-1 truncate text-[11px] text-ink-faint"
              >
                {{ formatThreadCollapsedSnippet(item.body) }}
              </span>
            </div>

            <button
              type="button"
              :disabled="togglingThreadId === item.rawId"
              :aria-busy="togglingThreadId === item.rawId"
              class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-canvas px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text disabled:opacity-40"
              @click.stop="handleToggleThreadResolved(item.rawId)"
            >
              <Loader2
                v-if="togglingThreadId === item.rawId"
                class="h-2.5 w-2.5 animate-spin"
              />
              <RotateCcw v-else-if="item.isResolved" class="h-2.5 w-2.5" />
              <CheckCircle2 v-else class="h-2.5 w-2.5" />
              <span>{{ item.isResolved ? 'Unresolve' : 'Resolve' }}</span>
            </button>
          </div>

          <!-- Expanded Conversation Item -->
          <div v-else class="space-y-2 px-5 py-4">
            <div class="space-y-1.5">
              <!-- Row 1: Author + Review State on left, Timestamp + Actions pinned right -->
              <div class="flex items-center justify-between gap-2 text-xs">
                <div class="flex min-w-0 items-center gap-2">
                  <button
                    v-if="item.kind === 'thread'"
                    type="button"
                    title="Collapse thread"
                    aria-label="Collapse thread"
                    :aria-expanded="true"
                    class="inline-flex shrink-0 items-center justify-center rounded p-0.5 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
                    @click="setThreadCollapsed(item.rawId, true)"
                  >
                    <ChevronDown class="h-3.5 w-3.5" />
                  </button>
                  <img
                    v-if="item.author.avatarUrl"
                    :src="item.author.avatarUrl"
                    :alt="item.author.login"
                    class="h-5 w-5 shrink-0 rounded-full border border-border object-cover"
                  />
                  <span class="min-w-0 truncate font-semibold text-ink">@{{ item.author.login }}</span>
                  <span
                    v-if="item.kind === 'review' && item.reviewState"
                    class="shrink-0 rounded-full border px-2 py-0.2 text-[10px] font-medium"
                    :class="reviewStatusMeta(item.reviewState).class"
                  >
                    {{ reviewStatusMeta(item.reviewState).label }}
                  </span>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <span class="whitespace-nowrap text-[11px] text-ink-faint">
                    {{ formatRelativeTime(item.createdAt) }}
                  </span>
                  <button
                    type="button"
                    title="Quote reply"
                    aria-label="Quote reply"
                    class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
                    @click="handleQuoteConversationItem(item)"
                  >
                    <Quote class="h-3 w-3" />
                  </button>
                  <button
                    v-if="item.kind === 'thread'"
                    type="button"
                    :disabled="togglingThreadId === item.rawId"
                    :aria-busy="togglingThreadId === item.rawId"
                    class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-canvas px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text disabled:opacity-40"
                    @click="handleToggleThreadResolved(item.rawId)"
                  >
                    <Loader2
                      v-if="togglingThreadId === item.rawId"
                      class="h-2.5 w-2.5 animate-spin"
                    />
                    <RotateCcw v-else-if="item.isResolved" class="h-2.5 w-2.5" />
                    <CheckCircle2 v-else class="h-2.5 w-2.5" />
                    <span>{{ item.isResolved ? 'Unresolve' : 'Resolve' }}</span>
                  </button>
                  <template v-if="canModifyIssueComment(item)">
                    <button
                      type="button"
                      title="Edit comment"
                      class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
                      @click="startEditIssueComment(item)"
                    >
                      <Pencil class="h-3 w-3" />
                    </button>
                    <template v-if="confirmDeleteCommentId === item.rawId">
                      <span class="text-[10.5px] text-crimson-text">Delete?</span>
                      <button
                        type="button"
                        class="rounded bg-crimson px-1.5 py-0.5 text-[10px] font-semibold text-white hover:opacity-90 disabled:opacity-40"
                        :disabled="deletingCommentId === item.rawId"
                        @click="
                          confirmDeleteCommentId = null;
                          handleDeleteIssueComment(item.rawId)
                        "
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        class="rounded border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink-secondary hover:bg-canvas-elevated"
                        @click="confirmDeleteCommentId = null"
                      >
                        Cancel
                      </button>
                    </template>
                    <button
                      v-else
                      type="button"
                      title="Delete comment"
                      aria-label="Delete comment"
                      class="rounded p-0.5 text-ink-faint transition-colors hover:bg-crimson-soft hover:text-crimson-text disabled:opacity-40"
                      :disabled="deletingCommentId === item.rawId"
                      :aria-busy="deletingCommentId === item.rawId"
                      @click="confirmDeleteCommentId = item.rawId"
                    >
                      <Loader2 v-if="deletingCommentId === item.rawId" class="h-3 w-3 animate-spin" />
                      <Trash2 v-else class="h-3 w-3" />
                    </button>
                  </template>
                </div>
              </div>

              <!-- Row 2 (threads only): Compact context strip with truncating file path & status pills -->
              <div
                v-if="item.kind === 'thread' && item.threadPath"
                class="flex min-w-0 items-center gap-1.5 text-xs"
              >
                <span
                  v-if="item.threadOrphaned"
                  :title="`${threadLocationLabel(item)} — This file is no longer in the PR`"
                  class="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-canvas-inset px-1.5 py-0.5 font-mono text-[10.5px] text-ink-muted"
                >
                  <FileCode class="h-3 w-3 shrink-0 text-ink-faint" />
                  <span class="min-w-0 truncate line-through opacity-80">
                    {{ threadLocationLabel(item) }}
                  </span>
                  <span class="shrink-0 font-sans text-[9.5px] text-ink-faint">(removed)</span>
                </span>
                <button
                  v-else
                  type="button"
                  :title="`${threadLocationLabel(item)} — Jump to thread in tour`"
                  class="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10.5px] text-ink-secondary transition-colors hover:border-terra-border hover:text-terra-text"
                  @click="navigateToThread(item)"
                >
                  <FileCode class="h-3 w-3 shrink-0 text-ink-faint" />
                  <span class="min-w-0 truncate">
                    {{ threadLocationLabel(item) }}
                  </span>
                </button>
                <span
                  class="shrink-0 rounded-full border px-2 py-0.2 text-[10px] font-medium"
                  :class="
                    item.isResolved
                      ? 'border-pine-border bg-pine-soft text-pine-text'
                      : 'border-ochre-border bg-ochre-soft text-ochre-text'
                  "
                >
                  {{ item.isResolved ? 'Resolved' : 'Unresolved' }}
                </span>
                <span
                  v-if="item.isOutdated"
                  class="shrink-0 rounded-full border border-border bg-canvas-elevated px-2 py-0.2 text-[10px] text-ink-faint"
                >
                  Outdated
                </span>
              </div>
            </div>

            <div v-if="editingCommentId === item.rawId" class="pt-1">
              <MarkdownEditor
                v-model="editCommentBody"
                :rows="5"
                autofocus
                @submit="handleSaveIssueCommentEdit(item.rawId)"
                @cancel="editingCommentId = null"
              >
                <template #footer>
                  <div class="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      class="rounded-lg border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary hover:bg-canvas-elevated"
                      @click="editingCommentId = null"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 rounded-lg bg-terra px-3 py-1 text-[11px] font-semibold text-white hover:bg-terra-hover disabled:opacity-40"
                      :disabled="isSavingCommentEdit || !editCommentBody.trim()"
                      :aria-busy="isSavingCommentEdit"
                      @click="handleSaveIssueCommentEdit(item.rawId)"
                    >
                      <Loader2 v-if="isSavingCommentEdit" class="h-3 w-3 animate-spin" />
                      <span>Save</span>
                    </button>
                  </div>
                </template>
              </MarkdownEditor>
            </div>
            <template v-else>
              <pre
                v-if="item.kind === 'thread' && item.isOutdated && item.threadDiffHunk"
                class="max-h-28 overflow-x-auto rounded-lg border border-border-muted bg-canvas-inset px-2.5 py-1.5 font-mono text-[10.5px] leading-snug text-ink-muted"
              >{{ item.threadDiffHunk }}</pre>
              <div :ref="(el) => setConversationBodyRef(item.id, el)">
                <MarkdownContent
                  :content="item.body"
                  class="text-xs leading-relaxed text-ink-secondary"
                />
              </div>
              <ReactionBar
                :subject-id="item.openingCommentId ?? item.rawId"
                :reactions="item.reactions"
              />
              <div
                v-if="item.replies && item.replies.length > 0"
                class="mt-2 space-y-2 border-l-2 border-border-muted pl-3"
              >
                <div
                  v-for="reply in item.replies"
                  :key="reply.id"
                  class="space-y-1 text-xs"
                >
                  <div class="flex min-w-0 items-center gap-2">
                    <img
                      v-if="reply.author.avatarUrl"
                      :src="reply.author.avatarUrl"
                      :alt="reply.author.login"
                      class="h-4 w-4 shrink-0 rounded-full border border-border object-cover"
                    />
                    <span class="min-w-0 truncate font-semibold text-ink">@{{ reply.author.login }}</span>
                    <span class="shrink-0 whitespace-nowrap text-[10.5px] text-ink-faint">
                      {{ formatRelativeTime(reply.createdAt) }}
                    </span>
                  </div>
                  <MarkdownContent
                    :content="reply.body"
                    class="text-xs leading-relaxed text-ink-secondary"
                  />
                </div>
              </div>
              <div v-if="item.kind === 'thread'" class="pt-1">
                <div v-if="replyingThreadId === item.rawId" class="pt-1">
                  <MarkdownEditor
                    v-model="threadReplyBody"
                    :rows="3"
                    autofocus
                    placeholder="Write a reply…"
                    @submit="handleReplyToThread(item.rawId)"
                    @cancel="replyingThreadId = null"
                  >
                    <template #footer>
                      <div class="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          class="rounded-lg border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink-secondary hover:bg-canvas-elevated"
                          @click="replyingThreadId = null"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          class="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1 text-[11px] font-semibold text-white hover:bg-pine-hover disabled:opacity-40"
                          :disabled="isReplyingThread || !threadReplyBody.trim()"
                          :aria-busy="isReplyingThread"
                          @click="handleReplyToThread(item.rawId)"
                        >
                          <Loader2 v-if="isReplyingThread" class="h-3 w-3 animate-spin" />
                          <span>Reply</span>
                        </button>
                      </div>
                    </template>
                  </MarkdownEditor>
                </div>
                <button
                  v-else
                  type="button"
                  class="text-[11px] font-medium text-ink-muted transition-colors hover:text-terra-text"
                  @click="replyingThreadId = item.rawId; threadReplyBody = ''"
                >
                  Reply
                </button>
              </div>
            </template>
          </div>
        </article>
      </div>

      <!-- Reply Composer -->
      <div
        v-else
        class="border-border-muted bg-canvas/50 p-4"
        :class="historyNewestFirst ? 'border-b' : 'border-t'"
      >
        <MarkdownEditor
          :ref="setCommentEditorRef"
          v-model="commentDraft"
          v-model:preview="commentPreviewMode"
          :rows="6"
          min-height-class="min-h-32"
          :stop-esc-propagation="false"
          placeholder="Leave a general comment on this pull request…"
          @submit="handlePostComment"
        >
          <template #footer>
            <div class="flex items-center justify-between gap-3 pt-0.5">
              <p v-if="commentError" class="text-[11px] text-crimson-text">
                {{ commentError }}
              </p>
              <span v-else class="text-[11px] text-ink-faint">
                {{ pr.isMock ? 'Demo mode: comment will be added locally.' : `Markdown supported · ${modEnter} to post` }}
              </span>

              <button
                class="inline-flex items-center gap-1.5 rounded-xl bg-pine px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-all hover:bg-pine-hover active:scale-[0.98] disabled:opacity-40"
                :disabled="!commentDraft.trim() || isPostingComment"
                :aria-busy="isPostingComment"
                @click="handlePostComment"
              >
                <Loader2 v-if="isPostingComment" class="h-3.5 w-3.5 animate-spin" />
                <Send v-else class="h-3.5 w-3.5" />
                <span>Comment</span>
              </button>
            </div>
          </template>
        </MarkdownEditor>
      </div>
        </template>
      </div>
    </section>

    <!-- Bottom CTA -->
    <div class="flex items-center justify-end border-t border-border-muted pt-4">
      <button
        class="inline-flex items-center gap-2 rounded-xl bg-terra px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-all hover:bg-terra-hover active:scale-[0.98] disabled:opacity-40"
        :disabled="review.tourSteps.length === 0"
        @click="review.startTour()"
      >
        <span>{{ tourCtaLabel }}</span>
        <ArrowRight class="h-4 w-4" />
      </button>
    </div>
  </div>
</template>
