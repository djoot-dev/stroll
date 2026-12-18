<script setup lang="ts">
import {
  ArrowDownUp,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  Eye,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  Layers,
  Loader2,
  MessageSquare,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SelectDropdown from '@/components/SelectDropdown.vue'
import TourStepItem from '@/components/TourStepItem.vue'
import { useTourCompletionMotion } from '@/composables/useTourCompletionMotion'
import { getOverviewConversationCounts } from '@/services/conversation'
import { LAYER_META } from '@/services/readingOrder'
import type { PRStackCandidate } from '@/services/prStack'
import { computeRemainingReviewEstimate } from '@/services/reviewEstimate'
import { computeRevealScrollTop } from '@/services/scrollReveal'
import { useReviewStore } from '@/stores/review'
import {
  DEFAULT_APP_SETTINGS,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useSettingsStore,
} from '@/stores/settings'
import type { ArchitecturalLayer, TourStep } from '@/types/pr'

type StepStatusFilter = 'all' | 'unreviewed' | 'commented' | 'unresolved'

const review = useReviewStore()
const settings = useSettingsStore()
const stepListRef = ref<HTMLElement | null>(null)

const statusFilter = ref<StepStatusFilter>('all')
const groupByLayer = ref(false)
const optionsOpen = ref(false)
const optionsContainerRef = ref<HTMLElement | null>(null)

const prevStackNode = computed(() => {
  const ancestors = review.prStack?.ancestors
  return ancestors?.length ? ancestors[ancestors.length - 1] : null
})
const nextStackNode = computed(() => review.prStack?.descendants[0] ?? null)
const stackLabel = computed(() => {
  const stack = review.prStack
  if (!stack) return ''
  return stack.isBranching ? `${stack.totalCount} PRs` : `${stack.currentPosition}/${stack.totalCount}`
})

const isNonDefaultBase = computed(() => {
  const pr = review.pr
  if (!pr) return false
  if (review.prStack) return review.prStack.baseIsNotDefault
  return pr.baseRefName !== 'main' && pr.baseRefName !== 'master'
})

const commitFilterOptions = computed(() => {
  const pr = review.pr
  if (!pr) return []
  const opts = [{ value: 'all', label: `All commits (${pr.commits.length})` }]
  if (review.lastReviewedCommitOid) {
    opts.push({
      value: 'since-last-review',
      label: `Since last review (${review.lastReviewedCommitOid.slice(0, 7)}..${pr.headRefOid.slice(0, 7)})`,
    })
  }
  for (const commit of pr.commits) {
    opts.push({
      value: commit.oid,
      label: `${commit.shortOid} · ${commit.messageHeadline}`,
    })
  }
  return opts
})

function isOpeningStackNode(node: PRStackCandidate): boolean {
  return (
    review.isLoadingPR &&
    review.loadingPRKey === `${node.owner}/${node.repo}#${node.number}`
  )
}
const collapsedLayers = ref<Set<ArchitecturalLayer>>(new Set())
const showHiddenList = ref(false)
const hoveredStackNode = ref<PRStackCandidate | null>(null)

const activeTrailPercent = computed(() => {
  if (review.activeView !== 'step' || filteredSteps.value.length <= 1) return 0
  const idx = filteredSteps.value.findIndex((s) => s.stepIndex === review.currentStepIndex)
  if (idx <= 0) return 0
  return Math.round((idx / (filteredSteps.value.length - 1)) * 100)
})

// --- Options Popover ------------------------------------------------------
function handleOptionsPointerDown(e: PointerEvent) {
  if (!optionsOpen.value) return
  if (optionsContainerRef.value && !optionsContainerRef.value.contains(e.target as Node)) {
    optionsOpen.value = false
  }
}

function handleOptionsKeydown(e: KeyboardEvent) {
  if (optionsOpen.value && e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    optionsOpen.value = false
  }
}

onMounted(() => {
  if (typeof window === 'undefined') return
  window.addEventListener('pointerdown', handleOptionsPointerDown)
  window.addEventListener('keydown', handleOptionsKeydown, true)
})

onBeforeUnmount(() => {
  if (typeof window === 'undefined') return
  window.removeEventListener('pointerdown', handleOptionsPointerDown)
  window.removeEventListener('keydown', handleOptionsKeydown, true)
})

// --- Resizing -------------------------------------------------------------
const isResizing = ref(false)
let dragStartX = 0
let dragStartWidth = 0

function onResizeMove(e: PointerEvent) {
  void settings.setSidebarWidth(dragStartWidth + (e.clientX - dragStartX), { persist: false })
}

function stopResize() {
  if (!isResizing.value) return
  isResizing.value = false
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', stopResize)
  window.removeEventListener('pointercancel', stopResize)
  document.body.classList.remove('is-resizing-sidebar')
  void settings.setSidebarWidth(settings.sidebarWidth)
}

function startResize(e: PointerEvent) {
  if (e.button !== 0) return
  e.preventDefault()
  isResizing.value = true
  dragStartX = e.clientX
  dragStartWidth = settings.sidebarWidth
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', stopResize)
  window.addEventListener('pointercancel', stopResize)
  document.body.classList.add('is-resizing-sidebar')
}

function resetWidth() {
  void settings.setSidebarWidth(DEFAULT_APP_SETTINGS.sidebarWidth)
}

function onResizeKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 48 : 16
  if (e.key === 'ArrowLeft') void settings.setSidebarWidth(settings.sidebarWidth - step)
  else if (e.key === 'ArrowRight') void settings.setSidebarWidth(settings.sidebarWidth + step)
  else if (e.key === 'Home') void settings.setSidebarWidth(SIDEBAR_MIN_WIDTH)
  else if (e.key === 'End') void settings.setSidebarWidth(SIDEBAR_MAX_WIDTH)
  else return
  e.preventDefault()
  e.stopPropagation()
}

