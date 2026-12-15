<script setup lang="ts">
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  Ellipsis,
  Equal,
  FileCode2,
  GitCommitHorizontal,
  GitCompare,
  Layers,
  X,
} from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  DEFAULT_SNIPPET_LINES,
  groupUsagesByFile,
  hiddenSnippetLines,
  type HoverableSymbols,
  type HoverSymbolInfo,
  type SymbolUsage,
} from '@/services/codeContext'
import { parseDocComment } from '@/services/docComment'
import { highlightLinesWithCodeMirror, resolveSnippetLanguage } from '@/services/highlighter'
import { buildLineTokenParts } from '@/services/inlineDiff'
import type { GitBlameInfo } from '@/services/native'
import { computePopoverPosition } from '@/services/popoverPosition'
import type { DiffSide } from '@/types/pr'

const props = defineProps<{
  info: HoverSymbolInfo | null
  blame?: GitBlameInfo | null
  replacedLines: string[]
  defaultShowBefore?: boolean
  x: number
  y: number
  breadcrumbs?: readonly string[]
  hoverableSymbols?: HoverableSymbols | null
}>()

const emit = defineEmits<{
  (e: 'mouseenter'): void
  (e: 'mouseleave'): void
  (e: 'close'): void
  (e: 'jumpToFile', path: string, line?: number, side?: DiffSide): void
  /** Show up to `maxLines` lines of the declaration snippet. */
  (e: 'expandSnippet', maxLines: number): void
  /** Pointer entered (usage) or left (null) a "Used in" entry. */
  (e: 'usageHover', usage: SymbolUsage | null): void
  /** Drill into an identifier inside the definition snippet. */
  (e: 'drillDown', identifier: string): void
  /** Navigate back to a specific breadcrumb index in the hover stack. */
  (e: 'navigateBreadcrumb', index: number): void
}>()

const showBefore = ref(false)
const showReplaced = ref(false)

watch(
  () => props.defaultShowBefore,
  (next) => {
    showBefore.value = Boolean(next)
  },
  { immediate: true },
)

const symbolIdentity = computed(() =>
  props.info
    ? `${props.info.declaration.source ?? 'pr'}:${props.info.declaration.path}:${props.info.declaration.line}:${props.info.declaration.name}`
    : null,
)

// Reset toggle state when hovering a different target (without resetting on in-place snippet expansion).
watch([symbolIdentity, () => props.defaultShowBefore, () => props.x, () => props.y], () => {
  showBefore.value = Boolean(props.defaultShowBefore)
  showReplaced.value = false
  void nextTick(() => measure())
})

watch(
  () => props.replacedLines,
  () => {
    showReplaced.value = false
  },
)

const showingBaseSnippet = computed(
  () =>
    Boolean(props.info?.declaration.baseSnippet) &&
    (showBefore.value || Boolean(props.info?.declaration.isRemovedInPR)),
)
const activeSnippet = computed(() => {
  if (!props.info) return ''
  if (showingBaseSnippet.value && props.info.declaration.baseSnippet) {
    return props.info.declaration.baseSnippet
  }
  return props.info.declaration.headSnippet
})

const displayLine = computed(() => {
  const decl = props.info?.declaration
  if (!decl) return 0
  return showingBaseSnippet.value && decl.baseLine ? decl.baseLine : decl.line
})

const totalUsageCount = computed(
  () => props.info?.totalUsages ?? props.info?.usages.length ?? 0,
)

const snippetLineCount = computed(() =>
  activeSnippet.value ? activeSnippet.value.split('\n').length : 0,
)

const snippetTotalLines = computed(() => {
  const decl = props.info?.declaration
  if (!decl) return 0
  return (showingBaseSnippet.value ? decl.baseTotalLines : decl.headTotalLines) ?? 0
})

const hiddenLines = computed(() => hiddenSnippetLines(activeSnippet.value, snippetTotalLines.value))

