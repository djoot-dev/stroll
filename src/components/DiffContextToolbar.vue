<script setup lang="ts">
import {
  ChevronRight,
  FileText,
  Filter,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Sparkles,
  WrapText,
} from '@lucide/vue'
import { altKeyLabel, altKeyName } from '@/services/shortcuts'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'

defineProps<{
  isHeaderScrolledOut: boolean
  compactHeaderHeight: number
  activeScopes: string[]
  activeReplacedCount: number
  hasGaps: boolean
  allGapsExpanded: boolean
  totalFileThreadCount: number
  resolvedFileThreadCount: number
  isSvgFile: boolean
  canPreviewMarkdown: boolean
  isGeneratedStep: boolean
  isGeneratedExpanded: boolean
}>()

const emit = defineEmits<{
  'toggle-view-full-file': []
  'show-svg-preview': []
  'show-markdown-preview': []
  'collapse-generated': []
}>()

const review = useReviewStore()
const settings = useSettingsStore()
const altLabel = altKeyLabel()
const altName = altKeyName()
</script>

<template>
  <div
    class="sticky z-10 bg-canvas"
    :style="{ top: isHeaderScrolledOut ? `${compactHeaderHeight}px` : '0px' }"
  >
    <div
      class="flex flex-nowrap items-center justify-between gap-2 rounded-t-2xl border border-border bg-canvas-subtle/95 px-3.5 py-1.5 text-[11px] text-ink-muted backdrop-blur-sm"
    >
      <div class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <span class="min-w-0 truncate text-ink-muted" title="Click or drag line numbers to comment">Click or drag line numbers to comment</span>
        <template v-if="activeScopes.length > 0">
          <span class="shrink-0 text-ink-faint">·</span>
          <div class="flex min-w-0 items-center gap-1 overflow-hidden font-mono text-[11px] text-terra-text">
            <template v-for="(sc, idx) in activeScopes" :key="sc">
              <ChevronRight v-if="idx > 0" class="h-3 w-3 shrink-0 text-ink-faint" />
              <span class="truncate" :title="sc">{{ sc }}</span>
            </template>
          </div>
        </template>
        <span
          v-if="activeReplacedCount > 0"
          class="shrink-0 rounded border border-crimson-border bg-crimson-soft px-1.5 py-0.2 font-mono text-[10px] text-crimson-text"
        >
          Replaces -{{ activeReplacedCount }}
        </span>
      </div>

      <div class="flex shrink-0 items-center gap-2 overflow-x-auto no-scrollbar">
        <button
          v-if="hasGaps"
          type="button"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] transition-colors"
          :class="
            allGapsExpanded
              ? 'border-terra-border bg-terra-soft text-terra-text'
              : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated hover:text-ink'
          "
          :aria-pressed="allGapsExpanded"
          @click="emit('toggle-view-full-file')"
        >
          <Minimize2 v-if="allGapsExpanded" class="h-3 w-3" />
          <Maximize2 v-else class="h-3 w-3" />
          <span>{{ allGapsExpanded ? 'Hunks only' : 'View full file' }}</span>
        </button>

        <button
          v-if="totalFileThreadCount > 0"
          type="button"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] transition-colors"
          :class="
            review.showUnresolvedOnly
              ? 'border-terra-border bg-terra-soft text-terra-text'
              : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated hover:text-ink'
          "
          :aria-pressed="review.showUnresolvedOnly"
          title="Filter inline and file-level threads to show unresolved threads only"
          @click="review.toggleShowUnresolvedOnly()"
        >
          <Filter class="h-3 w-3" />
          <span>
            {{
              review.showUnresolvedOnly && resolvedFileThreadCount > 0
                ? `Unresolved only (${resolvedFileThreadCount} hidden)`
                : 'Unresolved only'
            }}
          </span>
        </button>

        <button
          v-if="isSvgFile"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
          @click="emit('show-svg-preview')"
        >
          <ImageIcon class="h-3 w-3" />
          <span>Image Preview</span>
        </button>

        <button
          v-if="canPreviewMarkdown"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
          @click="emit('show-markdown-preview')"
        >
          <FileText class="h-3 w-3" />
          <span>Preview Markdown</span>
        </button>

        <button
          v-if="isGeneratedStep && isGeneratedExpanded"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-canvas px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
          @click="emit('collapse-generated')"
        >
          <span>Collapse Generated</span>
        </button>

        <button
          type="button"
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] transition-colors"
          :class="
            !settings.requireAltForHover
              ? 'border-terra-border bg-terra-soft text-terra-text'
              : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated'
          "
          :aria-pressed="!settings.requireAltForHover"
          :title="`Toggle whether symbol hover popovers open automatically (250ms delay) or only when holding ${altName}`"
          @click="settings.setRequireAltForHover(!settings.requireAltForHover)"
        >
          <Sparkles class="h-3 w-3" />
          <span>{{ settings.requireAltForHover ? `Hover: ${altLabel} + Hover` : 'Hover: Auto' }}</span>
        </button>

        <button
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 text-[10.5px] transition-colors"
          :class="
            settings.wrapLines
              ? 'border-terra-border bg-terra-soft text-terra-text'
              : 'border-border bg-canvas text-ink-secondary hover:bg-canvas-elevated'
          "
          :title="
            settings.wrapLines
              ? 'Long lines wrap to fit. Click to scroll horizontally instead'
              : 'Long lines scroll horizontally. Click to wrap them'
          "
          :aria-pressed="settings.wrapLines"
          @click="settings.setWrapLines(!settings.wrapLines)"
        >
          <WrapText class="h-3 w-3" />
          <span>{{ settings.wrapLines ? 'Wrap: On' : 'Wrap: Off' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
