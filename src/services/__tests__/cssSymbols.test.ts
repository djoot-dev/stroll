import { describe, expect, it } from 'vitest'
import {
  buildPRSymbolIndex,
  createHoverableSymbols,
  findUsagesInPR,
  resolveHoverSymbol,
} from '@/services/codeContext'
import { highlightLinesWithCodeMirror } from '@/services/highlighter'
import { buildLineTokenParts } from '@/services/inlineDiff'
import type { PRFile } from '@/types/pr'

function makeFile(partial: Partial<PRFile> & { path: string; language: string }): PRFile {
  return {
    status: 'modified',
    additions: 1,
    deletions: 0,
    patch: '',
    baseContent: null,
    headContent: '',
    ...partial,
  }
}

describe('CSS / SCSS / Sass / Vue style symbol indexing and usage tracking', () => {
  it('indexes .class-name selectors and --custom-properties in CSS and SCSS and tracks class="" & var() usages', () => {
    const stylesFile = makeFile({
      path: 'src/styles/theme.css',
      language: 'css',
      status: 'modified',
      baseContent: [
        ':root {',
        '  --stroll-ink: #111111;',
        '}',
        '.btn-primary {',
        '  color: var(--stroll-ink);',
        '}',
      ].join('\n'),
      headContent: [
        ':root {',
        '  /* primary ink */',
        '  --stroll-ink: #2c2a25;',
        '}',
        '.btn-primary {',
        '  color: var(--stroll-ink);',
        '  padding: 0.5rem;',
        '}',
        '.btn-primary-lg {',
        '  font-size: 1.25rem;',
        '}',
        '/* .ignored-comment-class { content: ".ignored-string-class"; } */',
      ].join('\n'),
      patch: [
        '@@ -1,6 +1,12 @@',
        ' :root {',
        '+  /* primary ink */',
        '-  --stroll-ink: #111111;',
        '+  --stroll-ink: #2c2a25;',
        ' }',
        ' .btn-primary {',
        '   color: var(--stroll-ink);',
        '+  padding: 0.5rem;',
        ' }',
      ].join('\n'),
    })

    const vueConsumer = makeFile({
      path: 'src/components/ActionButton.vue',
      language: 'vue',
      status: 'added',
      headContent: [
        '<template>',
        '  <button class="btn-primary is-wide" :style="{ color: \'var(--stroll-ink)\' }">Go</button>',
        '  <span :class="{ \'btn-primary\': active }"></span>',
        '  <!-- <div class="btn-primary"></div> -->',
        '</template>',
        '<script setup lang="ts">',
        'const label = "btn-primary"',
        'const active = true',
        '</script>',
      ].join('\n'),
      patch: [
        '@@ -0,0 +1,9 @@',
        '+<template>',
        '+  <button class="btn-primary is-wide" :style="{ color: \'var(--stroll-ink)\' }">Go</button>',
        '+  <span :class="{ \'btn-primary\': active }"></span>',
        '+  <!-- <div class="btn-primary"></div> -->',
        '+</template>',
      ].join('\n'),
    })

    const tsxConsumer = makeFile({
      path: 'src/components/LinkButton.tsx',
      language: 'typescript',
      status: 'added',
      headContent: [
        'export function LinkButton({ ok }: { ok: boolean }) {',
        '  // <div className="btn-primary" />',
        '  const cls = clsx({ "btn-primary": ok }, "btn-secondary")',
        '  return <a className={clsx({ "btn-primary": ok })} style={{ color: "var(--stroll-ink)" }} />',
        '}',
      ].join('\n'),
    })

    const files = [stylesFile, vueConsumer, tsxConsumer]
    const index = buildPRSymbolIndex(files)

    expect(index.has('btn-primary')).toBe(true)
    expect(index.has('--stroll-ink')).toBe(true)
    expect(index.has('ignored-comment-class')).toBe(false)
    expect(index.has('ignored-string-class')).toBe(false)
    expect(index.has('5rem')).toBe(false)

    const classHover = resolveHoverSymbol('btn-primary', vueConsumer, files, index)
    expect(classHover).not.toBeNull()
    expect(classHover?.declaration.kind).toBe('cssClass')
    expect(classHover?.declaration.path).toBe('src/styles/theme.css')
    expect(classHover?.declaration.line).toBe(5)
    // Should match line 2 & 3 in ActionButton.vue and line 4 in LinkButton.tsx,
    // NOT the HTML comment, NOT `const label = "btn-primary"`, NOT `.btn-primary-lg`, and NOT `cls = clsx(...)`.
    expect(classHover?.usages).toEqual([
      {
        path: 'src/components/ActionButton.vue',
        line: 2,
        preview: '<button class="btn-primary is-wide" :style="{ color: \'var(--stroll-ink)\' }">Go</button>',
        change: 'add',
      },
      {
        path: 'src/components/ActionButton.vue',
        line: 3,
        preview: '<span :class="{ \'btn-primary\': active }"></span>',
        change: 'add',
      },
      {
        path: 'src/components/LinkButton.tsx',
        line: 4,
        preview: 'return <a className={clsx({ "btn-primary": ok })} style={{ color: "var(--stroll-ink)" }} />',
        change: 'add',
      },
    ])

    const varHover = resolveHoverSymbol('--stroll-ink', vueConsumer, files, index)
    expect(varHover).not.toBeNull()
    expect(varHover?.declaration.kind).toBe('cssVar')
    expect(varHover?.declaration.value).toBe('#2c2a25')
    expect(varHover?.declaration.baseValue).toBe('#111111')
    expect(varHover?.usages.map((u) => `${u.path}:${u.line}`)).toEqual([
      'src/components/ActionButton.vue:2',
      'src/components/LinkButton.tsx:4',
      'src/styles/theme.css:6',
    ])
  })

  it('indexes nested SCSS and indented Sass selectors and scopes Vue <style scoped> classes to their file', () => {
    const scssFile = makeFile({
      path: 'src/styles/card.scss',
      language: 'scss',
      headContent: [
        '.card-shell {',
        '  .card-title {',
        '    color: var(--card-fg);',
        '  }',
        '}',
      ].join('\n'),
    })

    const sassFile = makeFile({
      path: 'src/styles/badge.sass',
      language: 'sass',
      headContent: [
        '.pill-badge',
        '  --pill-bg: #eee',
        '  background: var(--pill-bg)',
      ].join('\n'),
    })

    const scopedVue = makeFile({
      path: 'src/components/LocalCard.vue',
      language: 'vue',
      headContent: [
        '<template><div class="local-only"></div></template>',
        '<style scoped>',
        '.local-only {',
        '  display: grid;',
        '}',
        '</style>',
      ].join('\n'),
    })

    const otherVue = makeFile({
      path: 'src/components/Other.vue',
      language: 'vue',
      headContent: '<template><div class="local-only"></div></template>',
    })

    const files = [scssFile, sassFile, scopedVue, otherVue]
    const index = buildPRSymbolIndex(files)

    expect(index.get('card-title')?.[0]).toMatchObject({
      kind: 'cssClass',
      language: 'scss',
      line: 2,
    })
    expect(index.get('pill-badge')?.[0]).toMatchObject({
      kind: 'cssClass',
      language: 'sass',
      line: 1,
    })
    expect(index.get('--pill-bg')?.[0]).toMatchObject({
      kind: 'cssVar',
      language: 'sass',
      value: '#eee',
    })

    // <style scoped> class is visible in LocalCard.vue, not in Other.vue
    expect(resolveHoverSymbol('local-only', scopedVue, files, index)).not.toBeNull()
    expect(resolveHoverSymbol('local-only', otherVue, files, index)).toBeNull()
    expect(
      createHoverableSymbols({ index, currentPath: otherVue.path }).has('local-only'),
    ).toBe(false)
  })
})

