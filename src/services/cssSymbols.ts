export type StyleLanguage = 'css' | 'scss' | 'sass'

export interface CssExtractedDeclaration {
  name: string
  kind: 'cssClass' | 'cssVar'
  /** 0-based start line index in the source file. */
  startIdx: number
  /** 0-based inclusive end line index in the source file. */
  endIdx: number
  language: StyleLanguage
  /** Collapsed value expression for CSS custom properties (`--var: value`), null for classes. */
  value: string | null
  fileLocal: boolean
}

const CSS_CLASS_IN_SELECTOR_RE = /\.([A-Za-z_][\w-]*|-[A-Za-z_][\w-]*)/g
const CSS_VAR_DECL_RE = /^\s*(--[A-Za-z_][\w-]*)\s*:\s*(.*)$/
const SASS_PROP_LINE_RE = /^\s*[a-zA-Z_-][\w-]*\s*:\s/
const STYLE_OPEN_RE = /^\s*<style\b([^>]*)>/i
const STYLE_CLOSE_RE = /^\s*<\/style\s*>/i

export function isStylesheetLanguage(language: string, path: string): StyleLanguage | null {
  const lang = language.toLowerCase()
  if (lang === 'css' || lang === 'scss' || lang === 'sass') return lang
  const lowerPath = path.toLowerCase()
  if (lowerPath.endsWith('.css')) return 'css'
  if (lowerPath.endsWith('.scss')) return 'scss'
  if (lowerPath.endsWith('.sass')) return 'sass'
  return null
}

/**
 * Masks comments (`/* ... *\/` and `// ...` for SCSS/Sass) and string literals
 * (`"..."` / `'...'`) with spaces while preserving line count and column offsets.
 */
function maskStyleCommentsAndStrings(lines: string[], allowLineComments: boolean): string[] {
  const text = lines.join('\n')
  const len = text.length
  const out = new Array<string>(len)
  let i = 0

  const maskChar = (idx: number) => {
    out[idx] = text[idx] === '\n' ? '\n' : ' '
  }

  while (i < len) {
    const ch = text[i]
    const next = text[i + 1]

    if (ch === '/' && next === '*') {
      maskChar(i)
      maskChar(i + 1)
      i += 2
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) {
        maskChar(i)
        i += 1
      }
      if (i < len) {
        maskChar(i)
        maskChar(i + 1)
        i += 2
      }
      continue
    }

    if (allowLineComments && ch === '/' && next === '/') {
      while (i < len && text[i] !== '\n') {
        maskChar(i)
        i += 1
      }
      continue
    }

    if (ch === '"' || ch === "'") {
      const quote = ch
      maskChar(i)
      i += 1
      while (i < len && text[i] !== quote) {
        if (text[i] === '\\' && i + 1 < len) {
          maskChar(i)
          maskChar(i + 1)
          i += 2
          continue
        }
        maskChar(i)
        i += 1
      }
      if (i < len && text[i] === quote) {
        maskChar(i)
        i += 1
      }
      continue
    }

    out[i] = ch
    i += 1
  }

  return out.join('').split('\n')
}

function braceExtentEnd(maskedLines: string[], startIdx: number): number {
  let depth = 0
  let sawOpen = false
  const limit = Math.min(maskedLines.length - 1, startIdx + 2000)

  for (let i = startIdx; i <= limit; i++) {
    for (const ch of maskedLines[i]) {
      if (ch === '{') {
        depth += 1
        sawOpen = true
      } else if (ch === '}') {
        depth -= 1
      }
    }
    if (sawOpen && depth <= 0) return i
  }

  return startIdx
}

function indentExtentEnd(lines: string[], startIdx: number): number {
  const baseIndent = lines[startIdx].search(/\S/)
  if (baseIndent < 0) return startIdx
  let lastNonBlank = startIdx
  const limit = Math.min(lines.length - 1, startIdx + 2000)

  for (let i = startIdx + 1; i <= limit; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    const indent = lines[i].search(/\S/)
    if (indent <= baseIndent) break
    lastNonBlank = i
  }
  return lastNonBlank
}

