import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ssrContextKey } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nativeService from '@/services/native'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import { useSettingsStore } from '@/stores/settings'
import type { PRSummary } from '@/types/pr'
import OnboardingView from '../OnboardingView.vue'
import onboardingSource from '../OnboardingView.vue?raw'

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

const ClientOnboardingView = compileClientSFC(
  OnboardingView as Vue.ComponentOptions,
  onboardingSource,
  'OnboardingView.vue',
)

interface VNodeStub {
  tag: string
  props: Record<string, unknown>
  children: Array<VNodeStub | string>
  parent?: VNodeStub | null
  text?: string
  value?: string
  classList?: { add: () => void; remove: () => void }
  addEventListener?: () => void
  removeEventListener?: () => void
}

function createHostRenderer() {
  const root: VNodeStub = { tag: 'root', props: {}, children: [], parent: null }

  const renderer = createRenderer<VNodeStub, VNodeStub>({
    createElement(tag) {
      return {
        tag,
        props: {},
        children: [],
        parent: null,
        value: '',
        classList: { add: () => {}, remove: () => {} },
        addEventListener: () => {},
        removeEventListener: () => {},
        getRootNode: () => root,
      }
    },
    createText(text) {
      return { tag: '#text', props: {}, children: [], parent: null, text }
    },
    createComment(text) {
      return { tag: '#comment', props: {}, children: [], parent: null, text }
    },
    setText(node, text) {
      node.text = text
    },
    setElementText(node, text) {
      node.children = text ? [text] : []
    },
    patchProp(el, key, _prevValue, nextValue) {
      if (nextValue === undefined || nextValue === null) {
        delete el.props[key]
      } else {
        el.props[key] = nextValue
      }
    },
    insert(child, parent, anchor) {
      if (child.parent) {
        const prevIdx = child.parent.children.indexOf(child)
        if (prevIdx >= 0) child.parent.children.splice(prevIdx, 1)
      }
      child.parent = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      if (idx >= 0) {
        parent.children.splice(idx, 0, child)
      } else {
        parent.children.push(child)
      }
    },
    remove(child) {
      if (child.parent) {
        const idx = child.parent.children.indexOf(child)
        if (idx >= 0) child.parent.children.splice(idx, 1)
        child.parent = null
      }
    },
    parentNode(node) {
      return node.parent ?? null
    },
    nextSibling(node) {
      if (!node.parent) return null
      const idx = node.parent.children.indexOf(node)
      if (idx < 0 || idx + 1 >= node.parent.children.length) return null
      const next = node.parent.children[idx + 1]
      return typeof next === 'string' ? null : next
    },
  })

  return { root, renderer }
}

function nodeText(node: VNodeStub | string): string {
  if (typeof node === 'string') return node
  if (node.tag === '#text') return node.text ?? ''
  if (node.tag === '#comment') return ''
  return node.children.map(nodeText).join(' ')
}

function findNodes(
  node: VNodeStub,
  predicate: (n: VNodeStub) => boolean,
): VNodeStub[] {
  const out: VNodeStub[] = []
  if (predicate(node)) out.push(node)
  for (const child of node.children) {
    if (typeof child !== 'string') {
      out.push(...findNodes(child, predicate))
    }
  }
  return out
}

function findButton(root: VNodeStub, labelSubstring: string): VNodeStub | undefined {
  return findNodes(root, (n) => n.tag === 'button' && nodeText(n).includes(labelSubstring))[0]
}

