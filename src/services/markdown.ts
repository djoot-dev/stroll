/**
 * Lightweight, XSS-safe GitHub-Flavored Markdown-to-HTML renderer for PR descriptions,
 * review comments, and Markdown file previews.
 * Escapes all raw HTML before applying block and inline formatting.
 * External links are tagged with `data-external-url` so callers can delegate clicks
 * to `openExternalUrl()` (Tauri plugin-opener / browser fallback).
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function unescapeBasicEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function sanitizeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed
  }
  return null
}

export interface MarkdownImageContext {
  /** Repo-relative path of the markdown file being rendered, e.g. `docs/webhooks.md` */
  filePath?: string
  /** Commit OID or ref for resolving relative image paths */
  refOid?: string
  /** Repository owner/repo (falls back to `repoContext`) */
  owner?: string
  repo?: string
  /** Diff side for looking up preloaded PR file image data URLs */
  side?: 'base' | 'head'
}

interface MarkdownRefDefinition {
  url: string
  title?: string
}

interface ResolvedImageSource {
  src: string
  originalUrl: string
  repoPath: string | null
  refOid?: string
  side?: 'base' | 'head'
}

/**
 * Resolves a relative image path against the current markdown file's repo-relative path.
 * Rejects URLs with schemes (`javascript:`, `data:`, etc.), protocol-relative URLs (`//...`),
 * and paths that traverse above the repository root.
 */
export function resolveRelativeRepoPath(rawPath: string, filePath?: string): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.startsWith('//')) return null
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null

  const cleanPath = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!cleanPath) return null

  const isRootRelative = cleanPath.startsWith('/')
  const baseSegments =
    !isRootRelative && filePath
      ? filePath.replace(/^\/+/, '').split('/').slice(0, -1).filter(Boolean)
      : []

  const rawSegments = (isRootRelative ? cleanPath.slice(1) : cleanPath).split('/')
  const resolved = [...baseSegments]

  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (resolved.length === 0) return null
      resolved.pop()
    } else {
      resolved.push(seg)
    }
  }

  return resolved.length > 0 ? resolved.join('/') : null
}

function resolveImageSource(
  rawUrl: string,
  repoContext?: { owner: string; repo: string },
  imageContext?: MarkdownImageContext,
): ResolvedImageSource | null {
  const safeHttp = sanitizeHref(rawUrl)
  if (safeHttp) {
    return {
      src: safeHttp,
      originalUrl: safeHttp,
      repoPath: null,
    }
  }

  if (!imageContext) return null
  const repoPath = resolveRelativeRepoPath(rawUrl, imageContext.filePath)
  if (!repoPath) return null

  const owner = imageContext.owner ?? repoContext?.owner
  const repo = imageContext.repo ?? repoContext?.repo
  const refOid = imageContext.refOid
  const encodedPath = repoPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  const rawGithubUrl =
    owner && repo && refOid
      ? `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(refOid)}/${encodedPath}`
      : ''

  return {
    src: rawGithubUrl,
    originalUrl: rawGithubUrl || repoPath,
    repoPath,
    refOid,
    side: imageContext.side,
  }
}

function sanitizeImageDimension(raw?: string): string | null {
  if (!raw) return null
  const trimmed = raw.trim().toLowerCase()
  const pxMatch = trimmed.match(/^(\d{1,4})(?:px)?$/)
  if (pxMatch) {
    const val = Number(pxMatch[1])
    if (val >= 1 && val <= 4000) return `${val}px`
    return null
  }
  const pctMatch = trimmed.match(/^(\d{1,3})%$/)
  if (pctMatch) {
    const val = Number(pctMatch[1])
    if (val >= 1 && val <= 100) return `${val}%`
    return null
  }
  return null
}

