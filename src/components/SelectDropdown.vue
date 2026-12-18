<script setup lang="ts">
import { Check, ChevronDown, Search, X } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { filterAndRankFuzzy, splitFuzzySegments } from '@/services/fuzzyMatch'

export interface SelectDropdownOption {
  value: string
  label: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: ReadonlyArray<SelectDropdownOption>
    ariaLabel: string
    disabled?: boolean
    busy?: boolean
    size?: 'sm' | 'xs'
    surface?: 'subtle' | 'canvas'
    align?: 'left' | 'right' | 'responsive-right'
    fullWidth?: boolean
    searchable?: boolean
    searchPlaceholder?: string
    emptyText?: string
    labelClass?: string
    menuClass?: string
  }>(),
  {
    disabled: false,
    busy: false,
    size: 'sm',
    surface: 'subtle',
    align: 'right',
    fullWidth: false,
    searchable: false,
    searchPlaceholder: 'Filter…',
    emptyText: 'No matches',
    labelClass: '',
    menuClass: '',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'open'): void
}>()

const isOpen = ref(false)
const containerRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const searchQuery = ref('')
const activeIndex = ref(0)

const activeOption = computed(
  () => props.options.find((opt) => opt.value === props.modelValue) ?? props.options[0],
)

const filteredOptions = computed(() => {
  if (!props.searchable) {
    return props.options.map((item) => ({ item, indices: [] as number[], score: 0 }))
  }
  return filterAndRankFuzzy(props.options, searchQuery.value, (opt) => opt.label)
})

const sizeButtonClasses = computed(() =>
  props.size === 'xs'
    ? 'rounded-lg px-2 py-1 text-[11px] focus:border-terra-border'
    : 'rounded-xl px-2.5 py-1.5 text-xs focus:border-terra',
)

const sizeOptionClasses = computed(() =>
  props.size === 'xs' ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs',
)

const menuAlignmentClasses = computed(() => {
  if (props.align === 'left') return 'left-0'
  if (props.align === 'responsive-right') return 'left-0 sm:right-0 sm:left-auto'
  return 'right-0'
})

async function openMenu() {
  isOpen.value = true
  emit('open')
  searchQuery.value = ''
  const selectedIdx = props.options.findIndex((opt) => opt.value === props.modelValue)
  activeIndex.value = selectedIdx >= 0 ? selectedIdx : 0
  if (props.searchable) {
    await nextTick()
    searchInputRef.value?.focus()
  }
}

function toggleMenu() {
  if (props.disabled) return
  if (isOpen.value) {
    isOpen.value = false
  } else {
    void openMenu()
  }
}

function selectOption(value: string) {
  isOpen.value = false
  searchQuery.value = ''
  if (value !== props.modelValue) {
    emit('update:modelValue', value)
  }
}

function moveActive(delta: number) {
  const len = filteredOptions.value.length
  if (len === 0) return
  activeIndex.value = (activeIndex.value + delta + len) % len
}

function selectActive() {
  const entry = filteredOptions.value[activeIndex.value]
  if (entry) {
    selectOption(entry.item.value)
  }
}

function handlePointerDown(e: PointerEvent) {
  if (!isOpen.value) return
  if (containerRef.value && !containerRef.value.contains(e.target as Node)) {
    isOpen.value = false
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (!isOpen.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    isOpen.value = false
    return
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    e.stopPropagation()
    moveActive(1)
    return
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    e.stopPropagation()
    moveActive(-1)
    return
  }
  if (e.key === 'Enter' && props.searchable) {
    e.preventDefault()
    e.stopPropagation()
    selectActive()
  }
}

watch(searchQuery, () => {
  activeIndex.value = 0
})

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) isOpen.value = false
  },
)

onMounted(() => {
  if (typeof window === 'undefined') return
  window.addEventListener('pointerdown', handlePointerDown)
  window.addEventListener('keydown', handleKeydown, true)
})

