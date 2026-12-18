<script setup lang="ts">
import { ArrowRightLeft, ChevronsUpDown, FileText, MessageSquarePlus } from '@lucide/vue'
import type { ActiveInlineComposer } from '@/composables/useInlineComments'
import type { HunkEquivalenceResult } from '@/services/astEquivalence'
import type { DiffLine, DiffSegment } from '@/services/diffParser'
import type { SearchTokenPart } from '@/services/diffSearch'
import type { DiffTokenPart } from '@/services/inlineDiff'
import type { MovedLineInfo } from '@/services/movedCode'
import type { SplitDiffRow } from '@/services/splitDiff'
import { useSettingsStore } from '@/stores/settings'
import type { DiffSide, DraftComment, ReviewThread } from '@/types/pr'
import DiffInlineComments from './DiffInlineComments.vue'
import DiffSplitPane from './DiffSplitPane.vue'

defineProps<{
  segment: DiffSegment
  expanded: boolean
  equivalence?: HunkEquivalenceResult | null
  canPreviewMarkdown: boolean
  useSplitView: boolean
  splitRows: SplitDiffRow[]
  selectedKeys: Set<string>
  selectionRowClass: (key: string) => string
  isUnifiedLineFocused: (line: DiffLine) => boolean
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
  threadsForLine: (line: DiffLine) => ReviewThread[]
  draftsForLine: (line: DiffLine) => DraftComment[]
  activeComposer: ActiveInlineComposer | null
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
  'toggle-gap': [gapId: string]
  'jump-to-preview': [segment: DiffSegment]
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
</script>

<template>
  <!-- Collapsed / Expanded Unchanged Gap -->
  <template v-if="segment.kind === 'gap'">
    <button
      v-if="!expanded"
      :data-diff-gap-id="segment.id"
      class="sticky left-0 flex w-[100cqw] items-center gap-2 border-y border-border-muted bg-canvas-subtle px-4 py-1 text-left font-sans text-[11px] text-ink-secondary transition-colors hover:bg-terra-soft hover:text-terra-text"
      @click="emit('toggle-gap', segment.id)"
    >
      <ChevronsUpDown class="h-3.5 w-3.5 shrink-0" />
      <span>
        Expand {{ segment.lineCount }} unchanged line{{ segment.lineCount === 1 ? '' : 's' }}
        (lines {{ segment.startNewLine }}–{{ segment.endNewLine }})
      </span>
    </button>

    <template v-else>
      <div
        class="animate-pop-in sticky left-0 flex w-[100cqw] items-center justify-between border-y border-border-muted bg-canvas-subtle/80 px-4 py-0.5 font-sans text-[10px] text-ink-muted"
      >
        <span>Expanded unchanged context ({{ segment.lineCount }} lines)</span>
        <button class="transition-colors hover:text-ink" @click="emit('toggle-gap', segment.id)">Collapse</button>
      </div>

      <DiffSplitPane
        v-if="useSplitView"
        :rows="splitRows"
        :segment-lines="segment.lines"
        :is-gap="true"
        :selected-keys="selectedKeys"
        :selection-row-class="selectionRowClass"
        :is-split-cell-focused="isSplitCellFocused"
        :flash-line-key="flashLineKey"
        :active-match-key="activeMatchKey"
        :search-match-set="searchMatchSet"
        :is-hovered-usage-line="isHoveredUsageLine"
        :line-token-parts="lineTokenParts"
        :inline-change-class="inlineChangeClass"
        :search-match-class="searchMatchClass"
        :diff-line-surface-class="diffLineSurfaceClass"
        :diff-line-sign-class="diffLineSignClass"
        :moved-badge-label="movedBadgeLabel"
        :moved-badge-title="movedBadgeTitle"
        :split-row-threads="splitRowThreads"
        :split-row-drafts="splitRowDrafts"
        :split-row-active-composer="splitRowActiveComposer"
        :editing-draft-id="editingDraftId"
        :draft-edit-error="draftEditError"
        :flash-draft-id="flashDraftId"
        :get-original-lines="getOriginalLines"
        :get-original-code="getOriginalCode"
        @line-mouse-enter="(l, hl, idx) => emit('line-mouse-enter', l, hl, idx)"
        @split-cell-wheel="(e, s) => emit('split-cell-wheel', e, s)"
        @start-line-drag="emit('start-line-drag', $event)"
        @context-line-mouse-enter="(e, l) => emit('context-line-mouse-enter', e, l)"
        @context-line-mouse-leave="emit('context-line-mouse-leave')"
        @ident-mouse-enter="(e, id, hl, idx, l) => emit('ident-mouse-enter', e, id, hl, idx, l)"
        @ident-mouse-leave="emit('ident-mouse-leave')"
        @jump-to-moved-peer="emit('jump-to-moved-peer', $event)"
      @hover-moved-region="emit('hover-moved-region', $event)"
        @start-edit="emit('start-edit', $event)"
        @cancel-edit="emit('cancel-edit')"
        @update-draft="(id, body) => emit('update-draft', id, body)"
        @delete-draft="emit('delete-draft', $event)"
        @create-draft="emit('create-draft', $event)"
        @cancel-composer="emit('cancel-composer')"
      />

      <template v-else v-for="line in segment.lines" :key="line.key">
        <div
          :data-diff-line-key="line.key"
          :data-diff-cursor-key="isUnifiedLineFocused(line) ? line.key : undefined"
          :aria-current="isUnifiedLineFocused(line) ? 'true' : undefined"
          class="group flex items-stretch border-l-2 border-l-transparent transition-colors duration-200"
          :class="[
            selectedKeys.has(line.key) ? selectionRowClass(line.key) : 'hover:bg-diff-hover',
            flashLineKey === line.key
              ? 'ring-2 ring-inset ring-terra bg-terra-soft/40'
              : activeMatchKey === line.key
                ? 'ring-1 ring-inset ring-terra bg-terra-soft/30'
                : searchMatchSet.has(line.key)
                  ? 'bg-ochre-soft/20'
                  : '',
            isHoveredUsageLine(line)
              ? 'inset-ring-1 inset-ring-plum-border shadow-[inset_0_0_0_9999px_var(--color-plum-soft)]'
              : '',
            isUnifiedLineFocused(line)
              ? selectedKeys.has(line.key)
                ? 'stroll-diff-cursor-selected'
                : 'stroll-diff-cursor'
              : '',
          ]"
          @mouseenter="emit('line-mouse-enter', line, segment.lines, 0)"
        >
          <span
            class="w-12 shrink-0 cursor-pointer select-none px-2 text-right text-[11px] text-code-gutter-text"
            @mousedown.left="emit('start-line-drag', line)"
          >
            {{ line.oldLineNumber ?? '' }}
          </span>
          <span
            class="w-12 shrink-0 cursor-pointer select-none border-r border-border-muted px-2 text-right text-[11px] text-code-gutter-text"
            @mousedown.left="emit('start-line-drag', line)"
          >
            {{ line.newLineNumber ?? '' }}
          </span>
          <span
            class="w-6 shrink-0 cursor-pointer select-none text-center text-code-gutter-text"
            @mousedown.left="emit('start-line-drag', line)"
          >
            <MessageSquarePlus class="mx-auto mt-1 hidden h-3 w-3 text-terra group-hover:block" />
          </span>
          <pre
            class="flex-1 pr-4 text-ink"
            :class="settings.wrapLines ? 'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'"
            @mouseenter="emit('context-line-mouse-enter', $event, line)"
            @mouseleave="emit('context-line-mouse-leave')"
          ><template
            v-for="(pt, pIdx) in lineTokenParts(line)"
            :key="pIdx"
          ><span
            v-if="pt.ident"
            :data-search-match="'searchMatch' in pt && pt.searchMatch ? '' : undefined"
            :class="[pt.className, searchMatchClass(pt, line.key), 'cursor-help hover:underline hover:decoration-terra hover:decoration-dotted']"
            @mouseenter="emit('ident-mouse-enter', $event, pt.ident, segment.lines, 0, line)"
            @mouseleave="emit('ident-mouse-leave')"
          >{{ pt.text }}</span><span v-else :data-search-match="'searchMatch' in pt && pt.searchMatch ? '' : undefined" :class="[pt.className, searchMatchClass(pt, line.key)]">{{ pt.text }}</span></template></pre>
        </div>

        <DiffInlineComments
          :threads="threadsForLine(line)"
          :drafts="draftsForLine(line)"
          :composer="activeComposer?.key === line.key ? activeComposer : null"
          :editing-draft-id="editingDraftId"
          :draft-edit-error="draftEditError"
          :flash-draft-id="flashDraftId"
          :sticky-unified="true"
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
  </template>

  <!-- Diff Hunk Block -->
  <template v-else>
    <div
      class="sticky left-0 flex w-[100cqw] items-center justify-between gap-2 border-y border-border-muted bg-canvas-subtle px-4 py-1 text-[11px] text-sage-text"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span class="truncate">{{ segment.header }}</span>
        <span
          v-if="equivalence && equivalence.kind !== 'none'"
          data-ast-equiv-badge
          class="inline-flex shrink-0 items-center gap-1 rounded border border-sage-border bg-sage-soft/70 px-1.5 py-0.2 font-sans text-[10px] font-medium text-sage-text"
          :title="equivalence.reason ?? 'Semantically equivalent AST change'"
        >
          <span aria-hidden="true">≈</span>
          <span>{{ equivalence.kind === 'import_order' ? 'Import order' : 'Format-only' }}</span>
        </span>
      </div>
      <button
        v-if="canPreviewMarkdown"
        type="button"
        data-hunk-jump-preview
        class="inline-flex shrink-0 items-center gap-1 rounded border border-sage-border bg-canvas/90 px-2 py-0.5 font-sans text-[10.5px] font-normal text-sage-text transition-colors hover:bg-canvas hover:text-ink"
        title="Jump to matching section in Markdown preview"
        @click="emit('jump-to-preview', segment)"
      >
        <FileText class="h-3 w-3" />
        <span>Jump to preview</span>
      </button>
    </div>

    <DiffSplitPane
      v-if="useSplitView"
      :rows="splitRows"
      :segment-lines="segment.lines"
      :is-gap="false"
      :selected-keys="selectedKeys"
      :selection-row-class="selectionRowClass"
      :is-split-cell-focused="isSplitCellFocused"
      :flash-line-key="flashLineKey"
      :active-match-key="activeMatchKey"
      :search-match-set="searchMatchSet"
      :is-hovered-usage-line="isHoveredUsageLine"
      :line-token-parts="lineTokenParts"
      :inline-change-class="inlineChangeClass"
      :search-match-class="searchMatchClass"
      :diff-line-surface-class="diffLineSurfaceClass"
      :diff-line-sign-class="diffLineSignClass"
      :moved-badge-label="movedBadgeLabel"
      :moved-badge-title="movedBadgeTitle"
      :split-row-threads="splitRowThreads"
      :split-row-drafts="splitRowDrafts"
      :split-row-active-composer="splitRowActiveComposer"
      :editing-draft-id="editingDraftId"
      :draft-edit-error="draftEditError"
      :flash-draft-id="flashDraftId"
      :get-original-lines="getOriginalLines"
      :get-original-code="getOriginalCode"
      @line-mouse-enter="(l, hl, idx) => emit('line-mouse-enter', l, hl, idx)"
      @split-cell-wheel="(e, s) => emit('split-cell-wheel', e, s)"
      @start-line-drag="emit('start-line-drag', $event)"
      @context-line-mouse-enter="(e, l) => emit('context-line-mouse-enter', e, l)"
      @context-line-mouse-leave="emit('context-line-mouse-leave')"
      @ident-mouse-enter="(e, id, hl, idx, l) => emit('ident-mouse-enter', e, id, hl, idx, l)"
      @ident-mouse-leave="emit('ident-mouse-leave')"
      @jump-to-moved-peer="emit('jump-to-moved-peer', $event)"
      @hover-moved-region="emit('hover-moved-region', $event)"
      @start-edit="emit('start-edit', $event)"
      @cancel-edit="emit('cancel-edit')"
      @update-draft="(id, body) => emit('update-draft', id, body)"
      @delete-draft="emit('delete-draft', $event)"
      @create-draft="emit('create-draft', $event)"
      @cancel-composer="emit('cancel-composer')"
    />

    <template v-else v-for="(line, lIdx) in segment.lines" :key="line.key">
      <div
        :data-diff-line-key="line.key"
        :data-diff-cursor-key="isUnifiedLineFocused(line) ? line.key : undefined"
        :aria-current="isUnifiedLineFocused(line) ? 'true' : undefined"
        class="group flex items-stretch border-l-2"
        :class="[
          selectedKeys.has(line.key)
            ? ['border-l-transparent', selectionRowClass(line.key)]
            : diffLineSurfaceClass(line),
          flashLineKey === line.key
            ? 'ring-2 ring-inset ring-terra bg-terra-soft/40'
            : activeMatchKey === line.key
              ? 'ring-1 ring-inset ring-terra bg-terra-soft/30'
              : searchMatchSet.has(line.key)
                ? 'bg-ochre-soft/20'
                : '',
          isHoveredUsageLine(line)
            ? 'inset-ring-1 inset-ring-plum-border shadow-[inset_0_0_0_9999px_var(--color-plum-soft)]'
            : '',
          isUnifiedLineFocused(line)
            ? selectedKeys.has(line.key)
              ? 'stroll-diff-cursor-selected'
              : 'stroll-diff-cursor'
            : '',
        ]"
        @mouseenter="emit('line-mouse-enter', line, segment.lines, lIdx)"
      >
        <span
          class="w-12 shrink-0 cursor-pointer select-none px-2 text-right text-[11px] text-code-gutter-text"
          @mousedown.left="emit('start-line-drag', line)"
        >
          {{ line.oldLineNumber ?? '' }}
        </span>
        <span
          class="w-12 shrink-0 cursor-pointer select-none border-r border-border-muted px-2 text-right text-[11px] text-code-gutter-text"
          @mousedown.left="emit('start-line-drag', line)"
        >
          {{ line.newLineNumber ?? '' }}
        </span>
        <span
          class="w-6 shrink-0 cursor-pointer select-none text-center font-bold"
          :class="diffLineSignClass(line)"
          @mousedown.left="emit('start-line-drag', line)"
        >
          <span class="group-hover:hidden">
            {{ line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ' }}
          </span>
          <MessageSquarePlus class="mx-auto mt-1 hidden h-3 w-3 text-terra group-hover:block" />
        </span>
        <pre
          class="flex-1 pr-4 text-ink"
          :class="settings.wrapLines ? 'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'"
          @mouseenter="emit('context-line-mouse-enter', $event, line)"
          @mouseleave="emit('context-line-mouse-leave')"
        ><template
          v-for="(pt, pIdx) in lineTokenParts(line)"
          :key="pIdx"
        ><span
          v-if="pt.ident"
          :data-search-match="'searchMatch' in pt && pt.searchMatch ? '' : undefined"
          :class="[
            pt.className,
            inlineChangeClass(pt, line.type),
            searchMatchClass(pt, line.key),
            'cursor-help hover:underline hover:decoration-terra hover:decoration-dotted',
          ]"
          @mouseenter="emit('ident-mouse-enter', $event, pt.ident, segment.lines, lIdx, line)"
          @mouseleave="emit('ident-mouse-leave')"
        >{{ pt.text }}</span><span
          v-else
          :data-search-match="'searchMatch' in pt && pt.searchMatch ? '' : undefined"
          :class="[
            pt.className,
            inlineChangeClass(pt, line.type),
            searchMatchClass(pt, line.key),
          ]"
        >{{ pt.text }}</span></template></pre>
        <button
          v-if="line.moved?.isBlockStart && (line.type === 'add' || line.type === 'del')"
          type="button"
          :title="movedBadgeTitle(line)"
          data-moved-badge
          class="my-0.5 ml-2 mr-3 inline-flex shrink-0 items-center gap-1 self-center rounded-full border border-diff-move-badge-border bg-diff-move-badge-bg px-2 py-0.5 font-sans text-[10px] font-medium text-diff-move-text transition-opacity hover:opacity-85"
          @click.stop="emit('jump-to-moved-peer', line.moved)"
          @mouseenter="emit('hover-moved-region', line.moved.moveId)"
          @mouseleave="emit('hover-moved-region', null)"
        >
          <ArrowRightLeft class="h-2.5 w-2.5 shrink-0" />
          <span>{{ movedBadgeLabel(line) }}</span>
        </button>
      </div>

      <DiffInlineComments
        :threads="threadsForLine(line)"
        :drafts="draftsForLine(line)"
        :composer="activeComposer?.key === line.key ? activeComposer : null"
        :editing-draft-id="editingDraftId"
        :draft-edit-error="draftEditError"
        :flash-draft-id="flashDraftId"
        :sticky-unified="true"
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
</template>
