export interface DocCommentTag {
  /** Normalized tag name without leading `@` or angle brackets (e.g. `param`, `returns`, `throws`). */
  kind: string
  /** Optional parameter, type parameter, or exception name (e.g. `endpoint`, `T`, `ArgumentNullException`). */
  name?: string
  /** Optional type annotation from JSDoc (e.g. `number` in `@param {number} count`). */
  type?: string
  /** Cleaned description text for this tag (may be empty for bare tags like `@deprecated`). */
  description: string
}

export interface ParsedDocComment {
  /** Cleaned summary / prose body (empty string if the docblock only contains tags). */
  summary: string
  /** Structured tags parsed from JSDoc `@tag` lines or C# XML doc elements. */
  tags: DocCommentTag[]
}

const XML_DOC_TAG_RE =
  /<(summary|remarks|param|typeparam|returns|value|exception|example|seealso)\b[^>]*>/i

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function stripCrefPrefix(cref: string): string {
  return cref.replace(/^[A-Z]:/, '').trim()
}

function cleanInlineXml(text: string): string {
  let out = text
  // <para>...</para> -> paragraph break
  out = out.replace(/<\/?para\s*>/gi, '\n\n')
  // <see cref="T:Foo">Custom Label</see> -> Custom Label
  out = out.replace(/<see\b[^>]*>([\s\S]*?)<\/see>/gi, (_, inner: string) => inner.trim())
  // <see cref="T:Foo" /> -> Foo
  out = out.replace(
    /<see\b[^>]*\bcref\s*=\s*["']([^"']+)["'][^>]*\/>/gi,
    (_, cref: string) => stripCrefPrefix(cref),
  )
  // <see langword="null" /> -> null
  out = out.replace(
    /<see\b[^>]*\blangword\s*=\s*["']([^"']+)["'][^>]*\/>/gi,
    (_, word: string) => word.trim(),
  )
  // <paramref name="x" /> / <typeparamref name="T" /> -> x / T
  out = out.replace(
    /<(?:paramref|typeparamref)\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*\/>/gi,
    (_, name: string) => name.trim(),
  )
  // <c>code</c> -> code
  out = out.replace(/<c>([\s\S]*?)<\/c>/gi, (_, code: string) => code.trim())
  // Strip any remaining simple inline XML tags like <b>, <i>, <code>
  out = out.replace(/<\/?(?:b|i|em|strong|code|br)\s*\/?>/gi, '')
  return decodeXmlEntities(out)
}

/**
 * Remove leading/trailing blank lines and strip common leading indentation
 * across non-empty lines.
 */
function dedentLines(lines: string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start].trim() === '') start++
  while (end > start && lines[end - 1].trim() === '') end--
  const sliced = lines.slice(start, end)
  if (sliced.length === 0) return []

  let minIndent = Infinity
  for (const line of sliced) {
    if (line.trim() === '') continue
    const match = line.match(/^[ \t]*/)
    const indent = match ? match[0].length : 0
    if (indent < minIndent) minIndent = indent
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) {
    return sliced.map((l) => l.trimEnd())
  }
  return sliced.map((l) => (l.trim() === '' ? '' : l.slice(minIndent).trimEnd()))
}

/**
 * Strip raw comment delimiters (`/**`, `*`, `* /`, `///`, `//`, `#`, `--`, `<!-- -->`)
 * while preserving meaningful content and relative indentation.
 */
