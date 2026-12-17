import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ssrContextKey } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_PR, MOCK_STACK_CANDIDATES } from '@/data/mockPR'
import { inferPRStack } from '@/services/prStack'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import type { PullRequestData } from '@/types/pr'
import TourSidebar from '../TourSidebar.vue'
import tourSidebarSource from '../TourSidebar.vue?raw'
import TourStepItem from '../TourStepItem.vue'
import tourStepItemSource from '../TourStepItem.vue?raw'
import SelectDropdown from '../SelectDropdown.vue'
import selectDropdownSource from '../SelectDropdown.vue?raw'

const openExternalUrlMock = vi.fn<(url: string) => Promise<void>>(async () => undefined)
const fetchPullRequestMock = vi.fn<
  (
    pat: string,
    owner: string,
    repo: string,
    number: number,
    localRepoPath?: string | null,
  ) => Promise<PullRequestData>
>()

vi.mock('@/services/native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/native')>()
  return {
    ...actual,
    openExternalUrl: (url: string) => openExternalUrlMock(url),
  }
})

vi.mock('@/services/github', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/github')>()
  return {
    ...actual,
    fetchPullRequest: (
      pat: string,
      owner: string,
      repo: string,
      number: number,
      localRepoPath?: string | null,
    ) => fetchPullRequestMock(pat, owner, repo, number, localRepoPath),
    fetchOpenRepoPRsForStack: vi.fn(async () => ({ defaultBranch: 'main', prs: [] })),
  }
})

/**
 * Compile TourSidebar.vue's <template> in client (non-SSR) mode so we can mount
 * the real compiled template + setup() with Vue's custom renderer in Node.
 */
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

const ClientSelectDropdown = compileClientSFC(
  SelectDropdown as Vue.ComponentOptions,
  selectDropdownSource,
  'SelectDropdown.vue',
)

const ClientTourStepItem = compileClientSFC(
  TourStepItem as Vue.ComponentOptions,
  tourStepItemSource,
  'TourStepItem.vue',
)

function buildClientTourSidebar() {
  return compileClientSFC(
    TourSidebar as Vue.ComponentOptions,
    tourSidebarSource,
    'TourSidebar.vue',
    {
      SelectDropdown: ClientSelectDropdown,
      TourStepItem: ClientTourStepItem,
    },
  )
}

