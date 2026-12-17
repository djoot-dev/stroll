<script setup lang="ts">
import { Check, ChevronLeft, ChevronRight, FolderGit2, Minimize2, RefreshCw, X } from '@lucide/vue'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CommandPaletteModal from '@/components/CommandPaletteModal.vue'
import CreatePRModal from '@/components/CreatePRModal.vue'
import DiffViewer from '@/components/DiffViewer.vue'
import FinishReviewModal from '@/components/FinishReviewModal.vue'
import InboxPeekDrawer from '@/components/InboxPeekDrawer.vue'
import KeyboardShortcutsBar from '@/components/KeyboardShortcutsBar.vue'
import MarkdownImageLightbox from '@/components/MarkdownImageLightbox.vue'
import OnboardingView from '@/components/OnboardingView.vue'
import PRInboxView from '@/components/PRInboxView.vue'
import PRLoaderModal from '@/components/PRLoaderModal.vue'
import PRLoadingOverlay from '@/components/PRLoadingOverlay.vue'
import PROverview from '@/components/PROverview.vue'
import ReviewSubmittedView from '@/components/ReviewSubmittedView.vue'
import SearchPalette from '@/components/SearchPalette.vue'
import SettingsModal from '@/components/SettingsModal.vue'
import ShortcutsCheatsheetModal from '@/components/ShortcutsCheatsheetModal.vue'
import SplashScreen from '@/components/SplashScreen.vue'
import ToastHost from '@/components/ToastHost.vue'
import TopBar from '@/components/TopBar.vue'
import TourSidebar from '@/components/TourSidebar.vue'
import UpdateIndicator from '@/components/UpdateIndicator.vue'
import { isModKey } from '@/services/shortcuts'
import { createSmoothScroller } from '@/services/smoothScroll'
import { runAppStartup } from '@/services/startup'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import { useSearchStore } from '@/stores/search'
import { useSettingsStore } from '@/stores/settings'
import { BACKGROUND_UPDATE_CHECK_MS, useUpdatesStore } from '@/stores/updates'

const auth = useAuthStore()
const review = useReviewStore()
const search = useSearchStore()
const settings = useSettingsStore()
const updates = useUpdatesStore()

const SCROLL_TAP_PX = 100
const SCROLL_HOLD_SPEED_PX = 950
const SCROLL_HOLD_DELAY_MS = 160
const SCROLL_SMOOTHING = 10
const stepTransitionName = ref<'step-next' | 'step-prev'>('step-next')
const previewScrollRef = ref<HTMLElement | null>(null)
const diffViewerRef = ref<InstanceType<typeof DiffViewer> | null>(null)
const showCommandPalette = ref(false)
const showShortcutsModal = ref(false)

let currentScrollTop: number | null = null
let targetScrollTop: number | null = null
let scrollRafId: number | null = null
let lastScrollFrameTime = 0
let heldScrollDirection: -1 | 0 | 1 = 0
let heldScrollAxis: 'x' | 'y' = 'y'
let holdStartTime = 0

const horizontalScroller = createSmoothScroller({
  tapPx: SCROLL_TAP_PX,
  holdSpeedPx: SCROLL_HOLD_SPEED_PX,
  holdDelayMs: SCROLL_HOLD_DELAY_MS,
  smoothing: SCROLL_SMOOTHING,
})

function getScrollDirection(key: string): -1 | 0 | 1 {
  if (key === 'j' || key === 'J' || key === 'ArrowDown') return 1
  if (key === 'k' || key === 'K' || key === 'ArrowUp') return -1
  return 0
}

function cancelSmoothScroll() {
  if (scrollRafId !== null) {
    cancelAnimationFrame(scrollRafId)
    scrollRafId = null
  }
  currentScrollTop = null
  targetScrollTop = null
  heldScrollDirection = 0
  horizontalScroller.cancel()
}

function stepSmoothScroll(now: number) {
  const el = previewScrollRef.value
  if (!el || targetScrollTop === null || currentScrollTop === null) {
    cancelSmoothScroll()
    return
  }

  const dt = Math.min(0.05, Math.max(0.001, (now - lastScrollFrameTime) / 1000))
  lastScrollFrameTime = now

  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
  if (heldScrollDirection !== 0 && now - holdStartTime >= SCROLL_HOLD_DELAY_MS) {
    targetScrollTop = Math.max(
      0,
      Math.min(maxScroll, targetScrollTop + heldScrollDirection * SCROLL_HOLD_SPEED_PX * dt),
    )
  }

  const diff = targetScrollTop - currentScrollTop
  if (Math.abs(diff) < 0.25 && heldScrollDirection === 0) {
    el.scrollTop = targetScrollTop
    cancelSmoothScroll()
    return
  }

  const factor = 1 - Math.exp(-SCROLL_SMOOTHING * dt)
  currentScrollTop += diff * factor
  el.scrollTop = currentScrollTop
  scrollRafId = requestAnimationFrame(stepSmoothScroll)
}

