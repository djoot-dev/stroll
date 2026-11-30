import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ref, ssrContextKey } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_PR } from '@/data/mockPR'
import type { ReviewerCandidate } from '@/services/github'
import { useReviewStore } from '@/stores/review'
import ReviewerPicker from '../ReviewerPicker.vue'
import reviewerPickerSource from '../ReviewerPicker.vue?raw'
import PROverview from '../PROverview.vue'
import prOverviewSource from '../PROverview.vue?raw'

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
        ...extraBindings,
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
  focus?: () => void
  getBoundingClientRect?: () => { left: number; right: number; top: number; bottom: number }
  classList?: { add: () => void; remove: () => void }
  addEventListener?: () => void
  removeEventListener?: () => void
}

const teleportBody: MockNode = { type: 'body', props: {}, children: [] }

const { createApp } = createRenderer<MockNode, MockNode>({
  querySelector: () => teleportBody,
  patchProp(el, key, _prevValue, nextValue) {
    if (nextValue === undefined || nextValue === null) {
      delete el.props[key]
    } else {
      el.props[key] = nextValue
    }
  },
  insert(el, parent, anchor) {
    if (el.parent && el.parent !== parent) {
      const prevIdx = el.parent.children.indexOf(el)
      if (prevIdx >= 0) el.parent.children.splice(prevIdx, 1)
    } else if (el.parent === parent) {
      const prevIdx = parent.children.indexOf(el)
      if (prevIdx >= 0) parent.children.splice(prevIdx, 1)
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
    if (!el) return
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
      focus: () => {},
      getRootNode: () => ({}),
      getBoundingClientRect: () => ({ left: 0, right: 120, top: 0, bottom: 24 }),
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
  parentNode: (node) => node?.parent ?? null,
  nextSibling: (node) => {
    const siblings = node?.parent?.children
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

const EmptyStub = defineComponent({
  setup(_, { slots }) {
    return () => (slots.default ? slots.default() : null)
  },
})

function mountNode(component: Vue.Component, props: Record<string, unknown> = {}) {
  const root: MockNode = { type: 'div', props: {}, children: [] }
  const app = createApp(component, props)
  app.provide(ssrContextKey, {})
  app.mount(root)
  return { root, app }
}

describe('ReviewerPicker submitting state', () => {
  beforeEach(() => {
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('Document', class {})
    vi.stubGlobal('ShadowRoot', class {})
    vi.stubGlobal('window', {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('disables input and button, shows spinner label, and blocks duplicate submits while submitting', async () => {
    const ClientReviewerPicker = compileClientSFC(
      ReviewerPicker as Vue.ComponentOptions,
      reviewerPickerSource,
      'ReviewerPicker.vue',
    )
    const submitting = ref(false)
    const onSubmit = vi.fn()
    const onCancel = vi.fn()
    const search = vi.fn(async (): Promise<ReviewerCandidate[]> => [])

    const Wrapper = defineComponent({
      setup() {
        return () =>
          Vue.h(ClientReviewerPicker, {
            search,
            submitting: submitting.value,
            onSubmit,
            onCancel,
          })
      },
    })

    const { root, app } = mountNode(Wrapper)
    await nextTick()

    const input = findNodes(root, (n) => n.type === 'input')[0]
    const button = findNodes(root, (n) => n.type === 'button')[0]
    const form = findNodes(root, (n) => n.type === 'form')[0]

    expect(input.props.disabled).toBeFalsy()
    expect(button.props.disabled).toBeFalsy()
    expect(collectText(button)).toContain('Request')

    // Type a username and submit
    ;(input.props['onUpdate:modelValue'] as (v: string) => void)('octocat')
    await nextTick()
    ;(form.props.onSubmit as (e: Event) => void)({ preventDefault: () => {} } as Event)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith('octocat')

    // Parent sets submitting = true
    submitting.value = true
    await nextTick()

    expect(input.props.disabled).toBe(true)
    expect(button.props.disabled).toBe(true)
    expect(button.props['aria-busy']).toBe(true)
    expect(collectText(button)).toContain('Requesting…')

    // Duplicate submit or Escape should be ignored while submitting
    ;(form.props.onSubmit as (e: Event) => void)({ preventDefault: () => {} } as Event)
    const keydownHandlers = Array.isArray(input.props.onKeydown)
      ? (input.props.onKeydown as Array<(e: KeyboardEvent) => void>)
      : [input.props.onKeydown as (e: KeyboardEvent) => void]
    for (const fn of keydownHandlers) {
      fn({ key: 'Escape', preventDefault: () => {} } as KeyboardEvent)
    }
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()

    // On failure, parent sets submitting = false; input keeps username
    submitting.value = false
    await nextTick()

    expect(input.props.disabled).toBe(false)
    expect(button.props.disabled).toBe(false)
    expect(input.value).toBe('octocat')
    expect(collectText(button)).toContain('Request')

    app.unmount()
  })
})

describe('PROverview reviewer request loading state', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('Document', class {})
    vi.stubGlobal('ShadowRoot', class {})
    vi.stubGlobal('window', {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows optimistic pending reviewer row while in flight and keeps form open on failure', async () => {
    const ClientReviewerPicker = compileClientSFC(
      ReviewerPicker as Vue.ComponentOptions,
      reviewerPickerSource,
      'ReviewerPicker.vue',
    )
    const ClientPROverview = compileClientSFC(
      PROverview as Vue.ComponentOptions,
      prOverviewSource,
      'PROverview.vue',
      {
        ReviewerPicker: ClientReviewerPicker,
        LocalCheckoutPanel: EmptyStub,
        LabelPicker: EmptyStub,
        MarkdownContent: EmptyStub,
        MarkdownEditor: EmptyStub,
        ReactionBar: EmptyStub,
      },
    )

    const review = useReviewStore()
    review.pr = structuredClone(MOCK_PR)

    let rejectAdd!: (err: Error) => void
    let resolveAdd!: () => void
    const addReviewerSpy = vi
      .spyOn(review, 'addReviewer')
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectAdd = reject
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveAdd = resolve
          }),
      )
    vi.spyOn(review, 'searchReviewerCandidates').mockResolvedValue([])

    const { root, app } = mountNode(ClientPROverview)
    await nextTick()

    // Click Request button to open ReviewerPicker
    const requestToggle = findNodes(
      root,
      (n) => n.type === 'button' && collectText(n).includes('Request'),
    )[0]
    ;(requestToggle.props.onClick as () => void)()
    await nextTick()

    const input = findNodes(root, (n) => n.type === 'input')[0]
    const form = findNodes(root, (n) => n.type === 'form')[0]
    ;(input.props['onUpdate:modelValue'] as (v: string) => void)('@new-reviewer')
    await nextTick()
    ;(form.props.onSubmit as (e: Event) => void)({ preventDefault: () => {} } as Event)
    await nextTick()

    // Pending row appears and picker is submitting
    expect(addReviewerSpy).toHaveBeenCalledWith('new-reviewer')
    expect(collectText(root)).toContain('@new-reviewer')
    expect(collectText(root)).toContain('Requesting…')
    expect(input.props.disabled).toBe(true)

    // Reject -> pending row disappears, error shows, form stays open with typed username
    rejectAdd(new Error('Validation Failed'))
    await nextTick()
    await nextTick()

    expect(collectText(root)).toContain('Validation Failed')
    expect(findNodes(root, (n) => n.type === 'form')).toHaveLength(1)
    expect(input.props.disabled).toBe(false)
    expect(input.value).toBe('@new-reviewer')

    // Retry -> succeeds -> form closes
    ;(form.props.onSubmit as (e: Event) => void)({ preventDefault: () => {} } as Event)
    await nextTick()
    resolveAdd()
    await nextTick()
    await nextTick()

    expect(findNodes(root, (n) => n.type === 'form')).toHaveLength(0)

    app.unmount()
  })
})
