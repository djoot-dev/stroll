<script setup lang="ts">
import { Pencil, Trash2 } from '@lucide/vue'
import type { ActiveInlineComposer } from '@/composables/useInlineComments'
import type { DiffSide, DraftComment, ReviewThread } from '@/types/pr'
import CommentComposer from './CommentComposer.vue'
import MarkdownContent from './MarkdownContent.vue'
import ReviewThreadCard from './ReviewThreadCard.vue'

defineProps<{
  threads: ReviewThread[]
  drafts: DraftComment[]
  composer: ActiveInlineComposer | null
  editingDraftId: string | null
  draftEditError: string | null
  flashDraftId: string | null
  stickyUnified?: boolean
  getOriginalLines: (line: number, side: DiffSide, startLine?: number) => string[] | undefined
  getOriginalCode: (line: number, side: DiffSide, startLine?: number) => string | undefined
}>()

const emit = defineEmits<{
  'start-edit': [id: string]
  'cancel-edit': []
  'update-draft': [id: string, body: string]
  'delete-draft': [id: string]
  'create-draft': [body: string]
  'cancel-composer': []
}>()
</script>

<template>
  <!-- Existing GitHub Review Threads -->
  <div
    v-for="thread in threads"
    :key="thread.id"
    :class="stickyUnified ? 'sticky left-0 w-[100cqw]' : 'w-full'"
  >
    <ReviewThreadCard :thread="thread" />
  </div>

  <!-- Local Pending Draft Comments -->
  <div
    v-for="draft in drafts"
    :key="draft.id"
    class="py-1.5"
    :class="stickyUnified ? 'sticky left-0 w-[100cqw]' : 'w-full'"
    :data-draft-id="draft.id"
  >
    <template v-if="editingDraftId === draft.id">
      <CommentComposer
        :line="draft.line"
        :side="draft.side"
        :start-line="draft.startLine"
        :start-side="draft.startSide"
        :original-code="getOriginalCode(draft.line, draft.side, draft.startLine)"
        :initial-body="draft.body"
        @submit="(body) => emit('update-draft', draft.id, body)"
        @cancel="emit('cancel-edit')"
      />
      <p v-if="draftEditError" class="mx-3 font-sans text-[11px] text-crimson-text">
        {{ draftEditError }}
      </p>
    </template>
    <div
      v-else
      class="animate-pop-in mx-3 rounded-xl border border-ochre-border bg-ochre-soft p-3 font-sans transition-shadow"
      :class="flashDraftId === draft.id ? 'ring-2 ring-ochre-text' : ''"
    >
      <div class="flex items-center justify-between gap-2 text-[11px]">
        <span class="min-w-0 truncate font-semibold text-ochre-text">
          Pending Draft ({{
            draft.startLine && draft.startLine !== draft.line
              ? `Lines ${draft.startLine}–${draft.line}`
              : `Line ${draft.line}`
          }} · {{ draft.side === 'LEFT' ? 'Base' : 'Head' }})
        </span>
        <div class="flex shrink-0 items-center gap-3 whitespace-nowrap">
          <button
            class="inline-flex items-center gap-1 text-ink-muted hover:text-ink"
            title="Edit draft"
            @click.stop="emit('start-edit', draft.id)"
          >
            <Pencil class="h-3 w-3" />
            <span>Edit</span>
          </button>
          <button
            class="inline-flex items-center gap-1 text-ink-muted hover:text-crimson-text"
            title="Delete draft"
            @click.stop="emit('delete-draft', draft.id)"
          >
            <Trash2 class="h-3 w-3" />
            <span>Discard</span>
          </button>
        </div>
      </div>
      <MarkdownContent
        :content="draft.body"
        :original-lines="getOriginalLines(draft.line, draft.side, draft.startLine)"
        class="mt-1 text-xs leading-relaxed text-ink"
      />
    </div>
  </div>

  <!-- Inline Comment Composer -->
  <div
    v-if="composer"
    :class="stickyUnified ? 'sticky left-0 w-[100cqw]' : 'w-full'"
  >
    <CommentComposer
      :line="composer.line"
      :side="composer.side"
      :start-line="composer.startLine"
      :start-side="composer.startSide"
      :original-code="getOriginalCode(composer.line, composer.side, composer.startLine)"
      @submit="(body) => emit('create-draft', body)"
      @cancel="emit('cancel-composer')"
    />
  </div>
</template>
