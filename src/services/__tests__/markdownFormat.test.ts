import { describe, expect, it } from 'vitest'
import {
  applyMarkdownFormat,
  computeTextDiff,
  extractHttpUrl,
  formatPastedLink,
  handleMarkdownBackspace,
  handleMarkdownEnter,
  handleMarkdownTab,
  handleMarkdownWrapSelection,
} from '../markdownFormat'

describe('extractHttpUrl', () => {
  it('accepts http and https URLs with optional surrounding whitespace', () => {
    expect(extractHttpUrl('https://github.com/org/repo/pull/1')).toBe(
      'https://github.com/org/repo/pull/1',
    )
    expect(extractHttpUrl('  http://localhost:1420/foo?bar=1#baz  ')).toBe(
      'http://localhost:1420/foo?bar=1#baz',
    )
  })

  it('rejects non-URLs, non-http protocols, and strings with internal whitespace', () => {
    expect(extractHttpUrl('hello world')).toBeNull()
    expect(extractHttpUrl('https://a.com https://b.com')).toBeNull()
    expect(extractHttpUrl('ftp://example.com/file')).toBeNull()
    expect(extractHttpUrl('[label](https://example.com)')).toBeNull()
  })
})

describe('formatPastedLink', () => {
  it('formats a pasted URL as [](url) and leaves cursor inside [] when nothing is selected', () => {
    const result = formatPastedLink('See ', 'https://example.com/docs', 4, 4)
    expect(result).toEqual({
      text: 'See [](https://example.com/docs)',
      selectionStart: 5,
      selectionEnd: 5,
    })
  })

  it('wraps selected text as [selected](url) and places cursor after the link', () => {
    const result = formatPastedLink('Check the docs here', 'https://example.com', 10, 14)
    expect(result).toEqual({
      text: 'Check the [docs](https://example.com) here',
      selectionStart: 37,
      selectionEnd: 37,
    })
  })

  it('treats whitespace-only selection as empty and places cursor inside []', () => {
    const result = formatPastedLink('See   end', 'https://example.com', 4, 5)
    expect(result).toEqual({
      text: 'See [](https://example.com) end',
      selectionStart: 5,
      selectionEnd: 5,
    })
  })

  it('returns null for non-URLs', () => {
    expect(formatPastedLink('Hello ', 'world', 6, 6)).toBeNull()
  })

  it('returns null when pasting inside an existing markdown link target', () => {
    expect(formatPastedLink('See [docs]()', 'https://example.com', 11, 11)).toBeNull()
  })

  it('returns null when pasting inside inline code or fenced code blocks', () => {
    expect(formatPastedLink('Run `curl `', 'https://example.com', 10, 10)).toBeNull()
    expect(formatPastedLink('```\nconst u = ', 'https://example.com', 14, 14)).toBeNull()
  })
})