onBeforeUnmount(stopResize)

/**
 * Scrolls the step list so the active step — plus the step directly above and
 * below it — is visible. Only scrolls as much as needed.
 */
function revealActiveStep(behavior: ScrollBehavior) {
  const container = stepListRef.value
  if (!container || typeof container.querySelector !== 'function' || review.activeView !== 'step') return

  const idx = review.currentStepIndex
  const find = (i: number) => container.querySelector<HTMLElement>(`[data-step-index="${i}"]`)
  const active = find(idx)
  if (!active) return

  const containerTop = container.getBoundingClientRect().top - container.scrollTop
  const toContent = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    return { top: rect.top - containerTop, bottom: rect.bottom - containerTop }
  }

  const activeRect = toContent(active)
  const prev = find(idx - 1)
  const next = find(idx + 1)
  const target = computeRevealScrollTop({
    scrollTop: container.scrollTop,
    viewportHeight: container.clientHeight,
    scrollHeight: container.scrollHeight,
    activeTop: activeRect.top,
    activeBottom: activeRect.bottom,
    rangeTop: prev ? toContent(prev).top : undefined,
    rangeBottom: next ? toContent(next).bottom : undefined,
    margin: 8,
  })

  if (Math.abs(target - container.scrollTop) >= 1) {
    container.scrollTo({ top: target, behavior })
  }
}

// Navigating between steps: smooth-scroll the list to follow along.
watch(
  () => [review.currentStepIndex, review.activeView] as const,
  () => revealActiveStep('smooth'),
  { flush: 'post' },
)

// Sidebar (re)mounted or tour order changed: jump straight to the active step.
watch(
  () => [stepListRef.value, review.tourSteps.map((s) => s.file.path).join('\n')] as const,
  () => revealActiveStep('auto'),
  { flush: 'post' },
)

const overviewConversationCounts = computed(() => getOverviewConversationCounts(review.pr))

function pendingDraftCountForFile(path: string): number {
  return review.draftComments.filter((d) => d.path === path).length
}

function draftCountForFile(path: string): number {
  const drafts = pendingDraftCountForFile(path)
  const existing = review.pr?.threads.filter((t) => t.path === path).length ?? 0
  return drafts + existing
}

function unresolvedCountForFile(path: string): number {
  return review.pr?.threads.filter((t) => t.path === path && !t.isResolved).length ?? 0
}

function isUpdatedSinceLastReview(path: string): boolean {
  return Boolean(
    review.lastReviewedCommitOid &&
      review.commitFilter !== 'since-last-review' &&
      review.sinceLastReviewPaths?.has(path),
  )
}

const filterCounts = computed(() => {
  let unreviewed = 0
  let commented = 0
  let unresolved = 0
  for (const step of review.tourSteps) {
    if (!review.isStepReviewed(step.file.path)) unreviewed += 1
    if (draftCountForFile(step.file.path) > 0) commented += 1
    if (unresolvedCountForFile(step.file.path) > 0) unresolved += 1
  }
  return { unreviewed, commented, unresolved }
})

const hasGeneratedVisibleSteps = computed(() =>
  review.tourSteps.some((s) => s.isGenerated),
)

const hasToolbarOptions = computed(() =>
  Boolean(review.lastReviewedCommitOid) || hasGeneratedVisibleSteps.value,
)

const hasActiveToolbarOption = computed(
  () => review.commitFilter === 'since-last-review',
)

const remainingEstimate = computed(() =>
  computeRemainingReviewEstimate(review.tourSteps, review.isStepReviewed),
)

const filteredSteps = computed<TourStep[]>(() => {
  return review.tourSteps.filter((step) => {
    const path = step.file.path
    if (statusFilter.value === 'unreviewed') return !review.isStepReviewed(path)
    if (statusFilter.value === 'commented') return draftCountForFile(path) > 0
    if (statusFilter.value === 'unresolved') return unresolvedCountForFile(path) > 0
    return true
  })
})

const STEPPING_STONE_LIMIT = 12

interface TrailLayerSegment {
  key: string
  layer: ArchitecturalLayer
  label: string
  steps: TourStep[]
  reviewedCount: number
  hasActive: boolean
  fillColorClass: string
  borderColorClass: string
  textColorClass: string
}

const LAYER_TRAIL_STYLES: Record<
  ArchitecturalLayer,
  { fill: string; border: string; text: string }
> = {
  config: { fill: 'bg-ochre-text', border: 'border-ochre-border', text: 'text-ochre-text' },
  types: { fill: 'bg-plum-text', border: 'border-plum-border', text: 'text-plum-text' },
  core: { fill: 'bg-terra', border: 'border-terra-border', text: 'text-terra-text' },
  ui: { fill: 'bg-pine', border: 'border-pine-border', text: 'text-pine-text' },
  tests: { fill: 'bg-sage-text', border: 'border-sage-border', text: 'text-sage-text' },
}

const isSteppingStoneTrailMode = computed(
  () => review.tourSteps.length > 0 && review.tourSteps.length <= STEPPING_STONE_LIMIT,
)

const playCompletionMotion = useTourCompletionMotion(() =>
  review.sidebarOpen && review.pr && review.tourSteps.length > 0
    ? `${review.prKey}:${isSteppingStoneTrailMode.value ? 'stones' : 'layers'}`
    : null,
)

