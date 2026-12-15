<script setup lang="ts">
import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink, MessageSquare, Pause, Sparkles } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import StrollSteppingTrail from '@/components/StrollSteppingTrail.vue'
import { openExternalUrl } from '@/services/native'
import { useReviewStore } from '@/stores/review'

const review = useReviewStore()

const progress = ref(0)
const isPaused = ref(false)
const isHoverPaused = ref(false)
let elapsedBeforePause = 0
let runStartedAt = 0
let timer: number | null = null
let rafId: number | null = null

const REDIRECT_MS = 2200

function clearTimers() {
  if (timer !== null) {
    window.clearTimeout(timer)
    timer = null
  }
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId)
    rafId = null
  }
}

function startCountdown() {
  clearTimers()
  if (isPaused.value || isHoverPaused.value) return
  const remaining = Math.max(0, REDIRECT_MS - elapsedBeforePause)
  if (remaining === 0) {
    goToInboxNow()
    return
  }

  runStartedAt = performance.now()
  const tick = (now: number) => {
    const totalElapsed = elapsedBeforePause + (now - runStartedAt)
    progress.value = Math.min(100, (totalElapsed / REDIRECT_MS) * 100)
    if (totalElapsed < REDIRECT_MS) {
      rafId = window.requestAnimationFrame(tick)
    }
  }
  rafId = window.requestAnimationFrame(tick)

  timer = window.setTimeout(() => {
    goToInboxNow()
  }, remaining)
}

function handleCardMouseEnter() {
  if (isPaused.value || isHoverPaused.value) return
  isHoverPaused.value = true
  elapsedBeforePause = Math.min(REDIRECT_MS, elapsedBeforePause + (performance.now() - runStartedAt))
  clearTimers()
}

function handleCardMouseLeave() {
  if (isPaused.value || !isHoverPaused.value) return
  isHoverPaused.value = false
  startCountdown()
}

function goToInboxNow() {
  clearTimers()
  review.backToInbox()
}

function pauseRedirect() {
  isPaused.value = true
  clearTimers()
}

const verdictLabel = computed(() => {
  switch (review.lastSubmitted?.event) {
    case 'APPROVE':
      return 'Pull Request Approved'
    case 'REQUEST_CHANGES':
      return 'Changes Requested'
    default:
      return 'Review Comment Submitted'
  }
})

onMounted(() => {
  startCountdown()
})

onBeforeUnmount(() => {
  clearTimers()
})
</script>

<template>
  <div class="flex h-screen flex-col items-center justify-center bg-canvas px-6 text-center">
    <div
      class="animate-pop-in stroll-elevated w-full max-w-md space-y-5 rounded-2xl border border-border bg-canvas-subtle p-8"
      @mouseenter="handleCardMouseEnter"
      @mouseleave="handleCardMouseLeave"
    >
      <div class="relative mx-auto flex h-14 w-14 items-center justify-center">
        <StrollSteppingTrail
          v-if="review.lastSubmitted?.event === 'APPROVE'"
          variant="footprint"
          class="animate-pop-in pointer-events-none absolute -top-2.5 -right-3.5 h-4 w-4 rotate-12 text-terra-text/75"
        />
        <Sparkles
          v-if="review.lastSubmitted?.event === 'APPROVE'"
          class="animate-pop-in pointer-events-none absolute -bottom-1 -left-3 h-3.5 w-3.5 text-pine-text/80"
          style="animation-delay: 90ms"
          aria-hidden="true"
        />
        <div
          class="animate-check-pop flex h-14 w-14 items-center justify-center rounded-full ring-4"
          :class="
            review.lastSubmitted?.event === 'REQUEST_CHANGES'
              ? 'bg-crimson-soft text-crimson-text ring-crimson-soft'
              : review.lastSubmitted?.event === 'APPROVE'
                ? 'bg-pine-soft text-pine-text ring-pine-soft'
                : 'bg-terra-soft text-terra-text ring-terra-soft'
          "
        >
          <AlertTriangle
            v-if="review.lastSubmitted?.event === 'REQUEST_CHANGES'"
            class="h-7 w-7"
          />
          <MessageSquare
            v-else-if="review.lastSubmitted?.event === 'COMMENT'"
            class="h-7 w-7"
          />
          <CheckCircle2 v-else class="h-7 w-7" />
        </div>
      </div>

      <div class="space-y-1.5">
        <h1 class="text-lg font-semibold text-ink">{{ verdictLabel }}</h1>
        <p v-if="review.lastSubmitted" class="font-mono text-xs font-medium text-terra-text">
          {{ review.lastSubmitted.prRef }}
        </p>
        <p v-if="review.lastSubmitted" class="line-clamp-2 text-xs text-ink-muted">
          {{ review.lastSubmitted.prTitle }}
        </p>
      </div>

      <p v-if="review.lastSubmitted" class="text-xs text-ink-secondary">
        {{ review.lastSubmitted.commentCount }} inline comment{{
          review.lastSubmitted.commentCount === 1 ? '' : 's'
        }}
        included.
      </p>

      <div class="space-y-3 pt-2">
        <div v-if="!isPaused" class="space-y-2">
          <div class="h-1.5 w-full overflow-hidden rounded-full bg-canvas-elevated">
            <div
              class="h-full rounded-full bg-pine"
              :style="{ width: `${progress}%` }"
            />
          </div>
          <p class="text-[11px] text-ink-faint">Returning to your PR list…</p>
        </div>

        <div class="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded-xl bg-terra px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-terra-hover"
            @click="goToInboxNow"
          >
            <ArrowLeft class="h-3.5 w-3.5" />
            <span>Return to Inbox now</span>
          </button>
          <button
            v-if="!isPaused"
            type="button"
            class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-canvas-elevated"
            @click="pauseRedirect"
          >
            <Pause class="h-3.5 w-3.5" />
            <span>Stay here</span>
          </button>
          <button
            v-if="review.pr?.url"
            type="button"
            class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-canvas-elevated"
            @click="
              pauseRedirect();
              openExternalUrl(review.pr!.url)
            "
          >
            <ExternalLink class="h-3.5 w-3.5" />
            <span>View on GitHub</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