function cleanCssVarValue(raw: string): string | null {
  const collapsed = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/;+\s*$/, '')
    .replace(/\}\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return null
  return collapsed.length > 120 ? `${collapsed.slice(0, 117)}…` : collapsed
}

function extractCssVarEndAndValue(
  rawLines: string[],
  maskedLines: string[],
  startIdx: number,
  initialMaskedRhs: string,
): { endIdx: number; value: string | null } {
  const firstColon = rawLines[startIdx].indexOf(':')
  const rawParts: string[] = [firstColon >= 0 ? rawLines[startIdx].slice(firstColon + 1) : '']
  let endIdx = startIdx

  if (!initialMaskedRhs.includes(';') && !initialMaskedRhs.includes('}')) {
    const limit = Math.min(maskedLines.length - 1, startIdx + 20)
    for (let j = startIdx + 1; j <= limit; j++) {
      const mLine = maskedLines[j]
      if (mLine.trim() === '}') break
      rawParts.push(rawLines[j])
      endIdx = j
      if (mLine.includes(';') || mLine.includes('}')) break
    }
  }

  return {
    endIdx,
    value: cleanCssVarValue(rawParts.join(' ')),
  }
}

function stripNonSelectorConstructs(selectorText: string): string {
  return selectorText
    .replace(/url\([^)]*\)/gi, ' ')
    .replace(/#\{[^}]*\}/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
}

function extractBraceStyleDeclarations(
  lines: string[],
  startOffset: number,
  styleLang: 'css' | 'scss',
  fileLocal: boolean,
): CssExtractedDeclaration[] {
  const results: CssExtractedDeclaration[] = []
  const masked = maskStyleCommentsAndStrings(lines, styleLang === 'scss')
  let pendingSelectorStart: number | null = null

  for (let i = 0; i < lines.length; i++) {
    const mLine = masked[i]
    const trimmed = mLine.trim()
    if (!trimmed) {
      pendingSelectorStart = null
      continue
    }

    // CSS custom property declaration: `--stroll-ink: #2c2a25;`
    const varMatch = mLine.match(CSS_VAR_DECL_RE)
    if (varMatch && !mLine.includes('{')) {
      const { endIdx, value } = extractCssVarEndAndValue(lines, masked, i, varMatch[2])
      results.push({
        name: varMatch[1],
        kind: 'cssVar',
        startIdx: startOffset + i,
        endIdx: startOffset + endIdx,
        language: styleLang,
        value,
        fileLocal,
      })
      pendingSelectorStart = null
      continue
    }

    // Skip at-rules without class selectors (e.g. @import, @use, @forward, @charset)
    if (/^\s*@(?:import|use|forward|charset|namespace|keyframes|font-face)\b/i.test(mLine)) {
      pendingSelectorStart = null
      continue
    }

    // Skip regular property declarations (`color: red;`) that don't open a rule block
    if (/^\s*[a-zA-Z_-][\w-]*\s*:/.test(mLine) && !mLine.includes('{')) {
      pendingSelectorStart = null
      continue
    }

    const openBraceIdx = mLine.indexOf('{')
    if (openBraceIdx >= 0) {
      const selectorPart = stripNonSelectorConstructs(mLine.slice(0, openBraceIdx))
      const ruleStart = pendingSelectorStart ?? i
      const ruleEnd = braceExtentEnd(masked, i)

      CSS_CLASS_IN_SELECTOR_RE.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = CSS_CLASS_IN_SELECTOR_RE.exec(selectorPart)) !== null) {
        results.push({
          name: m[1],
          kind: 'cssClass',
          startIdx: startOffset + ruleStart,
          endIdx: startOffset + ruleEnd,
          language: styleLang,
          value: null,
          fileLocal,
        })
      }

      // Also handle multi-line selector lines that preceded `{`
      if (pendingSelectorStart !== null) {
        for (let s = pendingSelectorStart; s < i; s++) {
          const prevSel = stripNonSelectorConstructs(masked[s])
          CSS_CLASS_IN_SELECTOR_RE.lastIndex = 0
          while ((m = CSS_CLASS_IN_SELECTOR_RE.exec(prevSel)) !== null) {
            results.push({
              name: m[1],
              kind: 'cssClass',
              startIdx: startOffset + ruleStart,
              endIdx: startOffset + ruleEnd,
              language: styleLang,
              value: null,
              fileLocal,
            })
          }
        }
      }

      pendingSelectorStart = null
      continue
    }

    // Multi-line selector continuation (e.g. `.btn-primary,` or `.card`)
    if (trimmed.endsWith(',') || /^\s*[.#&:\[*]/.test(mLine)) {
      if (pendingSelectorStart === null) pendingSelectorStart = i
    } else {
      pendingSelectorStart = null
    }
  }

  return results
}