const trailLayerSegments = computed<TrailLayerSegment[]>(() => {
  const segments: TrailLayerSegment[] = []
  for (const step of review.tourSteps) {
    const last = segments[segments.length - 1]
    if (last && last.layer === step.layer) {
      last.steps.push(step)
      if (review.isStepReviewed(step.file.path)) last.reviewedCount += 1
      if (review.activeView === 'step' && step.stepIndex === review.currentStepIndex) {
        last.hasActive = true
      }
    } else {
      const style = LAYER_TRAIL_STYLES[step.layer]
      segments.push({
        key: `${step.layer}-${step.stepIndex}`,
        layer: step.layer,
        label: LAYER_META[step.layer].label,
        steps: [step],
        reviewedCount: review.isStepReviewed(step.file.path) ? 1 : 0,
        hasActive: review.activeView === 'step' && step.stepIndex === review.currentStepIndex,
        fillColorClass: style.fill,
        borderColorClass: style.border,
        textColorClass: style.text,
      })
    }
  }
  return segments
})

function stepBaseName(path: string): string {
  return path.split('/').pop() ?? path
}

function stoneClasses(step: TourStep): string {
  const reviewed = review.isStepReviewed(step.file.path)
  const active = review.activeView === 'step' && step.stepIndex === review.currentStepIndex
  if (reviewed && active) {
    return 'h-3 w-3 bg-pine border-terra ring-2 ring-terra-soft'
  }
  if (reviewed) {
    return 'h-2.5 w-2.5 bg-pine border-pine'
  }
  if (active) {
    return 'h-3 w-3 bg-terra border-terra ring-3 ring-terra-soft'
  }
  return `h-2.5 w-2.5 bg-canvas-subtle ${LAYER_TRAIL_STYLES[step.layer].border}`
}

function jumpToLayerSegment(segment: TrailLayerSegment) {
  const target = segment.steps.find((s) => !review.isStepReviewed(s.file.path)) ?? segment.steps[0]
  if (target) review.goToStep(target.stepIndex)
}

interface LayerGroup {
  layer: ArchitecturalLayer
  label: string
  steps: TourStep[]
  reviewedCount: number
}

const groupedSteps = computed<LayerGroup[]>(() => {
  const groups = new Map<ArchitecturalLayer, TourStep[]>()
  for (const step of filteredSteps.value) {
    const list = groups.get(step.layer) ?? []
    list.push(step)
    groups.set(step.layer, list)
  }
  const result: LayerGroup[] = []
  for (const [layer, steps] of groups.entries()) {
    result.push({
      layer,
      label: LAYER_META[layer].label,
      steps,
      reviewedCount: steps.filter((s) => review.isStepReviewed(s.file.path)).length,
    })
  }
  return result
})

function toggleLayerCollapsed(layer: ArchitecturalLayer) {
  const next = new Set(collapsedLayers.value)
  if (next.has(layer)) next.delete(layer)
  else next.add(layer)
  collapsedLayers.value = next
}

watch(
  () => review.currentStep?.layer,
  (layer) => {
    if (groupByLayer.value && layer && collapsedLayers.value.has(layer)) {
      const next = new Set(collapsedLayers.value)
      next.delete(layer)
      collapsedLayers.value = next
    }
  },
)

function resetSidebarFilters() {
  statusFilter.value = 'all'
}

function toggleSinceLastReviewOption() {
  optionsOpen.value = false
  void review.setCommitFilter(
    review.commitFilter === 'since-last-review' ? 'all' : 'since-last-review',
  )
}

function handleHideGenerated() {
  optionsOpen.value = false
  review.hideGeneratedSteps()
}
</script>

