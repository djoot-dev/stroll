<script setup lang="ts">
import {
  ArrowUpRight,
  Bookmark,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  GitPullRequest,
  Inbox,
  KeyRound,
  MessageSquare,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  X,
  XCircle,
} from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import {
  ciStatusMeta,
  formatRelativeTime,
  getLocalProgressDisplay,
  prRefKey,
} from '@/services/inbox'
import { annotateInboxStacks, formatInboxStackBadge } from '@/services/prStack'
import { getReviewDecisionDisplay } from '@/services/reviewDecision'
import { loadAllPRProgress } from '@/services/storage'
import { PR_FILTER_OPTIONS, useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import type { PRLocalProgress, PRReviewDecision, PRSummary } from '@/types/pr'

const auth = useAuthStore()
const review = useReviewStore()
const settings = useSettingsStore()

const searchQuery = ref('')
const listFilter = ref<'all' | 'unopened'>('all')
const prProgress = ref<Record<string, PRLocalProgress>>({})

watch(
  () => review.inboxPeekOpen,
  async (open) => {
    if (!open) return
    prProgress.value = await loadAllPRProgress()
  },
  { immediate: true },
)

const openTabKeys = computed(() => new Set(review.openTabs.map((t) => t.key)))

const sourcePRs = computed<PRSummary[]>(() => {
  if (auth.isAuthenticated && auth.requestedPRs.length > 0) {
    return auth.requestedPRs
  }
  return review.recentPRs.map((item) => item.summary)
})

const inboxStacks = computed(() => annotateInboxStacks(sourcePRs.value))

const filteredPRs = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return sourcePRs.value.filter((pr) => {
    const key = prRefKey(pr)
    if (listFilter.value === 'unopened' && openTabKeys.value.has(key)) {
      return false
    }
    if (!q) return true
    return (
      pr.title.toLowerCase().includes(q) ||
      `${pr.owner}/${pr.repo}`.toLowerCase().includes(q) ||
      `#${pr.number}`.includes(q) ||
      pr.author.login.toLowerCase().includes(q)
    )
  })
})

function reviewDecisionMeta(decision: PRReviewDecision, authorLogin?: string | null) {
  return getReviewDecisionDisplay(decision, authorLogin, auth.viewer?.login)
}

function localProgressFor(pr: PRSummary) {
  return getLocalProgressDisplay(prProgress.value[prRefKey(pr)], pr.changedFiles)
}

function hasLocalProgress(pr: PRSummary): boolean {
  const p = localProgressFor(pr)
  return Boolean(p.draftLabel || p.reviewLabel || p.resumeLabel)
}

async function handleOpenPR(pr: PRSummary) {
  const key = prRefKey(pr)
  if (openTabKeys.value.has(key)) {
    await review.switchToTab(key)
    return
  }
  await review.loadPRByRepo(pr.owner, pr.repo, pr.number, { preferCache: true })
}

function handleOpenFullInbox() {
  review.toggleInboxPeek(false)
  review.backToInbox()
}

function handleOpenLoader() {
  review.toggleInboxPeek(false)
  review.showLoaderModal = true
}

function handleConnectGitHub() {
  review.toggleInboxPeek(false)
  settings.openSettings('github')
}
</script>