interface MockNode {
  type: string
  props: Record<string, unknown>
  text?: string
  parent?: MockNode | null
  children: MockNode[]
  classList?: { add: () => void; remove: () => void }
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
      parent: null,
      children: [],
      classList: { add: () => {}, remove: () => {} },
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

function makePR(overrides: Partial<PullRequestData> = {}): PullRequestData {
  return {
    ...structuredClone(MOCK_PR),
    id: 'pr_42',
    number: 42,
    title: 'Middle PR',
    url: 'https://github.com/acme/stroll/pull/42',
    owner: 'acme',
    repo: 'stroll',
    baseRefName: 'feat/part-1',
    headRefName: 'feat/part-2',
    isMock: false,
    ...overrides,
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

const ClientTourSidebar = buildClientTourSidebar()

describe('TourSidebar stack navigation', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
    openExternalUrlMock.mockReset()
    fetchPullRequestMock.mockReset()
  })

  it('clicks ↑ and ↓ stack buttons to call loadPRByRepo with prev/next nodes and shows busy/error state', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const auth = useAuthStore()
    auth.pat = 'ghp_test_token'

    const review = useReviewStore()
    review.pr = makePR()
    await nextTick()
    review.prStack = {
      rootBaseRef: 'main',
      baseIsNotDefault: true,
      isBranching: false,
      currentPosition: 2,
      totalCount: 3,
      ancestors: [
        {
          owner: 'acme',
          repo: 'stroll',
          number: 40,
          title: 'Part 1',
          url: 'https://github.com/acme/stroll/pull/40',
          state: 'OPEN',
          isDraft: false,
          baseRefName: 'main',
          headRefName: 'feat/part-1',
          isCrossRepository: false,
          reviewDecision: null,
          ciState: 'SUCCESS',
          isCurrent: false,
          children: [],
        },
      ],
      current: {
        owner: 'acme',
        repo: 'stroll',
        number: 42,
        title: 'Middle PR',
        url: 'https://github.com/acme/stroll/pull/42',
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'feat/part-1',
        headRefName: 'feat/part-2',
        isCrossRepository: false,
        reviewDecision: null,
        ciState: 'SUCCESS',
        isCurrent: true,
        children: [],
      },
      descendants: [
        {
          owner: 'acme',
          repo: 'stroll',
          number: 44,
          title: 'Part 3',
          url: 'https://github.com/acme/stroll/pull/44',
          state: 'OPEN',
          isDraft: false,
          baseRefName: 'feat/part-2',
          headRefName: 'feat/part-3',
          isCrossRepository: false,
          reviewDecision: null,
          ciState: 'PENDING',
          isCurrent: false,
          children: [],
        },
      ],
      flatChain: [],
    }

    fetchPullRequestMock.mockResolvedValue(makePR())

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const prevBtn = findNodes(
      root,
      (n) => n.type === 'button' && collectText(n).includes('↑ #40'),
    )[0]
    const nextBtn = findNodes(
      root,
      (n) => n.type === 'button' && collectText(n).includes('↓ #44'),
    )[0]

    expect(prevBtn).toBeDefined()
    expect(nextBtn).toBeDefined()

    // Clicking ↓ calls loadPRByRepo (via openStackPR) with next node (#44)
    await (nextBtn.props.onClick as () => Promise<void>)()
    expect(fetchPullRequestMock).toHaveBeenCalledWith('ghp_test_token', 'acme', 'stroll', 44, null)

    // Clicking ↑ calls loadPRByRepo (via openStackPR) with prev node (#40)
    await (prevBtn.props.onClick as () => Promise<void>)()
    expect(fetchPullRequestMock).toHaveBeenCalledWith('ghp_test_token', 'acme', 'stroll', 40, null)

    // Busy/disabled state when loading #44
    review.isLoadingPR = true
    review.loadingPRKey = 'acme/stroll#44'
    await nextTick()

    expect(prevBtn.props.disabled).toBe(true)
    expect(nextBtn.props.disabled).toBe(true)
    expect(nextBtn.props['aria-busy']).toBe(true)
    expect(prevBtn.props['aria-busy']).toBe(false)

    // Inline error banner + dismiss
    review.isLoadingPR = false
    review.loadingPRKey = null
    review.prError = 'Failed to load #44'
    await nextTick()

    const alertNode = findNodes(root, (n) => n.props.role === 'alert')[0]
    expect(alertNode).toBeDefined()
    expect(collectText(alertNode)).toContain('Failed to load #44')

    const dismissBtn = findNodes(
      alertNode,
      (n) => n.type === 'button' && n.props['aria-label'] === 'Dismiss error',
    )[0]
    ;(dismissBtn.props.onClick as () => void)()
    await nextTick()
    expect(review.prError).toBeNull()

    app.unmount()
  })

