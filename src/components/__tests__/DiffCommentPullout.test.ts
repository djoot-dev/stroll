import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ssrContextKey } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import type { DraftComment, ReviewThread } from '@/types/pr'
import CommentEditForm from '../CommentEditForm.vue'
import commentEditFormSource from '../CommentEditForm.vue?raw'
import ConfirmDeleteButton from '../ConfirmDeleteButton.vue'
import confirmDeleteButtonSource from '../ConfirmDeleteButton.vue?raw'
import DiffCommentPullout from '../DiffCommentPullout.vue'
import diffCommentPulloutSource from '../DiffCommentPullout.vue?raw'

function compileClientSFC(
  sfc: Vue.ComponentOptions,
  source: string,
  filename: string,
  extraBindings: Record<string, unknown> = {},
) {
  const { descriptor } = parse(source, { filename })
  const script = compileScript(descriptor, { id: filename })
  const tpl = compileTemplate({
    source: descriptor.template!.content,
    filename,
    id: filename,
    compilerOptions: {
      mode: 'function',
      bindingMetadata: script.bindings,
      expressionPlugins: ['typescript'],
    },
  })
  const jsCode = ts.transpileModule(tpl.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const renderFn = new Function('Vue', jsCode)(Vue) as Vue.RenderFunction
  const ssrSetup = sfc.setup!
  return defineComponent({
    name: filename.replace('.vue', ''),
    props: sfc.props,
    emits: sfc.emits,
    setup(props: Record<string, unknown>, ctx: Vue.SetupContext) {
      const bindings = ssrSetup(props, ctx) as Record<string, unknown>
      return {
        ...LucideIcons,
        ...bindings,
        ...extraBindings,
      }
    },
    render: renderFn,
  })
}

const StubMarkdownContent = defineComponent({
  name: 'MarkdownContent',
  props: ['content', 'originalLines'],
  template: '<div class="md-stub">{{ content }}</div>',
})

const StubMarkdownEditor = defineComponent({
  name: 'MarkdownEditor',
  props: ['modelValue', 'rows', 'autofocus'],
  emits: ['update:modelValue', 'submit', 'cancel'],
  template: '<div><slot name="footer" /></div>',
})

const ClientCommentEditForm = compileClientSFC(
  CommentEditForm as Vue.ComponentOptions,
  commentEditFormSource,
  'CommentEditForm.vue',
  { MarkdownEditor: StubMarkdownEditor },
)

const ClientConfirmDeleteButton = compileClientSFC(
  ConfirmDeleteButton as Vue.ComponentOptions,
  confirmDeleteButtonSource,
  'ConfirmDeleteButton.vue',
)

const ClientDiffCommentPullout = compileClientSFC(
  DiffCommentPullout as Vue.ComponentOptions,
  diffCommentPulloutSource,
  'DiffCommentPullout.vue',
  {
    CommentEditForm: ClientCommentEditForm,
    ConfirmDeleteButton: ClientConfirmDeleteButton,
    MarkdownContent: StubMarkdownContent,
  },
)

interface MockNode {
  type: string
  props: Record<string, unknown>
  text?: string
  parent?: MockNode | null
  children: MockNode[]
}

const { createApp } = createRenderer<MockNode, MockNode>({
  patchProp(el, key, _prevValue, nextValue) {
    if (nextValue === undefined || nextValue === null) {
      delete el.props[key]
    } else {
      el.props[key] = nextValue
    }
  },
  insert(el, parent, anchor) {
    if (el.parent) {
      const prevIdx = el.parent.children.indexOf(el)
      if (prevIdx >= 0) el.parent.children.splice(prevIdx, 1)
    }
    el.parent = parent
    if (anchor) {
      const idx = parent.children.indexOf(anchor)
      if (idx >= 0) {
        parent.children.splice(idx, 0, el)
        return
      }
    }
    parent.children.push(el)
  },
  remove(el) {
    if (!el.parent) return
    const idx = el.parent.children.indexOf(el)
    if (idx >= 0) el.parent.children.splice(idx, 1)
    el.parent = null
  },
  createElement(type) {
    return { type, props: {}, children: [] }
  },
  createText(text) {
    return { type: '#text', props: {}, text, children: [] }
  },
  createComment(text) {
    return { type: '#comment', props: {}, text, children: [] }
  },
  setText(node, text) {
    node.text = text
  },
  setElementText(el, text) {
    el.children = [{ type: '#text', props: {}, text, parent: el, children: [] }]
  },
  parentNode(node) {
    return node.parent ?? null
  },
  nextSibling(node) {
    if (!node.parent) return null
    const idx = node.parent.children.indexOf(node)
    return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null
  },
})

function findAll(root: MockNode, predicate: (node: MockNode) => boolean): MockNode[] {
  const out: MockNode[] = []
  const visit = (node: MockNode) => {
    if (predicate(node)) out.push(node)
    for (const child of node.children) visit(child)
  }
  visit(root)
  return out
}

function textOf(node: MockNode): string {
  if (node.type === '#text') return node.text ?? ''
  return node.children.map(textOf).join('')
}

function makeThread(overrides: Partial<ReviewThread> = {}): ReviewThread {
  return {
    id: 't1',
    path: 'src/foo.ts',
    subjectType: 'LINE',
    line: 12,
    side: 'RIGHT',
    isResolved: false,
    isOutdated: false,
    comments: [
      {
        id: 'c1',
        author: { login: 'alice', avatarUrl: '' },
        body: 'Looks good, small nit.',
        createdAt: '2026-11-30T10:00:00Z',
      },
    ],
    ...overrides,
  }
}

function makeDraft(overrides: Partial<DraftComment> = {}): DraftComment {
  return {
    id: 'd1',
    prKey: 'owner/repo#1',
    path: 'src/foo.ts',
    subjectType: 'LINE',
    line: 20,
    side: 'RIGHT',
    body: 'Consider extracting helper',
    createdAt: '2026-11-30T10:05:00Z',
    ...overrides,
  }
}

describe('DiffCommentPullout', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
    })
  })

  it('orders file-level items first, filters by All/Unresolved/Drafts, and disables jump on unreachable outdated threads', async () => {
    const root: MockNode = { type: 'root', props: {}, children: [] }
    const threads = [
      makeThread({ id: 't-resolved', line: 30, isResolved: true }),
      makeThread({ id: 't-outdated', line: 99, isOutdated: true }),
      makeThread({ id: 't-file', subjectType: 'FILE', line: 0 }),
    ]
    const drafts = [makeDraft({ id: 'd-line', line: 15 })]

    const app = createApp(ClientDiffCommentPullout, {
      open: true,
      filePath: 'src/foo.ts',
      threads,
      drafts,
      isLineReachable: (line: number) => line !== 99,
      isOverlay: false,
      panelTop: 50,
      panelHeight: 700,
    })
    app.provide(ssrContextKey, {})
    app.mount(root)
    await nextTick()

    const aside = findAll(root, (n) => n.props['data-testid'] === 'comment-pullout')[0]
    expect(aside).toBeTruthy()
    expect(aside!.props['data-layout-mode']).toBe('docked')

    // All: 3 threads + 1 draft = 4 items
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-item')).toHaveLength(3)
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-draft-item')).toHaveLength(1)

    // Outdated unreachable thread has disabled jump badge
    const disabledJumps = findAll(root, (n) => n.props['data-testid'] === 'pullout-jump-disabled')
    expect(disabledJumps).toHaveLength(1)
    expect(textOf(disabledJumps[0]!)).toContain('L99')

    // Filter to Unresolved -> hides resolved thread (2 threads + 1 draft)
    const unresolvedBtn = findAll(root, (n) => n.props['data-testid'] === 'pullout-filter-unresolved')[0]!
    ;(unresolvedBtn.props.onClick as () => void)()
    await nextTick()
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-item')).toHaveLength(2)
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-draft-item')).toHaveLength(1)

    // Filter to Drafts -> only 1 draft
    const draftsBtn = findAll(root, (n) => n.props['data-testid'] === 'pullout-filter-drafts')[0]!
    ;(draftsBtn.props.onClick as () => void)()
    await nextTick()
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-item')).toHaveLength(0)
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-draft-item')).toHaveLength(1)

    app.unmount()
  })

  it('emits jumpToLine and jumpToFileComments and supports discarding drafts and deleting own comments', async () => {
    const review = useReviewStore()
    const auth = useAuthStore()
    auth.viewer = { login: 'alice', avatarUrl: '' }
    review.loadMockPR()

    const deleteDraftSpy = vi.spyOn(review, 'deleteDraftComment').mockResolvedValue(undefined)
    const deleteCommentSpy = vi.spyOn(review, 'deleteReviewComment').mockResolvedValue(undefined)
    const onJumpToLine = vi.fn()
    const onJumpToFileComments = vi.fn()

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientDiffCommentPullout, {
      open: true,
      filePath: 'src/foo.ts',
      threads: [makeThread({ id: 't1', line: 12, side: 'RIGHT' })],
      drafts: [makeDraft({ id: 'd1', subjectType: 'FILE', line: 0 })],
      isLineReachable: () => true,
      isOverlay: true,
      panelTop: 0,
      panelHeight: 0,
      onJumpToLine,
      onJumpToFileComments,
    })
    app.provide(ssrContextKey, {})
    app.mount(root)
    await nextTick()

    const aside = findAll(root, (n) => n.props['data-testid'] === 'comment-pullout')[0]!
    expect(aside.props['data-layout-mode']).toBe('overlay')

    // Jump to file comments on file-level draft, and jump to line on thread
    const jumpBtns = findAll(root, (n) => n.props['data-testid'] === 'pullout-jump-btn')
    expect(jumpBtns).toHaveLength(2)
    ;(jumpBtns[0]!.props.onClick as () => void)()
    expect(onJumpToFileComments).toHaveBeenCalledTimes(1)
    ;(jumpBtns[1]!.props.onClick as () => void)()
    expect(onJumpToLine).toHaveBeenCalledWith(12, 'RIGHT')

    // Discard draft via ConfirmDeleteButton (click Trash -> Confirm)
    const discardBtn = findAll(root, (n) => n.props['aria-label'] === 'Discard draft')[0]!
    ;(discardBtn.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} })
    await nextTick()
    const confirmBtns = findAll(root, (n) => n.type === 'button' && textOf(n).trim() === 'Confirm')
    expect(confirmBtns.length).toBeGreaterThan(0)
    ;(confirmBtns[0]!.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} })
    await nextTick()
    expect(deleteDraftSpy).toHaveBeenCalledWith('d1')

    // Delete own thread comment via ConfirmDeleteButton
    const deleteBtn = findAll(root, (n) => n.props['aria-label'] === 'Delete comment')[0]!
    ;(deleteBtn.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} })
    await nextTick()
    const confirmDeleteBtn = findAll(root, (n) => n.type === 'button' && textOf(n).trim() === 'Confirm')[0]!
    ;(confirmDeleteBtn.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} })
    await nextTick()
    expect(deleteCommentSpy).toHaveBeenCalledWith('t1', 'c1')

    app.unmount()
  })

  it('switches to All PR scope, groups threads by file, highlights current file, and jumps across files', async () => {
    const review = useReviewStore()
    await review.loadMockPR()
    const currentPath = 'src/services/rateLimiter.ts'
    const goToThreadSpy = vi.spyOn(review, 'goToThread')

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientDiffCommentPullout, {
      open: true,
      filePath: currentPath,
      threads: review.pr!.threads.filter((t) => t.path === currentPath),
      drafts: [],
      isLineReachable: () => true,
      isOverlay: false,
      panelTop: 50,
      panelHeight: 700,
    })
    app.provide(ssrContextKey, {})
    app.mount(root)
    await nextTick()

    // Starts in 'file' scope: only 1 thread on rateLimiter.ts
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-item')).toHaveLength(1)

    // Switch to 'All PR' scope
    const prScopeBtn = findAll(root, (n) => n.props['data-testid'] === 'pullout-scope-pr')[0]!
    ;(prScopeBtn.props.onClick as () => void)()
    await nextTick()

    expect(review.commentPulloutScope).toBe('pr')
    const groups = findAll(root, (n) => n.props['data-testid'] === 'pullout-file-group')
    expect(groups).toHaveLength(3)
    expect(groups.some((g) => g.props['data-current-file'] === 'true')).toBe(true)

    // Orphaned file thread has a disabled jump badge
    const disabledJumps = findAll(root, (n) => n.props['data-testid'] === 'pullout-jump-disabled')
    expect(disabledJumps).toHaveLength(1)

    // Clicking jump on the docs/webhooks.md thread (first in tour order) calls review.goToThread
    const jumpBtns = findAll(root, (n) => n.props['data-testid'] === 'pullout-jump-btn')
    expect(jumpBtns).toHaveLength(2)
    ;(jumpBtns[0]!.props.onClick as () => void)()
    expect(goToThreadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'thread-mock-docs', path: 'docs/webhooks.md' }),
    )

    app.unmount()
  })

  it('keeps already-resolved threads collapsed by default and allows toggling them open', async () => {
    const root: MockNode = { type: 'root', props: {}, children: [] }
    const threads = [
      makeThread({ id: 't-resolved', line: 30, isResolved: true }),
      makeThread({ id: 't-open', line: 45, isResolved: false }),
    ]

    const app = createApp(ClientDiffCommentPullout, {
      open: true,
      filePath: 'src/foo.ts',
      threads,
      drafts: [],
      isLineReachable: () => true,
      isOverlay: false,
      panelTop: 50,
      panelHeight: 700,
    })
    app.provide(ssrContextKey, {})
    app.mount(root)
    await nextTick()

    // Resolved thread renders collapsed preview instead of body; open thread renders body
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-collapsed-preview')).toHaveLength(1)
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-body')).toHaveLength(1)

    // Clicking the collapse toggle expands the resolved thread
    const toggleBtn = findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-collapse-toggle')[0]!
    ;(toggleBtn.props.onClick as () => void)()
    await nextTick()

    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-collapsed-preview')).toHaveLength(0)
    expect(findAll(root, (n) => n.props['data-testid'] === 'pullout-thread-body')).toHaveLength(2)

    app.unmount()
  })
})