function buildImageTag(params: {
  resolved: ResolvedImageSource
  alt: string
  title?: string
  width?: string
  height?: string
}): string {
  const { resolved, alt, title, width, height } = params
  const safeSrc = escapeHtml(resolved.src)
  const safeOriginal = escapeHtml(resolved.originalUrl)
  const safeAlt = escapeHtml(alt)
  const safeTitle = title ? ` title="${escapeHtml(title)}"` : ''
  const repoAttrs = resolved.repoPath
    ? ` data-md-repo-path="${escapeHtml(resolved.repoPath)}"${resolved.refOid ? ` data-md-ref-oid="${escapeHtml(resolved.refOid)}"` : ''}${resolved.side ? ` data-md-side="${resolved.side}"` : ''}`
    : ''

  const safeWidth = sanitizeImageDimension(width)
  const safeHeight = sanitizeImageDimension(height)
  const styleParts: string[] = []
  if (safeWidth) styleParts.push(`width: ${safeWidth}`)
  if (safeHeight) styleParts.push(`max-height: ${safeHeight}`)
  const styleAttr = styleParts.length > 0 ? ` style="${styleParts.join('; ')}"` : ''
  const sizeClass = safeWidth || safeHeight ? 'h-auto max-w-full' : 'max-h-96 max-w-full'

  return `<img src="${safeSrc}" alt="${safeAlt}"${safeTitle} loading="lazy" data-md-image="1" data-md-image-src="${safeOriginal}"${repoAttrs}${styleAttr} class="my-2 ${sizeClass} cursor-zoom-in rounded-lg border border-border object-contain transition-opacity hover:opacity-95" />`
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

function applyEmphasis(html: string): string {
  // Bold + Italic: ***text*** or ___text___
  html = html.replace(
    /\*\*\*([^*]+)\*\*\*/g,
    '<strong class="font-semibold text-ink"><em class="italic">$1</em></strong>',
  )
  html = html.replace(
    /___([^_]+)___/g,
    '<strong class="font-semibold text-ink"><em class="italic">$1</em></strong>',
  )

  // Bold: **text** or __text__
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong class="font-semibold text-ink">$1</strong>')
  html = html.replace(/__([^_]+)__/g, '<strong class="font-semibold text-ink">$1</strong>')

  // Strikethrough: ~~text~~
  html = html.replace(/~~([^~]+)~~/g, '<del class="text-ink-muted line-through">$1</del>')

  // Italic: *text* or _text_ (avoiding snake_case identifiers)
  html = html.replace(/(^|[^\w*])\*([^*]+)\*(?!\*)/g, '$1<em class="italic">$2</em>')
  html = html.replace(/(^|[^\w_])_([^_]+)_(?![\w_])/g, '$1<em class="italic">$2</em>')

  return html
}

function buildRefChip(
  href: string,
  refKey: string,
  label: string,
  kind: 'pull' | 'issue' | 'unknown' = 'unknown',
): string {
  const safeHref = escapeHtml(href)
  const safeKey = escapeHtml(refKey)
  const safeLabel = escapeHtml(label)
  return `<a href="${safeHref}" data-pr-ref="${safeKey}" data-pr-kind="${kind}" data-external-url="${safeHref}" class="inline-flex max-w-full items-center gap-1 rounded border border-border bg-canvas-elevated/80 px-1.5 py-0.5 align-baseline font-mono text-[11px] font-medium text-ink transition-colors hover:border-terra-border hover:text-terra-text"><span data-ref-dot class="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-ink-faint"></span><span class="shrink-0">${safeLabel}</span><span data-ref-title class="hidden max-w-44 truncate font-sans text-[10.5px] font-normal text-ink-muted"></span></a>`
}

interface InlineRenderContext {
  repoContext?: { owner: string; repo: string }
  imageContext?: MarkdownImageContext
  refDefs?: Map<string, MarkdownRefDefinition>
}

function parseEscapedHtmlImgTag(
  attrString: string,
  ctx?: InlineRenderContext,
): string | null {
  const attrs: Record<string, string> = {}
  const attrRe =
    /\b(src|alt|title|width|height)\s*=\s*(?:&quot;((?:[^&]|&(?!quot;))*)&quot;|&#39;((?:[^&]|&(?!#39;))*)&#39;|([^\s&]+))/gi
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(attrString)) !== null) {
    const name = match[1].toLowerCase()
    const rawVal = match[2] ?? match[3] ?? match[4] ?? ''
    attrs[name] = unescapeBasicEntities(rawVal)
  }

  if (!attrs.src) return null
  const resolved = resolveImageSource(attrs.src, ctx?.repoContext, ctx?.imageContext)
  if (!resolved) return null

  return buildImageTag({
    resolved,
    alt: attrs.alt ?? '',
    title: attrs.title,
    width: attrs.width,
    height: attrs.height,
  })
}