describe('buildLineTokenParts CSS class and custom property hover tokenization', () => {
  it('makes kebab-case CSS classes and --custom-properties hoverable in CSS, Vue class/style, and TSX className/style while suppressing plain strings', () => {
    const symbols = new Set(['btn-primary', 'btn-secondary', '--stroll-ink', 'Config', 'foo', 'bar'])

    const cssSpans = highlightLinesWithCodeMirror(
      ['.btn-primary { color: var(--stroll-ink); --stroll-ink: #2c2a25; }'],
      'css',
    )[0]
    expect(
      buildLineTokenParts(cssSpans, symbols)
        .filter((p) => p.ident !== null)
        .map((p) => p.ident),
    ).toEqual(['btn-primary', '--stroll-ink', '--stroll-ink'])

    const vueLines = highlightLinesWithCodeMirror(
      [
        '<button class="btn-primary other" :style="{ color: \'var(--stroll-ink)\' }">Hi</button>',
        '<div data-label="btn-primary"></div>',
      ],
      'vue',
    )
    expect(
      buildLineTokenParts(vueLines[0], symbols)
        .filter((p) => p.ident !== null)
        .map((p) => p.ident),
    ).toEqual(['btn-primary', '--stroll-ink'])
    expect(
      buildLineTokenParts(vueLines[1], symbols)
        .filter((p) => p.ident !== null)
        .map((p) => p.ident),
    ).toEqual([])

    const tsxLines = highlightLinesWithCodeMirror(
      [
        '<button className={clsx({ "btn-primary": ok }, "btn-secondary")} style={{ color: "var(--stroll-ink)" }} />',
        'const s = "Config btn-primary"',
        'const diff = foo - bar',
      ],
      'typescript',
    )
    expect(
      buildLineTokenParts(tsxLines[0], symbols)
        .filter((p) => p.ident !== null)
        .map((p) => p.ident),
    ).toEqual(['btn-primary', 'btn-secondary', '--stroll-ink'])
    expect(
      buildLineTokenParts(tsxLines[1], symbols)
        .filter((p) => p.ident !== null)
        .map((p) => p.ident),
    ).toEqual([])
    expect(
      buildLineTokenParts(tsxLines[2], symbols)
        .filter((p) => p.ident !== null)
        .map((p) => p.ident),
    ).toEqual(['foo', 'bar'])
  })
})