  it('opens external URL in demo mode when clicking stack buttons', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    await review.loadMockPR()
    expect(review.prStack).not.toBeNull()

    const loadSpy = vi.spyOn(review, 'loadPRByRepo')

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const nextNode = review.prStack!.descendants[0]
    const nextBtn = findNodes(
      root,
      (n) => n.type === 'button' && collectText(n).includes(`↓ #${nextNode.number}`),
    )[0]
    expect(nextBtn).toBeDefined()

    await (nextBtn.props.onClick as () => Promise<void>)()
    expect(openExternalUrlMock).toHaveBeenCalledWith(nextNode.url)
    expect(loadSpy).not.toHaveBeenCalled()

    app.unmount()
  })

  it('offers both children at a fork without choosing a default next PR', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    await review.loadMockPR()
    const children = MOCK_STACK_CANDIDATES.map((node) => ({
      ...node,
      baseRefName: MOCK_PR.headRefName,
    }))
    review.prStack = inferPRStack(MOCK_PR, children)
    const open = vi.spyOn(review, 'openStackPR').mockResolvedValue(true)

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const [picker] = findNodes(root, (node) => node.type === 'details')
    expect(collectText(picker)).toContain('Child PRs (2)')
    expect(
      findNodes(root, (node) => String(node.props.title).startsWith('Next in stack:')),
    ).toHaveLength(0)
    const options = findNodes(picker, (node) => node.type === 'button')
    expect(options.map(collectText)).toEqual(children.map((node) => `#${node.number}${node.title}`))
    await (options[1].props.onClick as () => Promise<void>)()
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ number: children[1].number }))

    app.unmount()
  })

  it('renders SelectDropdown for commit filtering without native select and calls setCommitFilter on option click', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    await review.loadMockPR()
    const setCommitFilterSpy = vi.spyOn(review, 'setCommitFilter').mockResolvedValue()

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    expect(findNodes(root, (n) => n.type === 'select')).toHaveLength(0)

    const commitBtn = findNodes(
      root,
      (n) => n.type === 'button' && n.props['aria-label'] === 'Filter tour by commit',
    )[0]
    expect(commitBtn).toBeDefined()
    expect(commitBtn.props['aria-haspopup']).toBe('listbox')
    expect(collectText(commitBtn)).toContain(`All commits (${review.pr!.commits.length})`)

    ;(commitBtn.props.onClick as () => void)()
    await nextTick()

    const listbox = findNodes(
      root,
      (n) => n.props.role === 'listbox' && n.props['aria-label'] === 'Filter tour by commit',
    )[0]
    expect(listbox).toBeDefined()

    const firstCommit = review.pr!.commits[0]
    const commitOption = findNodes(
      listbox,
      (n) => n.props.role === 'option' && collectText(n).includes(firstCommit.shortOid),
    )[0]
    expect(commitOption).toBeDefined()

    ;(commitOption.props.onClick as () => void)()
    await nextTick()

    expect(setCommitFilterSpy).toHaveBeenCalledWith(firstCommit.oid)
    app.unmount()
  })

  it('renders base branch on a separate row only when baseIsNotDefault is true', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    const pr = makePR()
    pr.baseRefName = 'feat/some-long-base-branch-name'
    review.pr = pr
    await nextTick()

    review.prStack = {
      rootBaseRef: 'main',
      baseIsNotDefault: true,
      isBranching: false,
      currentPosition: 2,
      totalCount: 3,
      ancestors: [
        {
          owner: 'acme',
          repo: 'stroll',
          number: 40,
          title: 'Part 1',
          url: 'https://github.com/acme/stroll/pull/40',
          state: 'OPEN',
          isDraft: false,
          baseRefName: 'main',
          headRefName: 'feat/some-long-base-branch-name',
          isCrossRepository: false,
          reviewDecision: null,
          ciState: 'SUCCESS',
          isCurrent: false,
          children: [],
        },
      ],
      current: {
        owner: 'acme',
        repo: 'stroll',
        number: 42,
        title: 'Middle PR',
        url: 'https://github.com/acme/stroll/pull/42',
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'feat/some-long-base-branch-name',
        headRefName: 'feat/part-2',
        isCrossRepository: false,
        reviewDecision: null,
        ciState: 'SUCCESS',
        isCurrent: true,
        children: [],
      },
      descendants: [],
      flatChain: [],
    }

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const baseRow = findNodes(
      root,
      (n) =>
        n.type === 'div' &&
        typeof n.props.class === 'string' &&
        n.props.class.includes('truncate') &&
        collectText(n).includes('feat/some-long-base-branch-name'),
    )[0]
    expect(baseRow).toBeDefined()
    expect(baseRow.props.title).toBe('Base branch: feat/some-long-base-branch-name')
    expect(collectText(baseRow)).toContain('vs feat/some-long-base-branch-name')

    // When base is the default branch, the second row is omitted
    review.prStack = {
      ...review.prStack,
      baseIsNotDefault: false,
      currentPosition: 1,
      ancestors: [],
    }
    pr.baseRefName = 'main'
    await nextTick()

    const hiddenBaseRow = findNodes(
      root,
      (n) =>
        n.type === 'div' &&
        typeof n.props.title === 'string' &&
        n.props.title.startsWith('Base branch:'),
    )
    expect(hiddenBaseRow).toHaveLength(0)

    app.unmount()
  })

  it('shows a stack loading skeleton only when loading cold on a non-default base branch', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const review = useReviewStore()
    await review.loadMockPR()

    const pr = review.pr!
    pr.isMock = false
    pr.isCrossRepository = false
    pr.baseRefName = 'feat/parent-branch'
    await nextTick()
    review.prStack = null
    review.isLoadingPRStack = true

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const skeleton = findNodes(
      root,
      (n) => n.props['data-testid'] === 'sidebar-stack-skeleton',
    )
    expect(skeleton).toHaveLength(1)
    expect(collectText(root)).toContain('vs feat/parent-branch')

    // Standalone PR targeting main should not show the skeleton
    pr.baseRefName = 'main'
    await nextTick()
    review.isLoadingPRStack = true
    await nextTick()

    const skeletonOnMain = findNodes(
      root,
      (n) => n.props['data-testid'] === 'sidebar-stack-skeleton',
    )
    expect(skeletonOnMain).toHaveLength(0)

    app.unmount()
  })

  it('renders dedicated head branch line and separate target branch row only for non-default base', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    const pr = makePR({
      headRefName: 'feat/very-long-branch-name-for-tour-sidebar',
      baseRefName: 'main',
    })
    review.pr = pr

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const headRow = findNodes(
      root,
      (n) =>
        n.type === 'div' &&
        n.props.title === 'feat/very-long-branch-name-for-tour-sidebar → main',
    )[0]
    expect(headRow).toBeDefined()
    expect(collectText(headRow)).toContain('feat/very-long-branch-name-for-tour-sidebar')

    expect(
      findNodes(
        root,
        (n) =>
          typeof n.props.title === 'string' && n.props.title.startsWith('Target branch:'),
      ),
    ).toHaveLength(0)

    review.pr!.baseRefName = 'release/v2.4'
    await nextTick()

    const targetRow = findNodes(
      root,
      (n) => n.type === 'div' && n.props.title === 'Target branch: release/v2.4',
    )[0]
    expect(targetRow).toBeDefined()
    expect(collectText(targetRow)).toContain('release/v2.4')

    app.unmount()
  })

  it('renders step items with full-path tooltips and supports Options popover actions', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    const pr = makePR()
    pr.files.push({
      path: 'bun.lock',
      status: 'modified',
      language: 'text',
      additions: 10,
      deletions: 2,
      patch: '@@ -1 +1 @@\n-a\n+b',
      baseContent: null,
      headContent: null,
    })
    review.pr = pr
    const hideGenSpy = vi.spyOn(review, 'hideGeneratedSteps')

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const firstStep = review.tourSteps[0]
    const stepNode = findNodes(
      root,
      (n) =>
        n.props['data-step-index'] === firstStep.stepIndex &&
        n.props.title === firstStep.file.path,
    )[0]
    expect(stepNode).toBeDefined()

    const optionsBtn = findNodes(
      root,
      (n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu',
    )[0]
    expect(optionsBtn).toBeDefined()

    ;(optionsBtn.props.onClick as () => void)()
    await nextTick()

    const menu = findNodes(root, (n) => n.props.role === 'menu')[0]
    expect(menu).toBeDefined()

    const hideGenBtn = findNodes(
      menu,
      (n) => n.type === 'button' && collectText(n).includes('Hide generated & lockfiles'),
    )[0]
    expect(hideGenBtn).toBeDefined()
    ;(hideGenBtn.props.onClick as () => void)()
    expect(hideGenSpy).toHaveBeenCalledTimes(1)

    app.unmount()
  })

  it('renders clickable stepping stones for <= 12 steps and jumps to clicked step', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    review.pr = makePR()
    const goToStepSpy = vi.spyOn(review, 'goToStep')

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const stonesContainer = findNodes(
      root,
      (n) => n.props['data-testid'] === 'tour-progress-stones',
    )[0]
    expect(stonesContainer).toBeDefined()

    const stones = findNodes(root, (n) => n.props['data-testid'] === 'tour-progress-stone')
    expect(stones.length).toBe(review.tourSteps.length)

    ;(stones[2].props.onClick as () => void)()
    await nextTick()

    expect(goToStepSpy).toHaveBeenCalledWith(2)
    const activeLayerCaption = findNodes(
      root,
      (n) => n.props['data-testid'] === 'tour-progress-active-layer',
    )[0]
    expect(activeLayerCaption).toBeDefined()
    expect(collectText(activeLayerCaption)).toContain('Now in')

    app.unmount()
  })

  it('switches to proportional architectural layer segments for > 12 steps', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    const review = useReviewStore()
    const pr = makePR()
    pr.files = Array.from({ length: 15 }, (_, idx) => ({
      path:
        idx < 3
          ? `src/types/model_${idx}.ts`
          : idx < 9
            ? `src/services/core_${idx}.ts`
            : `src/components/View_${idx}.vue`,
      status: 'modified' as const,
      language: idx < 9 ? 'typescript' : 'vue',
      additions: 5,
      deletions: 1,
      patch: '@@ -1 +1 @@\n-a\n+b',
      baseContent: null,
      headContent: null,
    }))
    review.pr = pr
    const goToStepSpy = vi.spyOn(review, 'goToStep')

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)
    app.mount(root)
    await nextTick()

    const stonesContainer = findNodes(
      root,
      (n) => n.props['data-testid'] === 'tour-progress-stones',
    )[0]
    expect(stonesContainer).toBeUndefined()

    const segments = findNodes(
      root,
      (n) => n.props['data-testid'] === 'tour-progress-layer-segment',
    )
    expect(segments.length).toBeGreaterThanOrEqual(3)

    ;(segments[1].props.onClick as () => void)()
    await nextTick()
    expect(goToStepSpy).toHaveBeenCalled()

    const updatedSegments = findNodes(
      root,
      (n) => n.props['data-testid'] === 'tour-progress-layer-segment',
    )
    expect(String(updatedSegments[1].props.class)).toContain('ring-offset-1')
    expect(String(updatedSegments[1].props.class)).toContain('bg-terra-soft')
    expect(String(updatedSegments[0].props.class)).toContain('opacity-70')
    expect(String(updatedSegments[0].props.class)).not.toContain('ring-offset-1')

    const heightClasses = () =>
      updatedSegments.map((segment) => String(segment.props.class).match(/\bh-\d+(?:\.\d+)?\b/g))
    const heightsBeforeHandoff = heightClasses()

    ;(updatedSegments[0].props.onClick as () => void)()
    await nextTick()

    expect(String(updatedSegments[0].props.class)).toContain('ring-offset-1')
    expect(heightClasses()).toEqual(heightsBeforeHandoff)

    app.unmount()
  })

  it.each([
    [2, 'tour-progress-stones'],
    [13, 'tour-progress-layers'],
  ])('pulses the %i-step trail on completion and clears the animation', async (stepCount, testId) => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const review = useReviewStore()
    review.pr = makePR({
      files: Array.from({ length: stepCount }, (_, index) => ({
        ...MOCK_PR.files[0],
        path: `src/step-${index}.ts`,
      })),
    })

    const root: MockNode = { type: 'root', props: {}, children: [] }
    const app = createApp(ClientTourSidebar)
    app.provide(ssrContextKey, { modules: new Set() })
    app.use(pinia)

    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      matchMedia: () => ({ matches: false }),
    })
    try {
      app.mount(root)
      const trail = findNodes(root, (node) => node.props['data-testid'] === testId)[0]

      for (const step of review.tourSteps.slice(0, -1)) {
        await review.toggleReviewed(step.file.path)
      }
      expect(trail.props.class).not.toContain('animate-tour-trail-pulse')

      await review.toggleReviewed(review.tourSteps[stepCount - 1].file.path)
      expect(trail.props.class).toContain('animate-tour-trail-pulse')
      expect(collectText(root)).toContain('All steps reviewed')

      ;(trail.props.onAnimationend as (event: object) => void)({
        target: trail,
        currentTarget: trail,
      })
      await nextTick()
      expect(trail.props.class).not.toContain('animate-tour-trail-pulse')
      expect(collectText(root)).toContain('All steps reviewed')
    } finally {
      app.unmount()
      vi.unstubAllGlobals()
    }
  })
})