describe('applyMarkdownFormat', () => {
  it('wraps and toggles bold, italic, strikethrough, and inline code', () => {
    const bolded = applyMarkdownFormat('hello world', 'bold', 6, 11)
    expect(bolded).toEqual({
      text: 'hello **world**',
      selectionStart: 8,
      selectionEnd: 13,
    })

    const unbolded = applyMarkdownFormat(bolded.text, 'bold', bolded.selectionStart, bolded.selectionEnd)
    expect(unbolded).toEqual({
      text: 'hello world',
      selectionStart: 6,
      selectionEnd: 11,
    })

    expect(applyMarkdownFormat('hi', 'italic', 2, 2)).toEqual({
      text: 'hi**',
      selectionStart: 3,
      selectionEnd: 3,
    })

    expect(applyMarkdownFormat('old', 'strikethrough', 0, 3)).toEqual({
      text: '~~old~~',
      selectionStart: 2,
      selectionEnd: 5,
    })

    expect(applyMarkdownFormat('foo', 'code', 0, 3)).toEqual({
      text: '`foo`',
      selectionStart: 1,
      selectionEnd: 4,
    })
  })

  it('inserts fenced code blocks cleanly', () => {
    const empty = applyMarkdownFormat('Note:', 'codeBlock', 5, 5)
    expect(empty).toEqual({
      text: 'Note:\n```\n\n```',
      selectionStart: 10,
      selectionEnd: 10,
    })

    const wrapped = applyMarkdownFormat('const x = 1', 'codeBlock', 0, 11)
    expect(wrapped).toEqual({
      text: '```\nconst x = 1\n```',
      selectionStart: 4,
      selectionEnd: 15,
    })
  })

  it('formats links for empty selection, text selection, and URL selection', () => {
    expect(applyMarkdownFormat('See ', 'link', 4, 4)).toEqual({
      text: 'See [](url)',
      selectionStart: 7,
      selectionEnd: 10,
    })

    expect(applyMarkdownFormat('See docs', 'link', 4, 8)).toEqual({
      text: 'See [docs](url)',
      selectionStart: 11,
      selectionEnd: 14,
    })

    expect(applyMarkdownFormat('https://example.com', 'link', 0, 19)).toEqual({
      text: '[](https://example.com)',
      selectionStart: 1,
      selectionEnd: 1,
    })
  })

  it('applies and toggles quote, bullet, numbered, and task lists across lines', () => {
    const quoted = applyMarkdownFormat('a\nb', 'quote', 0, 3)
    expect(quoted).toEqual({
      text: '> a\n> b',
      selectionStart: 0,
      selectionEnd: 7,
    })
    expect(applyMarkdownFormat(quoted.text, 'quote', 0, 7)).toEqual({
      text: 'a\nb',
      selectionStart: 0,
      selectionEnd: 3,
    })

    expect(applyMarkdownFormat('one\ntwo', 'numberedList', 0, 7)).toEqual({
      text: '1. one\n2. two',
      selectionStart: 0,
      selectionEnd: 13,
    })

    expect(applyMarkdownFormat('todo', 'taskList', 4, 4)).toEqual({
      text: '- [ ] todo',
      selectionStart: 10,
      selectionEnd: 10,
    })

    expect(applyMarkdownFormat('item', 'bulletList', 0, 4)).toEqual({
      text: '- item',
      selectionStart: 0,
      selectionEnd: 6,
    })
  })
})

describe('computeTextDiff', () => {
  it('computes minimal contiguous range for insertions, wrapping, and deletions', () => {
    expect(computeTextDiff('See ', 'See [](https://example.com)')).toEqual({
      start: 4,
      end: 4,
      replacement: '[](https://example.com)',
    })

    expect(computeTextDiff('hello world', 'hello **world**')).toEqual({
      start: 6,
      end: 11,
      replacement: '**world**',
    })

    expect(computeTextDiff('- item', 'item')).toEqual({
      start: 0,
      end: 2,
      replacement: '',
    })
  })
})

describe('handleMarkdownEnter', () => {
  it('continues bullet lists with matching marker and indentation, and exits on empty item', () => {
    expect(handleMarkdownEnter('  * first', 9, 9)).toEqual({
      text: '  * first\n  * ',
      selectionStart: 14,
      selectionEnd: 14,
    })

    expect(handleMarkdownEnter('- first\n- ', 10, 10)).toEqual({
      text: '- first\n',
      selectionStart: 8,
      selectionEnd: 8,
    })
  })

  it('splits a list item when pressing Enter in the middle of the line', () => {
    expect(handleMarkdownEnter('- hello world', 8, 8)).toEqual({
      text: '- hello \n- world',
      selectionStart: 11,
      selectionEnd: 11,
    })
  })

  it('continues numbered lists with incremented numbers and exits on empty item', () => {
    expect(handleMarkdownEnter('1. first', 8, 8)).toEqual({
      text: '1. first\n2. ',
      selectionStart: 12,
      selectionEnd: 12,
    })

    expect(handleMarkdownEnter('2) second', 9, 9)).toEqual({
      text: '2) second\n3) ',
      selectionStart: 13,
      selectionEnd: 13,
    })

    expect(handleMarkdownEnter('1. first\n2. ', 12, 12)).toEqual({
      text: '1. first\n',
      selectionStart: 9,
      selectionEnd: 9,
    })
  })

  it('continues task lists with unchecked boxes even after checked items', () => {
    expect(handleMarkdownEnter('- [x] done', 10, 10)).toEqual({
      text: '- [x] done\n- [ ] ',
      selectionStart: 17,
      selectionEnd: 17,
    })

    expect(handleMarkdownEnter('- [x] done\n- [ ] ', 17, 17)).toEqual({
      text: '- [x] done\n',
      selectionStart: 11,
      selectionEnd: 11,
    })
  })

  it('continues and exits blockquotes', () => {
    expect(handleMarkdownEnter('> note', 6, 6)).toEqual({
      text: '> note\n> ',
      selectionStart: 9,
      selectionEnd: 9,
    })

    expect(handleMarkdownEnter('> note\n> ', 9, 9)).toEqual({
      text: '> note\n',
      selectionStart: 7,
      selectionEnd: 7,
    })
  })

  it('auto-closes an unclosed fenced code block and skips continuation inside fences', () => {
    expect(handleMarkdownEnter('```ts', 5, 5)).toEqual({
      text: '```ts\n\n```',
      selectionStart: 6,
      selectionEnd: 6,
    })

    // Already has a closing fence below
    expect(handleMarkdownEnter('```ts\ncode\n```', 5, 5)).toBeNull()

    // Inside a fenced code block, `- item` should not continue as a markdown list
    expect(handleMarkdownEnter('```\n- item', 10, 10)).toBeNull()
  })

  it('returns null for normal prose lines', () => {
    expect(handleMarkdownEnter('just a line', 11, 11)).toBeNull()
  })
})