function startScrollAnimation() {
  if (scrollRafId === null) {
    lastScrollFrameTime = performance.now()
    scrollRafId = requestAnimationFrame(stepSmoothScroll)
  }
}

function scrollPreviewBy(delta: number) {
  const el = previewScrollRef.value
  if (!el) return

  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
  if (currentScrollTop === null) {
    currentScrollTop = el.scrollTop
  }
  const base = targetScrollTop ?? currentScrollTop
  targetScrollTop = Math.max(0, Math.min(maxScroll, base + delta))

  startScrollAnimation()
}

function resetPreviewScroll() {
  cancelSmoothScroll()
  if (previewScrollRef.value) {
    previewScrollRef.value.scrollTop = 0
  }
}

watch(
  () => review.currentStepIndex,
  (nextIdx, prevIdx) => {
    stepTransitionName.value = nextIdx >= prevIdx ? 'step-next' : 'step-prev'
  },
)

watch(
  () => [review.activeView, review.currentStep?.file.path] as const,
  ([nextView], [prevView]) => {
    if (nextView === 'overview' && prevView === 'overview') return
    if (review.focusedLine || review.focusedFileComments) {
      cancelSmoothScroll()
      return
    }
    resetPreviewScroll()
  },
)

watch(
  () => review.pr,
  (nextPr, prevPr) => {
    const el = previewScrollRef.value
    if (
      !el ||
      review.activeView !== 'overview' ||
      !nextPr ||
      !prevPr ||
      nextPr.id !== prevPr.id
    ) {
      return
    }
    const savedScrollTop = el.scrollTop
    if (savedScrollTop <= 0) return
    void nextTick(() => {
      if (previewScrollRef.value && review.activeView === 'overview') {
        previewScrollRef.value.scrollTop = savedScrollTop
      }
    })
  },
  { flush: 'sync' },
)

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || target.isContentEditable
}

