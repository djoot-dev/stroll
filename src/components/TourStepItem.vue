<script setup lang="ts">
import {
  ArrowDown,
  ArrowUp,
  Check,
  EyeOff,
  GripVertical,
  MessageSquare,
  Pin,
} from '@lucide/vue'
import { isLockfile, LAYER_META } from '@/services/readingOrder'
import type { TourStep } from '@/types/pr'

withDefaults(
  defineProps<{
    step: TourStep
    active: boolean
    reviewed: boolean
    pinned?: boolean
    updatedSinceLastReview?: boolean
    unresolvedCount?: number
    commentCount?: number
    draggable?: boolean
    canMoveUp?: boolean
    canMoveDown?: boolean
    isDragged?: boolean
    isDragOver?: boolean
  }>(),
  {
    pinned: false,
    updatedSinceLastReview: false,
    unresolvedCount: 0,
    commentCount: 0,
    draggable: false,
    canMoveUp: false,
    canMoveDown: false,
    isDragged: false,
    isDragOver: false,
  },
)

const emit = defineEmits<{
  (e: 'select'): void
  (e: 'toggle-pin'): void
  (e: 'move-up'): void
  (e: 'move-down'): void
  (e: 'toggle-hide'): void
  (e: 'dragstart', event: DragEvent): void
  (e: 'dragover', event: DragEvent): void
  (e: 'drop', event: DragEvent): void
  (e: 'dragend'): void
}>()

function fileNameOnly(path: string): string {
  return path.split('/').pop() ?? path
}

function dirOnly(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx > 0 ? path.slice(0, idx) : ''
}
</script>

<template>
  <div
    :data-step-index="step.stepIndex"
    role="button"
    tabindex="0"
    :draggable="draggable"
    :title="step.file.path"
    class="group relative flex w-full cursor-pointer items-start gap-2 rounded-xl border px-2 py-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-terra"
    :class="[
      active
        ? 'stroll-card border-terra-border bg-terra-soft'
        : 'border-transparent hover:border-border-muted hover:bg-canvas-elevated/60',
      isDragOver ? 'bg-terra-soft/40 ring-1 ring-terra-border' : '',
      isDragged ? 'opacity-50' : '',
    ]"
    @click="emit('select')"
    @keydown.enter.self.prevent="emit('select')"
    @keydown.space.self.prevent="emit('select')"
    @dragstart="emit('dragstart', $event)"
    @dragover="emit('dragover', $event)"
    @drop="emit('drop', $event)"
    @dragend="emit('dragend')"
  >
    <!-- Stepping-Stone Trail Node -->
    <span
      class="relative z-10 mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold transition-all"
      :class="
        reviewed
          ? 'animate-check-pop bg-pine text-white shadow-xs'
          : active
            ? 'bg-terra text-white ring-3 ring-terra-soft shadow-xs'
            : 'border border-border bg-canvas-subtle text-ink-muted group-hover:border-terra-border group-hover:text-ink'
      "
      :title="reviewed ? 'Reviewed' : `Step ${step.stepIndex + 1}`"
    >
      <Check v-if="reviewed" class="h-3 w-3" />
      <template v-else>{{ step.stepIndex + 1 }}</template>
    </span>

    <!-- Step File Metadata (2 stable lines, no narrow-width stacking cliff) -->
    <div class="min-w-0 flex-1 space-y-1">
      <!-- Line 1: Filename + Pin + Updated/Comment Indicators -->
      <div class="flex min-w-0 items-center justify-between gap-1.5">
        <div class="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            class="truncate font-mono text-xs font-medium"
            :class="
              active
                ? 'text-ink'
                : step.isGenerated
                  ? 'text-ink-muted group-hover:text-ink'
                  : 'text-ink-secondary group-hover:text-ink'
            "
          >
            {{ fileNameOnly(step.file.path) }}
          </span>
          <Pin
            v-if="pinned"
            class="h-2.5 w-2.5 shrink-0 text-terra-text"
            title="Pinned to top"
          />
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <span
            v-if="updatedSinceLastReview"
            class="h-2 w-2 shrink-0 rounded-full bg-ochre-text"
            title="Updated since last review"
          />
          <span
            v-if="unresolvedCount > 0"
            class="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-ochre-border bg-ochre-soft px-1.5 py-0.2 font-mono text-[10px] font-semibold text-ochre-text"
            :title="`${unresolvedCount} unresolved thread(s)`"
          >
            <MessageSquare class="h-2.5 w-2.5" />
            {{ unresolvedCount }}
          </span>
          <span
            v-else-if="commentCount > 0"
            class="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-terra-soft px-1.5 py-0.2 font-mono text-[10px] font-medium text-terra-text"
          >
            <MessageSquare class="h-2.5 w-2.5" />
            {{ commentCount }}
          </span>
        </div>
      </div>

      <!-- Line 2: Layer Pill + Directory on left; Stats <-> Hover Actions on right -->
      <div class="flex min-w-0 items-center justify-between gap-2 text-[10px] text-ink-faint">
        <div class="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            v-if="step.isGenerated"
            class="shrink-0 rounded border border-border bg-canvas-elevated px-1 py-0.2 font-mono text-[9px] font-semibold text-ink-muted"
          >
            {{ isLockfile(step.file.path) ? 'LOCKFILE' : 'GENERATED' }}
          </span>
          <span
            v-else
            class="shrink-0 rounded border px-1 py-0.2 font-mono text-[9px] font-semibold"
            :class="LAYER_META[step.layer].badgeClass"
          >
            {{ LAYER_META[step.layer].shortLabel }}
          </span>
          <span class="truncate">{{ dirOnly(step.file.path) || '.' }}</span>
        </div>

        <div class="flex shrink-0 items-center">
          <span class="font-mono group-hover:hidden group-focus-within:hidden">
            <span class="text-pine-text">+{{ step.file.additions }}</span>
            <span class="mx-0.5 text-ink-faint">/</span>
            <span class="text-crimson-text">-{{ step.file.deletions }}</span>
          </span>

          <div
            class="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex"
            @click.stop
          >
            <GripVertical
              v-if="draggable"
              class="h-2.5 w-2.5 cursor-grab text-ink-faint"
              title="Drag to reorder"
            />
            <button
              type="button"
              :title="pinned ? 'Unpin step' : 'Pin step to top'"
              class="rounded p-0.5 transition-colors hover:bg-canvas-elevated"
              :class="pinned ? 'text-terra-text' : 'text-ink-faint hover:text-ink'"
              @click.stop="emit('toggle-pin')"
            >
              <Pin class="h-2.5 w-2.5" />
            </button>
            <button
              v-if="canMoveUp"
              type="button"
              title="Move up"
              class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click.stop="emit('move-up')"
            >
              <ArrowUp class="h-2.5 w-2.5" />
            </button>
            <button
              v-if="canMoveDown"
              type="button"
              title="Move down"
              class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-ink"
              @click.stop="emit('move-down')"
            >
              <ArrowDown class="h-2.5 w-2.5" />
            </button>
            <button
              type="button"
              title="Hide file from tour"
              class="rounded p-0.5 text-ink-faint transition-colors hover:bg-canvas-elevated hover:text-crimson-text"
              @click.stop="emit('toggle-hide')"
            >
              <EyeOff class="h-2.5 w-2.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
