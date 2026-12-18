import * as LucideIcons from '@lucide/vue'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createPinia, setActivePinia } from 'pinia'
import ts from 'typescript'
import * as Vue from 'vue'
import { createRenderer, defineComponent, nextTick, ref, ssrContextKey } from 'vue'
import { describe, expect, it } from 'vitest'
import MarkdownEditor from '../MarkdownEditor.vue'
import markdownEditorSource from '../MarkdownEditor.vue?raw'

if (typeof (globalThis as Record<string, unknown>).Document === 'undefined') {
  ;(globalThis as Record<string, unknown>).Document = class Document {}
}
if (typeof (globalThis as Record<string, unknown>).ShadowRoot === 'undefined') {
  ;(globalThis as Record<string, unknown>).ShadowRoot = class ShadowRoot {}
}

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
  style: Record<string, string>
  value: string
  scrollHeight: number
  offsetHeight: number
  clientHeight: number
  clientWidth: number
  parentElement: VNodeStub | null
  scrollTop: number
  parent?: VNodeStub | null
  children: Array<VNodeStub | string>
  focus: () => void
  setSelectionRange: () => void
  addEventListener: () => void
  removeEventListener: () => void
  getRootNode: () => { activeElement: null }
}

function mountEditor(initialProps: {
  modelValue?: string
  autoResize?: boolean
  preview?: boolean
}) {
  const modelValue = ref(initialProps.modelValue ?? '')
  const autoResize = ref(initialProps.autoResize ?? false)
  const preview = ref(initialProps.preview ?? false)
  let measuredScrollHeight = 320

  const root: VNodeStub = {
    tag: 'root',
    props: {},
    style: {},
    value: '',
    scrollHeight: 0,
    offsetHeight: 0,
    clientHeight: 0,
    clientWidth: 0,
    parentElement: null,
    scrollTop: 0,
    children: [],
    focus: () => {},
    setSelectionRange: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getRootNode: () => ({ activeElement: null }),
  }

  const renderer = createRenderer<VNodeStub, VNodeStub>({
    createElement(tag) {
      return {
        tag,
        props: {},
        style: {},
        value: '',
        get scrollHeight() {
          return measuredScrollHeight
        },
        offsetHeight: 194,
        clientHeight: 192,
        clientWidth: 600,
        parentElement: null,
        scrollTop: 0,
        children: [],
        focus: () => {},
        setSelectionRange: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        getRootNode: () => ({ activeElement: null }),
      }
    },
    createText(text) {
      return {
        tag: '#text',
        props: {},
        style: {},
        value: text,
        scrollHeight: 0,
        offsetHeight: 0,
        clientHeight: 0,
        clientWidth: 0,
        parentElement: null,
        scrollTop: 0,
        children: [],
        focus: () => {},
        setSelectionRange: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        getRootNode: () => ({ activeElement: null }),
      }
    },
    createComment(text) {
      return {
        tag: '#comment',
        props: { text },
        style: {},
        value: '',
        scrollHeight: 0,
        offsetHeight: 0,
        clientHeight: 0,
        clientWidth: 0,
        parentElement: null,
        scrollTop: 0,
        children: [],
        focus: () => {},
        setSelectionRange: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        getRootNode: () => ({ activeElement: null }),
      }
    },
    setText(node, text) {
      node.value = text
    },
    setElementText(node, text) {
      node.children = [text]
    },
    patchProp(el, key, _prev, next) {
      if (key === 'value') {
        el.value = String(next ?? '')
      } else {
        el.props[key] = next
      }
    },
    insert(child, parent) {
      child.parent = parent
      child.parentElement = parent
      parent.children.push(child)
    },
    remove(child) {
      if (child.parent) {
        child.parent.children = child.parent.children.filter((c) => c !== child)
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
      return typeof next === 'string' ? null : (next ?? null)
    },
  })

  const ClientEditor = compileClientSFC(
    MarkdownEditor as unknown as Vue.ComponentOptions,
    markdownEditorSource,
    'MarkdownEditor.vue',
  )

  const Host = defineComponent({
    setup() {
      return { modelValue, autoResize, preview }
    },
    render() {
      return Vue.h(ClientEditor, {
        modelValue: modelValue.value,
        'onUpdate:modelValue': (v: string) => {
          modelValue.value = v
        },
        preview: preview.value,
        'onUpdate:preview': (v: boolean) => {
          preview.value = v
        },
        autoResize: autoResize.value,
        autocomplete: false,
        rows: 10,
      })
    },
  })

  const app = renderer.createApp(Host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app.use(pinia)
  app.provide(ssrContextKey, {})
  app.mount(root)

  function findTextarea(node: VNodeStub): VNodeStub | null {
    if (node.tag === 'textarea') return node
    for (const child of node.children) {
      if (typeof child !== 'string') {
        const found = findTextarea(child)
        if (found) return found
      }
    }
    return null
  }

  return {
    modelValue,
    autoResize,
    preview,
    setMeasuredScrollHeight(h: number) {
      measuredScrollHeight = h
    },
    getTextarea() {
      return findTextarea(root)
    },
  }
}

describe('MarkdownEditor autoResize', () => {
  it('keeps manual resize-y and does not set inline height when autoResize is false', () => {
    const editor = mountEditor({ modelValue: 'Hello', autoResize: false })
    const textarea = editor.getTextarea()!
    expect(String(textarea.props.class)).toContain('resize-y')
    expect(String(textarea.props.class)).not.toContain('resize-none')
    expect(textarea.style.height).toBeUndefined()
  })

  it('sizes textarea to scrollHeight + border on mount when autoResize is true', () => {
    const editor = mountEditor({ modelValue: 'Line 1\nLine 2', autoResize: true })
    const textarea = editor.getTextarea()!
    expect(String(textarea.props.class)).toContain('resize-none')
    expect(String(textarea.props.class)).toContain('overflow-hidden')
    // 320 scrollHeight + (194 offsetHeight - 192 clientHeight) = 322px
    expect(textarea.style.height).toBe('322px')
  })

  it('continuously updates height when modelValue grows or shrinks', async () => {
    const editor = mountEditor({ modelValue: 'Initial', autoResize: true })
    expect(editor.getTextarea()!.style.height).toBe('322px')

    editor.setMeasuredScrollHeight(540)
    editor.modelValue.value = 'Much longer description\n'.repeat(20)
    await nextTick()
    await nextTick()
    expect(editor.getTextarea()!.style.height).toBe('542px')

    editor.setMeasuredScrollHeight(180)
    editor.modelValue.value = 'Short'
    await nextTick()
    await nextTick()
    expect(editor.getTextarea()!.style.height).toBe('182px')
  })

  it('re-syncs height when switching from preview back to write mode', async () => {
    const editor = mountEditor({ modelValue: 'Body text', autoResize: true, preview: false })
    expect(editor.getTextarea()!.style.height).toBe('322px')

    editor.preview.value = true
    await nextTick()
    expect(editor.getTextarea()).toBeNull()

    editor.setMeasuredScrollHeight(460)
    editor.preview.value = false
    await nextTick()
    await nextTick()
    expect(editor.getTextarea()!.style.height).toBe('462px')
  })
})