function extractIndentedSassDeclarations(
  lines: string[],
  startOffset: number,
  fileLocal: boolean,
): CssExtractedDeclaration[] {
  const results: CssExtractedDeclaration[] = []
  const masked = maskStyleCommentsAndStrings(lines, true)

  for (let i = 0; i < lines.length; i++) {
    const mLine = masked[i]
    const trimmed = mLine.trim()
    if (!trimmed) continue

    const varMatch = mLine.match(CSS_VAR_DECL_RE)
    if (varMatch) {
      const colonIdx = lines[i].indexOf(':')
      const value = colonIdx >= 0 ? cleanCssVarValue(lines[i].slice(colonIdx + 1)) : null
      results.push({
        name: varMatch[1],
        kind: 'cssVar',
        startIdx: startOffset + i,
        endIdx: startOffset + i,
        language: 'sass',
        value,
        fileLocal,
      })
      continue
    }

    if (trimmed.startsWith('@') || SASS_PROP_LINE_RE.test(mLine)) continue

    const selectorPart = stripNonSelectorConstructs(mLine)
    const blockEnd = indentExtentEnd(lines, i)
    CSS_CLASS_IN_SELECTOR_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = CSS_CLASS_IN_SELECTOR_RE.exec(selectorPart)) !== null) {
      results.push({
        name: m[1],
        kind: 'cssClass',
        startIdx: startOffset + i,
        endIdx: startOffset + blockEnd,
        language: 'sass',
        value: null,
        fileLocal,
      })
    }
  }

  return results
}

function extractStyleBlockDeclarations(
  lines: string[],
  startOffset: number,
  styleLang: StyleLanguage,
  fileLocal: boolean,
): CssExtractedDeclaration[] {
  if (styleLang === 'sass') {
    return extractIndentedSassDeclarations(lines, startOffset, fileLocal)
  }
  return extractBraceStyleDeclarations(lines, startOffset, styleLang, fileLocal)
}

/**
 * Extracts `.class-name` selectors and `--custom-property` declarations from
 * `.css`, `.scss`, `.sass` files and `<style>` blocks inside `.vue` SFCs.
 */
export function extractCssDeclarations(
  content: string,
  language: string,
  path: string,
): CssExtractedDeclaration[] {
  if (!content) return []
  const lines = content.split('\n')

  if (path.toLowerCase().endsWith('.vue') || language.toLowerCase() === 'vue') {
    const results: CssExtractedDeclaration[] = []
    let i = 0
    while (i < lines.length) {
      const openMatch = lines[i].match(STYLE_OPEN_RE)
      if (!openMatch) {
        i += 1
        continue
      }
      const attrs = openMatch[1] ?? ''
      const langMatch = attrs.match(/\blang\s*=\s*["']([^"']+)["']/i)
      const rawLang = langMatch?.[1]?.toLowerCase()
      const styleLang: StyleLanguage =
        rawLang === 'scss' ? 'scss' : rawLang === 'sass' ? 'sass' : 'css'
      const isScoped = /\bscoped\b/i.test(attrs)

      const blockStart = i + 1
      let blockEnd = blockStart
      while (blockEnd < lines.length && !STYLE_CLOSE_RE.test(lines[blockEnd])) {
        blockEnd += 1
      }
      if (blockStart < blockEnd) {
        results.push(
          ...extractStyleBlockDeclarations(
            lines.slice(blockStart, blockEnd),
            blockStart,
            styleLang,
            isScoped,
          ),
        )
      }
      i = blockEnd + 1
    }
    return results
  }

  const styleLang = isStylesheetLanguage(language, path)
  if (!styleLang) return []
  return extractStyleBlockDeclarations(lines, 0, styleLang, false)
}

