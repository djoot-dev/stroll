import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { DiffSearchMatch } from '@/services/diffSearch'

export type SearchScope = 'file' | 'pr'
export type SearchCloseMode = 'confirm' | 'dismiss' | 'cancel'

export const useSearchStore = defineStore('search', () => {
  const open = ref(false)
  const scope = ref<SearchScope>('file')
  const query = ref('')
  const activeIndex = ref(0)
  const lastCloseMode = ref<SearchCloseMode>('dismiss')
  /** Incremented to ask the mounted SearchPalette to focus & select its input. */
  const focusNonce = ref(0)

  /** Current file's matches, populated by DiffViewer when a file diff is active. */
  const fileMatches = ref<DiffSearchMatch[]>([])

  function openSearch(nextScope: SearchScope, prefill?: string) {
    if (prefill !== undefined && prefill !== '') {
      query.value = prefill
    }
    scope.value = nextScope
    open.value = true
    focusNonce.value += 1
  }

  function setScope(nextScope: SearchScope) {
    if (scope.value === nextScope) return
    scope.value = nextScope
    activeIndex.value = 0
    focusNonce.value += 1
  }

  function requestFocus() {
    focusNonce.value += 1
  }

  function close(mode: SearchCloseMode = 'dismiss') {
    if (!open.value) return
    lastCloseMode.value = mode
    open.value = false
  }

  function setFileMatches(matches: DiffSearchMatch[]) {
    fileMatches.value = matches
  }

  return {
    open,
    scope,
    query,
    activeIndex,
    lastCloseMode,
    focusNonce,
    fileMatches,
    openSearch,
    setScope,
    requestFocus,
    close,
    setFileMatches,
  }
})