function renderInline(raw: string, ctx?: InlineRenderContext): string {
  const repoContext = ctx?.repoContext
  const imageContext = ctx?.imageContext
  const refDefs = ctx?.refDefs

  // Split around inline code spans first (double or single backticks) so markdown inside isn't transformed
  const parts = raw.split(/(``(?:[^`]|`(?!`))+``|`[^`]+`)/g)
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        const inner = part.startsWith('``') && part.endsWith('``')
          ? part.slice(2, -2).trim()
          : part.slice(1, -1)
        return `<code class="rounded bg-canvas-elevated px-1.5 py-0.5 font-mono text-[0.85em] text-ink">${escapeHtml(inner)}</code>`
      }

      let html = escapeHtml(part)
      const tokens: string[] = []
      const stash = (tag: string): string => {
        const id = tokens.length
        tokens.push(tag)
        return `\u0000MDTAG${id}\u0000`
      }

      // Safe HTML <picture>...<img ...>...</picture> blocks (commonly used by GitHub for theme-aware images)
      html = html.replace(
        /&lt;picture\b(?:[^&]|&(?!gt;))*&gt;([\s\S]*?)&lt;\/picture&gt;/gi,
        (fullMatch, inner: string) => {
          const imgMatch = inner.match(/&lt;img\b((?:[^&]|&(?!gt;))*?)\/?&gt;/i)
          if (!imgMatch) return fullMatch
          const rendered = parseEscapedHtmlImgTag(imgMatch[1], ctx)
          return rendered ? stash(rendered) : fullMatch
        },
      )

      // Safe HTML <img ...> tags (e.g. pasted screenshots in GitHub PR descriptions/comments)
      html = html.replace(
        /&lt;img\b((?:[^&]|&(?!gt;))*?)\/?&gt;/gi,
        (fullMatch, attrString: string) => {
          const rendered = parseEscapedHtmlImgTag(attrString, ctx)
          return rendered ? stash(rendered) : fullMatch
        },
      )

      // Inline Markdown images: ![alt](url "optional title") or ![alt](<url with spaces> 'title')
      html = html.replace(
        /!\[([^\]]*)\]\(\s*(?:&lt;([^&]+?)&gt;|((?:[^\s()]|\([^\s()]*\))+))(?:\s+(?:&quot;((?:[^&]|&(?!quot;))*)&quot;|&#39;((?:[^&]|&(?!#39;))*)&#39;))?\s*\)/g,
        (
          _match,
          alt: string,
          angleUrl: string | undefined,
          plainUrl: string | undefined,
          dqTitle: string | undefined,
          sqTitle: string | undefined,
        ) => {
          const rawUrl = unescapeBasicEntities(angleUrl ?? plainUrl ?? '')
          const title = dqTitle !== undefined
            ? unescapeBasicEntities(dqTitle)
            : sqTitle !== undefined
              ? unescapeBasicEntities(sqTitle)
              : undefined
          const resolved = resolveImageSource(rawUrl, repoContext, imageContext)
          if (!resolved) return alt ? `${alt} (${angleUrl ?? plainUrl ?? ''})` : (angleUrl ?? plainUrl ?? '')
          return stash(
            buildImageTag({
              resolved,
              alt: unescapeBasicEntities(alt),
              title,
            }),
          )
        },
      )

      // Reference-style Markdown images: ![alt][id], ![alt][], or shortcut ![alt]
      if (refDefs && refDefs.size > 0) {
        html = html.replace(
          /!\[([^\]]*)\]\[([^\]]*)\]/g,
          (fullMatch, alt: string, refId: string) => {
            const key = normalizeRefLabel(unescapeBasicEntities(refId || alt))
            const def = refDefs.get(key)
            if (!def) return fullMatch
            const resolved = resolveImageSource(def.url, repoContext, imageContext)
            if (!resolved) return alt ? `${alt} (${escapeHtml(def.url)})` : escapeHtml(def.url)
            return stash(
              buildImageTag({
                resolved,
                alt: unescapeBasicEntities(alt),
                title: def.title,
              }),
            )
          },
        )

        html = html.replace(
          /!\[([^\]]+)\](?![([\]])/g,
          (fullMatch, alt: string) => {
            const key = normalizeRefLabel(unescapeBasicEntities(alt))
            const def = refDefs.get(key)
            if (!def) return fullMatch
            const resolved = resolveImageSource(def.url, repoContext, imageContext)
            if (!resolved) return `${alt} (${escapeHtml(def.url)})`
            return stash(
              buildImageTag({
                resolved,
                alt: unescapeBasicEntities(alt),
                title: def.title,
              }),
            )
          },
        )
      }

      // Markdown links: [label](url)
      html = html.replace(
        /\[([^\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)\)/g,
        (_match, label: string, url: string) => {
          const safe = sanitizeHref(unescapeBasicEntities(url))
          if (!safe) return `${label} (${url})`
          const escapedHref = escapeHtml(safe)
          return stash(
            `<a href="${escapedHref}" data-external-url="${escapedHref}" class="font-medium text-terra-text underline decoration-terra-border underline-offset-2 transition-colors hover:text-terra">${applyEmphasis(label)}</a>`,
          )
        },
      )

      // Reference-style Markdown links: [label][id] or [label][]
      if (refDefs && refDefs.size > 0) {
        html = html.replace(
          /\[([^\]]+)\]\[([^\]]*)\]/g,
          (fullMatch, label: string, refId: string) => {
            const key = normalizeRefLabel(unescapeBasicEntities(refId || label))
            const def = refDefs.get(key)
            if (!def) return fullMatch
            const safe = sanitizeHref(def.url)
            if (!safe) return `${label} (${escapeHtml(def.url)})`
            const escapedHref = escapeHtml(safe)
            const titleAttr = def.title ? ` title="${escapeHtml(def.title)}"` : ''
            return stash(
              `<a href="${escapedHref}" data-external-url="${escapedHref}"${titleAttr} class="font-medium text-terra-text underline decoration-terra-border underline-offset-2 transition-colors hover:text-terra">${applyEmphasis(label)}</a>`,
            )
          },
        )
      }

      // Bare http(s) URLs (including GitHub PR/issue URLs rendered as rich chips)
      html = html.replace(
        /(^|[\s(])(https?:\/\/[^\s<)]+)/g,
        (_match, prefix: string, rawUrl: string) => {
          const trailingMatch = rawUrl.match(/([.,;:!?]+)$/)
          const trailing = trailingMatch ? trailingMatch[1] : ''
          const url = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl
          const safe = sanitizeHref(url)
          if (!safe) return `${prefix}${rawUrl}`
          const ghMatch = safe.match(
            /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(pull|issues)\/(\d+)(?:[/?#].*)?$/i,
          )
          if (ghMatch) {
            const [, owner, repo, type, num] = ghMatch
            const refKey = `${owner}/${repo}#${num}`
            const label =
              repoContext &&
              owner.toLowerCase() === repoContext.owner.toLowerCase() &&
              repo.toLowerCase() === repoContext.repo.toLowerCase()
                ? `#${num}`
                : refKey
            return `${prefix}${stash(
              buildRefChip(safe, refKey, label, type.toLowerCase() === 'pull' ? 'pull' : 'issue'),
            )}${trailing}`
          }
          return `${prefix}${stash(
            `<a href="${safe}" data-external-url="${safe}" class="font-medium text-terra-text underline decoration-terra-border underline-offset-2 transition-colors hover:text-terra">${safe}</a>`,
          )}${trailing}`
        },
      )

      // Cross-repo owner/repo#123 references
      html = html.replace(
        /(^|[\s(])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)\b/g,
        (_match, prefix: string, slug: string, num: string) => {
          const refKey = `${slug}#${num}`
          const href = `https://github.com/${slug}/issues/${num}`
          return `${prefix}${stash(buildRefChip(href, refKey, refKey, 'unknown'))}`
        },
      )

      // Same-repo #123 references
      if (repoContext) {
        html = html.replace(
          /(^|[\s(])#(\d+)\b/g,
          (_match, prefix: string, num: string) => {
            const refKey = `${repoContext.owner}/${repoContext.repo}#${num}`
            const href = `https://github.com/${repoContext.owner}/${repoContext.repo}/issues/${num}`
            return `${prefix}${stash(buildRefChip(href, refKey, `#${num}`, 'unknown'))}`
          },
        )
      }

      // @username mentions
      html = html.replace(
        /(^|[\s(])@([a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38})\b/g,
        (_match, prefix: string, login: string) => {
          const href = `https://github.com/${login}`
          return `${prefix}${stash(
            `<a href="${href}" data-external-url="${href}" data-mention="${login}" class="font-medium text-terra-text hover:underline">@${login}</a>`,
          )}`
        },
      )

      html = applyEmphasis(html)

      // eslint-disable-next-line no-control-regex
      return html.replace(/\u0000MDTAG(\d+)\u0000/g, (_m, id: string) => tokens[Number(id)] ?? '')
    })
    .join('')
}

const HEADING_CLASSES: Record<number, string> = {
  1: 'mt-4 mb-2 text-base font-bold text-ink first:mt-0',
  2: 'mt-4 mb-1.5 text-sm font-bold text-ink first:mt-0',
  3: 'mt-3 mb-1 text-[13px] font-semibold text-ink first:mt-0',
  4: 'mt-2.5 mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted first:mt-0',
  5: 'mt-2 mb-1 text-xs font-semibold text-ink-muted first:mt-0',
  6: 'mt-2 mb-1 text-[11px] font-semibold text-ink-faint first:mt-0',
}

const ALERT_STYLES: Record<string, { label: string; wrapper: string; title: string }> = {
  NOTE: {
    label: 'Note',
    wrapper: 'border-terra-border bg-terra-soft/40',
    title: 'text-terra-text',
  },
  TIP: {
    label: 'Tip',
    wrapper: 'border-pine-border bg-pine-soft/40',
    title: 'text-pine-text',
  },
  IMPORTANT: {
    label: 'Important',
    wrapper: 'border-plum-border bg-plum-soft/40',
    title: 'text-plum-text',
  },
  WARNING: {
    label: 'Warning',
    wrapper: 'border-ochre-border bg-ochre-soft/40',
    title: 'text-ochre-text',
  },
  CAUTION: {
    label: 'Caution',
    wrapper: 'border-crimson-border bg-crimson-soft/40',
    title: 'text-crimson-text',
  },
}

const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').map((cell) => cell.trim())
}

function parseTableAlignments(separatorLine: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(separatorLine).map((cell) => {
    const starts = cell.startsWith(':')
    const ends = cell.endsWith(':')
    if (starts && ends) return 'center'
    if (ends) return 'right'
    return 'left'
  })
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false
  const header = lines[index]
  const sep = lines[index + 1]
  return header.includes('|') && TABLE_SEPARATOR_RE.test(sep)
}

interface TaskCounter {
  index: number
}

interface ParsedListResult {
  html: string
  nextIndex: number
  ordered: boolean
  isTaskList: boolean
  listClass: string
  items: MarkdownListItemBlock[]
}

function parseList(
  lines: string[],
  startIndex: number,
  baseIndent: number,
  ordered: boolean,
  interactiveChecklist: boolean,
  taskCounter: TaskCounter,
  inlineCtx?: InlineRenderContext,
): ParsedListResult {
  const items: MarkdownListItemBlock[] = []
  let isTaskList = false
  let i = startIndex

  while (i < lines.length) {
    const match = lines[i].match(LIST_ITEM_RE)
    if (!match) break

    const indent = match[1].length
    const isItemOrdered = /^\d+\.$/.test(match[2])

    if (indent < baseIndent) break
    if (indent === baseIndent && isItemOrdered !== ordered) break

    if (indent > baseIndent) {
      // Malformed leading deeper indent without a parent item: treat at current level
      const nestedStartLine = i + 1
      const nested = parseList(lines, i, indent, isItemOrdered, interactiveChecklist, taskCounter, inlineCtx)
      if (items.length > 0) {
        const last = items[items.length - 1]
        last.innerHtml += nested.html
        last.html = `<li>${last.innerHtml}</li>`
        last.endLine = nested.nextIndex
      } else {
        items.push({
          innerHtml: nested.html,
          html: `<li>${nested.html}</li>`,
          rawText: lines[i].trim(),
          startLine: nestedStartLine,
          endLine: nested.nextIndex,
        })
      }
      i = nested.nextIndex
      continue
    }

    const itemStartLine = i + 1
    const content = match[3]
    let itemBody: string
    const taskMatch = !ordered ? content.match(/^\[([ xX])\]\s+(.*)$/) : null
    if (taskMatch) {
      isTaskList = true
      const taskIndex = taskCounter.index++
      const checked = taskMatch[1].toLowerCase() === 'x'
      const box = interactiveChecklist
        ? checked
          ? `<button type="button" data-task-index="${taskIndex}" aria-label="Checked" aria-pressed="true" title="Mark as incomplete" class="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded border border-pine-border bg-pine text-[10px] font-bold text-white transition-colors hover:bg-pine-hover">✓</button>`
          : `<button type="button" data-task-index="${taskIndex}" aria-label="Unchecked" aria-pressed="false" title="Mark as complete" class="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded border border-border bg-canvas transition-colors hover:border-terra-border"></button>`
        : checked
          ? '<span class="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-pine-border bg-pine text-[10px] font-bold text-white" aria-label="Checked">✓</span>'
          : '<span class="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-border bg-canvas" aria-label="Unchecked"></span>'
      itemBody = `<div class="flex items-start gap-2">${box}<span class="${checked ? 'text-ink-muted line-through' : ''}">${renderInline(taskMatch[2], inlineCtx)}</span></div>`
    } else {
      itemBody = renderInline(content, inlineCtx)
    }

    i += 1

    // Check for nested sub-list immediately following this item
    if (i < lines.length) {
      const nextMatch = lines[i].match(LIST_ITEM_RE)
      if (nextMatch && nextMatch[1].length > baseIndent) {
        const nestedOrdered = /^\d+\.$/.test(nextMatch[2])
        const nested = parseList(
          lines,
          i,
          nextMatch[1].length,
          nestedOrdered,
          interactiveChecklist,
          taskCounter,
          inlineCtx,
        )
        itemBody += nested.html
        i = nested.nextIndex
      }
    }

    items.push({
      innerHtml: itemBody,
      html: `<li>${itemBody}</li>`,
      rawText: content,
      startLine: itemStartLine,
      endLine: i,
    })
  }

  if (ordered) {
    const listClass = 'my-2 list-decimal space-y-1 pl-5 marker:text-ink-faint'
    return {
      html: `<ol class="${listClass}">${items.map((item) => item.html).join('')}</ol>`,
      nextIndex: i,
      ordered: true,
      isTaskList: false,
      listClass,
      items,
    }
  }

  const listClass = isTaskList
    ? 'my-2 space-y-1.5 pl-0 list-none'
    : 'my-2 space-y-1 pl-5 list-disc marker:text-ink-faint'
  return {
    html: `<ul class="${listClass}">${items.map((item) => item.html).join('')}</ul>`,
    nextIndex: i,
    ordered: false,
    isTaskList,
    listClass,
    items,
  }
}

export type MarkdownBlockKind =
  | 'code'
  | 'suggestion'
  | 'hr'
  | 'heading'
  | 'alert'
  | 'blockquote'
  | 'table'
  | 'list'
  | 'video'
  | 'paragraph'

export interface MarkdownListItemBlock {
  innerHtml: string
  html: string
  rawText: string
  startLine: number
  endLine: number
}

export interface MarkdownTableRowBlock {
  cellsHtml: string[]
  rawCells: string[]
  line: number
}

export interface MarkdownBlock {
  kind: MarkdownBlockKind
  html: string
  /** 1-based inclusive start line in source markdown. */
  startLine: number
  /** 1-based inclusive end line in source markdown. */
  endLine: number
  rawLines: string[]
  codeMeta?: {
    lang: string
    codeLines: string[]
    contentStartLine: number
  }
  listMeta?: {
    ordered: boolean
    isTaskList: boolean
    listClass: string
    items: MarkdownListItemBlock[]
  }
  tableMeta?: {
    headers: string[]
    alignments: Array<'left' | 'center' | 'right'>
    headerHtml: string
    headerStartLine: number
    separatorLine: number
    rows: MarkdownTableRowBlock[]
  }
}

export interface MarkdownRenderOptions {
  originalLines?: string[]
  interactiveChecklist?: boolean
  repoContext?: { owner: string; repo: string }
  imageContext?: MarkdownImageContext
}

export interface ChecklistProgress {
  total: number
  completed: number
}

interface TaskCheckboxMatch {
  checked: boolean
  charOffset: number
}

const TASK_LINE_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/

/**
 * Locate all Markdown task list checkboxes outside fenced code blocks and HTML comments,
 * returning their checked state and exact character offset in `markdown`.
 */
function findTaskCheckboxes(markdown: string): TaskCheckboxMatch[] {
  const results: TaskCheckboxMatch[] = []
  const len = markdown.length
  let i = 0
  let inFence: { char: string; len: number } | null = null
  let inHtmlComment = false

  while (i < len) {
    const lineEnd = (() => {
      const nl = markdown.indexOf('\n', i)
      return nl === -1 ? len : nl
    })()
    const rawLine = markdown.slice(i, lineEnd)
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine

    if (inFence) {
      const closeRe = new RegExp(`^${inFence.char}{${inFence.len},}\\s*$`)
      if (closeRe.test(line)) {
        inFence = null
      }
      i = lineEnd + 1
      continue
    }

    if (!inHtmlComment) {
      const fenceMatch = line.match(/^(`{3,}|~{3,})([\w+-]*)\s*$/)
      if (fenceMatch) {
        inFence = { char: fenceMatch[1][0], len: fenceMatch[1].length }
        i = lineEnd + 1
        continue
      }
    }

    // Check if this line starts (outside an active HTML comment) with a task checkbox
    if (!inHtmlComment) {
      const taskMatch = line.match(TASK_LINE_RE)
      if (taskMatch) {
        results.push({
          checked: taskMatch[2].toLowerCase() === 'x',
          charOffset: i + taskMatch[1].length,
        })
      }
    }

    // Advance HTML comment state across the line (skipping inline code spans)
    let j = 0
    while (j < line.length) {
      if (inHtmlComment) {
        const closeIdx = line.indexOf('-->', j)
        if (closeIdx === -1) {
          j = line.length
        } else {
          inHtmlComment = false
          j = closeIdx + 3
        }
        continue
      }

      if (line[j] === '`') {
        let tickCount = 0
        while (j + tickCount < line.length && line[j + tickCount] === '`') {
          tickCount += 1
        }
        const closeTicks = '`'.repeat(tickCount)
        let searchFrom = j + tickCount
        let foundClose = -1
        while (searchFrom < line.length) {
          const idx = line.indexOf(closeTicks, searchFrom)
          if (idx === -1) break
          const beforeOk = idx === 0 || line[idx - 1] !== '`'
          const afterOk = idx + tickCount >= line.length || line[idx + tickCount] !== '`'
          if (beforeOk && afterOk) {
            foundClose = idx + tickCount
            break
          }
          searchFrom = idx + 1
        }
        j = foundClose !== -1 ? foundClose : j + tickCount
        continue
      }

      if (line.startsWith('<!--', j)) {
        inHtmlComment = true
        j += 4
        continue
      }

      j += 1
    }

    i = lineEnd + 1
  }

  return results
}

export function parseChecklistProgress(markdown: string): ChecklistProgress {
  const boxes = findTaskCheckboxes(markdown)
  let completed = 0
  for (const box of boxes) {
    if (box.checked) completed += 1
  }
  return { total: boxes.length, completed }
}

export function toggleChecklistItem(markdown: string, targetIndex: number): string {
  const boxes = findTaskCheckboxes(markdown)
  const target = boxes[targetIndex]
  if (!target) return markdown
  const nextChar = target.checked ? ' ' : 'x'
  return (
    markdown.slice(0, target.charOffset) +
    nextChar +
    markdown.slice(target.charOffset + 1)
  )
}

function stripHtmlCommentsPreservingLines(markdown: string): string {
  const out: string[] = []
  let i = 0
  const len = markdown.length

  while (i < len) {
    // Preserve fenced code blocks (``` or ~~~) verbatim
    if (i === 0 || markdown[i - 1] === '\n') {
      const restOfLineEnd = markdown.indexOf('\n', i)
      const lineEnd = restOfLineEnd === -1 ? len : restOfLineEnd
      const line = markdown.slice(i, lineEnd)
      const fenceMatch = line.match(/^(`{3,}|~{3,})([\w+-]*)\s*$/)
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0]
        const fenceLen = fenceMatch[1].length
        const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`)
        let pos = lineEnd
        while (pos < len) {
          const nextNl = markdown.indexOf('\n', pos + 1)
          const nextEnd = nextNl === -1 ? len : nextNl
          const nextLine = markdown.slice(pos + 1, nextEnd)
          pos = nextEnd
          if (closeRe.test(nextLine)) {
            break
          }
        }
        out.push(markdown.slice(i, pos))
        i = pos
        continue
      }
    }

    // Preserve inline code spans (`...` or ``...``) verbatim
    if (markdown[i] === '`') {
      let tickCount = 0
      while (i + tickCount < len && markdown[i + tickCount] === '`') {
        tickCount += 1
      }
      const closeTicks = '`'.repeat(tickCount)
      let searchFrom = i + tickCount
      let foundClose = -1
      while (searchFrom < len) {
        const idx = markdown.indexOf(closeTicks, searchFrom)
        if (idx === -1) break
        const beforeOk = idx === 0 || markdown[idx - 1] !== '`'
        const afterOk = idx + tickCount >= len || markdown[idx + tickCount] !== '`'
        if (beforeOk && afterOk) {
          foundClose = idx + tickCount
          break
        }
        searchFrom = idx + 1
      }
      if (foundClose !== -1) {
        out.push(markdown.slice(i, foundClose))
        i = foundClose
        continue
      }
      out.push(closeTicks)
      i += tickCount
      continue
    }

    // Strip HTML comments outside code blocks and code spans while keeping newlines intact
    if (markdown.startsWith('<!--', i)) {
      const closeIdx = markdown.indexOf('-->', i + 4)
      if (closeIdx !== -1) {
        for (let k = i; k < closeIdx + 3; k++) {
          if (markdown[k] === '\n') out.push('\n')
        }
        i = closeIdx + 3
        continue
      }
    }

    out.push(markdown[i])
    i += 1
  }

  return out.join('')
}

export function escapeMarkdownHtml(text: string): string {
  return escapeHtml(text)
}

export function renderCodeBlockShell(lang: string, codeInnerHtml: string): string {
  const escapedLang = lang ? escapeHtml(lang) : ''
  const copyBtn = `<button type="button" data-copy-code aria-label="Copy code" title="Copy code" class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium normal-case tracking-normal text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-terra">Copy</button>`
  const langBadge = escapedLang
    ? `<div class="flex items-center justify-between border-b border-border-muted bg-canvas-elevated/50 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-ink-faint"><div>${escapedLang}</div>${copyBtn}</div>`
    : `<button type="button" data-copy-code aria-label="Copy code" title="Copy code" class="absolute right-2 top-2 z-10 inline-flex items-center gap-1 rounded border border-border bg-canvas-elevated/90 px-1.5 py-0.5 font-sans text-[10px] font-medium text-ink-muted opacity-0 transition-opacity hover:text-ink focus:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-terra group-hover:opacity-100">Copy</button>`
  return `<div class="group relative my-3 overflow-hidden rounded-lg border border-border bg-code">${langBadge}<pre class="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-ink"><code>${codeInnerHtml}</code></pre></div>`
}

function renderSuggestionBlock(codeLines: string[], originalLines?: string[]): string {
  const removedHtml = (originalLines ?? [])
    .map(
      (l) =>
        `<div class="flex gap-2 bg-crimson-soft/50 px-3 py-0.5 font-mono text-xs text-crimson-text"><span class="select-none opacity-75">-</span><span class="whitespace-pre-wrap break-all">${escapeHtml(l)}</span></div>`,
    )
    .join('')
  const addedHtml = codeLines
    .map(
      (l) =>
        `<div class="flex gap-2 bg-pine-soft/50 px-3 py-0.5 font-mono text-xs text-pine-text"><span class="select-none opacity-75">+</span><span class="whitespace-pre-wrap break-all">${escapeHtml(l)}</span></div>`,
    )
    .join('')

  return `<div class="my-3 overflow-hidden rounded-lg border border-pine-border/60 bg-code"><div class="flex items-center justify-between border-b border-border-muted bg-canvas-elevated/60 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-pine-text">Suggested change</div><div class="overflow-x-auto py-1">${removedHtml}${addedHtml}</div></div>`
}

export function isVideoAttachmentUrl(rawUrl: string): boolean {
  const safe = sanitizeHref(rawUrl)
  if (!safe) return false
  try {
    const parsed = new URL(safe)
    if (
      parsed.hostname === 'github.com' &&
      /^\/user-attachments\/assets\/[A-Za-z0-9-]+\/?$/.test(parsed.pathname)
    ) {
      return true
    }
    return /\.(mp4|mov|webm|m4v|ogg)$/i.test(parsed.pathname)
  } catch {
    return false
  }
}

export function tableAlignmentClass(align: 'left' | 'center' | 'right' | undefined): string {
  if (align === 'center') return 'text-center'
  if (align === 'right') return 'text-right'
  return 'text-left'
}

const REF_DEF_RE =
  /^\s{0,3}\[([^\]]+)\]:\s*(?:<([^>\n]+)>|([^\s]+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/

function collectReferenceDefinitions(lines: string[]): {
  refDefs: Map<string, MarkdownRefDefinition>
  refDefLineIndices: Set<number>
} {
  const refDefs = new Map<string, MarkdownRefDefinition>()
  const refDefLineIndices = new Set<number>()
  let inFence: { char: string; len: number } | null = null

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]
    if (inFence) {
      const closeRe = new RegExp(`^${inFence.char}{${inFence.len},}\\s*$`)
      if (closeRe.test(line)) inFence = null
      continue
    }
    const fenceMatch = line.match(/^(`{3,}|~{3,})([\w+-]*)\s*$/)
    if (fenceMatch) {
      inFence = { char: fenceMatch[1][0], len: fenceMatch[1].length }
      continue
    }

    const match = line.match(REF_DEF_RE)
    if (match) {
      const key = normalizeRefLabel(match[1])
      const url = (match[2] ?? match[3] ?? '').trim()
      const title = match[4] ?? match[5] ?? match[6]
      if (key && url && !refDefs.has(key)) {
        refDefs.set(key, { url, title })
      }
      refDefLineIndices.add(idx)
    }
  }

  return { refDefs, refDefLineIndices }
}

/**
 * Collapses multi-line `<img ...>` or `<picture>...</picture>` blocks within a paragraph
 * so `renderInline` can match and sanitize them cleanly without inserting stray `<br />` tags.
 */
function renderParagraphLines(paraLines: string[], inlineCtx?: InlineRenderContext): string {
  const joined = paraLines.join('\n')
  if (/<(?:img|picture)\b/i.test(joined) && paraLines.length > 1) {
    const collapsed = joined
      .replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi, (m) => m.replace(/\s*\n\s*/g, ' '))
      .replace(/<img\b[^>]*>/gi, (m) => m.replace(/\s*\n\s*/g, ' '))
    return collapsed
      .split('\n')
      .map((l) => renderInline(l, inlineCtx))
      .join('<br />')
  }
  return paraLines.map((l) => renderInline(l, inlineCtx)).join('<br />')
}

export function renderSafeMarkdownBlocks(
  markdown: string,
  options?: MarkdownRenderOptions,
): MarkdownBlock[] {
  const stripped = stripHtmlCommentsPreservingLines(markdown.replace(/\r\n?/g, '\n'))
  if (!stripped.trim()) return []

  const lines = stripped.split('\n')
  const { refDefs, refDefLineIndices } = collectReferenceDefinitions(lines)
  const blocks: MarkdownBlock[] = []
  const interactiveChecklist = Boolean(options?.interactiveChecklist)
  const inlineCtx: InlineRenderContext = {
    repoContext: options?.repoContext,
    imageContext: options?.imageContext,
    refDefs: refDefs.size > 0 ? refDefs : undefined,
  }
  const taskCounter: TaskCounter = { index: 0 }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    // Reference link/image definition (consumed during pre-pass)
    if (refDefLineIndices.has(i)) {
      i += 1
      continue
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = line.match(/^(`{3,}|~{3,})([\w+-]*)\s*$/)
    if (fenceMatch) {
      const startLine = i + 1
      const fenceChar = fenceMatch[1][0]
      const fenceLen = fenceMatch[1].length
      const rawLang = fenceMatch[2] ?? ''
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`)
      const codeLines: string[] = []
      const contentStartLine = i + 2
      i += 1
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1 // skip closing fence
      const endLine = i
      if (rawLang.toLowerCase() === 'suggestion') {
        blocks.push({
          kind: 'suggestion',
          html: renderSuggestionBlock(codeLines, options?.originalLines),
          startLine,
          endLine,
          rawLines: lines.slice(startLine - 1, endLine),
        })
        continue
      }
      blocks.push({
        kind: 'code',
        html: renderCodeBlockShell(rawLang, escapeHtml(codeLines.join('\n'))),
        startLine,
        endLine,
        rawLines: lines.slice(startLine - 1, endLine),
        codeMeta: {
          lang: rawLang,
          codeLines,
          contentStartLine,
        },
      })
      continue
    }

    // Blank line
    if (!line.trim()) {
      i += 1
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      const startLine = i + 1
      blocks.push({
        kind: 'hr',
        html: '<hr class="my-4 border-border-muted" />',
        startLine,
        endLine: startLine,
        rawLines: [line],
      })
      i += 1
      continue
    }

    // Heading (# to ######)
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/)
    if (headingMatch) {
      const startLine = i + 1
      const level = headingMatch[1].length
      blocks.push({
        kind: 'heading',
        html: `<h${level} class="${HEADING_CLASSES[level]}">${renderInline(headingMatch[2].trim(), inlineCtx)}</h${level}>`,
        startLine,
        endLine: startLine,
        rawLines: [line],
      })
      i += 1
      continue
    }

    // Blockquote & GitHub Alerts
    if (/^>\s?/.test(line)) {
      const startIdx = i
      const quoteLines: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i += 1
      }
      const startLine = startIdx + 1
      const endLine = i

      const alertMatch = quoteLines[0]?.trim().match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i)
      if (alertMatch) {
        const kind = alertMatch[1].toUpperCase()
        const style = ALERT_STYLES[kind]
        const bodyLines = quoteLines.slice(1)
        const bodyHtml = bodyLines.length > 0
          ? `<div class="mt-1 text-xs text-ink-secondary">${bodyLines.map((l) => renderInline(l, inlineCtx)).join('<br />')}</div>`
          : ''
        blocks.push({
          kind: 'alert',
          html: `<div class="my-2.5 rounded-lg border-l-2 px-3 py-2 ${style.wrapper}"><div class="text-[11px] font-semibold uppercase tracking-wide ${style.title}">${style.label}</div>${bodyHtml}</div>`,
          startLine,
          endLine,
          rawLines: lines.slice(startIdx, endLine),
        })
      } else {
        blocks.push({
          kind: 'blockquote',
          html: `<blockquote class="my-2.5 border-l-2 border-terra-border bg-canvas/60 px-3 py-1.5 text-xs text-ink-muted">${quoteLines.map((l) => renderInline(l, inlineCtx)).join('<br />')}</blockquote>`,
          startLine,
          endLine,
          rawLines: lines.slice(startIdx, endLine),
        })
      }
      continue
    }

    // GFM Table
    if (isTableStart(lines, i)) {
      const startIdx = i
      const headerStartLine = i + 1
      const separatorLine = i + 2
      const headers = splitTableRow(lines[i])
      const alignments = parseTableAlignments(lines[i + 1])
      i += 2

      const bodyRows: MarkdownTableRowBlock[] = []
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        lines[i].includes('|') &&
        !/^(`{3,}|~{3,})/.test(lines[i])
      ) {
        const rawCells = splitTableRow(lines[i])
        const cellsHtml = headers.map((_h, idx) => renderInline(rawCells[idx] ?? '', inlineCtx))
        bodyRows.push({
          cellsHtml,
          rawCells,
          line: i + 1,
        })
        i += 1
      }
      const endLine = i

      const ths = headers
        .map(
          (h, idx) =>
            `<th class="border-b border-border bg-canvas-elevated/60 px-3 py-1.5 font-semibold text-ink ${tableAlignmentClass(alignments[idx])}">${renderInline(h, inlineCtx)}</th>`,
        )
        .join('')

      const trs = bodyRows
        .map((row) => {
          const tds = headers
            .map(
              (_h, idx) =>
                `<td class="border-b border-border-muted px-3 py-1.5 text-ink-secondary ${tableAlignmentClass(alignments[idx])}">${row.cellsHtml[idx] ?? ''}</td>`,
            )
            .join('')
          return `<tr class="last:[&>td]:border-b-0">${tds}</tr>`
        })
        .join('')

      blocks.push({
        kind: 'table',
        html: `<div class="my-3 overflow-x-auto rounded-lg border border-border"><table class="w-full border-collapse text-xs"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`,
        startLine: headerStartLine,
        endLine,
        rawLines: lines.slice(startIdx, endLine),
        tableMeta: {
          headers,
          alignments,
          headerHtml: `<tr>${ths}</tr>`,
          headerStartLine,
          separatorLine,
          rows: bodyRows,
        },
      })
      continue
    }

    // Unordered or ordered list (with nesting)
    const listMatch = line.match(LIST_ITEM_RE)
    if (listMatch) {
      const startIdx = i
      const ordered = /^\d+\.$/.test(listMatch[2])
      const parsed = parseList(
        lines,
        i,
        listMatch[1].length,
        ordered,
        interactiveChecklist,
        taskCounter,
        inlineCtx,
      )
      i = parsed.nextIndex
      blocks.push({
        kind: 'list',
        html: parsed.html,
        startLine: startIdx + 1,
        endLine: i,
        rawLines: lines.slice(startIdx, i),
        listMeta: {
          ordered: parsed.ordered,
          isTaskList: parsed.isTaskList,
          listClass: parsed.listClass,
          items: parsed.items,
        },
      })
      continue
    }

    // Paragraph (consume consecutive non-special lines)
    const startIdx = i
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !refDefLineIndices.has(i) &&
      !/^(`{3,}|~{3,})/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !LIST_ITEM_RE.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i].trim()) &&
      !isTableStart(lines, i)
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    const startLine = startIdx + 1
    const endLine = i
    if (paraLines.length === 1) {
      const singleLine = paraLines[0].trim()
      if (/^https?:\/\/[^\s<>]+$/.test(singleLine) && isVideoAttachmentUrl(singleLine)) {
        const safeVideoUrl = sanitizeHref(singleLine)
        if (safeVideoUrl) {
          const escaped = escapeHtml(safeVideoUrl)
          blocks.push({
            kind: 'video',
            html: `<div class="my-2 overflow-hidden rounded-lg border border-border bg-code"><video controls preload="metadata" playsinline class="max-h-96 w-full bg-black/80" src="${escaped}" data-video-attachment="${escaped}"></video><div class="flex items-center justify-between border-t border-border-muted bg-canvas-elevated/50 px-2.5 py-1 text-[10.5px] text-ink-muted"><span>Video attachment</span><a href="${escaped}" data-external-url="${escaped}" class="text-terra-text hover:underline">Open in browser</a></div></div>`,
            startLine,
            endLine,
            rawLines: lines.slice(startIdx, endLine),
          })
          continue
        }
      }
    }
    blocks.push({
      kind: 'paragraph',
      html: `<p class="my-2 leading-relaxed first:mt-0 last:mb-0">${renderParagraphLines(paraLines, inlineCtx)}</p>`,
      startLine,
      endLine,
      rawLines: lines.slice(startIdx, endLine),
    })
  }

  return blocks
}

export function renderSafeMarkdown(
  markdown: string,
  options?: MarkdownRenderOptions,
): string {
  return renderSafeMarkdownBlocks(markdown, options)
    .map((block) => block.html)
    .join('')
}