function stripRawCommentDelimiters(raw: string): string[] {
  const normalized = raw.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return []

  // HTML / Vue comment: <!-- ... -->
  if (normalized.startsWith('<!--') && normalized.endsWith('-->')) {
    const inner = normalized.slice(4, -3)
    return dedentLines(inner.split('\n'))
  }

  // Block comment: /* ... */ or /** ... */ or /*! ... */
  if (normalized.startsWith('/*') && normalized.endsWith('*/')) {
    const lines = normalized.split('\n')
    if (lines.length === 1) {
      const inner = normalized
        .replace(/^\/\*+!?/, '')
        .replace(/\*+\/$/, '')
        .trim()
      return inner ? [inner] : []
    }

    const cleaned: string[] = []
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i]
      if (i === 0) {
        line = line.replace(/^\s*\/\*+!?\s?/, '')
      } else if (i === lines.length - 1) {
        line = line.replace(/\*+\/\s*$/, '').replace(/^\s*\*(?: ?|$)/, '')
      } else {
        line = line.replace(/^\s*\*(?: ?|$)/, '')
      }
      cleaned.push(line)
    }
    return dedentLines(cleaned)
  }

  // Line comments: ///, //!, //, #, ---, --
  const lines = normalized.split('\n')
  const cleaned = lines.map((line) => {
    if (/^\s*\/{2,3}!?/.test(line)) {
      return line.replace(/^\s*\/{2,3}!? ?/, '')
    }
    if (/^\s*#+/.test(line)) {
      return line.replace(/^\s*#+ ?/, '')
    }
    if (/^\s*-{2,3}/.test(line)) {
      return line.replace(/^\s*-{2,3} ?/, '')
    }
    return line
  })
  return dedentLines(cleaned)
}

/**
 * Reflow hard-wrapped prose lines within paragraphs so 80-column docblocks
 * read cleanly in a compact popover, while preserving paragraph breaks,
 * bullet/numbered lists, indented code lines, and fenced code blocks.
 */
function reflowProseLines(lines: string[]): string {
  const out: string[] = []
  let inFence = false

  const isStructuredLine = (line: string): boolean => {
    const trimmed = line.trimStart()
    return (
      trimmed.startsWith('```') ||
      /^[-*•]\s/.test(trimmed) ||
      /^\d+\.\s/.test(trimmed) ||
      trimmed.startsWith('> ') ||
      /^[ \t]{2,}\S/.test(line)
    )
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      out.push(rawLine.trimEnd())
      continue
    }
    if (inFence) {
      out.push(rawLine.trimEnd())
      continue
    }
    if (trimmed === '') {
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('')
      }
      continue
    }

    if (
      out.length > 0 &&
      out[out.length - 1] !== '' &&
      !isStructuredLine(rawLine) &&
      !isStructuredLine(out[out.length - 1])
    ) {
      out[out.length - 1] = `${out[out.length - 1]} ${trimmed}`
    } else {
      out.push(isStructuredLine(rawLine) ? rawLine.trimEnd() : trimmed)
    }
  }

  // Trim any trailing empty separator
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

function parseXmlDocComment(text: string): ParsedDocComment | null {
  const summaryParts: string[] = []
  const tags: DocCommentTag[] = []

  // Match self-closing <seealso cref="..." /> or paired <tag ...>...</tag>
  const tokenRe =
    /<(summary|remarks|param|typeparam|returns|value|exception|example)\b([^>]*)>([\s\S]*?)<\/\1>|<seealso\b([^>]*)\/>/gi

  let match: RegExpExecArray | null
  let matchedAny = false

  while ((match = tokenRe.exec(text)) !== null) {
    matchedAny = true
    if (match[4] !== undefined) {
      // <seealso cref="..." />
      const crefMatch = match[4].match(/\bcref\s*=\s*["']([^"']+)["']/i)
      if (crefMatch) {
        tags.push({
          kind: 'see',
          name: stripCrefPrefix(crefMatch[1]),
          description: '',
        })
      }
      continue
    }

    const rawTag = match[1].toLowerCase()
    const attrs = match[2] ?? ''
    const body = reflowProseLines(cleanInlineXml(match[3] ?? '').split('\n'))

    if (rawTag === 'summary') {
      if (body) summaryParts.push(body)
      continue
    }

    if (rawTag === 'param' || rawTag === 'typeparam') {
      const nameMatch = attrs.match(/\bname\s*=\s*["']([^"']+)["']/i)
      tags.push({
        kind: rawTag,
        name: nameMatch ? nameMatch[1].trim() : undefined,
        description: body,
      })
      continue
    }

    if (rawTag === 'exception') {
      const crefMatch = attrs.match(/\bcref\s*=\s*["']([^"']+)["']/i)
      tags.push({
        kind: 'exception',
        name: crefMatch ? stripCrefPrefix(crefMatch[1]) : undefined,
        description: body,
      })
      continue
    }

    if (body) {
      tags.push({
        kind: rawTag,
        description: body,
      })
    }
  }

  if (!matchedAny) return null

  const summary = summaryParts.join('\n\n').trim()
  if (!summary && tags.length === 0) return null
  return { summary, tags }
}

