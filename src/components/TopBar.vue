<script setup lang="ts">
import {
  AlertTriangle,
  ArrowDownUp,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderGit2,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Inbox,
  KeyRound,
  Link2,
  Maximize2,
  MessageSquare,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  SkipForward,
  Sun,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useTourCompletionMotion } from '@/composables/useTourCompletionMotion'
import { copyToClipboard, openExternalUrl } from '@/services/native'
import { formatShortcut } from '@/services/shortcuts'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'

const modK = formatShortcut('Mod+K')
const modComma = formatShortcut('Mod+,')
const modI = formatShortcut('Mod+I')
const modW = formatShortcut('Mod+W')

const emit = defineEmits<{
  (e: 'openCommandPalette'): void
}>()

const auth = useAuthStore()
const review = useReviewStore()
const settings = useSettingsStore()
const playCompletionMotion = useTourCompletionMotion(() => review.prKey || null)

const menuOpen = ref(false)
const menuContainerRef = ref<HTMLElement | null>(null)

function closeMenu() {
  menuOpen.value = false
}

function onDocumentPointerDown(e: PointerEvent) {
  if (!menuOpen.value) return
  if (menuContainerRef.value && !menuContainerRef.value.contains(e.target as Node)) {
    menuOpen.value = false
  }
}

function onDocumentKeyDown(e: KeyboardEvent) {
  if (menuOpen.value && e.key === 'Escape') {
    menuOpen.value = false
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeyDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeyDown)
})

const prStatePill = computed(() => {
  const pr = review.pr
  if (!pr) return null
  if (pr.state === 'MERGED') {
    return {
      label: 'Merged',
      class: 'border-plum-border bg-plum-soft text-plum-text',
      icon: GitMerge,
      title: 'Pull request is merged',
    }
  }
  if (pr.state === 'CLOSED') {
    return {
      label: 'Closed',
      class: 'border-crimson-border bg-crimson-soft text-crimson-text',
      icon: GitPullRequestClosed,
      title: 'Pull request is closed',
    }
  }
  if (pr.isDraft) {
    return {
      label: 'Draft',
      class: 'border-border bg-canvas-elevated text-ink-muted',
      icon: GitPullRequestDraft,
      title: 'Draft pull request',
    }
  }
  return null
})

const hasMergeConflicts = computed(
  () => review.pr?.state === 'OPEN' && review.pr.mergeable === 'CONFLICTING',
)

function toggleDirection() {
  const next = review.tourDirection === 'bottom-up' ? 'top-down' : 'bottom-up'
  void review.setTourDirection(next)
}

const copiedPRLink = ref(false)
let copyLinkTimer: ReturnType<typeof setTimeout> | null = null

async function handleCopyPRLink() {
  const url = review.pr?.url
  if (!url || review.pr?.isMock) return
  const ok = await copyToClipboard(url)
  if (!ok) return
  copiedPRLink.value = true
  if (copyLinkTimer) clearTimeout(copyLinkTimer)
  copyLinkTimer = setTimeout(() => {
    copiedPRLink.value = false
  }, 1500)
}

function handleOpenOnGitHub() {
  if (!review.pr?.url) return
  void openExternalUrl(review.pr.url)
}

function handleRefreshPR() {
  if (!review.pr || review.pr.isMock || review.isRefreshingPR) return
  void review.refreshCurrentPR()
}

function handleThreadStepperSummaryClick() {
  if (review.activeView === 'overview') {
    review.nextUnresolvedThread()
    review.openCommentPullout('pr')
    return
  }
  if (review.commentPulloutOpen && review.commentPulloutScope === 'pr') {
    review.toggleCommentPullout(false)
  } else {
    review.openCommentPullout('pr')
  }
}
</script>