/** Lines the snippet can grow to (repo symbols arrive capped by the native resolver). */
const expandableLines = computed(() => {
  const decl = props.info?.declaration
  if (!decl) return 0
  if (!showingBaseSnippet.value && decl.headFullSnippet) {
    return Math.min(snippetTotalLines.value, decl.headFullSnippet.split('\n').length)
  }
  return snippetTotalLines.value
})

const EXPAND_STEP = 40
const canExpand = computed(() => expandableLines.value > snippetLineCount.value)
const nextStepLines = computed(() =>
  Math.min(EXPAND_STEP, expandableLines.value - snippetLineCount.value),
)
const isSnippetExpanded = computed(() => snippetLineCount.value > DEFAULT_SNIPPET_LINES + 4)

function expandBy(lines: number) {
  emit('expandSnippet', snippetLineCount.value + lines)
}

const highlightedSnippet = computed(() => {
  if (!props.info) return []
  return highlightLinesWithCodeMirror(
    activeSnippet.value.split('\n'),
    resolveSnippetLanguage(props.info.declaration.language, activeSnippet.value),
  )
})

const tokenizedSnippet = computed(() => {
  if (!props.info) return []
  const lines = highlightedSnippet.value
  const symbols = props.hoverableSymbols
  if (!symbols) {
    return lines.map((spans) =>
      spans.map((sp) => ({
        text: sp.text,
        className: sp.className,
        ident: null as string | null,
      })),
    )
  }
  return lines.map((spans) => buildLineTokenParts(spans, symbols))
})

function handleSnippetIdentClick(ident: string) {
  emit('drillDown', ident)
}

const KIND_LABELS: Record<string, string> = {
  enumMember: 'enum member',
  parameter: 'param',
  variable: 'local',
  field: 'field',
  method: 'method',
  cssClass: 'css class',
  cssVar: 'css var',
}

const kindLabel = computed(() =>
  props.info ? (KIND_LABELS[props.info.declaration.kind] ?? props.info.declaration.kind) : '',
)

const isLocalScopedKind = computed(() => {
  const kind = props.info?.declaration.kind
  return kind === 'parameter' || kind === 'variable' || kind === 'field'
})

const typeAnnotation = computed(() => props.info?.declaration.typeAnnotation ?? null)
const scopeLabel = computed(() => props.info?.declaration.scopeLabel ?? null)

const VALUE_NOTES: Record<string, { label: string; title: string }> = {
  implicit: {
    label: 'implicit',
    title: 'No initializer: value inferred from the member position',
  },
  convention: {
    label: 'by convention',
    title: 'UPPER_CASE module variable: constant by naming convention, not enforced',
  },
  readonly: {
    label: 'readonly',
    title: 'static readonly: fixed after initialization, but evaluated at runtime',
  },
}

const constValue = computed(() => {
  const decl = props.info?.declaration
  if (!decl) return null
  return decl.value ?? (decl.isRemovedInPR ? decl.baseValue ?? null : null)
})

const changedFromValue = computed(() => {
  const decl = props.info?.declaration
  if (!decl || !decl.value || !decl.baseValue) return null
  return decl.baseValue !== decl.value ? decl.baseValue : null
})

const valueNote = computed(() => {
  const note = props.info?.declaration.valueNote
  return note ? VALUE_NOTES[note] ?? null : null
})

function highlightValue(value: string) {
  const language = resolveSnippetLanguage(props.info?.declaration.language ?? '', value)
  return highlightLinesWithCodeMirror([value], language)[0] ?? []
}

const highlightedValue = computed(() => (constValue.value ? highlightValue(constValue.value) : []))
const highlightedBaseValue = computed(() =>
  changedFromValue.value ? highlightValue(changedFromValue.value) : [],
)
const highlightedType = computed(() =>
  typeAnnotation.value ? highlightValue(typeAnnotation.value) : [],
)
const tokenizedType = computed(() => {
  const spans = highlightedType.value
  if (spans.length === 0) return []
  const symbols = props.hoverableSymbols
  if (!symbols) {
    return spans.map((sp) => ({
      text: sp.text,
      className: sp.className,
      ident: null as string | null,
    }))
  }
  return buildLineTokenParts(spans, symbols)
})