/**
 * Extract a balanced `{...}` type annotation at the start of `text`, if present.
 */
function consumeBracedType(text: string): { type?: string; rest: string } {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('{')) return { rest: trimmed }

  let depth = 0
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '{') depth++
    else if (trimmed[i] === '}') {
      depth--
      if (depth === 0) {
        const type = trimmed.slice(1, i).trim()
        const rest = trimmed.slice(i + 1).trimStart()
        return { type: type || undefined, rest }
      }
    }
  }
  return { rest: trimmed }
}

function normalizeTagKind(rawKind: string): string {
  const lower = rawKind.toLowerCase()
  if (lower === 'return') return 'returns'
  if (lower === 'arg' || lower === 'argument') return 'param'
  if (lower === 'throw') return 'throws'
  return lower
}

function parseJsDocTag(rawKind: string, rawBody: string): DocCommentTag {
  const kind = normalizeTagKind(rawKind)
  const body = rawBody.trim()

  if (kind === 'param' || kind === 'typeparam' || kind === 'template') {
    const { type, rest } = consumeBracedType(body)
    // Match `[name=default]`, `[name]`, `...name`, or `name`
    const nameMatch = rest.match(/^(\[[^\]]+\]|\.{3}[\w$.]+|[\w$.]+)(?:\s*[-–—:]\s*|\s+|$)([\s\S]*)$/)
    if (nameMatch) {
      return {
        kind: kind === 'template' ? 'typeparam' : kind,
        name: nameMatch[1],
        type,
        description: nameMatch[2].trim(),
      }
    }
    return {
      kind: kind === 'template' ? 'typeparam' : kind,
      type,
      description: rest,
    }
  }

  if (kind === 'returns' || kind === 'throws' || kind === 'exception' || kind === 'type') {
    const { type, rest } = consumeBracedType(body)
    const cleanedDesc = rest.replace(/^[-–—:]\s*/, '').trim()
    return {
      kind,
      type,
      description: cleanedDesc,
    }
  }

  return {
    kind,
    description: body.replace(/^[-–—:]\s*/, '').trim(),
  }
}

/**
 * Parse a raw leading doc comment (JSDoc, C# XML doc, Rust `///`, Python `#`,
 * SQL `--`, or Vue `<!-- -->`) into a clean summary and structured tags.
 * Returns `null` if the comment contains no visible text after stripping.
 */
export function parseDocComment(raw: string | null | undefined): ParsedDocComment | null {
  if (!raw) return null

  const lines = stripRawCommentDelimiters(raw)
  if (lines.length === 0) return null

  const joined = lines.join('\n')
  if (XML_DOC_TAG_RE.test(joined)) {
    const xmlParsed = parseXmlDocComment(joined)
    if (xmlParsed) return xmlParsed
  }

  const summaryLines: string[] = []
  const rawTags: Array<{ kind: string; lines: string[] }> = []

  for (const line of lines) {
    const tagMatch = line.match(/^@([a-zA-Z][\w-]*)(?:\s+(.*)|\s*)$/)
    if (tagMatch) {
      rawTags.push({
        kind: tagMatch[1],
        lines: tagMatch[2] ? [tagMatch[2]] : [],
      })
    } else if (rawTags.length > 0) {
      rawTags[rawTags.length - 1].lines.push(line)
    } else {
      summaryLines.push(line)
    }
  }

  const summary = reflowProseLines(summaryLines)
  const tags = rawTags.map((t) => {
    const isExample = t.kind.toLowerCase() === 'example'
    const tagLines = isExample
      ? dedentLines(t.lines)
      : t.lines.map((l, idx) => (idx === 0 ? l : l.trimStart()))
    return parseJsDocTag(t.kind, reflowProseLines(tagLines))
  })

  if (!summary && tags.length === 0) return null
  return { summary, tags }
}