function handleKeydown(e: KeyboardEvent) {
  if (isModKey(e) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
    if (review.screen === 'review' && review.pr) {
      e.preventDefault()
      showCommandPalette.value = false
      if (search.open && search.scope === 'pr') {
        search.close('dismiss')
      } else {
        search.openSearch('pr')
      }
    }
    return
  }

  if (isModKey(e) && !e.altKey && e.key.toLowerCase() === 'k') {
    if (review.screen === 'review' && review.pr) {
      e.preventDefault()
      search.close('dismiss')
      showCommandPalette.value = !showCommandPalette.value
    }
    return
  }

  if (isModKey(e) && !e.altKey && e.key.toLowerCase() === 'i') {
    if (review.screen === 'review') {
      e.preventDefault()
      review.toggleInboxPeek()
    }
    return
  }

  if (isModKey(e) && !e.altKey && e.key.toLowerCase() === 'w') {
    if (review.screen === 'review' && review.openTabs.length > 0 && review.prKey) {
      e.preventDefault()
      void review.closeTab(review.prKey)
    }
    return
  }

  if (isModKey(e) && !e.shiftKey && !e.altKey && e.key >= '1' && e.key <= '9') {
    if (review.screen === 'review') {
      const targetTab = review.openTabs[Number(e.key) - 1]
      if (targetTab) {
        e.preventDefault()
        void review.switchToTab(targetTab.key)
      }
    }
    return
  }

  if (isModKey(e) && !e.altKey && e.key === ',') {
    e.preventDefault()
    if (settings.isOpen) {
      settings.closeSettings()
    } else {
      settings.openSettings('general')
    }
    return
  }

  if (e.key === 'Escape') {
    if (showShortcutsModal.value) {
      e.preventDefault()
      showShortcutsModal.value = false
      return
    }
    if (search.open) {
      e.preventDefault()
      search.close('cancel')
      return
    }
    if (showCommandPalette.value) {
      e.preventDefault()
      showCommandPalette.value = false
      return
    }
    if (settings.isOpen) {
      e.preventDefault()
      settings.closeSettings()
      return
    }
    if (review.showFinishModal) {
      e.preventDefault()
      if (!review.isSubmittingReview) {
        review.showFinishModal = false
      }
      return
    }
    if (review.showCreatePRModal) {
      e.preventDefault()
      review.closeCreatePRModal()
      return
    }
    if (review.showLoaderModal) {
      e.preventDefault()
      if (!review.isLoadingPR) {
        review.showLoaderModal = false
      }
      return
    }
    if (review.isLoadingPR) {
      e.preventDefault()
      review.dismissPRLoading()
      return
    }
    if (e.defaultPrevented) {
      return
    }
    if (review.inboxPeekOpen) {
      e.preventDefault()
      review.toggleInboxPeek(false)
      return
    }
    if (
      review.screen === 'review' &&
      review.activeView === 'step' &&
      !isEditableElement(e.target) &&
      diffViewerRef.value?.handleEscape()
    ) {
      e.preventDefault()
      return
    }
    if (review.screen === 'review' && review.zenMode && !isEditableElement(e.target)) {
      e.preventDefault()
      review.toggleZenMode(false)
      return
    }
  }

  if (settings.isOpen || review.isLoadingPR || review.showFinishModal || review.showLoaderModal || showCommandPalette.value || search.open) return
  if (review.screen !== 'review') return
  if (isEditableElement(e.target)) return
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (e.key === '?') {
    e.preventDefault()
    showShortcutsModal.value = !showShortcutsModal.value
    return
  }

  if (showShortcutsModal.value) return

  if (review.activeView === 'step' && diffViewerRef.value?.handleKeydown(e)) {
    cancelSmoothScroll()
    return
  }

  const scrollDir = getScrollDirection(e.key)
  if (scrollDir !== 0) {
    e.preventDefault()
    if (!e.repeat) {
      if (e.shiftKey) {
        heldScrollDirection = 0
        heldScrollAxis = 'x'
        const targets = diffViewerRef.value?.getHorizontalScrollTargets() ?? []
        horizontalScroller.startHold(scrollDir, targets)
      } else {
        horizontalScroller.stopHold()
        heldScrollAxis = 'y'
        heldScrollDirection = scrollDir
        holdStartTime = performance.now()
        scrollPreviewBy(scrollDir * SCROLL_TAP_PX)
      }
    }
    return
  }

  if (e.key === '0') {
    e.preventDefault()
    review.openOverview()
  } else if (e.key === 'o' || e.key === 'O') {
    e.preventDefault()
    review.toggleOverview()
  } else if (e.key === 'l' || e.key === 'L' || e.key === 'ArrowRight') {
    e.preventDefault()
    review.nextStep()
  } else if (e.key === 'h' || e.key === 'H' || e.key === 'ArrowLeft') {
    e.preventDefault()
    review.prevStep()
  } else if (e.key === 'n' || e.key === 'N') {
    e.preventDefault()
    review.nextUnreviewedStep()
  } else if (e.key === 'm' || e.key === 'M') {
    if (review.activeView === 'step') {
      e.preventDefault()
      review.toggleReviewed()
    }
  } else if (e.key === '[') {
    e.preventDefault()
    review.sidebarOpen = !review.sidebarOpen
  } else if (e.key === ']') {
    if (review.activeView === 'step' && review.currentStep) {
      e.preventDefault()
      review.toggleCommentPullout()
    }
  } else if (e.key === 't') {
    if (review.orderedUnresolvedThreads.length > 0) {
      e.preventDefault()
      review.nextUnresolvedThread()
    }
  } else if (e.key === 'T') {
    if (review.orderedUnresolvedThreads.length > 0) {
      e.preventDefault()
      review.prevUnresolvedThread()
    }
  } else if (e.key === 'z' || e.key === 'Z') {
    e.preventDefault()
    review.toggleZenMode()
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault()
    if (review.pr) review.showFinishModal = true
  }
}

function handleKeyup(e: KeyboardEvent) {
  if (e.key === 'Shift') {
    if (heldScrollAxis === 'x') {
      horizontalScroller.stopHold()
    }
    return
  }
  const scrollDir = getScrollDirection(e.key)
  if (scrollDir !== 0) {
    horizontalScroller.stopHold(scrollDir)
    if (scrollDir === heldScrollDirection) {
      heldScrollDirection = 0
    }
  }
}

function handleWindowBlur() {
  heldScrollDirection = 0
  horizontalScroller.stopHold()
}

const FOCUS_PULSE_THROTTLE_MS = 5_000

