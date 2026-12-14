import { describe, expect, it } from 'vitest'
import {
  isVideoAttachmentUrl,
  parseChecklistProgress,
  renderSafeMarkdown,
  renderSafeMarkdownBlocks,
  resolveRelativeRepoPath,
  toggleChecklistItem,
} from '../markdown'

describe('renderSafeMarkdown', () => {
  it('returns empty string for blank input', () => {
    expect(renderSafeMarkdown('')).toBe('')
    expect(renderSafeMarkdown('   \n\t  ')).toBe('')
  })

  it('escapes raw HTML to prevent XSS', () => {
    const html = renderSafeMarkdown('<script>alert("xss")</script> <img src=x onerror=alert(1)>')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
  })

  it('blocks unsafe link and image protocols', () => {
    const html = renderSafeMarkdown('[click](javascript:alert(1)) ![pic](data:text/html,<script>)')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('<img ')
    expect(html).toContain('click (javascript:alert(1))')
    expect(html).toContain('pic (data:text/html,&lt;script&gt;)')
  })

  it('renders headings h1 through h6', () => {
    const html = renderSafeMarkdown('# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6')
    expect(html).toContain('<h1 ')
    expect(html).toContain('<h2 ')
    expect(html).toContain('<h3 ')
    expect(html).toContain('<h4 ')
    expect(html).toContain('<h5 ')
    expect(html).toContain('<h6 ')
  })

  it('renders inline formatting without mangling snake_case or inline code', () => {
    const html = renderSafeMarkdown(
      '**bold** __also__ *em* _under_ ***both*** ~~strike~~ `my_var *keep*` snake_case_name',
    )
    expect(html).toContain('<strong class="font-semibold text-ink">bold</strong>')
    expect(html).toContain('<strong class="font-semibold text-ink">also</strong>')
    expect(html).toContain('<em class="italic">em</em>')
    expect(html).toContain('<em class="italic">under</em>')
    expect(html).toContain('<strong class="font-semibold text-ink"><em class="italic">both</em></strong>')
    expect(html).toContain('<del class="text-ink-muted line-through">strike</del>')
    expect(html).toContain('>my_var *keep*</code>')
    expect(html).toContain('snake_case_name')
    expect(html).not.toContain('<em class="italic">case</em>')
  })

  it('renders double-backtick inline code containing single backticks', () => {
    const html = renderSafeMarkdown('Use `` `foo` `` here')
    expect(html).toContain('>`foo`</code>')
  })

  it('renders links (including parentheses in URL), bare URLs, and safe images', () => {
    const html = renderSafeMarkdown(
      'See [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)) and https://example.com/a and ![logo](https://example.com/logo.png)',
    )
    expect(html).toContain('href="https://en.wikipedia.org/wiki/Foo_(bar)"')
    expect(html).toContain('data-external-url="https://en.wikipedia.org/wiki/Foo_(bar)"')
    expect(html).toContain('href="https://example.com/a"')
    expect(html).toContain('<img src="https://example.com/logo.png" alt="logo"')
  })

  it('renders fenced code blocks with backticks or tildes and escapes code content', () => {
    const html = renderSafeMarkdown('```ts\nconst x = "<tag>"\n```\n\n~~~\nplain\n~~~')
    expect(html).toContain('>ts</div>')
    expect(html).toContain('const x = &quot;&lt;tag&gt;&quot;')
    expect(html).toContain('<pre ')
    expect(html).toContain('plain')
    expect(html).toContain('data-copy-code')
  })

  it('adds copy button to fenced code blocks but not inline code spans', () => {
    const inlineOnly = renderSafeMarkdown('Use `const a = 1` here')
    expect(inlineOnly).not.toContain('data-copy-code')

    const withLang = renderSafeMarkdown('```js\nconsole.log("<ok>")\n```')
    expect(withLang).toContain('data-copy-code')
    expect(withLang).toContain('console.log(&quot;&lt;ok&gt;&quot;)')

    const withoutLang = renderSafeMarkdown('```\nplain block\n```')
    expect(withoutLang).toContain('data-copy-code')
    expect(withoutLang).toContain('plain block')
  })

  it('renders standalone video attachment URLs as inline <video> with fallback link', () => {
    const assetHtml = renderSafeMarkdown(
      'https://github.com/user-attachments/assets/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
    )
    expect(assetHtml).toContain('<video controls')
    expect(assetHtml).toContain('data-video-attachment="https://github.com/user-attachments/assets/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d"')
    expect(assetHtml).toContain('Open in browser')

    const mp4Html = renderSafeMarkdown('https://cdn.example.com/demo/clip.mp4')
    expect(mp4Html).toContain('<video controls')

    const linkHtml = renderSafeMarkdown('https://example.com/docs/guide')
    expect(linkHtml).not.toContain('<video')
    expect(linkHtml).toContain('data-external-url="https://example.com/docs/guide"')

    expect(isVideoAttachmentUrl('javascript:alert(1).mp4')).toBe(false)
    expect(isVideoAttachmentUrl('data:video/mp4;base64,AAAA')).toBe(false)
  })

  it('renders @mentions and #PR references outside code spans and headings', () => {
    const html = renderSafeMarkdown(
      'Thanks @alice! See #42, other/repo#7, and https://github.com/acme/stroll/pull/99. Ignore `@bob` and `#123`.',
      { repoContext: { owner: 'acme', repo: 'stroll' } },
    )
    expect(html).toContain('data-mention="alice"')
    expect(html).not.toContain('data-mention="bob"')
    expect(html).toContain('data-pr-ref="acme/stroll#42"')
    expect(html).toContain('data-pr-ref="other/repo#7"')
    expect(html).toContain('data-pr-ref="acme/stroll#99"')
    expect(html).not.toContain('data-pr-ref="acme/stroll#123"')
  })

  it('renders GFM tables with column alignments', () => {
    const md = [
      '| Name | Count | Ratio |',
      '| :--- | :---: | ---: |',
      '| **alpha** | `10` | 50% |',
      '| beta | 20 | 100% |',
    ].join('\n')
    const html = renderSafeMarkdown(md)
    expect(html).toContain('<table ')
    expect(html).toContain('text-left">Name</th>')
    expect(html).toContain('text-center">Count</th>')
    expect(html).toContain('text-right">Ratio</th>')
    expect(html).toContain('<strong class="font-semibold text-ink">alpha</strong>')
    expect(html).toContain('>10</code>')
    expect(html).toContain('beta')
  })

  it('renders nested lists and GitHub task checkboxes', () => {
    const md = [
      '- [x] Done item',
      '- [ ] Pending item',
      '  - Nested bullet',
      '  1. Nested ordered',
    ].join('\n')
    const html = renderSafeMarkdown(md)
    expect(html).toContain('aria-label="Checked"')
    expect(html).toContain('aria-label="Unchecked"')
    expect(html).toContain('Nested bullet')
    expect(html).toContain('<ol ')
    expect(html).toContain('Nested ordered')
  })

  it('renders blockquotes and GitHub alert callouts', () => {
    const html = renderSafeMarkdown('> Simple quote\n\n> [!WARNING]\n> Watch out for **edge cases**')
    expect(html).toContain('<blockquote ')
    expect(html).toContain('Simple quote')
    expect(html).toContain('Warning</div>')
    expect(html).toContain('Watch out for <strong class="font-semibold text-ink">edge cases</strong>')
  })

  it('renders GitHub suggestion blocks with optional original lines', () => {
    const md = ['Consider:', '```suggestion', 'const total = count * 2', '```'].join('\n')
    const html = renderSafeMarkdown(md, { originalLines: ['const total = count'] })
    expect(html).toContain('Suggested change')
    expect(html).toContain('const total = count')
    expect(html).toContain('const total = count * 2')
  })

  it('strips GitHub HTML comments outside code blocks while preserving comments inside code', () => {
    const md = [
      '## Summary',
      '<!-- PR template hint',
      'multi-line comment -->',
      'Visible text <!-- inline hidden --> continues.',
      '',
      'Inline `<!-- kept in backticks -->` stays visible.',
      '',
      '```html',
      '<!-- kept in fenced block -->',
      '```',
    ].join('\n')

    const html = renderSafeMarkdown(md)
    expect(html).toContain('Summary')
    expect(html).toContain('Visible text  continues.')
    expect(html).not.toContain('PR template hint')
    expect(html).not.toContain('inline hidden')
    expect(html).toContain('&lt;!-- kept in backticks --&gt;')
    expect(html).toContain('&lt;!-- kept in fenced block --&gt;')
  })

  it('strips HTML comments that contain backticks or fenced code blocks', () => {
    const md = [
      '<!-- PR template: run `bun run test` and check `Fixes #123` -->',
      '<!--',
      '```ts',
      'const example = true',
      '```',
      '-->',
      'Actual PR description.',
    ].join('\n')

    const html = renderSafeMarkdown(md)
    expect(html).toContain('Actual PR description.')
    expect(html).not.toContain('PR template')
    expect(html).not.toContain('bun run test')
    expect(html).not.toContain('const example')
  })

  it('returns empty string when markdown only contains HTML comments', () => {
    expect(renderSafeMarkdown('<!-- Describe your changes -->\n\n<!-- Checklist -->')).toBe('')
  })
})