const parsedDocComment = computed(() => parseDocComment(props.info?.declaration.docComment))

function docTagBadgeClass(kind: string): string {
  switch (kind) {
    case 'param':
    case 'typeparam':
      return 'bg-plum-soft text-plum-text'
    case 'returns':
    case 'value':
      return 'bg-pine-soft text-pine-text'
    case 'throws':
    case 'exception':
      return 'bg-crimson-soft text-crimson-text'
    case 'deprecated':
      return 'bg-ochre-soft text-ochre-text'
    default:
      return 'bg-canvas-elevated text-ink-muted'
  }
}

function formatBlameDate(timestamp: number): string {
  if (!timestamp) return ''
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - timestamp)
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${Math.max(1, mins)}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return new Date(timestamp * 1000).toLocaleDateString()
}

const POPOVER_WIDTH = 520
const ESTIMATED_HEIGHT = 380

const popoverEl = ref<HTMLElement | null>(null)
const measuredHeight = ref<number | null>(null)
const viewport = ref({
  width: typeof window !== 'undefined' ? window.innerWidth : 1280,
  height: typeof window !== 'undefined' ? window.innerHeight : 800,
})

let resizeObserver: ResizeObserver | null = null

function measure() {
  const el = popoverEl.value
  if (!el) return
  // scrollHeight (+ borders) reflects the natural height even when max-height caps it.
  measuredHeight.value = el.scrollHeight + (el.offsetHeight - el.clientHeight)
}

function handleWindowResize() {
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
}

onMounted(() => {
  measure()
  window.addEventListener('resize', handleWindowResize)
  if (typeof ResizeObserver !== 'undefined' && popoverEl.value) {
    resizeObserver = new ResizeObserver(() => measure())
    // Observe the content so toggles (Peek, Before/After) re-align the popover.
    for (const child of Array.from(popoverEl.value.children)) resizeObserver.observe(child)
    resizeObserver.observe(popoverEl.value)
  }
})

onBeforeUnmount(() => {
  emit('usageHover', null)
  window.removeEventListener('resize', handleWindowResize)
  resizeObserver?.disconnect()
  resizeObserver = null
})

const popoverStyle = computed(() => {
  const pos = computePopoverPosition({
    x: props.x,
    y: props.y,
    width: POPOVER_WIDTH,
    height: measuredHeight.value ?? ESTIMATED_HEIGHT,
    viewportWidth: viewport.value.width,
    viewportHeight: viewport.value.height,
  })

  return {
    left: `${pos.left}px`,
    top: `${pos.top}px`,
    width: `${pos.width}px`,
    maxHeight: pos.maxHeight !== null ? `${pos.maxHeight}px` : undefined,
    overflowY: pos.maxHeight !== null ? ('auto' as const) : undefined,
    visibility: measuredHeight.value === null ? ('hidden' as const) : undefined,
  }
})

const hasBeforeAfter = computed(
  () =>
    Boolean(props.info) &&
    props.info!.declaration.isModifiedInPR &&
    !props.info!.declaration.isRemovedInPR &&
    Boolean(props.info!.declaration.baseSnippet) &&
    props.info!.declaration.baseSnippet !== props.info!.declaration.headSnippet,
)

const usageGroups = computed(() => (props.info ? groupUsagesByFile(props.info.usages) : []))
const changedUsageCount = computed(() =>
  usageGroups.value.reduce((sum, group) => sum + group.changedCount, 0),
)
const collapsedUsageFiles = ref<Set<string>>(new Set())

watch(
  () => `${props.info?.declaration.path ?? ''}:${props.info?.declaration.name ?? ''}`,
  () => {
    collapsedUsageFiles.value = new Set()
  },
)

function toggleUsageFileGroup(path: string) {
  const next = new Set(collapsedUsageFiles.value)
  if (next.has(path)) {
    next.delete(path)
  } else {
    next.add(path)
  }
  collapsedUsageFiles.value = next
}