<template>
  <header class="shrink-0 border-b border-border bg-canvas-subtle">
    <div class="flex h-12 items-center justify-between gap-3 px-4">
      <!-- Left: Sidebar toggle + Inbox Peek + Inline PR Pill Tabs -->
      <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        <button
          class="shrink-0 rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
          :aria-expanded="review.sidebarOpen"
          :aria-label="review.sidebarOpen ? 'Hide tour outline' : 'Show tour outline'"
          :title="review.sidebarOpen ? 'Hide tour outline ([)' : 'Show tour outline ([)'"
          @click="review.sidebarOpen = !review.sidebarOpen"
        >
          <PanelLeftClose v-if="review.sidebarOpen" class="h-4 w-4" />
          <PanelLeftOpen v-else class="h-4 w-4" />
        </button>

        <button
          type="button"
          class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-1 text-xs font-medium transition-colors lg:px-2.5"
          :class="
            review.inboxPeekOpen
              ? 'border-terra-border bg-terra-soft text-terra-text'
              : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated hover:text-ink'
          "
          :aria-expanded="review.inboxPeekOpen"
          :title="`Inbox Peek (${modI})`"
          @click="review.toggleInboxPeek()"
        >
          <Inbox class="h-3.5 w-3.5 shrink-0" />
          <span class="hidden lg:inline">Inbox</span>
          <span
            v-if="auth.requestedPRs.length > 0"
            class="rounded-full bg-terra px-1.5 py-0.2 font-mono text-[10px] font-semibold text-white"
          >
            {{ auth.requestedPRs.length }}
          </span>
          <ChevronRight
            class="h-3 w-3 shrink-0 transition-transform duration-150"
            :class="{ 'rotate-90': review.inboxPeekOpen }"
          />
        </button>

        <!-- Open PR Pill Tabs -->
        <div
          v-if="review.openTabs.length > 0"
          role="tablist"
          aria-label="Open pull requests"
          class="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar"
        >
          <div
            v-for="(tab, index) in review.openTabs"
            :key="tab.key"
            role="tab"
            :aria-selected="tab.key === review.prKey"
            :title="`${tab.owner}/${tab.repo}#${tab.number}: ${tab.title}${index < 9 ? ` (${formatShortcut(`Mod+${index + 1}`)})` : ''}`"
            class="group inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 py-1 text-xs transition-colors md:gap-1.5 md:px-2.5"
            :class="
              tab.key === review.prKey
                ? 'border-terra-border bg-terra-soft text-terra-text'
                : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated hover:text-ink'
            "
            @click="review.switchToTab(tab.key)"
          >
            <span
              class="h-1.5 w-1.5 shrink-0 rounded-full"
              :class="
                tab.state === 'MERGED'
                  ? 'bg-plum-text'
                  : tab.state === 'CLOSED'
                    ? 'bg-crimson'
                    : tab.isDraft
                      ? 'bg-ochre-text'
                      : 'bg-pine'
              "
            />
            <span class="font-mono text-[11px] font-semibold">#{{ tab.number }}</span>
            <span
              v-if="tab.key === review.prKey"
              class="hidden max-w-[130px] truncate text-[11px] text-ink xl:inline"
            >
              {{ tab.title }}
            </span>
            <span
              v-if="tab.hasPendingReview"
              class="h-1.5 w-1.5 shrink-0 rounded-full bg-ochre-text"
              title="Pending draft review comments"
            />
            <button
              type="button"
              class="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-ink-muted opacity-60 transition-opacity hover:bg-canvas-elevated hover:text-ink hover:opacity-100"
              :aria-label="`Close ${tab.owner}/${tab.repo}#${tab.number}`"
              :title="`Close tab (${modW})`"
              @click.stop="review.closeTab(tab.key)"
            >
              <X class="h-3 w-3" />
            </button>
          </div>
        </div>

        <button
          type="button"
          class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-canvas text-ink-muted transition-colors hover:border-terra-border hover:bg-canvas-elevated hover:text-ink"
          aria-label="Load pull request"
          title="Load pull request…"
          @click="review.showLoaderModal = true"
        >
          <Plus class="h-3.5 w-3.5" />
        </button>

        <template v-if="review.pr">
          <div class="hidden shrink-0 items-center gap-1.5 2xl:flex">
            <span
              v-if="review.pr.isMock"
              class="shrink-0 whitespace-nowrap rounded-md border border-ochre-border bg-ochre-soft px-1.5 py-0.5 text-[10px] font-medium text-ochre-text"
            >
              DEMO PR
            </span>
            <span
              v-if="prStatePill"
              class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold"
              :class="prStatePill.class"
              :title="prStatePill.title"
            >
              <component :is="prStatePill.icon" class="h-3 w-3" />
              <span>{{ prStatePill.label }}</span>
            </span>
            <span
              v-if="hasMergeConflicts"
              class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-crimson-border bg-crimson-soft px-2 py-0.5 text-[10px] font-semibold text-crimson-text"
              title="This pull request has merge conflicts"
            >
              <AlertTriangle class="h-3 w-3" />
              <span>Conflicts</span>
            </span>
            <button
              v-if="!review.pr.isMock && review.pr.url"
              type="button"
              class="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[11px] text-ink-muted transition-colors hover:border-border-strong hover:text-ink"
              :title="copiedPRLink ? 'Copied!' : 'Copy PR link'"
              :aria-label="copiedPRLink ? 'Copied PR link' : 'Copy PR link'"
              @click="handleCopyPRLink"
            >
              <Check v-if="copiedPRLink" class="h-3 w-3 text-pine-text" />
              <Link2 v-else class="h-3 w-3" />
              <span v-if="copiedPRLink" class="text-[10px] font-medium text-pine-text">Copied!</span>
            </button>
          </div>
        </template>
      </div>

      <!-- Center: Step Progress -->
      <div v-if="review.tourSteps.length > 0" class="flex shrink-0 items-center gap-1.5">
        <button
          class="shrink-0 rounded-lg border border-border bg-canvas px-2 py-1 text-xs text-ink-secondary transition-all hover:bg-canvas-elevated active:scale-[0.96] disabled:opacity-40"
          :disabled="review.activeView === 'overview' || review.currentStepIndex === 0"
          aria-label="Previous step"
          title="Previous step (H or ←)"
          @click="review.prevStep()"
        >
          <ChevronLeft class="h-3.5 w-3.5" />
        </button>

        <div class="flex shrink-0 items-center gap-2 px-1">
          <span class="whitespace-nowrap font-mono text-xs font-medium text-ink">
            <template v-if="review.activeView === 'overview'">Overview</template>
            <template v-else>Step {{ review.currentStepIndex + 1 }} of {{ review.tourSteps.length }}</template>
          </span>
          <div class="hidden h-1.5 w-24 overflow-hidden rounded-full bg-canvas-elevated lg:block">
            <div
              class="h-full rounded-full transition-all duration-200"
              :class="review.isTourComplete ? 'bg-pine' : 'bg-terra'"
              :style="{ width: review.activeView === 'overview' ? '0%' : `${review.progressPercent}%` }"
            />
          </div>
        </div>

        <button
          class="shrink-0 rounded-lg border border-border bg-canvas px-2 py-1 text-xs text-ink-secondary transition-all hover:bg-canvas-elevated active:scale-[0.96] disabled:opacity-40"
          :disabled="review.activeView === 'step' && review.currentStepIndex >= review.tourSteps.length - 1"
          :aria-label="review.activeView === 'overview' ? 'Start Tour' : 'Next step'"
          :title="review.activeView === 'overview' ? 'Start Tour (L or →)' : 'Next step (L or →)'"
          @click="review.nextStep()"
        >
          <ChevronRight class="h-3.5 w-3.5" />
        </button>

        <button
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-1 text-xs text-ink-secondary transition-all hover:bg-canvas-elevated active:scale-[0.97] disabled:opacity-40"
          :disabled="!review.hasUnreviewedSteps"
          :title="review.hasUnreviewedSteps ? 'Next unreviewed step (N)' : 'All steps reviewed'"
          @click="review.nextUnreviewedStep()"
        >
          <SkipForward class="h-3.5 w-3.5 text-terra" />
          <span class="hidden xl:inline text-[11px]">Next unreviewed</span>
        </button>

        <!-- PR-wide Unresolved Thread Stepper -->
        <div
          v-if="review.orderedUnresolvedThreads.length > 0"
          data-testid="thread-stepper"
          role="group"
          aria-label="Unresolved threads across PR"
          class="inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-ochre-border bg-ochre-soft/70 text-ochre-text"
        >
          <button
            type="button"
            data-testid="thread-stepper-prev"
            aria-label="Previous unresolved thread"
            title="Previous unresolved thread (⇧+T)"
            class="inline-flex items-center justify-center px-1.5 py-1 transition-colors hover:bg-ochre-soft"
            @click="review.prevUnresolvedThread()"
          >
            <ChevronLeft class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="thread-stepper-summary"
            :title="
              review.activeUnresolvedThreadIndex >= 0
                ? `Unresolved thread ${review.activeUnresolvedThreadIndex + 1} of ${review.orderedUnresolvedThreads.length} · Click to toggle All PR comments (])`
                : `${review.orderedUnresolvedThreads.length} unresolved thread${review.orderedUnresolvedThreads.length === 1 ? '' : 's'} across PR · Click to open All PR comments (])`
            "
            class="inline-flex items-center gap-1 border-x border-ochre-border/60 px-2 py-1 font-mono text-[11px] font-semibold transition-colors hover:bg-ochre-soft"
            @click="handleThreadStepperSummaryClick"
          >
            <MessageSquare class="h-3 w-3 shrink-0" />
            <span v-if="review.activeUnresolvedThreadIndex >= 0" class="tabular-nums">
              {{ review.activeUnresolvedThreadIndex + 1 }}/{{ review.orderedUnresolvedThreads.length }}
            </span>
            <span v-else class="inline-flex items-center gap-1 tabular-nums">
              <span>{{ review.orderedUnresolvedThreads.length }}</span>
              <span class="hidden font-sans text-[10.5px] font-medium xl:inline">unresolved</span>
            </span>
          </button>
          <button
            type="button"
            data-testid="thread-stepper-next"
            aria-label="Next unresolved thread"
            title="Next unresolved thread (T)"
            class="inline-flex items-center justify-center px-1.5 py-1 transition-colors hover:bg-ochre-soft"
            @click="review.nextUnresolvedThread()"
          >
            <ChevronRight class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <!-- Right: Command Palette, Overflow Menu, Finish Review -->
      <div class="flex shrink-0 items-center gap-2">
        <button
          v-if="review.pr"
          type="button"
          class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-canvas px-2.5 py-1 text-xs text-ink-muted transition-colors hover:border-terra-border hover:bg-canvas-elevated hover:text-ink"
          :title="`Jump to file, symbol, or thread (${modK})`"
          @click="emit('openCommandPalette')"
        >
          <Search class="h-3 w-3 shrink-0" />
          <span class="hidden lg:inline text-[11px]">Jump…</span>
          <kbd class="rounded border border-border-muted bg-canvas-subtle px-1 font-mono text-[10px] text-ink-faint">
            {{ modK }}
          </kbd>
        </button>

        <button
          v-if="review.pr"
          type="button"
          class="inline-flex shrink-0 items-center justify-center rounded-lg border border-border bg-canvas p-1.5 text-ink-muted transition-colors hover:border-terra-border hover:bg-canvas-elevated hover:text-ink"
          aria-label="Enter Zen Mode"
          :aria-pressed="review.zenMode"
          title="Zen / Focus Mode (Z)"
          @click="review.toggleZenMode()"
        >
          <Maximize2 class="h-3.5 w-3.5" />
        </button>

        <div ref="menuContainerRef" class="relative shrink-0">
          <button
            type="button"
            class="inline-flex items-center justify-center rounded-lg border border-border bg-canvas p-1.5 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
            aria-label="More PR & app actions"
            aria-haspopup="menu"
            :aria-expanded="menuOpen"
            title="More actions"
            @click="menuOpen = !menuOpen"
          >
            <MoreHorizontal class="h-4 w-4" />
          </button>

          <div
            v-if="menuOpen"
            role="menu"
            class="absolute right-0 top-full z-40 mt-1.5 w-56 rounded-xl border border-border bg-canvas-subtle p-1.5 shadow-lg"
          >
            <template v-if="review.pr">
              <button
                type="button"
                role="menuitem"
                class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink disabled:opacity-40"
                :disabled="review.pr.isMock || review.isRefreshingPR"
                @click="
                  handleRefreshPR();
                  closeMenu()
                "
              >
                <RefreshCw class="h-3.5 w-3.5 shrink-0 text-ink-muted" :class="{ 'animate-spin text-terra': review.isRefreshingPR }" />
                <span>{{ review.isRefreshingPR ? 'Refreshing PR…' : 'Refresh Pull Request' }}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
                @click="
                  handleOpenOnGitHub();
                  closeMenu()
                "
              >
                <ExternalLink class="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                <span>Open PR on GitHub</span>
              </button>

              <button
                v-if="review.pr && !review.pr.isMock && review.pr.url"
                type="button"
                role="menuitem"
                class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
                @click="
                  handleCopyPRLink();
                  closeMenu()
                "
              >
                <Link2 class="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                <span>Copy PR link</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
                @click="
                  toggleDirection();
                  closeMenu()
                "
              >
                <span class="flex min-w-0 items-center gap-2.5">
                  <ArrowDownUp class="h-3.5 w-3.5 shrink-0 text-terra" />
                  <span class="truncate">Reading order</span>
                </span>
                <span class="shrink-0 font-mono text-[10px] text-ink-muted">
                  {{ review.tourDirection === 'bottom-up' ? 'Bottom-Up' : 'Top-Down' }}
                </span>
              </button>

              <div class="my-1 border-t border-border-muted" />
            </template>

            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="
                review.openCreatePRModal();
                closeMenu()
              "
            >
              <GitPullRequest class="h-3.5 w-3.5 shrink-0 text-terra" />
              <span>New Pull Request…</span>
            </button>

            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="
                review.showLoaderModal = true;
                closeMenu()
              "
            >
              <FolderGit2 class="h-3.5 w-3.5 shrink-0 text-ink-muted" />
              <span>Load Pull Request…</span>
            </button>

            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="
                settings.openSettings('github');
                closeMenu()
              "
            >
              <span class="flex min-w-0 items-center gap-2.5">
                <KeyRound class="h-3.5 w-3.5 shrink-0" :class="auth.isAuthenticated ? 'text-pine-text' : 'text-ink-muted'" />
                <span class="truncate">{{ auth.viewer ? `@${auth.viewer.login}` : 'Connect GitHub' }}</span>
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="
                settings.toggleTheme();
                closeMenu()
              "
            >
              <Sun v-if="settings.resolvedTheme === 'dark'" class="h-3.5 w-3.5 shrink-0 text-terra" />
              <Moon v-else class="h-3.5 w-3.5 shrink-0 text-pine" />
              <span class="truncate">{{ settings.resolvedTheme === 'dark' ? 'Switch to Warm Light' : 'Switch to Deep Pine Dark' }}</span>
            </button>

            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click="
                settings.openSettings('general');
                closeMenu()
              "
            >
              <span class="flex items-center gap-2.5">
                <Settings class="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                <span>Settings…</span>
              </span>
              <kbd class="rounded border border-border-muted bg-canvas px-1 font-mono text-[10px] text-ink-faint">
                {{ modComma }}
              </kbd>
            </button>
          </div>
        </div>

        <button
          v-if="review.pr"
          class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-pine px-3 py-1 text-xs font-semibold text-white shadow-xs transition-all hover:bg-pine-hover active:scale-[0.97]"
          :class="{
            'ring-2 ring-pine-border shadow-sm': review.isTourComplete,
            'animate-finish-review-nudge': playCompletionMotion,
          }"
          :title="
            review.draftComments.length > 0
              ? `Finish & Submit Review (R) · ${review.draftComments.length} pending draft comment${review.draftComments.length === 1 ? '' : 's'}`
              : 'Finish & Submit Review (R)'
          "
          @click="review.showFinishModal = true"
          @animationend.self="playCompletionMotion = false"
          @animationcancel.self="playCompletionMotion = false"
        >
          <Send class="h-3.5 w-3.5" />
          <span>Finish Review</span>
          <span
            v-if="review.draftComments.length > 0"
            :key="review.draftComments.length"
            class="animate-check-pop ml-0.5 rounded-full bg-white/25 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white"
            :aria-label="`${review.draftComments.length} pending draft comments`"
          >
            {{ review.draftComments.length }}
          </span>
        </button>
      </div>
    </div>
  </header>
</template>