describe('checklist helpers', () => {
  it('counts task items while ignoring fenced code blocks and HTML comments', () => {
    const md = [
      '<!--',
      '- [ ] Ignored in comment',
      '-->',
      '```md',
      '- [x] Ignored in code block',
      '```',
      '- [x] First done',
      '- [X] Second uppercase done',
      '  - [ ] Nested pending',
      '* [ ] Asterisk pending',
      '1. [ ] Ordered list is not a task list',
    ].join('\n')

    expect(parseChecklistProgress(md)).toEqual({ total: 4, completed: 2 })
  })

  it('toggles a specific checklist item by index while preserving formatting and comments', () => {
    const md = [
      '<!-- keep me -->',
      '- [x] First',
      '- [ ] Second',
      '  - [X] Third',
    ].join('\r\n')

    const afterCheck = toggleChecklistItem(md, 1)
    expect(afterCheck).toBe(
      ['<!-- keep me -->', '- [x] First', '- [x] Second', '  - [X] Third'].join('\r\n'),
    )

    const afterUncheck = toggleChecklistItem(afterCheck, 2)
    expect(afterUncheck).toBe(
      ['<!-- keep me -->', '- [x] First', '- [x] Second', '  - [ ] Third'].join('\r\n'),
    )

    expect(toggleChecklistItem(md, 99)).toBe(md)
  })

  it('renders interactive task buttons with data-task-index when interactiveChecklist is true', () => {
    const html = renderSafeMarkdown('- [x] Done\n- [ ] Todo', { interactiveChecklist: true })
    expect(html).toContain('<button type="button" data-task-index="0" aria-label="Checked"')
    expect(html).toContain('<button type="button" data-task-index="1" aria-label="Unchecked"')
  })
})

