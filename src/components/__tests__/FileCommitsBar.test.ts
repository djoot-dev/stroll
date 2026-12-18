import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ssrContextKey } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import FileCommitsBar from '../FileCommitsBar.vue'
import fileCommitsBarSource from '../FileCommitsBar.vue?raw'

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

const ClientFileCommitsBar = compileClientSFC(
  FileCommitsBar as Vue.ComponentOptions,
  fileCommitsBarSource,
  'FileCommitsBar.vue',
)

interface MockNode {
  type: string
  props: Record<string, unknown>
  children: (MockNode | string)[]
  parent?: MockNode | null
}

const { createApp } = createRenderer<MockNode, MockNode>({
  createElement: (type) => ({ type, props: {}, children: [], parent: null }),
  createText: (text) => ({ type: '#text', props: { text }, children: [], parent: null }),
  createComment: (text) => ({ type: '#comment', props: { text }, children: [], parent: null }),
  setText: (node, text) => {
    node.props.text = text
  },
  setElementText: (node, text) => {
    node.children = [text]
  },
  insert: (child, parent) => {
    if (!parent) return
    child.parent = parent
    parent.children.push(child)
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((c) => c !== child)
    }
    child.parent = null
    child.children = []
  },
  patchProp: (el, key, _prev, next) => {
    el.props[key] = next
  },
  parentNode: (node) => node.parent ?? null,
  nextSibling: () => null,
  querySelector: () => null,
  setScopeId: () => {},
  cloneNode: (n) => ({ ...n, props: { ...n.props }, children: [...n.children] }),
  insertStaticContent: (c) => {
    const n: MockNode = { type: '#static', props: { text: c }, children: [] }
    return [n, n]
  },
})

function findAll(node: MockNode, pred: (n: MockNode) => boolean): MockNode[] {
  const out: MockNode[] = []
  if (pred(node)) out.push(node)
  for (const child of node.children) {
    if (typeof child !== 'string') out.push(...findAll(child, pred))
  }
  return out
}

function textOf(node: MockNode | string): string {
  if (typeof node === 'string') return node
  if (node.type === '#text') return String(node.props.text ?? '')
  return node.children.map(textOf).join('')
}

describe('FileCommitsBar', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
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

  it('filters out merge/rebase noise commits and avoids raw commit-by-commit Filter tour buttons', async () => {
    const review = useReviewStore()
    await review.loadMockPR()

    const path = 'src/types/webhook.ts'
    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientFileCommitsBar, { path, stepIndex: 0 })
    app.provide(ssrContextKey, {})
    app.mount(root)
    await nextTick()

    review.fileCommits[path] = [
      {
        oid: 'merge999',
        shortOid: 'merge999',
        messageHeadline: "Merge branch 'main' into feat/webhooks",
        messageBody: '',
        authorName: 'Author',
        committedDate: '2026-11-19T10:00:00Z',
        isMerge: true,
      },
      {
        oid: 'e4f5a6b',
        shortOid: 'e4f5a6b',
        messageHeadline: 'feat: add EndpointRateLimiter',
        messageBody: '',
        authorName: 'Elena Rostova',
        committedDate: '2026-11-18T09:30:00Z',
        isMerge: false,
      },
    ]
    await nextTick()

    expect(textOf(root)).toContain('1 noise filtered')
    expect(textOf(root)).not.toContain("Merge branch 'main'")

    const toggle = findAll(root, (n) => n.props['data-testid'] === 'delta-summary-toggle')[0]!
    ;(toggle.props.onClick as () => void)()
    await nextTick()

    const rows = findAll(root, (n) => n.props['data-testid'] === 'material-commit-row')
    expect(rows).toHaveLength(1)
    expect(textOf(rows[0]!)).toContain('EndpointRateLimiter')
    expect(textOf(root)).not.toContain('Filter tour')

    app.unmount()
  })

  it('displays material delta since last submitted review and toggles since-last-review filter', async () => {
    const review = useReviewStore()
    const auth = useAuthStore()
    await review.loadMockPR()
    auth.viewer = { login: 'marcus-chen', avatarUrl: '' }

    // Simulate a prior submitted review before headRefOid
    review.pr!.commits.push({
      oid: 'new1234',
      shortOid: 'new1234',
      messageHeadline: 'fix: tighten rate limiter bounds',
      authorName: 'Elena Rostova',
      committedDate: '2026-11-18T12:00:00Z',
    })
    review.pr!.headRefOid = 'new1234'

    const path = review.pr!.files[review.pr!.files.length - 1]!.path
    review.fileCommits[path] = [
      {
        oid: 'new1234',
        shortOid: 'new1234',
        messageHeadline: 'fix: tighten rate limiter bounds',
        messageBody: '',
        authorName: 'Elena Rostova',
        committedDate: '2026-11-18T12:00:00Z',
        isMerge: false,
      },
    ]

    const setFilterSpy = vi.spyOn(review, 'setCommitFilter').mockResolvedValue()

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientFileCommitsBar, { path, stepIndex: 0 })
    app.provide(ssrContextKey, {})
    app.mount(root)
    await nextTick()
    await nextTick()

    expect(textOf(root)).toContain('Delta since review:')

    const deltaBtn = findAll(root, (n) => n.props['data-testid'] === 'delta-filter-toggle')[0]!
    ;(deltaBtn.props.onClick as () => void)()
    expect(setFilterSpy).toHaveBeenCalledWith('since-last-review')

    app.unmount()
  })
})