let pulseTimerId: ReturnType<typeof setInterval> | null = null
let updateCheckTimerId: ReturnType<typeof setInterval> | null = null
let lastFocusPulseAt = 0

function resetPulseTimer() {
  if (pulseTimerId !== null) {
    clearInterval(pulseTimerId)
    pulseTimerId = null
  }
  if (review.screen !== 'review') return
  const sec = settings.inboxAutoRefreshSeconds
  if (sec <= 0) return
  pulseTimerId = setInterval(() => {
    void review.checkForRemotePRUpdates()
  }, sec * 1000)
}

function handleWindowFocus() {
  if (review.screen !== 'review') return
  const now = Date.now()
  if (now - lastFocusPulseAt < FOCUS_PULSE_THROTTLE_MS) return
  lastFocusPulseAt = now
  void review.checkForRemotePRUpdates()
}

const isSlowStartup = ref(false)
const startupError = ref<string | null>(null)
const isRetryingStartup = ref(false)

function continueToInbox(): void {
  startupError.value = null
  if (review.screen === 'splash') {
    review.screen = settings.onboardingCompleted ? 'inbox' : 'onboarding'
  }
}

async function executeStartup(): Promise<void> {
  isSlowStartup.value = false
  startupError.value = null

  const result = await runAppStartup({
    initSettings: () => settings.init(),
    isOnboardingCompleted: () => settings.onboardingCompleted,
    initAuth: () => auth.init(),
    initReview: () => review.init(),
    getAuthError: () => auth.error,
    onSlowStartup: () => {
      isSlowStartup.value = true
    },
  })

  if (result.ok) {
    if (review.screen === 'splash') {
      review.screen = settings.onboardingCompleted ? 'inbox' : 'onboarding'
    }
  } else {
    startupError.value = result.error
  }
}

async function retryStartup(): Promise<void> {
  if (isRetryingStartup.value) return
  isRetryingStartup.value = true
  try {
    await executeStartup()
  } finally {
    isRetryingStartup.value = false
  }
}

watch(
  () => auth.isAuthenticated,
  (authenticated) => {
    if (authenticated && review.screen === 'splash' && startupError.value) {
      continueToInbox()
    }
  },
)

watch(
  () => [review.screen, settings.inboxAutoRefreshSeconds] as const,
  () => {
    resetPulseTimer()
  },
)

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('keyup', handleKeyup)
  window.addEventListener('blur', handleWindowBlur)
  window.addEventListener('focus', handleWindowFocus)
  resetPulseTimer()
  await executeStartup()
  // Quietly look for a new desktop release so the version indicator can surface it.
  void updates.checkForUpdates({ silent: true })
  updateCheckTimerId = setInterval(() => {
    void updates.checkForUpdates({ silent: true })
  }, BACKGROUND_UPDATE_CHECK_MS)
})

onBeforeUnmount(() => {
  if (pulseTimerId !== null) clearInterval(pulseTimerId)
  if (updateCheckTimerId !== null) clearInterval(updateCheckTimerId)
  cancelSmoothScroll()
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('keyup', handleKeyup)
  window.removeEventListener('blur', handleWindowBlur)
  window.removeEventListener('focus', handleWindowFocus)
})
</script>

