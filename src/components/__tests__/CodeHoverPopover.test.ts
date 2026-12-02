import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, reactive, ssrContextKey } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HoverableSymbols, HoverSymbolInfo } from '@/services/codeContext'
import type { GitBlameInfo } from '@/services/native'
import CodeHoverPopover from '../CodeHoverPopover.vue'
import codeHoverPopoverSource from '../CodeHoverPopover.vue?raw'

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

const ClientCodeHoverPopover = compileClientSFC(
  CodeHoverPopover as Vue.ComponentOptions,
  codeHoverPopoverSource,
  'CodeHoverPopover.vue',
)

interface MockNode {
  type: string
  props: Record<string, unknown>
  text?: string
  parent?: MockNode | null
  children: MockNode[]
  scrollHeight?: number
  offsetHeight?: number
  clientHeight?: number
}

function createMockHost() {
  const body: MockNode = { type: 'body', props: {}, children: [] }
  const root: MockNode = { type: 'root', props: {}, children: [] }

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
      return { type, props: {}, children: [], scrollHeight: 200, offsetHeight: 200, clientHeight: 200 }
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
    querySelector() {
      return body
    },
  })

  return { body, root, createApp }
}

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

function makeInfo(overrides: Partial<HoverSymbolInfo['declaration']> = {}, isSameFile = false): HoverSymbolInfo {
  return {
    declaration: {
      name: 'computeScore',
      kind: 'function',
      path: 'src/score.ts',
      line: 12,
      language: 'typescript',
      docComment: null,
      headSnippet: 'export function computeScore() {\n  return 2\n}',
      baseSnippet: 'export function computeScore() {\n  return 1\n}',
      headTotalLines: 3,
      baseTotalLines: 3,
      baseLine: 12,
      isModifiedInPR: true,
      source: 'pr',
      ...overrides,
    },
    usages: [],
    isSameFile,
  }
}

