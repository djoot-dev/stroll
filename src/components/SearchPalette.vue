<script setup lang="ts">
import { FileCode2, Search, X } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  buildMatchSnippet,
  findPRDiffMatches,
  type DiffSearchMatch,
  type PRDiffSearchMatch,
} from '@/services/diffSearch'
import { useReviewStore } from '@/stores/review'
import { type SearchScope, useSearchStore } from '@/stores/search'

const MAX_RENDERED = 200

const search = useSearchStore()
const review = useReviewStore()

const panelRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)

const canSearchFile = computed(() => review.activeView === 'step' && Boolean(review.currentStep))
const isPrScope = computed(() => search.scope === 'pr' || !canSearchFile.value)

const searchableFiles = computed(() => {
  if (review.tourSteps.length > 0) {
    return review.tourSteps.map((s) => s.file)
  }
  return review.pr?.files ?? []
})

const prMatches = computed<PRDiffSearchMatch[]>(() => {
  if (!search.open || !isPrScope.value || !search.query.trim()) return []
  return findPRDiffMatches(searchableFiles.value, search.query)
})

interface RenderedMatchRow {
  index: number
  key: string
  type: DiffSearchMatch['line']['type']
  lineNumber: number | null
  snippet: ReturnType<typeof buildMatchSnippet>
  prMatch?: PRDiffSearchMatch
}

interface RenderedFileGroup {
  filePath: string | null
  items: RenderedMatchRow[]
}

const renderedFileRows = computed<RenderedMatchRow[]>(() => {
  if (isPrScope.value) return []
  return search.fileMatches.slice(0, MAX_RENDERED).map((m, index) => ({
    index,
    key: m.line.key,
    type: m.line.type,
    lineNumber: m.line.newLineNumber ?? m.line.oldLineNumber ?? null,
    snippet: buildMatchSnippet(m.line.content, m.start, m.end),
  }))
})

const prFileGroups = computed<RenderedFileGroup[]>(() => {
  if (!isPrScope.value) return []
  const sliced = prMatches.value.slice(0, MAX_RENDERED)
  const groups: RenderedFileGroup[] = []
  let currentGroup: RenderedFileGroup | null = null

  sliced.forEach((match, index) => {
    if (!currentGroup || currentGroup.filePath !== match.filePath) {
      currentGroup = { filePath: match.filePath, items: [] }
      groups.push(currentGroup)
    }
    currentGroup.items.push({
      index,
      key: match.key,
      type: match.line.type,
      lineNumber: match.lineNumber,
      snippet: buildMatchSnippet(match.line.content, match.start, match.end),
      prMatch: match,
    })
  })

  return groups
})

const displayGroups = computed<RenderedFileGroup[]>(() => {
  if (isPrScope.value) return prFileGroups.value
  if (renderedFileRows.value.length === 0) return []
  return [{ filePath: null, items: renderedFileRows.value }]
})

const matchedFileCount = computed(() => {
  const paths = new Set<string>()
  for (const m of prMatches.value) paths.add(m.filePath)
  return paths.size
})

const totalMatchCount = computed(() =>
  isPrScope.value ? prMatches.value.length : search.fileMatches.length,
)

const steppableCount = computed(() =>
  isPrScope.value ? Math.min(prMatches.value.length, MAX_RENDERED) : search.fileMatches.length,
)

watch(
  () => search.query,
  () => {
    if (isPrScope.value) {
      search.activeIndex = 0
    }
  },
)

watch(prMatches, (next) => {
  if (isPrScope.value && search.activeIndex >= next.length) {
    search.activeIndex = 0
  }
})

function focusInput() {
  inputRef.value?.focus({ preventScroll: true })
  inputRef.value?.select()
}

function handleOutsideMousedown(e: MouseEvent) {
  const target = e.target as Node | null
  if (!target || panelRef.value?.contains(target)) return
  if (target instanceof Element && target.closest('[data-diff-search-toggle]')) return
  search.close('dismiss')
}

watch(
  () => search.open,
  async (isOpen) => {
    if (isOpen) {
      await nextTick()
      focusInput()
      document.addEventListener('mousedown', handleOutsideMousedown, true)
    } else {
      document.removeEventListener('mousedown', handleOutsideMousedown, true)
    }
  },
  { immediate: true },
)

watch(
  () => search.focusNonce,
  async () => {
    if (!search.open) return
    await nextTick()
    focusInput()
  },
)

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', handleOutsideMousedown, true)
})

