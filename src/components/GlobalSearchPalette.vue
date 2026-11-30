<script setup lang="ts">
import { FileCode2, Search, X } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { buildMatchSnippet, findPRDiffMatches, type PRDiffSearchMatch } from '@/services/diffSearch'
import { useReviewStore } from '@/stores/review'

const MAX_RENDERED = 200

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const review = useReviewStore()
const query = ref('')
const activeIndex = ref(0)
const panelRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)

const searchableFiles = computed(() => {
  if (review.tourSteps.length > 0) {
    return review.tourSteps.map((s) => s.file)
  }
  return review.pr?.files ?? []
})

const matches = computed<PRDiffSearchMatch[]>(() => {
  if (!props.open || !query.value.trim()) return []
  return findPRDiffMatches(searchableFiles.value, query.value)
})

interface RenderedMatchItem {
  index: number
  match: PRDiffSearchMatch
  snippet: ReturnType<typeof buildMatchSnippet>
}

interface RenderedFileGroup {
  filePath: string
  items: RenderedMatchItem[]
}

const fileGroups = computed<RenderedFileGroup[]>(() => {
  const sliced = matches.value.slice(0, MAX_RENDERED)
  const groups: RenderedFileGroup[] = []
  let currentGroup: RenderedFileGroup | null = null

  sliced.forEach((match, index) => {
    if (!currentGroup || currentGroup.filePath !== match.filePath) {
      currentGroup = { filePath: match.filePath, items: [] }
      groups.push(currentGroup)
    }
    currentGroup.items.push({
      index,
      match,
      snippet: buildMatchSnippet(match.line.content, match.start, match.end),
    })
  })

  return groups
})

const matchedFileCount = computed(() => {
  const paths = new Set<string>()
  for (const m of matches.value) paths.add(m.filePath)
  return paths.size
})

watch(query, () => {
  activeIndex.value = 0
})

watch(matches, (next) => {
  if (activeIndex.value >= next.length) {
    activeIndex.value = 0
  }
})

function focusInput() {
  inputRef.value?.focus({ preventScroll: true })
  inputRef.value?.select()
}

function handleOutsideMousedown(e: MouseEvent) {
  const target = e.target as Node | null
  if (!target || panelRef.value?.contains(target)) return
  emit('close')
}

watch(
  () => props.open,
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

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', handleOutsideMousedown, true)
})

watch(activeIndex, async (idx) => {
  await nextTick()
  const el = listRef.value?.querySelector<HTMLElement>(`[data-global-match-idx="${idx}"]`)
  el?.scrollIntoView({ block: 'nearest' })
})

function step(delta: 1 | -1) {
  const n = Math.min(matches.value.length, MAX_RENDERED)
  if (n === 0) return
  activeIndex.value = (activeIndex.value + delta + n) % n
}

function jumpToMatch(match: PRDiffSearchMatch) {
  review.goToFileLine(match.filePath, match.lineNumber, match.side)
  emit('close')
}

function confirmActive() {
  const target = matches.value[activeIndex.value]
  if (target) jumpToMatch(target)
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
    emit('close')
  }
}

function pick(idx: number) {
  activeIndex.value = idx
  confirmActive()
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="stroll-backdrop fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh] backdrop-blur-[2px]"
      @click.self="emit('close')"
    >
      <div
        ref="panelRef"
        data-global-search-palette
        class="animate-pop-in stroll-elevated w-full max-w-2xl overflow-hidden rounded-2xl border border-border bg-canvas-subtle shadow-2xl"
        @keydown="handleKeydown"
      >
        <div class="flex items-center gap-2.5 border-b border-border-muted px-4 py-3">
          <Search class="h-4 w-4 shrink-0 text-ink-muted" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            placeholder="Search across all files in PR…"
            class="w-full bg-transparent text-sm text-ink placeholder-ink-faint focus:outline-none"
          />
          <span v-if="query.trim()" class="shrink-0 font-mono text-[10.5px] text-ink-muted">
            <template v-if="matches.length > 0">
              {{ matches.length }} {{ matches.length === 1 ? 'match' : 'matches' }} in
              {{ matchedFileCount }} {{ matchedFileCount === 1 ? 'file' : 'files' }}
            </template>
            <template v-else>0 matches</template>
          </span>
          <button
            type="button"
            class="rounded-lg p-1 text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
            title="Close (Esc)"
            @click="emit('close')"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>

        <div v-if="query.trim()" ref="listRef" class="max-h-96 overflow-y-auto p-2">
          <div v-if="matches.length === 0" class="px-3 py-6 text-center text-xs text-ink-faint">
            No matching lines across this Pull Request.
          </div>

          <div v-for="group in fileGroups" :key="group.filePath" class="mb-2 last:mb-0">
            <div class="flex items-center gap-1.5 px-3 py-1 text-[11px] font-medium text-ink-muted">
              <FileCode2 class="h-3.5 w-3.5 shrink-0 text-ink-faint" />
              <span class="truncate font-mono">{{ group.filePath }}</span>
            </div>

            <button
              v-for="item in group.items"
              :key="item.match.key"
              type="button"
              :data-global-match-idx="item.index"
              class="flex w-full items-center gap-3 rounded-xl px-3 py-1.5 text-left transition-colors"
              :class="item.index === activeIndex ? 'bg-terra-soft text-ink' : 'hover:bg-canvas-elevated/60'"
              @click="pick(item.index)"
            >
              <span
                class="w-3 shrink-0 text-center font-mono text-[11px]"
                :class="{
                  'text-pine-text': item.match.line.type === 'add',
                  'text-crimson-text': item.match.line.type === 'del',
                  'text-ink-faint': item.match.line.type === 'context',
                }"
              >{{ item.match.line.type === 'add' ? '+' : item.match.line.type === 'del' ? '−' : '' }}</span>
              <span class="w-10 shrink-0 text-right font-mono text-[11px] text-ink-faint">
                {{ item.match.lineNumber }}
              </span>
              <span class="min-w-0 flex-1 truncate whitespace-pre font-mono text-[11.5px] text-ink-secondary">{{ item.snippet.before }}<mark class="rounded-sm bg-ochre-soft px-px text-ink">{{ item.snippet.match }}</mark>{{ item.snippet.after }}</span>
            </button>
          </div>

          <div
            v-if="matches.length > MAX_RENDERED"
            class="px-3 py-1.5 text-center text-[11px] text-ink-faint"
          >
            Showing first {{ MAX_RENDERED }} of {{ matches.length }} matches
          </div>
        </div>

        <div class="flex items-center gap-3 border-t border-border-muted px-4 py-1.5 text-[10.5px] text-ink-faint">
          <span><kbd class="font-mono">↑↓</kbd> step</span>
          <span><kbd class="font-mono">↵</kbd> go to file &amp; line</span>
          <span><kbd class="font-mono">esc</kbd> close</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>