describe('CodeHoverPopover', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('resets Base (Before) and Peek toggle state when hovering a different symbol, but preserves it on snippet expansion', async () => {
    const { body, root, createApp } = createMockHost()
    const state = reactive<{
      info: HoverSymbolInfo | null
      blame: GitBlameInfo | null
      replacedLines: string[]
      x: number
      y: number
    }>({
      info: makeInfo(),
      blame: null,
      replacedLines: ['const old = 1'],
      x: 100,
      y: 200,
    })

    const Wrapper = defineComponent({
      setup() {
        return () =>
          Vue.h(ClientCodeHoverPopover, {
            info: state.info,
            blame: state.blame,
            replacedLines: state.replacedLines,
            x: state.x,
            y: state.y,
          })
      },
    })

    const app = createApp(Wrapper)
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await nextTick()

    const findButton = (label: string) =>
      findAll(body, (n) => n.type === 'button' && textOf(n).includes(label))[0]

    // Toggle Base (Before) and Peek open
    ;(findButton('Head (After)').props.onClick as () => void)()
    ;(findButton('Replaces 1 removed line').props.onClick as () => void)()
    await nextTick()

    expect(findButton('Base (Before)')).toBeDefined()
    expect(findButton('Hide')).toBeDefined()

    // In-place snippet expansion (same symbol identity and coordinates) preserves showBefore
    state.info = makeInfo({
      headSnippet: 'export function computeScore() {\n  return 2\n  // expanded\n}',
    })
    await nextTick()
    expect(findButton('Base (Before)')).toBeDefined()

    // Moving straight to a different symbol resets both toggles
    state.info = makeInfo({
      name: 'formatScore',
      line: 40,
      headSnippet: 'export function formatScore() { return "2" }',
      baseSnippet: 'export function formatScore() { return "1" }',
    })
    state.replacedLines = ['const prev = 0']
    state.x = 180
    state.y = 260
    await nextTick()

    expect(findButton('Head (After)')).toBeDefined()
    expect(findButton('Peek')).toBeDefined()

    app.unmount()
  })

  it('shows Jump button for same-file PR definitions and emits jumpToFile, while hiding it for repo definitions', async () => {
    const { body, root, createApp } = createMockHost()
    const jumped: Array<{ path: string; line?: number }> = []
    const state = reactive<{ info: HoverSymbolInfo | null }>({
      info: makeInfo({ path: 'src/large.ts', line: 320 }, true),
    })

    const Wrapper = defineComponent({
      setup() {
        return () =>
          Vue.h(ClientCodeHoverPopover, {
            info: state.info,
            blame: null,
            replacedLines: [],
            x: 100,
            y: 200,
            onJumpToFile: (path: string, line?: number) => jumped.push({ path, line }),
          })
      },
    })

    const app = createApp(Wrapper)
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await nextTick()

    const jumpBtn = findAll(body, (n) => n.type === 'button' && textOf(n).includes('Jump'))[0]
    expect(jumpBtn).toBeDefined()
    ;(jumpBtn.props.onClick as () => void)()
    expect(jumped).toEqual([{ path: 'src/large.ts', line: 320 }])

    // Repo-only definitions (not part of the PR tour) still hide Jump
    state.info = makeInfo({ source: 'repo', isModifiedInPR: false, baseSnippet: null }, false)
    await nextTick()
    const repoJumpBtn = findAll(body, (n) => n.type === 'button' && textOf(n).includes('Jump'))[0]
    expect(repoJumpBtn).toBeUndefined()

    app.unmount()
  })

  it('hides breadcrumbs at depth 1 and emits drillDown only on snippet identifier click (not hover)', async () => {
    const { body, root, createApp } = createMockHost()
    const onDrillDown = vi.fn()
    const hoverable: HoverableSymbols = {
      has: (name) => name === 'Order',
    }

    const app = createApp(ClientCodeHoverPopover, {
      info: makeInfo({
        name: 'OrderService',
        kind: 'class',
        path: 'src/services/orderService.ts',
        line: 10,
        headSnippet: 'export class OrderService {\n  getOrder(): Order { ... }\n}',
        baseSnippet: null,
        isModifiedInPR: false,
      }),
      blame: null,
      replacedLines: [],
      x: 100,
      y: 100,
      breadcrumbs: ['OrderService'],
      hoverableSymbols: hoverable,
      onDrillDown,
    })
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await nextTick()

    // Breadcrumb bar hidden when only 1 symbol in stack
    expect(findAll(body, (n) => n.props['data-testid'] === 'hover-breadcrumbs')).toHaveLength(0)

    // Interactive identifier `Order` is rendered in snippet
    const idents = findAll(body, (n) => n.props['data-testid'] === 'hover-snippet-ident')
    expect(idents).toHaveLength(1)
    expect(idents[0]!.props['data-ident']).toBe('Order')
    expect(textOf(idents[0]!)).toBe('Order')

    // Hovering inside the popover snippet does not attach drill-down mouseenter/mouseleave handlers
    expect(idents[0]!.props.onMouseenter).toBeUndefined()
    expect(idents[0]!.props.onMouseleave).toBeUndefined()

    // Click drills down immediately
    ;(idents[0]!.props.onClick as (e: { stopPropagation: () => void }) => void)({
      stopPropagation: () => {},
    })
    expect(onDrillDown).toHaveBeenCalledTimes(1)
    expect(onDrillDown).toHaveBeenCalledWith('Order')

    app.unmount()
  })

  it('renders breadcrumb trail when drilled down and navigates on back or ancestor click', async () => {
    const { body, root, createApp } = createMockHost()
    const onNavigateBreadcrumb = vi.fn()

    const app = createApp(ClientCodeHoverPopover, {
      info: makeInfo({
        name: 'OrderStatus',
        kind: 'type',
        headSnippet: "export type OrderStatus = 'pending' | 'shipped'",
        baseSnippet: null,
        isModifiedInPR: false,
      }),
      blame: null,
      replacedLines: [],
      x: 100,
      y: 100,
      breadcrumbs: ['OrderService', 'Order', 'OrderStatus'],
      hoverableSymbols: { has: () => false },
      onNavigateBreadcrumb,
    })
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await nextTick()

    const bar = findAll(body, (n) => n.props['data-testid'] === 'hover-breadcrumbs')
    expect(bar).toHaveLength(1)

    const ancestorBtns = findAll(body, (n) => n.props['data-testid'] === 'hover-breadcrumb-item')
    expect(ancestorBtns.map(textOf)).toEqual(['OrderService', 'Order'])

    const currentCrumb = findAll(body, (n) => n.props['data-testid'] === 'hover-breadcrumb-current')
    expect(currentCrumb.map(textOf)).toEqual(['OrderStatus'])

    // Clicking back steps to index 1 ('Order')
    const backBtn = findAll(body, (n) => n.props['data-testid'] === 'hover-breadcrumb-back')[0]!
    ;(backBtn.props.onClick as () => void)()
    expect(onNavigateBreadcrumb).toHaveBeenCalledWith(1)

    // Clicking first ancestor jumps to index 0 ('OrderService')
    ;(ancestorBtns[0]!.props.onClick as () => void)()
    expect(onNavigateBreadcrumb).toHaveBeenCalledWith(0)

    app.unmount()
  })

  it('renders cleaned doc comments with stripped delimiters and highlighted @param/@returns tags', async () => {
    const { body, root, createApp } = createMockHost()

    const app = createApp(ClientCodeHoverPopover, {
      info: makeInfo({
        docComment: `/**
 * Consumes a token from the rate limiter.
 * @param endpoint - Target webhook endpoint
 * @returns True when a token was available
 */`,
      }),
      blame: null,
      replacedLines: [],
      x: 100,
      y: 100,
    })
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await nextTick()

    const docBlock = findAll(body, (n) => n.props['data-testid'] === 'hover-doc-comment')
    expect(docBlock).toHaveLength(1)
    expect(textOf(docBlock[0]!)).not.toContain('/**')
    expect(textOf(docBlock[0]!)).not.toContain('*/')

    const summary = findAll(body, (n) => n.props['data-testid'] === 'hover-doc-summary')
    expect(summary).toHaveLength(1)
    expect(textOf(summary[0]!).trim()).toBe('Consumes a token from the rate limiter.')

    const tags = findAll(body, (n) => n.props['data-testid'] === 'hover-doc-tag')
    expect(tags).toHaveLength(2)

    const kinds = findAll(body, (n) => n.props['data-testid'] === 'hover-doc-tag-kind')
    expect(kinds.map((k) => textOf(k).trim())).toEqual(['@param', '@returns'])

    const names = findAll(body, (n) => n.props['data-testid'] === 'hover-doc-tag-name')
    expect(names.map((n) => textOf(n).trim())).toEqual(['endpoint'])

    app.unmount()
  })

  it('omits the doc comment section when a raw docComment has no visible content', async () => {
    const { body, root, createApp } = createMockHost()

    const app = createApp(ClientCodeHoverPopover, {
      info: makeInfo({ docComment: '/**   */' }),
      blame: null,
      replacedLines: [],
      x: 100,
      y: 100,
    })
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await nextTick()

    expect(findAll(body, (n) => n.props['data-testid'] === 'hover-doc-comment')).toHaveLength(0)
    app.unmount()
  })

  it('syntax-highlights Vue script declaration snippets without <script> tags', async () => {
    const { body, root, createApp } = createMockHost()

    const app = createApp(ClientCodeHoverPopover, {
      info: makeInfo({
        name: 'saveLimit',
        path: 'src/components/WebhookEndpointCard.vue',
        language: 'vue',
        headSnippet: "function saveLimit() {\n  emit('update:rateLimit', Math.max(1, rateLimit.value))\n}",
      }),
      blame: null,
      replacedLines: [],
      x: 100,
      y: 100,
    })
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await nextTick()

    const keywordSpan = findAll(
      body,
      (n) => n.type === 'span' && textOf(n) === 'function' && Boolean(n.props.class),
    )
    expect(keywordSpan.length).toBeGreaterThan(0)
    app.unmount()
  })
})