describe('handleMarkdownTab', () => {
  it('indents and outdents single and multi-line list items by 2 spaces', () => {
    const indented = handleMarkdownTab('- item', 6, 6, false)
    expect(indented).toEqual({
      text: '  - item',
      selectionStart: 8,
      selectionEnd: 8,
    })

    const outdented = handleMarkdownTab('  - item', 8, 8, true)
    expect(outdented).toEqual({
      text: '- item',
      selectionStart: 6,
      selectionEnd: 6,
    })

    const multi = handleMarkdownTab('- one\n- two', 2, 11, false)
    expect(multi).toEqual({
      text: '  - one\n  - two',
      selectionStart: 4,
      selectionEnd: 15,
    })
  })

  it('indents inside fenced code blocks and returns null on normal prose', () => {
    expect(handleMarkdownTab('```\nconst x = 1', 15, 15, false)).toEqual({
      text: '```\n  const x = 1',
      selectionStart: 17,
      selectionEnd: 17,
    })

    expect(handleMarkdownTab('normal paragraph', 5, 5, false)).toBeNull()
  })
})

describe('handleMarkdownWrapSelection', () => {
  it('wraps selected text and keeps the inner text selected', () => {
    const once = handleMarkdownWrapSelection('hello world', '*', 6, 11)
    expect(once).toEqual({
      text: 'hello *world*',
      selectionStart: 7,
      selectionEnd: 12,
    })

    // Typing `*` again produces `**world**`
    const twice = handleMarkdownWrapSelection(once!.text, '*', once!.selectionStart, once!.selectionEnd)
    expect(twice).toEqual({
      text: 'hello **world**',
      selectionStart: 8,
      selectionEnd: 13,
    })

    expect(handleMarkdownWrapSelection('fn', '(', 0, 2)).toEqual({
      text: '(fn)',
      selectionStart: 1,
      selectionEnd: 3,
    })
  })

  it('returns null when selection is empty, multiline, or inside a code block', () => {
    expect(handleMarkdownWrapSelection('hello', '`', 2, 2)).toBeNull()
    expect(handleMarkdownWrapSelection('a\nb', '`', 0, 3)).toBeNull()
    expect(handleMarkdownWrapSelection('```\nfoo', '`', 4, 7)).toBeNull()
  })
})

describe('handleMarkdownBackspace', () => {
  it('removes empty list, task, and quote prefixes in one keystroke', () => {
    expect(handleMarkdownBackspace('- ', 2, 2)).toEqual({
      text: '',
      selectionStart: 0,
      selectionEnd: 0,
    })

    expect(handleMarkdownBackspace('12. ', 4, 4)).toEqual({
      text: '',
      selectionStart: 0,
      selectionEnd: 0,
    })

    expect(handleMarkdownBackspace('- [ ] ', 6, 6)).toEqual({
      text: '',
      selectionStart: 0,
      selectionEnd: 0,
    })

    expect(handleMarkdownBackspace('> ', 2, 2)).toEqual({
      text: '',
      selectionStart: 0,
      selectionEnd: 0,
    })
  })

  it('preserves leading indentation when removing an empty nested prefix', () => {
    expect(handleMarkdownBackspace('  - ', 4, 4)).toEqual({
      text: '  ',
      selectionStart: 2,
      selectionEnd: 2,
    })
  })

  it('returns null when the line has content or inside fenced code blocks', () => {
    expect(handleMarkdownBackspace('- a', 3, 3)).toBeNull()
    expect(handleMarkdownBackspace('```\n- ', 6, 6)).toBeNull()
  })
})