describe('renderSafeMarkdownBlocks', () => {
  it('tracks accurate 1-based line ranges across blocks, lists, tables, and code fences', () => {
    const md = [
      '# Title',
      '',
      'Line 3 para',
      'Line 4 para',
      '',
      '- First item',
      '- Second item',
      '  - Nested item',
      '',
      '| Col A | Col B |',
      '| :--- | ---: |',
      '| 1 | 2 |',
      '',
      '```ts',
      'const a = 1',
      '```',
    ].join('\n')

    const blocks = renderSafeMarkdownBlocks(md)
    expect(blocks.map((b) => [b.kind, b.startLine, b.endLine])).toEqual([
      ['heading', 1, 1],
      ['paragraph', 3, 4],
      ['list', 6, 8],
      ['table', 10, 12],
      ['code', 14, 16],
    ])

    expect(blocks[2].listMeta?.items.map((it) => [it.startLine, it.endLine])).toEqual([
      [6, 6],
      [7, 8],
    ])
    expect(blocks[3].tableMeta?.rows.map((r) => r.line)).toEqual([12])
    expect(blocks[4].codeMeta?.contentStartLine).toBe(15)
  })

  it('preserves source line numbers when stripping multi-line HTML comments', () => {
    const md = [
      '<!--',
      'template note',
      '-->',
      '# Heading on line 4',
      '',
      'Paragraph on line 6',
    ].join('\n')

    const blocks = renderSafeMarkdownBlocks(md)
    expect(blocks.map((b) => [b.kind, b.startLine, b.endLine])).toEqual([
      ['heading', 4, 4],
      ['paragraph', 6, 6],
    ])
  })
})

