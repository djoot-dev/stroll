import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ssrContextKey } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import type { PRSummary } from '@/types/pr'
import InboxPeekDrawer from '../InboxPeekDrawer.vue'
import inboxPeekSource from '../InboxPeekDrawer.vue?raw'

function compileClientSFC(
  sfc: Vue.ComponentOptions,
  source: string,
  filename: string,
) {
  const { descriptor } = parse(source, { filename })
  const script = compileScript(descriptor, { id: filename })
  const tpl = compileTemplate({
    source: descriptor.template!.content,
    filename,
    id: filename,
    compilerOptions: {
      mode: 'function',
      hoistStatic: false,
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
      }
    },
    render: renderFn,
  })
}

interface MockNode {
  type: string
  props: Record<string, unknown>
  text?: string
  value?: string
  parent?: MockNode | null
  children: MockNode[]
  classList?: { add: () => void; remove: () => void }
  addEventListener?: () => void
  removeEventListener?: () => void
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
    if (el.parent) {
      const idx = el.parent.children.indexOf(el)
      if (idx >= 0) el.parent.children.splice(idx, 1)
      el.parent = null
    }
  },
  createElement(type) {
    return {
      type,
      props: {},
      value: '',
      parent: null,
      children: [],
      ownerDocument: { body: { offsetHeight: 0 } },
      classList: { add: () => {}, remove: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
    }
  },
  createText(text) {
    return { type: '#text', props: {}, text, parent: null, children: [] }
  },
  createComment(text) {
    return { type: '#comment', props: {}, text, parent: null, children: [] }
  },
  setText(node, text) {
    node.text = text
  },
  setElementText(node, text) {
    node.children = text ? [{ type: '#text', props: {}, text, parent: node, children: [] }] : []
  },
  parentNode: (node) => node.parent ?? null,
  nextSibling: (node) => {
    const siblings = node.parent?.children
    if (!siblings) return null
    const idx = siblings.indexOf(node)
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null
  },
})

function collectText(node: MockNode): string {
  if (node.type === '#text') return node.text ?? ''
  return node.children.map(collectText).join('')
}

function findNodes(root: MockNode, predicate: (node: MockNode) => boolean): MockNode[] {
  const out: MockNode[] = []
  if (predicate(root)) out.push(root)
  for (const child of root.children) {
    out.push(...findNodes(child, predicate))
  }
  return out
}

function createMemoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
    clear: () => {
      data.clear()
    },
  }
}

function makeSummary(overrides: Partial<PRSummary> = {}): PRSummary {
  return {
    id: 'pr-1',
    owner: 'acme',
    repo: 'stroll',
    number: 101,
    title: 'Add peek inbox triage badges',
    url: 'https://github.com/acme/stroll/pull/101',
    author: { login: 'alice', avatarUrl: '' },
    updatedAt: '2026-12-04T20:00:00Z',
    additions: 42,
    deletions: 11,
    changedFiles: 6,
    isDraft: false,
    reviewDecision: null,
    ciState: null,
    totalCommentsCount: 0,
    baseRefName: 'main',
    headRefName: 'feat/peek-badges',
    isCrossRepository: false,
    ...overrides,
  }
}

const ClientInboxPeekDrawer = compileClientSFC(
  InboxPeekDrawer as Vue.ComponentOptions,
  inboxPeekSource,
  'InboxPeekDrawer.vue',
)