<template>
  <Transition name="sidebar-slide">
    <aside
      v-if="review.sidebarOpen && review.pr"
      class="relative flex shrink-0 flex-col border-r border-border bg-canvas-subtle"
      :style="{ width: `${settings.sidebarWidth}px`, '--sidebar-width': `${settings.sidebarWidth}px` }"
    >
      <!-- Resize handle -->
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize tour outline"
        :aria-valuenow="settings.sidebarWidth"
        :aria-valuemin="SIDEBAR_MIN_WIDTH"
        :aria-valuemax="SIDEBAR_MAX_WIDTH"
        tabindex="0"
        title="Drag to resize · double-click to reset"
        class="group/resize absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize outline-none"
        @pointerdown="startResize"
        @dblclick="resetWidth"
        @keydown="onResizeKey"
      >
        <div
          class="mx-auto h-full w-px transition-colors group-hover/resize:bg-terra-text group-focus-visible/resize:bg-terra-text"
          :class="isResizing ? 'bg-terra-text' : 'bg-transparent'"
        />
      </div>

      <!-- PR Summary Header -->
      <div class="space-y-2 border-b border-border p-3">
        <h2
          class="line-clamp-2 text-xs font-semibold leading-snug text-ink"
          :title="review.pr.title"
        >
          {{ review.pr.title }}
        </h2>

        <!-- Dedicated full-width branch line + separate non-default base row -->
        <div class="space-y-1">
          <div
            class="flex min-w-0 items-center gap-1.5 text-[11px] text-ink-muted"
            :title="`${review.pr.headRefName} → ${review.pr.baseRefName}`"
          >
            <GitBranch class="h-3 w-3 shrink-0 text-ink-faint" />
            <code class="truncate font-mono text-[11px] text-ink-secondary">
              {{ review.pr.headRefName }}
            </code>
          </div>
          <div
            v-if="isNonDefaultBase"
            class="flex min-w-0 items-center gap-1.5 pl-1 text-[10.5px] text-ink-faint"
            :title="`Target branch: ${review.pr.baseRefName}`"
          >
            <CornerDownRight class="h-3 w-3 shrink-0 opacity-75" />
            <code class="truncate rounded border border-border-muted bg-canvas px-1.5 py-0.2 font-mono text-[10.5px] text-ink-secondary">
              {{ review.pr.baseRefName }}
            </code>
          </div>
        </div>

        <!-- Hybrid Stepping-Stone & Architectural Layer Trail Progress -->
        <div class="space-y-1.5" data-testid="tour-progress-trail">
          <div class="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
            <span
              class="shrink-0 whitespace-nowrap tabular-nums"
              :class="{ 'font-semibold text-pine-text': review.isTourComplete }"
            >
              {{ review.reviewedCount }} / {{ review.tourSteps.length }} reviewed
            </span>
            <span
              v-if="review.isTourComplete"
              class="inline-flex shrink-0 items-center gap-1 rounded-full border border-pine-border bg-pine-soft px-1.5 py-0.2 text-[10px] font-semibold text-pine-text"
              :class="{ 'animate-pop-in': playCompletionMotion }"
              title="All files in this tour have been reviewed!"
            >
              <Sparkles aria-hidden="true" class="h-2.5 w-2.5" />
              <span>All steps reviewed</span>
            </span>
            <span
              v-else-if="remainingEstimate"
              data-testid="tour-remaining-estimate"
              class="inline-flex min-w-0 items-center gap-1 truncate tabular-nums"
              :class="remainingEstimate.remainingFiles === 0 ? 'text-pine-text' : 'text-ink-muted'"
              :title="remainingEstimate.summary"
            >
              <Clock class="h-3 w-3 shrink-0 opacity-80" />
              <span class="truncate">{{ remainingEstimate.timeLabel }}</span>
            </span>
          </div>

          <!-- Empty fallback -->
          <div
            v-if="review.tourSteps.length === 0"
            class="h-1.5 w-full rounded-full bg-canvas-elevated"
          />

          <!-- Small/medium PRs (<= 12 steps): Continuous Stepping-Stone Trail -->
          <div
            v-else-if="isSteppingStoneTrailMode"
            data-testid="tour-progress-stones"
            class="relative flex items-center justify-between px-0.5 py-1"
            :class="{ 'animate-tour-trail-pulse': playCompletionMotion }"
            @animationend.self="playCompletionMotion = false"
            @animationcancel.self="playCompletionMotion = false"
          >
            <div
              class="pointer-events-none absolute right-1.5 left-1.5 top-1/2 h-0.5 -translate-y-1/2 overflow-hidden rounded-full bg-border"
            >
              <div
                class="h-full rounded-full transition-all duration-300"
                :class="
                  review.isTourComplete
                    ? 'bg-pine/80'
                    : 'bg-terra/65'
                "
                :style="{
                  width: `${Math.round((review.reviewedCount / review.tourSteps.length) * 100)}%`,
                }"
              />
            </div>
            <button
              v-for="step in review.tourSteps"
              :key="step.file.path"
              type="button"
              data-testid="tour-progress-stone"
              :aria-label="`Go to step ${step.stepIndex + 1}: ${stepBaseName(step.file.path)}`"
              :title="`Step ${step.stepIndex + 1}: ${stepBaseName(step.file.path)} (${LAYER_META[step.layer].label})${review.isStepReviewed(step.file.path) ? ' · Reviewed' : ''}`"
              class="relative z-10 shrink-0 rounded-full border transition-all duration-150 hover:scale-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terra"
              :class="stoneClasses(step)"
              @click="review.goToStep(step.stepIndex)"
            />
          </div>

          <!-- Large PRs (> 12 steps): Proportional Architectural Layer Segments -->
          <div
            v-else
            data-testid="tour-progress-layers"
            class="relative flex items-center gap-1.5 px-0.5 py-1"
            :class="{ 'animate-tour-trail-pulse': playCompletionMotion }"
            @animationend.self="playCompletionMotion = false"
            @animationcancel.self="playCompletionMotion = false"
          >
            <button
              v-for="seg in trailLayerSegments"
              :key="seg.key"
              type="button"
              data-testid="tour-progress-layer-segment"
              class="relative h-2.5 overflow-hidden rounded-full transition-[background-color,box-shadow,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terra"
              :class="
                seg.hasActive
                  ? 'bg-terra-soft ring-2 ring-terra ring-offset-1 ring-offset-canvas-subtle'
                  : review.activeView === 'step'
                    ? 'bg-canvas-elevated opacity-70 hover:opacity-100'
                    : 'bg-canvas-elevated hover:opacity-90'
              "
              :style="{ width: `${(seg.steps.length / review.tourSteps.length) * 100}%` }"
              :aria-label="`${seg.label}: ${seg.reviewedCount} of ${seg.steps.length} reviewed`"
              :title="`${seg.label}: ${seg.reviewedCount}/${seg.steps.length} reviewed — click to jump`"
              @click="jumpToLayerSegment(seg)"
            >
              <div
                class="h-full rounded-full transition-all duration-300"
                :class="seg.fillColorClass"
                :style="{ width: `${Math.round((seg.reviewedCount / seg.steps.length) * 100)}%` }"
              />
            </button>
          </div>

          <!-- Subtle active layer caption when viewing a step -->
          <div
            v-if="review.activeView === 'step' && review.currentStep"
            data-testid="tour-progress-active-layer"
            class="flex items-center justify-between text-[10px] text-ink-faint"
          >
            <span>
              Now in
              <span class="font-medium" :class="LAYER_TRAIL_STYLES[review.currentStep.layer].text">
                {{ LAYER_META[review.currentStep.layer].label }}
              </span>
            </span>
            <span class="tabular-nums">
              {{ review.tourSteps.length ? Math.round((review.reviewedCount / review.tourSteps.length) * 100) : 0 }}%
            </span>
          </div>
        </div>

        <!-- Commit / Scope Filter -->
        <div v-if="review.pr.commits.length > 0" class="flex items-center gap-1.5">
          <GitCommitHorizontal class="h-3.5 w-3.5 shrink-0 text-ink-faint" />
          <SelectDropdown
            :model-value="review.commitFilter"
            :options="commitFilterOptions"
            ariaLabel="Filter tour by commit"
            size="xs"
            surface="canvas"
            align="left"
            full-width
            :disabled="review.isLoadingCommitFilter"
            :busy="review.isLoadingCommitFilter"
            menu-class="min-w-full max-w-80"
            class="min-w-0 flex-1"
            @update:model-value="review.setCommitFilter($event)"
          />
          <Loader2
            v-if="review.isLoadingCommitFilter"
            class="h-3.5 w-3.5 shrink-0 animate-spin text-terra-text"
          />
        </div>
      </div>

      <!-- Pinned Step 0: Compact 1-line PR Overview + Stack -->
      <div class="space-y-1.5 border-b border-border-muted px-2.5 py-2">
        <button
          class="group flex w-full items-center justify-between gap-2 rounded-xl border px-2 py-1.5 text-left transition-all"
          :class="
            review.activeView === 'overview'
              ? 'stroll-card border-terra-border bg-terra-soft'
              : 'border-transparent hover:border-border-muted hover:bg-canvas-elevated/60'
          "
          title="PR Overview (0 or O)"
          @click="review.openOverview()"
        >
          <span class="flex min-w-0 items-center gap-2">
            <span
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-colors"
              :class="
                review.activeView === 'overview'
                  ? 'bg-terra text-white shadow-xs'
                  : 'border border-border bg-canvas-subtle text-ink-muted group-hover:border-terra-border group-hover:text-ink'
              "
            >
              <FileText class="h-3 w-3" />
            </span>
            <span
              class="truncate text-xs font-semibold"
              :class="review.activeView === 'overview' ? 'text-ink' : 'text-ink-secondary group-hover:text-ink'"
            >
              Overview
            </span>
          </span>

          <span class="flex shrink-0 items-center gap-1.5">
            <span
              v-if="overviewConversationCounts.total > 0"
              class="inline-flex items-center gap-0.5 rounded-md bg-canvas-elevated px-1.5 py-0.2 font-mono text-[10px] text-ink-muted"
              :title="`${overviewConversationCounts.total} conversation item${overviewConversationCounts.total === 1 ? '' : 's'}${overviewConversationCounts.unresolved > 0 ? ` (${overviewConversationCounts.unresolved} unresolved)` : ''}`"
            >
              <MessageSquare class="h-2.5 w-2.5" />
              {{ overviewConversationCounts.total }}
            </span>
            <span
              v-if="overviewConversationCounts.unresolved > 0"
              class="inline-flex items-center rounded-md border border-ochre-border bg-ochre-soft px-1.5 py-0.2 font-mono text-[10px] font-semibold text-ochre-text"
              :title="`${overviewConversationCounts.unresolved} unresolved thread${overviewConversationCounts.unresolved === 1 ? '' : 's'}`"
            >
              {{ overviewConversationCounts.unresolved }}
            </span>
            <kbd
              class="rounded border border-border bg-canvas px-1 font-mono text-[9.5px] text-ink-faint"
              title="Shortcut: 0"
            >0</kbd>
          </span>
        </button>

        <div
          v-if="review.prStack || review.showPRStackSkeleton"
          class="animate-stack-reveal relative flex flex-col gap-1 rounded-lg border border-border-muted bg-canvas px-2.5 py-1.5 text-[10.5px] text-ink-muted"
          :aria-busy="review.showPRStackSkeleton ? 'true' : undefined"
          :aria-label="review.showPRStackSkeleton ? 'Loading PR stack' : undefined"
        >
            <template v-if="review.prStack">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate" :title="`PR stack ${stackLabel} (base: ${review.pr?.baseRefName})`">
                  Stack <strong class="font-mono text-ink">{{ stackLabel }}</strong>
                </span>
                <div class="flex shrink-0 items-center gap-1">
                  <button
                    v-if="prevStackNode"
                    type="button"
                    :disabled="review.isLoadingPR"
                    :aria-busy="isOpeningStackNode(prevStackNode)"
                    :title="`Previous in stack: #${prevStackNode.number} — ${prevStackNode.title}`"
                    class="inline-flex items-center gap-1 rounded border border-border bg-canvas-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary transition-all active:scale-[0.96]"
                    :class="
                      review.isLoadingPR
                        ? 'cursor-not-allowed opacity-60'
                        : 'hover:border-terra-border hover:text-terra-text'
                    "
                    @mouseenter="hoveredStackNode = prevStackNode"
                    @mouseleave="hoveredStackNode = null"
                    @focus="hoveredStackNode = prevStackNode"
                    @blur="hoveredStackNode = null"
                    @click="review.openStackPR(prevStackNode)"
                  >
                    <Loader2 v-if="isOpeningStackNode(prevStackNode)" class="h-2.5 w-2.5 animate-spin" />
                    <span>↑ #{{ prevStackNode.number }}</span>
                  </button>
                  <button
                    v-if="nextStackNode && review.prStack.current.children.length < 2"
                    type="button"
                    :disabled="review.isLoadingPR"
                    :aria-busy="isOpeningStackNode(nextStackNode)"
                    :title="`Next in stack: #${nextStackNode.number} — ${nextStackNode.title}`"
                    class="inline-flex items-center gap-1 rounded border border-border bg-canvas-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary transition-all active:scale-[0.96]"
                    :class="
                      review.isLoadingPR
                        ? 'cursor-not-allowed opacity-60'
                        : 'hover:border-terra-border hover:text-terra-text'
                    "
                    @mouseenter="hoveredStackNode = nextStackNode"
                    @mouseleave="hoveredStackNode = null"
                    @focus="hoveredStackNode = nextStackNode"
                    @blur="hoveredStackNode = null"
                    @click="review.openStackPR(nextStackNode)"
                  >
                    <Loader2 v-if="isOpeningStackNode(nextStackNode)" class="h-2.5 w-2.5 animate-spin" />
                    <span>↓ #{{ nextStackNode.number }}</span>
                  </button>
                </div>
              </div>
              <details
                v-if="review.prStack.current.children.length > 1"
                :key="review.prStack.current.number"
                class="group"
              >
                <summary class="flex w-fit cursor-pointer list-none items-center gap-1 rounded border border-border bg-canvas-subtle px-1.5 py-0.5 text-ink-secondary hover:border-terra-border focus-visible:outline focus-visible:outline-terra">
                  <ChevronDown class="h-3 w-3 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
                  Child PRs ({{ review.prStack.current.children.length }})
                </summary>
                <ul role="list" class="mt-1 space-y-0.5">
                  <li v-for="child in review.prStack.current.children" :key="child.number">
                    <button
                      type="button"
                      :disabled="review.isLoadingPR"
                      :aria-busy="isOpeningStackNode(child)"
                      :title="`Open #${child.number}: ${child.title}`"
                      class="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-ink-secondary hover:bg-canvas-elevated disabled:opacity-60"
                      @click="review.openStackPR(child)"
                    >
                      <Loader2 v-if="isOpeningStackNode(child)" class="h-2.5 w-2.5 shrink-0 animate-spin" />
                      <span class="shrink-0 font-mono">#{{ child.number }}</span>
                      <span class="truncate">{{ child.title }}</span>
                    </button>
                  </li>
                </ul>
              </details>
              <div
                v-if="review.prStack.baseIsNotDefault"
                class="min-w-0 truncate"
                :title="`Base branch: ${review.pr?.baseRefName}`"
              >
                vs <code class="font-mono text-ink-secondary">{{ review.pr?.baseRefName }}</code>
              </div>
              <div
                v-if="hoveredStackNode"
                role="tooltip"
                class="animate-pop-in stroll-elevated absolute top-full right-0 left-0 z-30 mt-1 space-y-1 rounded-xl border border-border bg-canvas-subtle p-2.5 text-[11px] shadow-md"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="font-mono font-semibold text-terra-text">#{{ hoveredStackNode.number }}</span>
                  <span
                    class="rounded border px-1.5 py-0.2 font-mono text-[9.5px]"
                    :class="
                      hoveredStackNode.isDraft
                        ? 'border-border bg-canvas-elevated text-ink-muted'
                        : 'border-pine-border bg-pine-soft text-pine-text'
                    "
                  >
                    {{ hoveredStackNode.isDraft ? 'Draft' : 'Open' }}
                  </span>
                </div>
                <p class="line-clamp-2 font-medium leading-snug text-ink">{{ hoveredStackNode.title }}</p>
                <p class="truncate font-mono text-[10px] text-ink-faint">{{ hoveredStackNode.headRefName }}</p>
              </div>
            </template>
            <template v-else>
              <div class="flex items-center justify-between gap-2" data-testid="sidebar-stack-skeleton">
                <span class="inline-flex items-center gap-1.5">
                  <span>Stack</span>
                  <span class="inline-block h-3 w-7 animate-pulse rounded bg-canvas-elevated" />
                </span>
                <span class="inline-block h-[18px] w-11 animate-pulse rounded border border-border-muted bg-canvas-subtle" />
              </div>
              <div
                v-if="review.pr?.baseRefName"
                class="min-w-0 truncate"
                :title="`Base branch: ${review.pr.baseRefName}`"
              >
                vs <code class="font-mono text-ink-secondary">{{ review.pr.baseRefName }}</code>
              </div>
            </template>
          </div>
        <div
          v-if="review.prStack && review.prError"
          role="alert"
          class="flex items-start justify-between gap-1.5 rounded-lg border border-crimson-border bg-crimson-soft px-2.5 py-1.5 text-[10.5px] text-crimson-text"
        >
          <span class="min-w-0 break-words">{{ review.prError }}</span>
          <button
            type="button"
            class="shrink-0 rounded p-0.5 hover:bg-crimson/10"
            title="Dismiss error"
            aria-label="Dismiss error"
            @click="review.prError = null"
          >
            <X class="h-3 w-3" />
          </button>
        </div>
      </div>

      <!-- Status Filters & View Toolbar (2 compact rows) -->
      <div ref="optionsContainerRef" class="relative flex flex-col gap-1.5 border-b border-border-muted px-2.5 py-2">
        <div class="flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button
            type="button"
            :aria-pressed="statusFilter === 'all'"
            class="shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition-colors"
            :class="
              statusFilter === 'all'
                ? 'bg-terra-soft text-terra-text'
                : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
            "
            @click="statusFilter = 'all'"
          >
            All
          </button>
          <button
            type="button"
            :aria-pressed="statusFilter === 'unreviewed'"
            class="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition-colors"
            :class="
              statusFilter === 'unreviewed'
                ? 'bg-terra-soft text-terra-text'
                : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
            "
            @click="statusFilter = statusFilter === 'unreviewed' ? 'all' : 'unreviewed'"
          >
            <span>Unreviewed</span>
            <span v-if="filterCounts.unreviewed > 0" class="font-mono text-[9.5px] opacity-80">
              {{ filterCounts.unreviewed }}
            </span>
          </button>
          <button
            type="button"
            :aria-pressed="statusFilter === 'commented'"
            class="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition-colors"
            :class="
              statusFilter === 'commented'
                ? 'bg-terra-soft text-terra-text'
                : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
            "
            @click="statusFilter = statusFilter === 'commented' ? 'all' : 'commented'"
          >
            <span>Comments</span>
            <span v-if="filterCounts.commented > 0" class="font-mono text-[9.5px] opacity-80">
              {{ filterCounts.commented }}
            </span>
          </button>
          <button
            type="button"
            :aria-pressed="statusFilter === 'unresolved'"
            class="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition-colors"
            :class="
              statusFilter === 'unresolved'
                ? 'bg-terra-soft text-terra-text'
                : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
            "
            @click="statusFilter = statusFilter === 'unresolved' ? 'all' : 'unresolved'"
          >
            <span>Unresolved</span>
            <span v-if="filterCounts.unresolved > 0" class="font-mono text-[9.5px] opacity-80">
              {{ filterCounts.unresolved }}
            </span>
          </button>
        </div>

        <div class="flex items-center justify-between gap-1.5">
          <div class="flex min-w-0 items-center gap-1">
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded-md border border-border-muted bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
              :aria-label="`Switch reading order (currently ${review.tourDirection})`"
              :title="`Reading order: ${review.tourDirection === 'bottom-up' ? 'Bottom-Up' : 'Top-Down'}. Click to switch.`"
              @click="review.setTourDirection(review.tourDirection === 'bottom-up' ? 'top-down' : 'bottom-up')"
            >
              <ArrowDownUp class="h-3 w-3 text-terra" />
              <span>{{ review.tourDirection === 'bottom-up' ? 'Bottom-Up' : 'Top-Down' }}</span>
            </button>

            <button
              type="button"
              :aria-pressed="groupByLayer"
              class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors"
              :class="
                groupByLayer
                  ? 'border-terra-border bg-terra-soft text-terra-text'
                  : 'border-border-muted bg-canvas text-ink-muted hover:bg-canvas-elevated hover:text-ink'
              "
              title="Group steps by architectural layer"
              @click="groupByLayer = !groupByLayer"
            >
              <Layers class="h-3 w-3" />
              <span>Layers</span>
            </button>
          </div>

          <button
            v-if="hasToolbarOptions"
            type="button"
            aria-haspopup="menu"
            :aria-expanded="optionsOpen"
            class="inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors"
            :class="
              optionsOpen || hasActiveToolbarOption
                ? 'border-terra-border bg-terra-soft text-terra-text'
                : 'border-border-muted bg-canvas text-ink-muted hover:bg-canvas-elevated hover:text-ink'
            "
            title="More tour options"
            @click="optionsOpen = !optionsOpen"
          >
            <SlidersHorizontal class="h-3 w-3" />
            <span>Options</span>
            <span v-if="hasActiveToolbarOption" class="h-1.5 w-1.5 rounded-full bg-ochre-text" />
          </button>
        </div>

        <!-- View Options Popover -->
        <div
          v-if="optionsOpen && hasToolbarOptions"
          role="menu"
          aria-label="Tour view options"
          class="animate-pop-in stroll-elevated absolute right-2.5 top-full z-20 mt-1 w-56 space-y-1 rounded-xl border border-border bg-canvas-subtle p-1.5 text-[11px]"
        >
          <button
            v-if="review.lastReviewedCommitOid"
            type="button"
            role="menuitemcheckbox"
            :aria-checked="review.commitFilter === 'since-last-review'"
            :disabled="review.isLoadingCommitFilter"
            class="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-canvas-elevated disabled:opacity-50"
            :class="review.commitFilter === 'since-last-review' ? 'bg-ochre-soft/60 text-ochre-text' : 'text-ink-secondary'"
            :title="`Show only files touched since ${review.lastReviewedCommitOid.slice(0, 7)}`"
            @click="toggleSinceLastReviewOption"
          >
            <span class="flex items-center gap-1.5 truncate">
              <Sparkles class="h-3 w-3 shrink-0" />
              <span class="truncate">Since last review</span>
            </span>
            <span
              v-if="review.sinceLastReviewPaths !== null"
              class="shrink-0 font-mono text-[10px] opacity-80"
            >
              {{ review.sinceLastReviewPaths.size }}
            </span>
          </button>

          <button
            v-if="hasGeneratedVisibleSteps"
            type="button"
            role="menuitem"
            class="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Hide generated files & lockfiles from tour"
            @click="handleHideGenerated"
          >
            <Sparkles class="h-3 w-3 shrink-0 text-ink-faint" />
            <span>Hide generated &amp; lockfiles</span>
          </button>
        </div>
      </div>

      <!-- Ordered Tour Steps — Connected Stepping-Stone Trail or Layer Groups -->
      <div ref="stepListRef" class="relative flex-1 overflow-y-auto px-2.5 py-2.5">
        <div
          v-if="filteredSteps.length === 0"
          class="flex flex-col items-center justify-center gap-2 px-3 py-8 text-center text-xs text-ink-faint"
        >
          <span>No files match the current filter.</span>
          <button
            v-if="statusFilter !== 'all'"
            type="button"
            class="rounded-md border border-border bg-canvas px-2 py-1 text-[11px] font-medium text-terra-text transition-colors hover:bg-terra-soft"
            @click="resetSidebarFilters"
          >
            Show all files
          </button>
        </div>

        <!-- Grouped by Layer -->
        <div v-else-if="groupByLayer" class="space-y-2.5">
          <div v-for="group in groupedSteps" :key="group.layer" class="space-y-1">
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[11px] font-semibold text-ink-secondary transition-colors hover:bg-canvas-elevated"
              @click="toggleLayerCollapsed(group.layer)"
            >
              <span class="flex min-w-0 items-center gap-1.5">
                <ChevronRight v-if="collapsedLayers.has(group.layer)" class="h-3.5 w-3.5 shrink-0 text-ink-faint" />
                <ChevronDown v-else class="h-3.5 w-3.5 shrink-0 text-ink-faint" />
                <span
                  class="shrink-0 rounded border px-1 py-0.2 font-mono text-[9px] font-semibold"
                  :class="LAYER_META[group.layer].badgeClass"
                >
                  {{ LAYER_META[group.layer].shortLabel }}
                </span>
                <span class="truncate">{{ group.label }}</span>
              </span>
              <span class="shrink-0 font-mono text-[10px] text-ink-faint">
                {{ group.reviewedCount }}/{{ group.steps.length }}
              </span>
            </button>

            <div v-if="!collapsedLayers.has(group.layer)" class="space-y-1 pl-1">
              <TourStepItem
                v-for="step in group.steps"
                :key="step.file.path"
                :step="step"
                :active="review.activeView === 'step' && step.stepIndex === review.currentStepIndex"
                :reviewed="review.isStepReviewed(step.file.path)"
                :pinned="review.pinnedPaths.has(step.file.path)"
                :mechanical-only="Boolean(review.equivalenceByPath.get(step.file.path)?.fileMechanicalOnly)"
                :updated-since-last-review="isUpdatedSinceLastReview(step.file.path)"
                :unresolved-count="unresolvedCountForFile(step.file.path)"
                :comment-count="draftCountForFile(step.file.path)"
                :pending-draft-count="pendingDraftCountForFile(step.file.path)"
                @select="review.goToStep(step.stepIndex)"
                @toggle-pin="review.togglePinStep(step.file.path)"
                @toggle-hide="review.toggleHideStep(step.file.path)"
              />
            </div>
          </div>
        </div>

        <!-- Flat Connected Stepping-Stone Trail -->
        <div v-else class="relative space-y-1">
          <!-- Subtle vertical trail rail connecting the stepping stones -->
          <div
            v-if="filteredSteps.length > 1"
            class="pointer-events-none absolute top-5 bottom-5 left-[17px] w-px overflow-hidden rounded-full bg-border"
          >
            <div
              class="w-full rounded-full transition-all duration-300 ease-out"
              :class="
                review.isTourComplete
                  ? 'bg-pine/80'
                  : 'bg-terra/75'
              "
              :style="{ height: `${activeTrailPercent}%` }"
            />
          </div>

          <TourStepItem
            v-for="step in filteredSteps"
            :key="step.file.path"
            :step="step"
            :active="review.activeView === 'step' && step.stepIndex === review.currentStepIndex"
            :reviewed="review.isStepReviewed(step.file.path)"
            :pinned="review.pinnedPaths.has(step.file.path)"
            :mechanical-only="Boolean(review.equivalenceByPath.get(step.file.path)?.fileMechanicalOnly)"
            :updated-since-last-review="isUpdatedSinceLastReview(step.file.path)"
            :unresolved-count="unresolvedCountForFile(step.file.path)"
            :comment-count="draftCountForFile(step.file.path)"
            :pending-draft-count="pendingDraftCountForFile(step.file.path)"
            :can-move-up="step.stepIndex > 0"
            :can-move-down="step.stepIndex < review.tourSteps.length - 1"
            @select="review.goToStep(step.stepIndex)"
            @toggle-pin="review.togglePinStep(step.file.path)"
            @move-up="review.moveStep(step.file.path, -1)"
            @move-down="review.moveStep(step.file.path, 1)"
            @toggle-hide="review.toggleHideStep(step.file.path)"
          />
        </div>
      </div>

      <!-- Tour Customization Reset Footer -->
      <div
        v-if="review.hiddenPaths.size > 0 || review.customOrderPaths.length > 0 || review.pinnedPaths.size > 0"
        class="border-t border-border-muted bg-canvas text-[11px] text-ink-muted"
      >
        <div class="flex items-center justify-between gap-2 px-3 py-2">
          <button
            v-if="review.hiddenPaths.size > 0"
            type="button"
            class="inline-flex items-center gap-1 rounded px-1 py-0.5 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
            @click="showHiddenList = !showHiddenList"
          >
            <Eye class="h-3 w-3" />
            <span>{{ review.hiddenPaths.size }} hidden</span>
          </button>
          <span v-else>Custom tour order</span>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-terra-text transition-colors hover:bg-terra-soft"
            @click="review.resetTourCustomization()"
          >
            <RotateCcw class="h-2.5 w-2.5" />
            <span>Reset</span>
          </button>
        </div>

        <div
          v-if="showHiddenList && review.hiddenPaths.size > 0"
          class="max-h-32 space-y-1 overflow-y-auto border-t border-border-muted px-3 py-2"
        >
          <div
            v-for="path in Array.from(review.hiddenPaths)"
            :key="path"
            class="flex items-center justify-between gap-2 text-[10.5px]"
          >
            <span class="truncate font-mono text-ink-muted" :title="path">{{ path }}</span>
            <button
              type="button"
              class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-terra-text hover:bg-terra-soft"
              @click="review.toggleHideStep(path)"
            >
              Unhide
            </button>
          </div>
        </div>
      </div>
    </aside>
  </Transition>
</template>
