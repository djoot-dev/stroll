<script setup lang="ts">
import { ArrowRightLeft, MessageSquarePlus } from '@lucide/vue'
import type { ActiveInlineComposer } from '@/composables/useInlineComments'
import type { DiffLine } from '@/services/diffParser'
import type { SearchTokenPart } from '@/services/diffSearch'
import type { DiffTokenPart } from '@/services/inlineDiff'
import type { MovedLineInfo } from '@/services/movedCode'
import type { SplitDiffRow } from '@/services/splitDiff'
import { useSettingsStore } from '@/stores/settings'
import type { DiffSide, DraftComment, ReviewThread } from '@/types/pr'
import DiffInlineComments from './DiffInlineComments.vue'

const props = defineProps<{
  rows: SplitDiffRow[]
  segmentLines: DiffLine[]
  isGap?: boolean
  selectedKeys: Set<string>
  selectionRowClass: (key: string) => string
  isSplitCellFocused: (line: DiffLine, side: 'left' | 'right') => boolean
  flashLineKey: string | null
  activeMatchKey: string | null
  searchMatchSet: Set<string>
  isHoveredUsageLine: (line: DiffLine) => boolean
  lineTokenParts: (line: DiffLine) => readonly (DiffTokenPart | SearchTokenPart)[]
  inlineChangeClass: (pt: DiffTokenPart | SearchTokenPart, lineType: DiffLine['type']) => string
  searchMatchClass: (pt: DiffTokenPart | SearchTokenPart, lineKey: string) => string
  diffLineSurfaceClass: (line: DiffLine) => string
  diffLineSignClass: (line: DiffLine) => string
  movedBadgeLabel: (line: DiffLine) => string
  movedBadgeTitle: (line: DiffLine) => string
  splitRowThreads: (row: SplitDiffRow) => ReviewThread[]
  splitRowDrafts: (row: SplitDiffRow) => DraftComment[]
  splitRowActiveComposer: (row: SplitDiffRow) => ActiveInlineComposer | null
  editingDraftId: string | null
  draftEditError: string | null
  flashDraftId: string | null
  getOriginalLines: (line: number, side: DiffSide, startLine?: number) => string[] | undefined
  getOriginalCode: (line: number, side: DiffSide, startLine?: number) => string | undefined
}>()

const emit = defineEmits<{
  'line-mouse-enter': [line: DiffLine, hunkLines: DiffLine[], lineIdx: number]
  'split-cell-wheel': [event: WheelEvent, side: 'left' | 'right']
  'start-line-drag': [line: DiffLine]
  'context-line-mouse-enter': [event: MouseEvent, line: DiffLine]
  'context-line-mouse-leave': []
  'ident-mouse-enter': [
    event: MouseEvent,
    ident: string,
    hunkLines: DiffLine[],
    lineIdx: number,
    line: DiffLine,
  ]
  'ident-mouse-leave': []
  'jump-to-moved-peer': [moved: MovedLineInfo]
  'hover-moved-region': [moveId: string | null]
  'start-edit': [id: string]
  'cancel-edit': []
  'update-draft': [id: string, body: string]
  'delete-draft': [id: string]
  'create-draft': [body: string]
  'cancel-composer': []
}>()

const settings = useSettingsStore()

function handleCellMouseEnter(cellLine: DiffLine | null) {
  if (!cellLine) return
  emit(
    'line-mouse-enter',
    cellLine,
    props.segmentLines,
    props.isGap ? 0 : props.segmentLines.indexOf(cellLine),
  )
  if (!props.isGap && cellLine.moved) {
    emit('hover-moved-region', cellLine.moved.moveId)
  }
}

function handleCellMouseLeave(cellLine: DiffLine | null) {
  if (!props.isGap && cellLine?.moved) {
    emit('hover-moved-region', null)
  }
}
</script>