watch(
  () => search.activeIndex,
  async (idx) => {
    await nextTick()
    const el = listRef.value?.querySelector<HTMLElement>(`[data-match-idx="${idx}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  },
)

function step(delta: 1 | -1) {
  const n = steppableCount.value
  if (n === 0) return
  search.activeIndex = (search.activeIndex + delta + n) % n
}

function confirmActive() {
  if (isPrScope.value) {
    const target = prMatches.value[search.activeIndex]
    if (target) {
      review.goToFileLine(target.filePath, target.lineNumber, target.side)
      search.close('confirm')
    }
    return
  }
  search.close('confirm')
}

function pick(idx: number) {
  search.activeIndex = idx
  confirmActive()
}

function switchScope(nextScope: SearchScope) {
  if (nextScope === 'file' && !canSearchFile.value) return
  search.setScope(nextScope)
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    step(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    step(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (e.shiftKey) step(-1)
    else confirmActive()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    search.close('cancel')
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="search.open"
      :class="
        isPrScope
          ? 'stroll-backdrop fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh] backdrop-blur-[2px]'
          : 'pointer-events-none fixed inset-x-0 top-[12vh] z-40 flex justify-center px-4'
      "
      @click.self="isPrScope && search.close('dismiss')"
    >
      <div
        ref="panelRef"
        data-diff-search-palette
        :data-search-scope="isPrScope ? 'pr' : 'file'"
        class="animate-pop-in pointer-events-auto w-full overflow-hidden rounded-2xl border border-border bg-canvas-subtle shadow-2xl"
        :class="isPrScope ? 'stroll-elevated max-w-2xl' : 'max-w-xl'"
        @keydown="handleKeydown"
      >
        <div class="flex items-center gap-2.5 border-b border-border-muted px-4 py-3">
          <Search class="h-4 w-4 shrink-0 text-ink-muted" />
          <input
            ref="inputRef"
            v-model="search.query"
            type="text"
            :placeholder="isPrScope ? 'Search across all files in PR…' : 'Find in this file…'"
            class="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder-ink-faint focus:outline-none"
          />

          <div
            v-if="canSearchFile"
            class="inline-flex shrink-0 items-center rounded-lg border border-border bg-canvas p-0.5 text-[11px]"
            role="tablist"
            aria-label="Search scope"
          >
            <button
              type="button"
              role="tab"
              :aria-selected="!isPrScope"
              class="rounded-md px-2 py-0.5 font-medium transition-colors"
              :class="!isPrScope ? 'bg-terra-soft text-terra-text' : 'text-ink-muted hover:text-ink'"
              @click="switchScope('file')"
            >
              This file
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="isPrScope"
              class="rounded-md px-2 py-0.5 font-medium transition-colors"
              :class="isPrScope ? 'bg-terra-soft text-terra-text' : 'text-ink-muted hover:text-ink'"
              @click="switchScope('pr')"
            >
              All files
            </button>
          </div>

          <span v-if="search.query.trim()" class="shrink-0 font-mono text-[10.5px] text-ink-muted">
            <template v-if="isPrScope">
              <template v-if="prMatches.length > 0">
                {{ prMatches.length }} {{ prMatches.length === 1 ? 'match' : 'matches' }} in
                {{ matchedFileCount }} {{ matchedFileCount === 1 ? 'file' : 'files' }}
              </template>
              <template v-else>0 matches</template>
            </template>
            <template v-else>
              {{
                search.fileMatches.length > 0
                  ? `${search.activeIndex + 1}/${search.fileMatches.length}`
                  : '0/0'
              }}
            </template>
          </span>

          <button
            type="button"
            class="rounded-lg p-1 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Close (Esc)"
            @click="search.close('dismiss')"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          v-if="search.query.trim()"
          ref="listRef"
          class="overflow-y-auto p-2"
          :class="isPrScope ? 'max-h-96' : 'max-h-60'"
        >
          <div v-if="totalMatchCount === 0" class="px-3 py-6 text-center text-xs text-ink-faint">
            {{ isPrScope ? 'No matching lines across this Pull Request.' : 'No matching lines in this file.' }}
          </div>

          <div
            v-for="group in displayGroups"
            v-else
            :key="group.filePath ?? 'file'"
            class="mb-2 last:mb-0"
          >
            <div
              v-if="group.filePath"
              class="flex items-center gap-1.5 px-3 py-1 text-[11px] font-medium text-ink-muted"
            >
              <FileCode2 class="h-3.5 w-3.5 shrink-0 text-ink-faint" />
              <span class="truncate font-mono">{{ group.filePath }}</span>
            </div>

            <button
              v-for="item in group.items"
              :key="item.key"
              type="button"
              :data-match-idx="item.index"
              class="flex w-full items-center gap-3 rounded-xl px-3 py-1.5 text-left transition-colors"
              :class="item.index === search.activeIndex ? 'bg-terra-soft text-ink' : 'hover:bg-canvas-elevated/60'"
              @click="pick(item.index)"
            >
              <span
                class="w-3 shrink-0 text-center font-mono text-[11px]"
                :class="{
                  'text-pine-text': item.type === 'add',
                  'text-crimson-text': item.type === 'del',
                  'text-ink-faint': item.type === 'context',
                }"
              >{{ item.type === 'add' ? '+' : item.type === 'del' ? '−' : '' }}</span>
              <span class="w-10 shrink-0 text-right font-mono text-[11px] text-ink-faint">
                {{ item.lineNumber ?? '' }}
              </span>
              <span class="min-w-0 flex-1 truncate whitespace-pre font-mono text-[11.5px] text-ink-secondary">{{ item.snippet.before }}<mark class="rounded-sm bg-ochre-soft px-px text-ink">{{ item.snippet.match }}</mark>{{ item.snippet.after }}</span>
            </button>
          </div>

          <div
            v-if="totalMatchCount > MAX_RENDERED"
            class="px-3 py-1.5 text-center text-[11px] text-ink-faint"
          >
            Showing first {{ MAX_RENDERED }} of {{ totalMatchCount }} matches
          </div>
        </div>

        <div class="flex items-center gap-3 border-t border-border-muted px-4 py-1.5 text-[10.5px] text-ink-faint">
          <span><kbd class="font-mono">↑↓</kbd> step</span>
          <span><kbd class="font-mono">↵</kbd> {{ isPrScope ? 'go to file & line' : 'go to line' }}</span>
          <span><kbd class="font-mono">esc</kbd> {{ isPrScope ? 'close' : 'back to where you were' }}</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>