<template>
  <Transition name="fade">
    <div
      v-if="review.inboxPeekOpen"
      class="fixed inset-0 top-12 z-30 bg-black/25 backdrop-blur-[1px]"
      aria-hidden="true"
      @click="review.toggleInboxPeek(false)"
    />
  </Transition>

  <Transition name="slide-left">
    <aside
      v-if="review.inboxPeekOpen"
      role="dialog"
      aria-label="Inbox Peek"
      class="fixed bottom-0 left-0 top-12 z-40 flex w-96 max-w-full flex-col border-r border-border bg-canvas-subtle shadow-2xl"
    >
      <!-- Header -->
      <div class="flex items-center justify-between gap-2 border-b border-border-muted px-4 py-3">
        <div class="flex min-w-0 items-center gap-2">
          <Inbox class="h-4 w-4 shrink-0 text-terra" />
          <h2 class="truncate text-sm font-semibold text-ink">Inbox Peek</h2>
          <span
            class="shrink-0 rounded-full bg-canvas-elevated px-2 py-0.5 font-mono text-[10px] font-medium text-ink-muted"
          >
            {{ sourcePRs.length }}
          </span>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <button
            v-if="auth.isAuthenticated"
            type="button"
            class="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink disabled:opacity-40"
            :disabled="auth.isLoading"
            title="Refresh PR list"
            @click="auth.refreshRequestedPRs()"
          >
            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin text-terra': auth.isLoading }" />
          </button>

          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-canvas px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Open full PR Inbox view"
            @click="handleOpenFullInbox"
          >
            <span>Full Inbox</span>
            <ExternalLink class="h-3 w-3" />
          </button>

          <button
            type="button"
            class="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
            aria-label="Close Inbox Peek"
            title="Close (Esc)"
            @click="review.toggleInboxPeek(false)"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
      </div>

      <!-- Search + Filter -->
      <div class="space-y-2 border-b border-border-muted px-3.5 py-2.5">
        <div class="relative">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
          <input
            v-model="searchQuery"
            type="text"
            placeholder="Filter by title, repo, #number, or author…"
            class="w-full rounded-lg border border-border bg-canvas py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-faint focus:border-terra-border focus:outline-none"
          />
        </div>

        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1 text-[11px]">
            <button
              type="button"
              class="rounded-md px-2 py-1 font-medium transition-colors"
              :class="
                listFilter === 'all'
                  ? 'bg-terra-soft text-terra-text'
                  : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              @click="listFilter = 'all'"
            >
              All
            </button>
            <button
              type="button"
              class="rounded-md px-2 py-1 font-medium transition-colors"
              :class="
                listFilter === 'unopened'
                  ? 'bg-terra-soft text-terra-text'
                  : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              @click="listFilter = 'unopened'"
            >
              Not Open
            </button>
          </div>

          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-canvas px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:border-terra-border hover:text-ink"
            @click="handleOpenLoader"
          >
            <Plus class="h-3 w-3" />
            <span>Load PR URL…</span>
          </button>
        </div>

        <div v-if="auth.isAuthenticated" class="flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            v-for="opt in PR_FILTER_OPTIONS"
            :key="opt.value"
            type="button"
            class="shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors"
            :class="
              auth.prFilter === opt.value
                ? 'border-terra-border bg-terra-soft text-terra-text'
                : 'border-border bg-canvas text-ink-muted hover:text-ink'
            "
            @click="auth.setPrFilter(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <!-- PR List -->
      <div class="flex-1 space-y-2 overflow-y-auto p-3">
        <div
          v-if="filteredPRs.length === 0"
          class="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-canvas/50 p-6 text-center"
        >
          <GitPullRequest class="h-6 w-6 text-ink-faint" />
          <p class="text-xs font-medium text-ink-secondary">
            {{
              auth.isAuthenticated
                ? 'No matching pull requests'
                : 'Sign in with GitHub to see your PR inbox here'
            }}
          </p>
          <button
            v-if="!auth.isAuthenticated"
            type="button"
            class="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-terra px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-terra-hover"
            @click="handleConnectGitHub"
          >
            <KeyRound class="h-3.5 w-3.5" />
            <span>Connect GitHub</span>
          </button>
        </div>

        <div
          v-for="pr in filteredPRs"
          :key="prRefKey(pr)"
          class="rounded-xl border p-3 transition-colors"
          :class="
            prRefKey(pr) === review.prKey
              ? 'border-terra-border bg-terra-soft'
              : 'border-border bg-canvas hover:border-border-strong'
          "
        >
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <div class="flex min-w-0 items-center gap-1.5">
              <span class="font-mono font-semibold text-terra-text">#{{ pr.number }}</span>
              <span class="truncate text-ink-muted">{{ pr.owner }}/{{ pr.repo }}</span>
            </div>
            <span class="shrink-0 text-ink-faint">{{ formatRelativeTime(pr.updatedAt) }}</span>
          </div>

          <!-- Triage status badges (Draft, review decision, CI, comments, stack) -->
          <div
            v-if="
              pr.isDraft ||
              reviewDecisionMeta(pr.reviewDecision, pr.author.login) ||
              ciStatusMeta(pr.ciState) ||
              pr.totalCommentsCount > 0 ||
              inboxStacks.get(prRefKey(pr))
            "
            class="mt-1.5 flex flex-wrap items-center gap-1.5"
          >
            <span
              v-if="pr.isDraft"
              class="rounded-full border border-border bg-canvas-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted"
            >
              Draft
            </span>

            <span
              v-if="reviewDecisionMeta(pr.reviewDecision, pr.author.login)"
              class="rounded-full border px-1.5 py-0.5 text-[10px] font-medium"
              :class="reviewDecisionMeta(pr.reviewDecision, pr.author.login)!.badgeClass"
            >
              {{ reviewDecisionMeta(pr.reviewDecision, pr.author.login)!.label }}
            </span>

            <span
              v-if="ciStatusMeta(pr.ciState)"
              class="inline-flex items-center"
              :class="ciStatusMeta(pr.ciState)!.dotClass"
              :title="ciStatusMeta(pr.ciState)!.label"
            >
              <CheckCircle2 v-if="ciStatusMeta(pr.ciState)!.kind === 'success'" class="h-3.5 w-3.5" />
              <XCircle v-else-if="ciStatusMeta(pr.ciState)!.kind === 'failure'" class="h-3.5 w-3.5" />
              <Clock v-else class="h-3.5 w-3.5" />
            </span>

            <span
              v-if="pr.totalCommentsCount > 0"
              class="inline-flex items-center gap-0.5 text-[11px] text-ink-muted"
              :title="`${pr.totalCommentsCount} comment${pr.totalCommentsCount === 1 ? '' : 's'}`"
            >
              <MessageSquare class="h-3 w-3 text-ink-faint" />
              <span>{{ pr.totalCommentsCount }}</span>
            </span>

            <span
              v-if="inboxStacks.get(prRefKey(pr))"
              class="inline-flex items-center gap-1 rounded-full border border-terra-border/60 bg-terra-soft/60 px-1.5 py-0.5 font-mono text-[10px] font-medium text-terra-text"
              :title="`Part of a ${inboxStacks.get(prRefKey(pr))!.total}-PR stack`"
            >
              {{ formatInboxStackBadge(inboxStacks.get(prRefKey(pr))!) }}
            </span>
          </div>

          <div class="mt-1.5 line-clamp-2 break-words text-xs font-semibold text-ink">
            {{ pr.title }}
          </div>

          <div class="mt-1.5 flex items-center gap-2 text-[11px] text-ink-muted">
            <span class="min-w-0 truncate">@{{ pr.author.login }}</span>
            <span class="shrink-0">·</span>
            <span class="shrink-0 whitespace-nowrap">{{ pr.changedFiles }} files</span>
            <span class="shrink-0 font-mono text-pine-text">+{{ pr.additions }}</span>
            <span class="shrink-0 font-mono text-crimson-text">-{{ pr.deletions }}</span>
          </div>

          <!-- Local progress pills (unsent drafts, reviewed files, resume position) -->
          <div v-if="hasLocalProgress(pr)" class="mt-2 flex flex-wrap items-center gap-1.5">
            <span
              v-if="localProgressFor(pr).draftLabel"
              class="inline-flex items-center gap-1 rounded-full border border-ochre-border bg-ochre-soft px-1.5 py-0.5 text-[10px] font-medium text-ochre-text"
              title="Unsent local draft comments"
            >
              <PenLine class="h-2.5 w-2.5" />
              <span>{{ localProgressFor(pr).draftLabel }}</span>
            </span>

            <span
              v-if="localProgressFor(pr).reviewLabel"
              class="inline-flex items-center gap-1 rounded-full border border-pine-border bg-pine-soft px-1.5 py-0.5 text-[10px] font-medium text-pine-text"
              title="Local review progress"
            >
              <CheckCheck class="h-2.5 w-2.5" />
              <span>{{ localProgressFor(pr).reviewLabel }}</span>
            </span>

            <span
              v-if="localProgressFor(pr).resumeLabel"
              class="inline-flex items-center gap-1 rounded-full border border-terra-border bg-terra-soft/70 px-1.5 py-0.5 text-[10px] font-medium text-terra-text"
              title="Saved reading position"
            >
              <Bookmark class="h-2.5 w-2.5" />
              <span>{{ localProgressFor(pr).resumeLabel }}</span>
            </span>
          </div>

          <div class="mt-2.5 flex items-center justify-between gap-2">
            <span class="truncate text-[10px] text-ink-muted">
              {{ hasLocalProgress(pr) ? '' : 'Not started' }}
            </span>

            <div class="flex shrink-0 items-center gap-1.5">
              <template v-if="openTabKeys.has(prRefKey(pr))">
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors"
                  :class="
                    prRefKey(pr) === review.prKey
                      ? 'border-terra-border bg-canvas-subtle text-terra-text'
                      : 'border-border bg-canvas-subtle text-ink hover:bg-canvas-elevated'
                  "
                  @click="review.switchToTab(prRefKey(pr))"
                >
                  <Check v-if="prRefKey(pr) === review.prKey" class="h-3 w-3" />
                  <span>{{ prRefKey(pr) === review.prKey ? 'Current Tab' : 'Switch Tab' }}</span>
                </button>
              </template>
              <template v-else>
                <button
                  type="button"
                  class="rounded-lg border border-border bg-canvas-subtle px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
                  title="Add to tab strip without switching"
                  @click="review.openPRInBackgroundTab(pr)"
                >
                  + Tab
                </button>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-lg bg-terra px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-terra-hover"
                  @click="handleOpenPR(pr)"
                >
                  <span>Open</span>
                  <ArrowUpRight class="h-3 w-3" />
                </button>
              </template>
            </div>
          </div>
        </div>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.slide-left-enter-active,
.slide-left-leave-active {
  transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}
.slide-left-enter-from,
.slide-left-leave-to {
  transform: translateX(-100%);
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.18s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