const CLASS_ATTR_STRING_RE =
  /(?:^|[\s<:])(?:v-bind:class|:?class|className)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const JSX_OR_VUE_CLASS_EXPR_RE =
  /(?:^|[\s<:])(?:v-bind:class|:?class|className)\s*=\s*\{((?:[^{}]|\{[^}]*\})*)\}/g
const QUOTED_SEGMENT_RE = /"([^"]*)"|'([^']*)'|`([^`]*)`/g
const VAR_CALL_RE = /\bvar\(\s*(--[A-Za-z_][\w-]*)/g
const CSS_PROP_API_RE = /\b(?:getPropertyValue|setProperty)\(\s*["'](--[A-Za-z_][\w-]*)["']/g

function isUncommentedAt(maskedLine: string, idx: number): boolean {
  // Outside comments, the attribute/statement prefix on `maskedLine` is preserved (not all spaces).
  const before = maskedLine.slice(0, idx)
  return before.trim().length > 0 || !/^\s*$/.test(maskedLine)
}

/**
 * Checks whether `originalLine` references CSS symbol `symbolName` in a stylesheet,
 * `class="..."` / `className="..."` / `:class="..."` attribute, or `var(--...)` expression,
 * while ignoring comments and unrelated string literals.
 */
export function hasCssSymbolUsageInLine(
  originalLine: string,
  maskedLine: string,
  symbolName: string,
): boolean {
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const boundaryRe = new RegExp(`(?:^|[^A-Za-z0-9_-])${escaped}(?=$|[^A-Za-z0-9_-])`)

  if (boundaryRe.test(maskedLine)) return true
  if (!originalLine.includes(symbolName)) return false

  if (symbolName.startsWith('--')) {
    VAR_CALL_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = VAR_CALL_RE.exec(originalLine)) !== null) {
      if (m[1] === symbolName && isUncommentedAt(maskedLine, m.index)) return true
    }
    CSS_PROP_API_RE.lastIndex = 0
    while ((m = CSS_PROP_API_RE.exec(originalLine)) !== null) {
      if (m[1] === symbolName && isUncommentedAt(maskedLine, m.index)) return true
    }
    return false
  }

  // Match inside `class="..."`, `className="..."`, `:class="..."`, `v-bind:class="..."`
  CLASS_ATTR_STRING_RE.lastIndex = 0
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = CLASS_ATTR_STRING_RE.exec(originalLine)) !== null) {
    // Verify the attribute keyword itself wasn't masked out as part of a comment
    const attrStart = attrMatch.index
    const eqIdx = originalLine.indexOf('=', attrStart)
    if (eqIdx >= 0 && maskedLine[eqIdx] === '=') {
      const value = attrMatch[1] ?? attrMatch[2] ?? ''
      if (boundaryRe.test(value)) return true
    }
  }

  // Match inside JSX/Vue expression braces: `className={cond ? "btn-primary" : "btn-secondary"}`
  JSX_OR_VUE_CLASS_EXPR_RE.lastIndex = 0
  while ((attrMatch = JSX_OR_VUE_CLASS_EXPR_RE.exec(originalLine)) !== null) {
    const eqIdx = originalLine.indexOf('=', attrMatch.index)
    if (eqIdx < 0 || maskedLine[eqIdx] !== '=') continue
    const expr = attrMatch[1]
    QUOTED_SEGMENT_RE.lastIndex = 0
    let qm: RegExpExecArray | null
    while ((qm = QUOTED_SEGMENT_RE.exec(expr)) !== null) {
      const seg = qm[1] ?? qm[2] ?? qm[3] ?? ''
      if (boundaryRe.test(seg)) return true
    }
  }

  return false
}