async function flushUi() {
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

function makePRSummary(owner: string, repo: string, number: number): PRSummary {
  return {
    id: `${owner}/${repo}#${number}`,
    number,
    title: `PR #${number}`,
    url: `https://github.com/${owner}/${repo}/pull/${number}`,
    owner,
    repo,
    author: { login: 'alice', avatarUrl: '' },
    headRefName: `feat/pr-${number}`,
    baseRefName: 'main',
    updatedAt: '2026-01-02T00:00:00Z',
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    isDraft: false,
    reviewDecision: null,
    ciState: null,
    totalCommentsCount: 0,
    isCrossRepository: false,
  }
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

describe('OnboardingView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('localStorage', createMemoryStorage())
    vi.stubGlobal('Document', class {})
    vi.stubGlobal('ShadowRoot', class {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('renders the feature rundown on Step 1 and lets users skip setup to the inbox', async () => {
    const settings = useSettingsStore()
    const review = useReviewStore()
    review.screen = 'onboarding'

    const { root, renderer } = createHostRenderer()
    const app = renderer.createApp(ClientOnboardingView)
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await flushUi()

    const text = nodeText(root)
    expect(text).toContain('Dependency-Ordered Tours')
    expect(text).toContain('Local Checkout Sync')
    expect(text).toContain('Step 1 of 4')

    const skipBtn = findButton(root, 'Skip setup')
    expect(skipBtn).toBeDefined()
    await (skipBtn!.props.onClick as () => Promise<void>)()
    await flushUi()

    expect(settings.onboardingCompleted).toBe(true)
    expect(review.screen).toBe('inbox')

    app.unmount()
  })

  it('updates theme and reading direction on Step 2 and finishes to Demo PR when unauthenticated', async () => {
    const settings = useSettingsStore()
    const review = useReviewStore()
    review.screen = 'onboarding'

    const { root, renderer } = createHostRenderer()
    const app = renderer.createApp(ClientOnboardingView)
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await flushUi()

    // Step 1 -> Step 2
    await (findButton(root, 'Continue')!.props.onClick as () => void)()
    await flushUi()
    expect(nodeText(root)).toContain('Choose your look & reading style')

    await (findButton(root, 'Deep Pine')!.props.onClick as () => Promise<void>)()
    await (findButton(root, 'Top-Down')!.props.onClick as () => Promise<void>)()
    await flushUi()

    expect(settings.theme).toBe('dark')
    expect(settings.defaultTourDirection).toBe('top-down')
    expect(review.tourDirection).toBe('top-down')

    // Step 2 -> Step 3 -> Step 4
    await (findButton(root, 'Continue')!.props.onClick as () => void)()
    await flushUi()
    expect(nodeText(root)).toContain('Connect your GitHub account')

    await (findButton(root, 'Skip for now')!.props.onClick as () => void)()
    await flushUi()
    expect(nodeText(root)).toContain('Map your local checkouts')

    const demoBtn = findButton(root, 'Try Interactive Demo PR')
    expect(demoBtn).toBeDefined()
    await (demoBtn!.props.onClick as () => Promise<void>)()
    await flushUi()

    expect(settings.onboardingCompleted).toBe(true)
    expect(review.screen).toBe('review')
    expect(review.pr?.isMock).toBe(true)

    app.unmount()
  })

  it('suggests repos from requested PRs on Step 4 and links a selected local folder', async () => {
    vi.spyOn(nativeService, 'pickLocalDirectory').mockResolvedValue('/Users/dev/widgets')
    vi.spyOn(nativeService, 'inspectLocalRepo').mockResolvedValue({
      isGitRepo: true,
      ownerRepo: 'acme/widgets',
    })

    const auth = useAuthStore()
    const review = useReviewStore()
    const settings = useSettingsStore()
    auth.pat = 'ghp_test'
    auth.viewer = { login: 'octocat', avatarUrl: '' }
    auth.requestedPRs = [makePRSummary('acme', 'widgets', 42)]
    review.screen = 'onboarding'

    const { root, renderer } = createHostRenderer()
    const app = renderer.createApp(ClientOnboardingView)
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await flushUi()

    // Jump directly to Step 4 via step nav button
    await (findButton(root, 'Checkouts')!.props.onClick as () => void)()
    await flushUi()

    expect(nodeText(root)).toContain('acme/widgets')
    const linkBtn = findButton(root, 'Link Folder…')
    expect(linkBtn).toBeDefined()
    await (linkBtn!.props.onClick as () => Promise<void>)()
    await flushUi()

    expect(review.repoPaths['acme/widgets']).toBe('/Users/dev/widgets')

    const finishBtn = findButton(root, 'Open PR Inbox')
    expect(finishBtn).toBeDefined()
    await (finishBtn!.props.onClick as () => Promise<void>)()
    await flushUi()

    expect(settings.onboardingCompleted).toBe(true)
    expect(review.screen).toBe('inbox')

    app.unmount()
  })

  it('reveals and saves custom editor URI template when Custom is selected on Step 4', async () => {
    const settings = useSettingsStore()
    const review = useReviewStore()
    review.screen = 'onboarding'

    const { root, renderer } = createHostRenderer()
    const app = renderer.createApp(ClientOnboardingView)
    app.provide(ssrContextKey, { modules: new Set() })
    app.mount(root)
    await flushUi()

    await (findButton(root, 'Checkouts')!.props.onClick as () => void)()
    await flushUi()

    expect(findNodes(root, (n) => n.tag === 'input' && n.props.id === 'onboarding-custom-editor')).toHaveLength(0)

    await (findButton(root, 'Custom')!.props.onClick as () => Promise<void>)()
    await flushUi()

    expect(settings.externalEditor).toBe('custom')
    const customInput = findNodes(root, (n) => n.tag === 'input' && n.props.id === 'onboarding-custom-editor')[0]
    expect(customInput).toBeDefined()

    const onInput = customInput!.props['onUpdate:modelValue'] as ((v: string) => void) | undefined
    if (onInput) {
      onInput('nvim://open?file={file}&line={line}')
    }
    await (findButton(root, 'Save')!.props.onClick as () => Promise<void>)()
    await flushUi()

    expect(settings.externalEditorCustomCommand).toBe('nvim://open?file={file}&line={line}')

    app.unmount()
  })
})