function splitFilePath(path: string): { dir: string; name: string } {
  const slashIdx = path.lastIndexOf('/')
  if (slashIdx < 0) return { dir: '', name: path }
  return {
    dir: path.slice(0, slashIdx + 1),
    name: path.slice(slashIdx + 1),
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      ref="popoverEl"
      class="animate-pop-in stroll-elevated fixed z-50 overflow-hidden rounded-2xl border border-border bg-canvas-subtle"
      :style="popoverStyle"
      @mouseenter="emit('mouseenter')"
      @mouseleave="emit('mouseleave')"
      @click.stop
    >
      <!-- Nested Drill-Down Breadcrumbs -->
      <div
        v-if="breadcrumbs && breadcrumbs.length > 1"
        data-testid="hover-breadcrumbs"
        class="flex items-center gap-1 border-b border-border-muted bg-canvas px-2.5 py-1.5"
      >
        <button
          data-testid="hover-breadcrumb-back"
          class="inline-flex shrink-0 items-center justify-center rounded p-0.5 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
          title="Back (Backspace)"
          aria-label="Back to previous symbol"
          @click="emit('navigateBreadcrumb', breadcrumbs.length - 2)"
        >
          <ArrowLeft class="h-3 w-3" />
        </button>
        <nav
          aria-label="Symbol breadcrumb"
          class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap"
        >
          <template v-for="(crumb, idx) in breadcrumbs" :key="`${crumb}-${idx}`">
            <ChevronRight
              v-if="idx > 0"
              class="h-3 w-3 shrink-0 text-ink-faint"
              aria-hidden="true"
            />
            <button
              v-if="idx < breadcrumbs.length - 1"
              data-testid="hover-breadcrumb-item"
              class="max-w-[160px] truncate rounded px-1 py-0.5 font-mono text-[10.5px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-terra-text"
              :title="crumb"
              @click="emit('navigateBreadcrumb', idx)"
            >
              {{ crumb }}
            </button>
            <span
              v-else
              data-testid="hover-breadcrumb-current"
              class="max-w-[180px] truncate px-1 py-0.5 font-mono text-[10.5px] font-semibold text-ink"
              :title="crumb"
              aria-current="location"
            >
              {{ crumb }}
            </span>
          </template>
        </nav>
      </div>

      <!-- Header -->
      <div
        v-if="info"
        class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-border bg-canvas-elevated/60 px-3 py-2"
      >
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <FileCode2 class="h-3.5 w-3.5 shrink-0 text-terra" />
          <span class="shrink-0 rounded-md bg-terra-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-terra-text">
            {{ kindLabel }}
          </span>
          <span
            class="min-w-0 truncate font-mono text-xs font-semibold text-ink"
            :title="info.declaration.name"
          >
            {{ info.declaration.name }}
          </span>
          <span
            v-if="info.declaration.isRemovedInPR"
            class="shrink-0 rounded-md border border-crimson-border bg-crimson-soft px-1.5 py-0.5 text-[10px] font-medium text-crimson-text"
          >
            Removed in PR
          </span>
          <span
            v-else-if="info.declaration.isModifiedInPR"
            class="shrink-0 rounded-md border border-ochre-border bg-ochre-soft px-1.5 py-0.5 text-[10px] font-medium text-ochre-text"
          >
            Modified in PR
          </span>
          <span
            v-else-if="info.declaration.source === 'repo'"
            class="shrink-0 rounded-md border border-plum-border bg-plum-soft px-1.5 py-0.5 text-[10px] font-medium text-plum-text"
          >
            Repo Definition (Unchanged)
          </span>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <button
            v-if="hasBeforeAfter"
            class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] transition-colors"
            :class="
              showBefore
                ? 'border-ochre-border bg-ochre-soft text-ochre-text'
                : 'border-border bg-canvas-subtle text-ink-secondary hover:bg-canvas-elevated'
            "
            title="Toggle Before / After PR definition"
            @click="showBefore = !showBefore"
          >
            <GitCompare class="h-3 w-3" />
            <span>{{ showBefore ? 'Base (Before)' : 'Head (After)' }}</span>
          </button>

          <button
            v-if="info.declaration.source !== 'repo'"
            class="inline-flex items-center gap-0.5 rounded-md border border-terra-border bg-terra-soft px-1.5 py-0.5 text-[10px] font-medium text-terra-text transition-colors hover:bg-terra hover:text-white"
            :title="info.isSameFile ? `Jump to line ${displayLine}` : 'Jump to definition step'"
            @click="emit('jumpToFile', info.declaration.path, displayLine)"
          >
            <span>Jump</span>
            <ArrowUpRight class="h-3 w-3" />
          </button>

          <button
            class="rounded-md p-0.5 text-ink-muted hover:bg-canvas-elevated hover:text-ink"
            title="Close (Esc)"
            @click="emit('close')"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <!-- Constant / enum member value -->
      <div
        v-if="info && constValue"
        class="flex items-start gap-2 border-b border-border-muted bg-canvas px-3 py-1.5"
      >
        <Equal class="mt-0.5 h-3.5 w-3.5 shrink-0 text-terra" />
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11.5px]">
          <template v-if="changedFromValue">
            <span
              class="rounded bg-crimson-soft px-1 text-crimson-text line-through decoration-crimson-text/60 break-words"
              title="Value before this PR"
            >
              <span v-for="(sp, sIdx) in highlightedBaseValue" :key="sIdx">{{ sp.text }}</span>
            </span>
            <ArrowRight class="h-3 w-3 shrink-0 text-ink-faint" />
            <span class="rounded bg-pine-soft px-1 font-semibold break-words" title="Value after this PR">
              <span v-for="(sp, sIdx) in highlightedValue" :key="sIdx" :class="sp.className">{{ sp.text }}</span>
            </span>
          </template>
          <span
            v-else-if="info.declaration.isRemovedInPR"
            class="rounded bg-crimson-soft px-1 text-crimson-text line-through decoration-crimson-text/60 break-words"
            title="Removed in this PR"
          >
            <span v-for="(sp, sIdx) in highlightedValue" :key="sIdx">{{ sp.text }}</span>
          </span>
          <span v-else class="font-semibold break-words">
            <span v-for="(sp, sIdx) in highlightedValue" :key="sIdx" :class="sp.className">{{ sp.text }}</span>
          </span>
          <span
            v-if="valueNote"
            class="shrink-0 rounded-md border border-border bg-canvas-subtle px-1.5 py-px font-sans text-[10px] text-ink-muted"
            :title="valueNote.title"
          >
            {{ valueNote.label }}
          </span>
        </div>
      </div>

      <!-- Parameter / local variable / field type annotation -->
      <div
        v-if="info && typeAnnotation"
        class="flex items-start gap-2 border-b border-border-muted bg-canvas px-3 py-1.5"
      >
        <span class="mt-px shrink-0 font-mono text-[11.5px] font-semibold text-terra">:</span>
        <div class="min-w-0 flex-1 font-mono text-[11.5px] font-semibold break-words">
          <template v-for="(pt, pIdx) in tokenizedType" :key="pIdx"><span
            v-if="pt.ident"
            data-testid="hover-type-ident"
            :data-ident="pt.ident"
            :class="[pt.className, 'cursor-pointer rounded-[2px] underline decoration-terra/40 decoration-dotted underline-offset-2 transition-colors hover:bg-terra-soft/50 hover:decoration-terra']"
            :title="`Click to inspect ${pt.ident}`"
            @click.stop="handleSnippetIdentClick(pt.ident)"
          >{{ pt.text }}</span><span v-else :class="pt.className">{{ pt.text }}</span></template>
        </div>
      </div>

      <!-- Location -->
      <div
        v-if="info"
        class="flex items-center justify-between gap-2 border-b border-border-muted bg-canvas px-3 py-1 font-mono text-[10px] text-ink-muted"
      >
        <span class="truncate">{{ info.declaration.path }}:{{ displayLine }}</span>
        <span v-if="scopeLabel" class="shrink-0 text-ink-faint">in {{ scopeLabel }}</span>
      </div>

      <!-- Leading Doc Comment -->
      <div
        v-if="parsedDocComment"
        data-testid="hover-doc-comment"
        class="max-h-36 overflow-y-auto border-b border-border-muted bg-canvas-subtle/60 px-3 py-2 text-[11.5px] leading-relaxed text-ink-secondary"
      >
        <p
          v-if="parsedDocComment.summary"
          data-testid="hover-doc-summary"
          class="whitespace-pre-wrap break-words"
        >
          {{ parsedDocComment.summary }}
        </p>
        <div
          v-if="parsedDocComment.tags.length > 0"
          class="space-y-1"
          :class="{ 'mt-1.5': parsedDocComment.summary }"
        >
          <div
            v-for="(tag, tIdx) in parsedDocComment.tags"
            :key="`${tag.kind}-${tag.name ?? ''}-${tIdx}`"
            data-testid="hover-doc-tag"
            class="flex items-baseline gap-1.5 text-[11px] leading-snug"
          >
            <span
              data-testid="hover-doc-tag-kind"
              class="shrink-0 rounded px-1 py-px font-mono text-[10px] font-medium"
              :class="docTagBadgeClass(tag.kind)"
            >
              @{{ tag.kind }}
            </span>
            <div class="min-w-0 flex-1 break-words">
              <span
                v-if="tag.name"
                data-testid="hover-doc-tag-name"
                class="mr-1 font-mono text-[10.5px] font-semibold text-ink"
              >{{ tag.name }}</span>
              <span
                v-if="tag.type"
                data-testid="hover-doc-tag-type"
                class="mr-1 font-mono text-[10px] text-ink-faint"
              >{{ '{' + tag.type + '}' }}</span>
              <span
                v-if="tag.description"
                class="whitespace-pre-wrap text-ink-muted"
              >{{ tag.description }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Highlighted Definition Snippet -->
      <div v-if="info" class="bg-code">
        <div
          class="overflow-auto px-3 py-2 font-mono text-[11.5px] leading-relaxed"
          :class="isSnippetExpanded ? 'max-h-[min(60vh,32rem)]' : 'max-h-48'"
        >
          <div
            v-for="(parts, lIdx) in tokenizedSnippet"
            :key="lIdx"
            class="whitespace-pre text-ink"
          >
            <template v-for="(pt, pIdx) in parts" :key="pIdx"><span
              v-if="pt.ident"
              data-testid="hover-snippet-ident"
              :data-ident="pt.ident"
              :class="[pt.className, 'cursor-pointer rounded-[2px] underline decoration-terra/40 decoration-dotted underline-offset-2 transition-colors hover:bg-terra-soft/50 hover:decoration-terra']"
              :title="`Click to inspect ${pt.ident}`"
              @click.stop="handleSnippetIdentClick(pt.ident)"
            >{{ pt.text }}</span><span v-else :class="pt.className">{{ pt.text }}</span></template>
          </div>
        </div>

        <!-- Truncation indicator: the declaration continues past the snippet -->
        <div
          v-if="hiddenLines > 0"
          class="flex items-center justify-between gap-2 border-t border-border-muted bg-canvas-subtle/60 px-3 py-1 text-[10.5px] text-ink-muted"
        >
          <span
            class="inline-flex items-center gap-1"
            :title="`Showing ${snippetLineCount} of ${snippetTotalLines} lines of this declaration`"
          >
            <Ellipsis class="h-3 w-3" />
            <span>{{ hiddenLines }} more line{{ hiddenLines === 1 ? '' : 's' }}</span>
          </span>
          <div v-if="canExpand" class="flex shrink-0 items-center gap-1">
            <button
              class="inline-flex items-center gap-0.5 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink-secondary transition-colors hover:border-terra-border hover:bg-terra-soft hover:text-terra-text"
              @click="expandBy(nextStepLines)"
            >
              <ChevronsDown class="h-3 w-3" />
              <span>Show {{ nextStepLines }} more</span>
            </button>
            <button
              v-if="expandableLines - snippetLineCount > EXPAND_STEP"
              class="rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink-secondary transition-colors hover:border-terra-border hover:bg-terra-soft hover:text-terra-text"
              @click="expandBy(expandableLines - snippetLineCount)"
            >
              Show all
            </button>
          </div>
        </div>
      </div>

      <!-- Blast Radius / Used By in PR -->
      <div
        v-if="info && totalUsageCount > 0"
        class="border-t border-border-muted bg-canvas-subtle px-3 py-2"
      >
        <div class="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
          <div class="flex min-w-0 items-center gap-1.5 font-semibold uppercase tracking-wider text-ink-muted">
            <Layers class="h-3 w-3 shrink-0 text-plum-text" />
            <span>
              Used in {{ totalUsageCount }}
              {{ isLocalScopedKind ? 'scope' : 'PR' }}
              location{{ totalUsageCount === 1 ? '' : 's' }}
            </span>
          </div>
          <div class="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
            <span
              v-if="changedUsageCount > 0"
              class="rounded bg-ochre-soft px-1.5 py-px font-medium text-ochre-text"
              title="Usages on added (+) or removed (-) lines in this PR"
            >
              {{ changedUsageCount }} changed
            </span>
            <span v-if="usageGroups.length > 1" class="text-ink-faint">
              {{ usageGroups.length }} files
            </span>
          </div>
        </div>
        <div class="max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
          <div
            v-for="group in usageGroups"
            :key="group.path"
            class="overflow-hidden rounded-lg border border-border-muted bg-canvas/70"
          >
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 bg-canvas-elevated/45 px-2 py-1 text-left transition-colors hover:bg-canvas-elevated"
              :title="group.path"
              @click="toggleUsageFileGroup(group.path)"
            >
              <div class="flex min-w-0 items-center gap-1 font-mono text-[10.5px]">
                <ChevronRight
                  v-if="collapsedUsageFiles.has(group.path)"
                  class="h-3 w-3 shrink-0 text-ink-faint"
                />
                <ChevronDown v-else class="h-3 w-3 shrink-0 text-ink-faint" />
                <span class="shrink-0 font-semibold text-ink">
                  {{ splitFilePath(group.path).name }}
                </span>
                <span
                  v-if="splitFilePath(group.path).dir"
                  class="truncate text-[9.5px] text-ink-faint"
                >
                  {{ splitFilePath(group.path).dir }}
                </span>
              </div>
              <div class="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                <span
                  v-if="group.addedCount > 0"
                  class="rounded bg-pine-soft px-1 py-px font-semibold text-pine-text"
                  :title="`${group.addedCount} added line${group.addedCount === 1 ? '' : 's'}`"
                >
                  +{{ group.addedCount }}
                </span>
                <span
                  v-if="group.deletedCount > 0"
                  class="rounded bg-crimson-soft px-1 py-px font-semibold text-crimson-text"
                  :title="`${group.deletedCount} removed line${group.deletedCount === 1 ? '' : 's'}`"
                >
                  -{{ group.deletedCount }}
                </span>
                <span
                  v-if="group.contextCount > 0"
                  class="rounded bg-canvas-subtle px-1 py-px text-ink-muted"
                  :title="`${group.contextCount} untouched line${group.contextCount === 1 ? '' : 's'}`"
                >
                  {{ group.contextCount }} untouched
                </span>
              </div>
            </button>
            <div v-if="!collapsedUsageFiles.has(group.path)" class="divide-y divide-border-muted/50">
              <button
                v-for="(u, uIdx) in group.usages"
                :key="`${u.path}:${u.change}:${u.line}:${uIdx}`"
                type="button"
                class="flex w-full items-center gap-1.5 border-l-2 px-2 py-0.5 text-left font-mono text-[10.5px] transition-colors"
                :class="
                  u.change === 'add'
                    ? 'border-pine bg-pine-soft/45 text-ink hover:bg-pine-soft/80'
                    : u.change === 'del'
                      ? 'border-crimson bg-crimson-soft/45 text-ink hover:bg-crimson-soft/80'
                      : 'border-transparent text-ink-muted hover:bg-canvas-elevated/70 hover:text-ink-secondary'
                "
                @click="emit('jumpToFile', u.path, u.line, u.change === 'del' ? 'LEFT' : 'RIGHT')"
                @mouseenter="emit('usageHover', u)"
                @mouseleave="emit('usageHover', null)"
              >
                <span
                  class="inline-flex w-3 shrink-0 justify-center font-semibold"
                  :class="
                    u.change === 'add'
                      ? 'text-pine-text'
                      : u.change === 'del'
                        ? 'text-crimson-text'
                        : 'text-ink-faint'
                  "
                  :title="
                    u.change === 'add'
                      ? 'Added line (+)'
                      : u.change === 'del'
                        ? 'Removed line (-)'
                        : 'Untouched line'
                  "
                >
                  {{ u.change === 'add' ? '+' : u.change === 'del' ? '-' : '·' }}
                </span>
                <span
                  class="w-9 shrink-0 tabular-nums"
                  :class="
                    u.change === 'add'
                      ? 'font-medium text-pine-text'
                      : u.change === 'del'
                        ? 'font-medium text-crimson-text'
                        : 'text-ink-faint'
                  "
                >
                  L{{ u.line }}
                </span>
                <span
                  class="min-w-0 flex-1 truncate"
                  :class="
                    u.change === 'del'
                      ? 'text-crimson-text/90 line-through decoration-crimson-text/45'
                      : u.change === 'add'
                        ? 'text-ink'
                        : 'text-ink-muted'
                  "
                >
                  {{ u.preview }}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Git Blame (for unchanged context lines when local repo linked) -->
      <div
        v-if="blame"
        class="border-t border-border-muted bg-canvas px-3 py-2"
      >
        <div class="flex items-center justify-between gap-2 text-[10.5px]">
          <div class="flex min-w-0 items-center gap-1.5">
            <GitCommitHorizontal class="h-3.5 w-3.5 shrink-0 text-pine" />
            <span class="rounded bg-pine-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-pine-text">
              {{ blame.shortOid }}
            </span>
            <span class="truncate font-medium text-ink">{{ blame.authorName }}</span>
          </div>
          <div class="flex shrink-0 items-center gap-1.5">
            <span class="text-[10px] text-ink-faint">{{ formatBlameDate(blame.timestamp) }}</span>
            <button
              v-if="!info"
              class="rounded p-0.5 text-ink-muted hover:bg-canvas-elevated hover:text-ink"
              title="Close (Esc)"
              @click="emit('close')"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <p v-if="blame.summary" class="mt-1 truncate text-[11px] text-ink-muted">
          {{ blame.summary }}
        </p>
      </div>

      <!-- Replaced '-' Lines Peek (when hovering a '+' line) -->
      <div
        v-if="replacedLines.length > 0"
        class="border-t border-border-muted bg-crimson-soft px-3 py-1.5"
      >
        <button
          class="flex w-full items-center justify-between text-[11px] font-medium text-crimson-text"
          @click="showReplaced = !showReplaced"
        >
          <span>Replaces {{ replacedLines.length }} removed line{{ replacedLines.length === 1 ? '' : 's' }}</span>
          <span class="text-[10px] opacity-80">{{ showReplaced ? 'Hide' : 'Peek' }}</span>
        </button>
        <pre
          v-if="showReplaced"
          class="mt-1.5 max-h-24 overflow-auto rounded-lg bg-code p-2 font-mono text-[11px] text-crimson-text"
        >{{ replacedLines.map((l) => `- ${l}`).join('\n') }}</pre>
      </div>
    </div>
  </Teleport>
</template>