<template>
  <!-- 1. Splash Screen -->
  <SplashScreen
    v-if="review.screen === 'splash'"
    key="splash"
    :status-text="auth.initStatus"
    :is-slow="isSlowStartup"
    :error="startupError"
    :is-retrying="isRetryingStartup"
    @retry="retryStartup"
    @open-settings="settings.openSettings('github')"
    @continue="continueToInbox"
  />

  <!-- 2. First-Time Onboarding Wizard -->
  <OnboardingView v-else-if="review.screen === 'onboarding'" key="onboarding" />

  <!-- 3. Centralized PRs Pending Your Review -->
  <PRInboxView v-else-if="review.screen === 'inbox'" key="inbox" />

  <!-- 4. Short Non-Interactive Success Screen -->
  <ReviewSubmittedView v-else-if="review.screen === 'submitted'" key="submitted" />

  <!-- 3. Guided PR Review Screen -->
  <div v-else key="review" class="flex h-screen flex-col overflow-hidden bg-canvas text-ink">
      <TopBar v-if="!review.zenMode" @open-command-palette="showCommandPalette = true" />
      <InboxPeekDrawer v-if="!review.zenMode" />

      <!-- Live PR Update Banner -->
      <div
        v-if="review.prHasRemoteUpdates && review.activeView !== 'overview' && !review.zenMode"
        class="flex items-center justify-between gap-3 border-b border-terra-border bg-terra-soft px-4 py-1.5 text-xs text-terra-text"
      >
        <span class="min-w-0 flex-1 truncate font-medium">
          {{ review.remoteUpdateSummary ?? 'This Pull Request has new updates on GitHub.' }}
        </span>
        <div class="flex shrink-0 items-center gap-2">
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-terra px-2.5 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-terra-hover disabled:opacity-50"
            :disabled="review.isRefreshingPR"
            :aria-busy="review.isRefreshingPR"
            @click="review.refreshCurrentPR()"
          >
            <RefreshCw class="h-3 w-3" :class="{ 'animate-spin': review.isRefreshingPR }" />
            <span>Refresh now</span>
          </button>
          <button
            type="button"
            class="rounded p-0.5 text-terra-text/70 transition-colors hover:bg-terra/15 hover:text-terra-text"
            title="Dismiss"
            @click="review.dismissRemoteUpdates()"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <!-- Active Commit Filter Banner when Sidebar is Collapsed -->
      <div
        v-if="review.commitFilter !== 'all' && !review.sidebarOpen && !review.zenMode"
        class="flex items-center justify-between gap-3 border-b border-ochre-border bg-ochre-soft px-4 py-1 text-xs text-ochre-text"
      >
        <span class="min-w-0 flex-1 truncate font-medium">
          Tour is filtered to
          <code class="rounded bg-canvas px-1 py-0.5 font-mono text-[11px]">
            {{
              review.commitFilter === 'since-last-review'
                ? review.lastReviewedCommitOid && review.pr
                  ? `${review.lastReviewedCommitOid.slice(0, 7)}..${review.pr.headRefOid.slice(0, 7)}`
                  : 'since last review'
                : review.commitFilter.slice(0, 7)
            }}
          </code>
        </span>
        <button
          type="button"
          class="shrink-0 whitespace-nowrap rounded-md border border-ochre-border bg-canvas px-2 py-0.5 text-[11px] font-medium text-ochre-text hover:bg-canvas-elevated"
          @click="review.setCommitFilter('all')"
        >
          Show all commits
        </button>
      </div>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <TourSidebar v-if="!review.zenMode" />

        <main
          ref="previewScrollRef"
          class="relative flex-1 overflow-y-auto overflow-x-hidden bg-canvas [overflow-anchor:none]"
          @wheel="cancelSmoothScroll"
          @pointerdown="cancelSmoothScroll"
        >
          <PROverview v-if="review.pr && review.activeView === 'overview'" />

          <template v-else-if="review.currentStep">
            <Transition :name="stepTransitionName" mode="out-in">
              <DiffViewer
                ref="diffViewerRef"
                :key="review.currentStep.file.path"
                :step="review.currentStep"
              />
            </Transition>

            <!-- Bottom Step Pager -->
            <div
              class="mx-auto mb-12 flex max-w-6xl items-center justify-between border-t border-border-muted px-5 pt-4"
            >
              <button
                class="stroll-card inline-flex items-center gap-1.5 rounded-xl border border-border bg-canvas-subtle px-4 py-2 text-xs font-medium text-ink-secondary transition-all hover:bg-canvas-elevated active:scale-[0.98] disabled:opacity-40"
                :disabled="review.currentStepIndex === 0"
                @click="review.prevStep()"
              >
                <ChevronLeft class="h-4 w-4" />
                <span>Previous step</span>
              </button>

              <button
                v-if="review.currentStepIndex < review.tourSteps.length - 1"
                class="inline-flex items-center gap-1.5 rounded-xl bg-terra px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-terra-hover active:scale-[0.98]"
                @click="review.nextStep()"
              >
                <span>Next step</span>
                <ChevronRight class="h-4 w-4" />
              </button>

              <button
                v-else
                class="inline-flex items-center gap-1.5 rounded-xl bg-pine px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-pine-hover active:scale-[0.98]"
                @click="review.showFinishModal = true"
              >
                <span>Complete Tour & Finish Review</span>
                <ChevronRight class="h-4 w-4" />
              </button>
            </div>
          </template>

          <div
            v-else
            class="flex h-full flex-col items-center justify-center gap-3 p-8 text-center"
          >
            <FolderGit2 class="h-10 w-10 text-ink-faint" />
            <p class="text-sm font-medium text-ink-secondary">No Pull Request loaded</p>
            <button
              class="rounded-xl bg-terra px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-terra-hover active:scale-[0.98]"
              @click="review.backToInbox()"
            >
              Back to PR Inbox
            </button>
          </div>
        </main>

        <div id="comment-pullout-host" class="contents" />
      </div>

      <KeyboardShortcutsBar
        v-if="settings.showShortcutsBar && !review.zenMode"
        @open-cheatsheet="showShortcutsModal = true"
      />

      <!-- Zen Mode Floating Exit Pill -->
      <div
        v-if="review.zenMode"
        role="region"
        aria-label="Zen mode controls"
        class="fixed right-6 top-3 z-30 flex items-center gap-1 rounded-full border border-border bg-canvas-subtle/90 px-2 py-1 text-xs opacity-70 shadow-md backdrop-blur-md transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100"
      >
        <div v-if="review.tourSteps.length > 0" class="flex items-center gap-0.5">
          <button
            type="button"
            class="rounded-full p-1 text-ink-secondary transition-all hover:bg-canvas-elevated hover:text-ink active:scale-[0.95] disabled:opacity-35"
            :disabled="review.activeView === 'overview' || review.currentStepIndex === 0"
            aria-label="Previous step"
            title="Previous step (H or ←)"
            @click="review.prevStep()"
          >
            <ChevronLeft class="h-3.5 w-3.5" />
          </button>
          <span class="px-1 font-mono text-[11px] font-medium whitespace-nowrap text-ink-secondary">
            <template v-if="review.activeView === 'overview'">Overview</template>
            <template v-else>Step {{ review.currentStepIndex + 1 }}/{{ review.tourSteps.length }}</template>
          </span>
          <button
            type="button"
            class="rounded-full p-1 text-ink-secondary transition-all hover:bg-canvas-elevated hover:text-ink active:scale-[0.95] disabled:opacity-35"
            :disabled="review.activeView === 'step' && review.currentStepIndex >= review.tourSteps.length - 1"
            :aria-label="review.activeView === 'overview' ? 'Start Tour' : 'Next step'"
            :title="review.activeView === 'overview' ? 'Start Tour (L or →)' : 'Next step (L or →)'"
            @click="review.nextStep()"
          >
            <ChevronRight class="h-3.5 w-3.5" />
          </button>
        </div>

        <template v-if="review.activeView === 'step' && review.currentStep">
          <span class="h-3.5 w-px bg-border-muted" aria-hidden="true" />
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-all active:scale-[0.97]"
            :class="
              review.isStepReviewed(review.currentStep.file.path)
                ? 'bg-pine-soft text-pine-text hover:bg-pine-soft/80'
                : 'text-ink-secondary hover:bg-canvas-elevated hover:text-ink'
            "
            title="Mark step reviewed (M)"
            @click="review.toggleReviewed()"
          >
            <Check
              class="h-3 w-3"
              :class="{ 'animate-check-pop': review.isStepReviewed(review.currentStep.file.path) }"
            />
            <span>{{ review.isStepReviewed(review.currentStep.file.path) ? 'Reviewed' : 'Mark Reviewed' }}</span>
            <kbd class="rounded border border-border-muted bg-canvas px-1 font-mono text-[9.5px] text-ink-faint">M</kbd>
          </button>
        </template>

        <span class="h-3.5 w-px bg-border-muted" aria-hidden="true" />

        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-ink-secondary transition-all hover:bg-canvas-elevated hover:text-ink active:scale-[0.97]"
          title="Exit Zen Mode (Esc or Z)"
          @click="review.toggleZenMode(false)"
        >
          <Minimize2 class="h-3 w-3" />
          <span>Exit Zen</span>
          <kbd class="rounded border border-border-muted bg-canvas px-1 font-mono text-[9.5px] text-ink-faint">Esc</kbd>
        </button>
      </div>
    </div>

  <!-- Update indicator for screens without the shortcuts footer -->
  <UpdateIndicator
    v-if="review.screen !== 'splash' && !review.zenMode && !(review.screen === 'review' && settings.showShortcutsBar)"
    variant="floating"
  />

  <!-- Global Modals -->
  <CommandPaletteModal :open="showCommandPalette" @close="showCommandPalette = false" />
  <SearchPalette />
  <ShortcutsCheatsheetModal :open="showShortcutsModal" @close="showShortcutsModal = false" />
  <SettingsModal />
  <PRLoaderModal />
  <CreatePRModal />
  <PRLoadingOverlay />
  <FinishReviewModal />
  <MarkdownImageLightbox />
  <ToastHost />
</template>