<template>
  <template v-for="row in rows" :key="row.key">
    <div class="group/split-row grid grid-cols-2 divide-x divide-border-muted">
      <div
        v-for="(cellLine, sideIdx) in [row.left, row.right]"
        :key="sideIdx"
        :data-diff-line-key="cellLine?.key"
        :data-diff-cursor-key="cellLine && isSplitCellFocused(cellLine, sideIdx === 0 ? 'left' : 'right') ? cellLine.key : undefined"
        :aria-current="cellLine && isSplitCellFocused(cellLine, sideIdx === 0 ? 'left' : 'right') ? 'true' : undefined"
        class="group flex min-w-0 items-stretch"
        :class="[
          !isGap ? 'border-l-2' : '',
          cellLine
            ? [
                selectedKeys.has(cellLine.key)
                  ? [
                      !isGap ? 'border-l-transparent' : '',
                      selectionRowClass(cellLine.key),
                    ]
                  : isGap
                    ? 'hover:bg-diff-hover group-hover/split-row:bg-diff-hover/60'
                    : cellLine.moved
                      ? diffLineSurfaceClass(cellLine)
                      : [diffLineSurfaceClass(cellLine), 'group-hover/split-row:brightness-[0.985] dark:group-hover/split-row:brightness-110'],
                flashLineKey === cellLine.key
                  ? 'ring-2 ring-inset ring-terra bg-terra-soft/40'
                  : activeMatchKey === cellLine.key
                    ? 'ring-1 ring-inset ring-terra bg-terra-soft/30'
                    : searchMatchSet.has(cellLine.key)
                      ? 'bg-ochre-soft/20'
                      : '',
                isHoveredUsageLine(cellLine)
                  ? 'inset-ring-1 inset-ring-plum-border shadow-[inset_0_0_0_9999px_var(--color-plum-soft)]'
                  : '',
                isSplitCellFocused(cellLine, sideIdx === 0 ? 'left' : 'right')
                  ? selectedKeys.has(cellLine.key)
                    ? 'stroll-diff-cursor-selected'
                    : 'stroll-diff-cursor'
                  : '',
              ]
            : [!isGap ? 'border-l-transparent' : '', 'bg-canvas-subtle/40'],
        ]"
        @mouseenter="handleCellMouseEnter(cellLine)"
        @mouseleave="handleCellMouseLeave(cellLine)"
        @wheel="emit('split-cell-wheel', $event, sideIdx === 0 ? 'left' : 'right')"
      >
        <template v-if="cellLine">
          <span
            class="w-11 shrink-0 cursor-pointer select-none border-r border-border-muted px-2 text-right text-[11px] text-code-gutter-text"
            @mousedown.left="emit('start-line-drag', cellLine)"
          >
            {{ sideIdx === 0 ? (cellLine.oldLineNumber ?? '') : (cellLine.newLineNumber ?? '') }}
          </span>
          <span
            v-if="isGap"
            class="w-5 shrink-0 cursor-pointer select-none text-center text-code-gutter-text"
            @mousedown.left="emit('start-line-drag', cellLine)"
          >
            <MessageSquarePlus class="mx-auto mt-1 hidden h-3 w-3 text-terra group-hover:block" />
          </span>
          <span
            v-else
            class="w-5 shrink-0 cursor-pointer select-none text-center font-bold"
            :class="diffLineSignClass(cellLine)"
            @mousedown.left="emit('start-line-drag', cellLine)"
          >
            <span class="group-hover:hidden">
              {{ cellLine.type === 'add' ? '+' : cellLine.type === 'del' ? '-' : ' ' }}
            </span>
            <MessageSquarePlus class="mx-auto mt-1 hidden h-3 w-3 text-terra group-hover:block" />
          </span>
          <pre
            :data-split-side="sideIdx === 0 ? 'left' : 'right'"
            class="min-w-0 flex-1 pr-3 text-ink"
            :class="
              settings.wrapLines
                ? 'whitespace-pre-wrap [overflow-wrap:anywhere]'
                : 'overflow-x-hidden whitespace-pre'
            "
            @mouseenter="emit('context-line-mouse-enter', $event, cellLine)"
            @mouseleave="emit('context-line-mouse-leave')"
          ><template
            v-for="(pt, pIdx) in lineTokenParts(cellLine)"
            :key="pIdx"
          ><span
            v-if="pt.ident"
            :data-search-match="'searchMatch' in pt && pt.searchMatch ? '' : undefined"
            :class="[
              pt.className,
              !isGap ? inlineChangeClass(pt, cellLine.type) : '',
              searchMatchClass(pt, cellLine.key),
              'cursor-help hover:underline hover:decoration-terra hover:decoration-dotted',
            ]"
            @mouseenter="
              emit(
                'ident-mouse-enter',
                $event,
                pt.ident,
                segmentLines,
                isGap ? 0 : segmentLines.indexOf(cellLine),
                cellLine,
              )
            "
            @mouseleave="emit('ident-mouse-leave')"
          >{{ pt.text }}</span><span
            v-else
            :data-search-match="'searchMatch' in pt && pt.searchMatch ? '' : undefined"
            :class="[
              pt.className,
              !isGap ? inlineChangeClass(pt, cellLine.type) : '',
              searchMatchClass(pt, cellLine.key),
            ]"
          >{{ pt.text }}</span></template></pre>
          <button
            v-if="
              !isGap &&
              cellLine.moved?.isBlockStart &&
              (cellLine.type === 'add' || cellLine.type === 'del')
            "
            type="button"
            :title="movedBadgeTitle(cellLine)"
            data-moved-badge
            class="my-0.5 ml-2 mr-2 inline-flex shrink-0 items-center gap-1 self-center rounded-full border border-diff-move-badge-border bg-diff-move-badge-bg px-2 py-0.5 font-sans text-[10px] font-medium text-diff-move-text transition-opacity hover:opacity-85"
            @click.stop="emit('jump-to-moved-peer', cellLine.moved)"
          >
            <ArrowRightLeft class="h-2.5 w-2.5 shrink-0" />
            <span>{{ movedBadgeLabel(cellLine) }}</span>
          </button>
        </template>
      </div>
    </div>

    <DiffInlineComments
      :threads="splitRowThreads(row)"
      :drafts="splitRowDrafts(row)"
      :composer="splitRowActiveComposer(row)"
      :editing-draft-id="editingDraftId"
      :draft-edit-error="draftEditError"
      :flash-draft-id="flashDraftId"
      :get-original-lines="getOriginalLines"
      :get-original-code="getOriginalCode"
      @start-edit="emit('start-edit', $event)"
      @cancel-edit="emit('cancel-edit')"
      @update-draft="(id, body) => emit('update-draft', id, body)"
      @delete-draft="emit('delete-draft', $event)"
      @create-draft="emit('create-draft', $event)"
      @cancel-composer="emit('cancel-composer')"
    />
  </template>
</template>