describe('markdown image rendering', () => {
  it('renders safe HTML <img> tags with sanitized dimensions and strips event handlers', () => {
    const md =
      '<img width="640" height="360" alt="Dashboard screenshot" title="After fix" src="https://github.com/user-attachments/assets/abc-123" onerror="alert(1)" style="position:fixed" />'
    const html = renderSafeMarkdown(md)

    expect(html).toContain('<img ')
    expect(html).toContain('src="https://github.com/user-attachments/assets/abc-123"')
    expect(html).toContain('alt="Dashboard screenshot"')
    expect(html).toContain('title="After fix"')
    expect(html).toContain('style="width: 640px; max-height: 360px"')
    expect(html).toContain('data-md-image="1"')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('position:fixed')
  })

  it('renders multi-line HTML <img> and <picture> wrappers safely', () => {
    const md = [
      '<picture>',
      '  <source media="(prefers-color-scheme: dark)" srcset="https://example.com/dark.png">',
      '  <img alt="Architecture" width="50%" src="https://example.com/light.png?a=1&b=2">',
      '</picture>',
    ].join('\n')
    const html = renderSafeMarkdown(md)

    expect(html).toContain('src="https://example.com/light.png?a=1&amp;b=2"')
    expect(html).toContain('alt="Architecture"')
    expect(html).toContain('style="width: 50%"')
    expect(html).not.toContain('&lt;picture')
  })

  it('rejects unsafe protocols and invalid dimensions in HTML <img> tags', () => {
    const badProto = renderSafeMarkdown('<img src="javascript:alert(1)" alt="bad" />')
    expect(badProto).not.toContain('<img ')

    const badDim = renderSafeMarkdown(
      '<img src="https://example.com/ok.png" width="999999" height="calc(100px)" alt="ok" />',
    )
    expect(badDim).toContain('<img ')
    expect(badDim).not.toContain('style=')
  })

  it('renders inline markdown images with titles and angle-bracket URLs', () => {
    const md =
      '![Chart](https://example.com/chart.png "Latency p99") and ![Spaces](<https://example.com/my diagram.png> \'Flow\')'
    const html = renderSafeMarkdown(md)

    expect(html).toContain('src="https://example.com/chart.png"')
    expect(html).toContain('alt="Chart"')
    expect(html).toContain('title="Latency p99"')
    expect(html).toContain('src="https://example.com/my diagram.png"')
    expect(html).toContain('title="Flow"')
  })

  it('renders reference-style images (full, collapsed, shortcut) and strips definitions while keeping line numbers', () => {
    const md = [
      '# Overview',
      '',
      '![System Diagram][arch] ![Badge][] ![Logo]',
      '',
      '[arch]: https://example.com/arch.png "System Architecture"',
      '[badge]: https://example.com/badge.svg',
      '[logo]: <https://example.com/logo v2.png> \'Brand Logo\'',
      '',
      'After defs on line 9',
    ].join('\n')

    const blocks = renderSafeMarkdownBlocks(md)
    expect(blocks.map((b) => [b.kind, b.startLine, b.endLine])).toEqual([
      ['heading', 1, 1],
      ['paragraph', 3, 3],
      ['paragraph', 9, 9],
    ])

    const paraHtml = blocks[1].html
    expect(paraHtml).toContain('src="https://example.com/arch.png"')
    expect(paraHtml).toContain('title="System Architecture"')
    expect(paraHtml).toContain('src="https://example.com/badge.svg"')
    expect(paraHtml).toContain('src="https://example.com/logo v2.png"')
    expect(paraHtml).toContain('title="Brand Logo"')
    expect(blocks.map((b) => b.html).join('')).not.toContain('[arch]:')
  })

  it('resolves relative image paths safely against filePath and repo/commit context', () => {
    expect(resolveRelativeRepoPath('./assets/flow.png', 'docs/webhooks.md')).toBe('docs/assets/flow.png')
    expect(resolveRelativeRepoPath('../img/logo.svg', 'docs/guides/intro.md')).toBe('docs/img/logo.svg')
    expect(resolveRelativeRepoPath('/public/banner.png', 'docs/webhooks.md')).toBe('public/banner.png')
    expect(resolveRelativeRepoPath('../../outside.png', 'docs/webhooks.md')).toBeNull()
    expect(resolveRelativeRepoPath('javascript:alert(1)', 'docs/webhooks.md')).toBeNull()
    expect(resolveRelativeRepoPath('//evil.com/x.png', 'docs/webhooks.md')).toBeNull()

    const html = renderSafeMarkdown('![Flow](./assets/flow.png "Webhook flow")', {
      repoContext: { owner: 'acme', repo: 'stroll' },
      imageContext: {
        filePath: 'docs/webhooks.md',
        refOid: 'abc1234',
        side: 'head',
      },
    })

    expect(html).toContain(
      'src="https://raw.githubusercontent.com/acme/stroll/abc1234/docs/assets/flow.png"',
    )
    expect(html).toContain('data-md-repo-path="docs/assets/flow.png"')
    expect(html).toContain('data-md-ref-oid="abc1234"')
    expect(html).toContain('data-md-side="head"')
    expect(html).toContain('title="Webhook flow"')
  })
})