onBeforeUnmount(() => {
  if (typeof window === 'undefined') return
  window.removeEventListener('pointerdown', handlePointerDown)
  window.removeEventListener('keydown', handleKeydown, true)
})
</script>

<template>
  <div ref="containerRef" class="relative" :class="{ 'min-w-0': fullWidth }">
    <button
      type="button"
      :aria-label="ariaLabel"
      aria-haspopup="listbox"
      :aria-expanded="isOpen"
      :disabled="disabled"
      :aria-busy="busy || undefined"
      class="inline-flex items-center gap-1.5 border border-border text-ink-secondary transition-colors hover:border-terra-border hover:text-ink focus:outline-none disabled:opacity-50"
      :class="[
        surface === 'canvas' ? 'bg-canvas' : 'bg-canvas-subtle',
        sizeButtonClasses,
        fullWidth ? 'w-full justify-between' : '',
      ]"
      @click="toggleMenu"
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <slot name="leading" />
        <span class="truncate" :class="labelClass">
          {{ activeOption?.label ?? modelValue }}
        </span>
      </span>
      <ChevronDown
        class="h-3 w-3 shrink-0 text-ink-faint transition-transform"
        :class="{ 'rotate-180': isOpen }"
      />
    </button>

    <div
      v-if="isOpen"
      role="listbox"
      :aria-label="ariaLabel"
      class="animate-pop-in stroll-elevated absolute top-full z-30 mt-1.5 min-w-44 overflow-hidden rounded-xl border border-border bg-canvas-subtle"
      :class="[menuAlignmentClasses, menuClass]"
    >
      <div v-if="searchable" class="border-b border-border p-1.5">
        <div class="relative flex items-center">
          <Search class="pointer-events-none absolute left-2 h-3 w-3 text-ink-faint" />
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            type="text"
            :placeholder="searchPlaceholder"
            :aria-label="`Search ${ariaLabel}`"
            class="w-full rounded-lg border border-border bg-canvas-inset py-1 pr-6 pl-6.5 text-[11px] text-ink placeholder-ink-faint focus:border-terra focus:outline-none"
          />
          <button
            v-if="searchQuery"
            type="button"
            aria-label="Clear filter"
            class="absolute right-1.5 rounded p-0.5 text-ink-faint hover:text-ink"
            @click="searchQuery = ''"
          >
            <X class="h-3 w-3" />
          </button>
        </div>
      </div>

      <div class="max-h-60 overflow-y-auto p-1">
        <template v-if="filteredOptions.length > 0">
          <button
            v-for="(entry, idx) in filteredOptions"
            :key="entry.item.value"
            type="button"
            role="option"
            :aria-selected="modelValue === entry.item.value"
            class="flex w-full items-center justify-between gap-2 rounded-lg text-left transition-colors"
            :class="[
              sizeOptionClasses,
              idx === activeIndex ? 'bg-canvas-elevated' : 'hover:bg-canvas-elevated/70',
              modelValue === entry.item.value ? 'font-semibold text-terra-text' : 'text-ink-secondary',
            ]"
            @mouseenter="activeIndex = idx"
            @click="selectOption(entry.item.value)"
          >
            <span class="truncate" :class="labelClass">
              <template
                v-for="(seg, sIdx) in splitFuzzySegments(entry.item.label, entry.indices)"
                :key="sIdx"
              >
                <span v-if="seg.matched" class="font-semibold text-terra-text underline decoration-terra/40">
                  {{ seg.text }}
                </span>
                <template v-else>{{ seg.text }}</template>
              </template>
            </span>
            <Check v-if="modelValue === entry.item.value" class="h-3 w-3 shrink-0 text-terra" />
          </button>
        </template>
        <p v-else class="px-2.5 py-2 text-center text-[11px] text-ink-faint">
          {{ emptyText }}
        </p>
      </div>
    </div>
  </div>
</template>