describe('InboxPeekDrawer triage badges and local progress pills', () => {
  let unmountApp: (() => void) | null = null

  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
  })

  afterEach(() => {
    unmountApp?.()
    unmountApp = null
    vi.unstubAllGlobals()
  })

  async function mountDrawer(
    prs: PRSummary[],
    storageSeed: Record<string, unknown> = {},
  ) {
    for (const [k, v] of Object.entries(storageSeed)) {
      localStorage.setItem(`stroll_${k}`, JSON.stringify(v))
    }
    const pinia = createPinia()
    setActivePinia(pinia)

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'
    auth.viewer = { login: 'viewer', avatarUrl: '' }
    auth.requestedPRs = prs

    const review = useReviewStore()
    review.inboxPeekOpen = true

    const root: MockNode = { type: 'div', props: {}, parent: null, children: [] }
    const app = createApp(ClientInboxPeekDrawer)
    app.provide(ssrContextKey, {})
    app.use(pinia)
    app.mount(root)
    unmountApp = () => app.unmount()

    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
    return root
  }

  it('renders triage badges (Draft, review decision, CI status, comments, stack)', async () => {
    const root = await mountDrawer([
      makeSummary({
        id: 'pr-1',
        number: 101,
        isDraft: true,
        reviewDecision: 'CHANGES_REQUESTED',
        ciState: 'FAILURE',
        totalCommentsCount: 7,
        baseRefName: 'main',
        headRefName: 'feat/stack-1',
      }),
      makeSummary({
        id: 'pr-2',
        number: 102,
        author: { login: 'viewer', avatarUrl: '' },
        reviewDecision: 'REVIEW_REQUIRED',
        ciState: 'SUCCESS',
        totalCommentsCount: 0,
        baseRefName: 'feat/stack-1',
        headRefName: 'feat/stack-2',
      }),
    ])

    const text = collectText(root)
    expect(text).toContain('Draft')
    expect(text).toContain('Changes requested')
    expect(text).toContain('Awaiting review')
    expect(text).toContain('7')
    expect(text).toContain('stack 1/2')
    expect(text).toContain('stack 2/2')

    const ciFailNode = findNodes(root, (n) => n.props.title === 'CI checks failing')
    const ciPassNode = findNodes(root, (n) => n.props.title === 'CI checks passing')
    expect(ciFailNode.length).toBe(1)
    expect(ciPassNode.length).toBe(1)
  })

  it('renders separate local progress pills alongside resume position and shows Not started when empty', async () => {
    const root = await mountDrawer(
      [
        makeSummary({ id: 'pr-1', number: 101, changedFiles: 6 }),
        makeSummary({ id: 'pr-2', number: 102, changedFiles: 3 }),
      ],
      {
        draft_comments: {
          'acme/stroll#101': [
            { id: 'd1', body: 'nit 1' },
            { id: 'd2', body: 'nit 2' },
          ],
        },
        viewed_files: {
          'acme/stroll#101': {
            'src/a.ts': true,
            'src/b.ts': true,
            'src/c.ts': true,
          },
        },
        pr_reading_positions: {
          'acme/stroll#101': {
            activeView: 'step',
            filePath: 'src/services/inbox.ts',
            stepIndex: 1,
            totalSteps: 6,
            updatedAt: '2026-12-04T20:00:00Z',
          },
        },
      },
    )

    const text = collectText(root)
    expect(text).toContain('2 drafts')
    expect(text).toContain('3/6 files reviewed')
    expect(text).toContain('Step 2/6 · inbox.ts')
    expect(text).toContain('Not started')
  })

  it('shows Connect GitHub in the unauthenticated empty state without a duplicate Load PR button', async () => {
    const root = await mountDrawer([])
    const auth = useAuthStore()
    auth.pat = ''
    auth.viewer = null
    await nextTick()

    const buttons = findNodes(root, (n) => n.type === 'button')
    const loadButtons = buttons.filter((b) => collectText(b).includes('Load PR'))
    expect(loadButtons.length).toBe(1)

    const connectBtn = buttons.find((b) => collectText(b).includes('Connect GitHub'))
    expect(connectBtn).toBeDefined()

    const settings = useSettingsStore()
    const review = useReviewStore()
    ;(connectBtn!.props.onClick as () => void)()

    expect(settings.isOpen).toBe(true)
    expect(settings.activeSection).toBe('github')
    expect(review.inboxPeekOpen).toBe(false)
    review.inboxPeekOpen = true
  })
})
