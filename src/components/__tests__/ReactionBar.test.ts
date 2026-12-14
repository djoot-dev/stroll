import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ref, ssrContextKey } from 'vue'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ReactionGroup } from '@/types/pr'
import ReactionBar from '../ReactionBar.vue'
import reactionBarSource from '../ReactionBar.vue?raw'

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

interface VNodeStub {
  tag: string
  props: Record<string, unknown>
  parent?: VNodeStub | null
  children: Array<VNodeStub | string>
}

function mountComponent(rootComponent: Vue.Component, propsData: Record<string, unknown>) {
  const root: VNodeStub = { tag: 'root', props: {}, children: [] }

  const renderer = createRenderer<VNodeStub, VNodeStub>({
    createElement: (tag) => ({ tag, props: {}, children: [] }),
    createText: (text) => ({ tag: '#text', props: { text }, children: [] }),
    createComment: () => ({ tag: '#comment', props: {}, children: [] }),
    setText: (node, text) => {
      node.props.text = text
    },
    setElementText: (node, text) => {
      node.children = text ? [text] : []
    },
    insert: (el, parent, anchor) => {
      if (!parent) return
      if (typeof el !== 'string') el.parent = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      if (idx >= 0) parent.children.splice(idx, 0, el)
      else parent.children.push(el)
    },
    remove: (el) => {
      const parent = el.parent
      if (parent) {
        const idx = parent.children.indexOf(el)
        if (idx >= 0) parent.children.splice(idx, 1)
        el.parent = null
      }
    },
    parentNode: (node) => node.parent ?? null,
    nextSibling: (node) => {
      const parent = node.parent
      if (!parent) return null
      const idx = parent.children.indexOf(node)
      if (idx < 0 || idx + 1 >= parent.children.length) return null
      const next = parent.children[idx + 1]
      return typeof next === 'string' ? null : (next ?? null)
    },
    patchProp: (el, key, _prev, next) => {
      if (next === null || next === undefined) delete el.props[key]
      else el.props[key] = next
    },
  })

  const app = renderer.createApp(rootComponent, propsData)
  app.use(createPinia())
  app.provide(ssrContextKey, {})
  app.mount(root)

  const findAll = (pred: (n: VNodeStub) => boolean): VNodeStub[] => {
    const out: VNodeStub[] = []
    const walk = (n: VNodeStub) => {
      if (pred(n)) out.push(n)
      for (const c of n.children) {
        if (typeof c !== 'string') walk(c)
      }
    }
    walk(root)
    return out
  }

  const textOf = (n: VNodeStub): string =>
    n.children
      .map((c) => {
        if (typeof c === 'string') return c
        if (c.tag === '#text') return String(c.props.text ?? '')
        return textOf(c)
      })
      .join('')

  return { findAll, textOf }
}

const ClientReactionBar = compileClientSFC(
  ReactionBar as Vue.ComponentOptions,
  reactionBarSource,
  'ReactionBar.vue',
)

describe('ReactionBar hover tooltip', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('shows reactor names on mouseenter and hides on mouseleave', async () => {
    const reactions = ref<ReactionGroup[]>([
      {
        content: 'THUMBS_UP',
        count: 2,
        viewerHasReacted: false,
        reactors: ['elena-rostova', 'samira-okafor'],
      },
      {
        content: 'ROCKET',
        count: 14,
        viewerHasReacted: true,
        reactors: ['marcus-chen', 'you (demo)'],
      },
    ])

    const Wrapper = defineComponent({
      setup() {
        return () => Vue.h(ClientReactionBar, { subjectId: 'c-1', reactions: reactions.value })
      },
    })

    const { findAll, textOf } = mountComponent(Wrapper, {})
    expect(findAll((n) => n.props.role === 'tooltip')).toHaveLength(0)

    const buttons = findAll((n) => n.tag === 'button')
    const thumbsBtn = buttons.find((b) => textOf(b).includes('👍'))!
    const rocketBtn = buttons.find((b) => textOf(b).includes('🚀'))!

    ;(thumbsBtn.props.onMouseenter as () => void)()
    await nextTick()

    let tooltips = findAll((n) => n.props.role === 'tooltip')
    expect(tooltips).toHaveLength(1)
    expect(textOf(tooltips[0]!)).toContain('elena-rostova and samira-okafor reacted')
    ;(thumbsBtn.props.onMouseleave as () => void)()
    await nextTick()
    expect(findAll((n) => n.props.role === 'tooltip')).toHaveLength(0)

    ;(rocketBtn.props.onFocus as () => void)()
    await nextTick()
    tooltips = findAll((n) => n.props.role === 'tooltip')
    expect(tooltips).toHaveLength(1)
    expect(textOf(tooltips[0]!)).toContain('marcus-chen, you (demo), and 12 more reacted')
  })

  it('falls back cleanly when reactors list is absent', async () => {
    const reactions = ref<ReactionGroup[]>([
      {
        content: 'HEART',
        count: 3,
        viewerHasReacted: true,
      },
    ])

    const Wrapper = defineComponent({
      setup() {
        return () => Vue.h(ClientReactionBar, { subjectId: 'c-2', reactions: reactions.value })
      },
    })

    const { findAll, textOf } = mountComponent(Wrapper, {})
    const heartBtn = findAll((n) => n.tag === 'button').find((b) => textOf(b).includes('❤️'))!
    ;(heartBtn.props.onMouseenter as () => void)()
    await nextTick()

    const tooltips = findAll((n) => n.props.role === 'tooltip')
    expect(tooltips).toHaveLength(1)
    expect(textOf(tooltips[0]!)).toContain('You and 2 others reacted')
  })
})
