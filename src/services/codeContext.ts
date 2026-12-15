import type { PRFile } from '@/types/pr'
import {
  constLanguageFamily,
  extractConstDeclarations,
  extractConstValueFromSnippet,
  type ConstValueNote,
} from './constValues'
import type { DiffLine } from './diffParser'
import { isTauriRuntime, resolveRepoSymbol, type ResolvedRepoSymbol } from './native'
import {
  extractCSharpScopeContext,
  isCSharpPath,
  pickCSharpTypeEntry,
  type CSharpTypeIndex,
} from './csharpIndex'
import {
  buildFileLocalScope,
  extractClassMethods,
  findLocalUsagesInScope,
  type FileLocalScope,
} from './localSymbols'
import { extractCssDeclarations, hasCssSymbolUsageInLine } from './cssSymbols'

export { buildFileLocalScope, type FileLocalScope }

export type SymbolKind =
  | 'interface'
  | 'type'
  | 'class'
  | 'enum'
  | 'function'
  | 'method'
  | 'const'
  | 'enumMember'
  | 'parameter'
  | 'variable'
  | 'field'
  | 'component'
  | 'cssClass'
  | 'cssVar'
  | 'other'

export interface SymbolDeclaration {
  name: string
  kind: SymbolKind
  path: string
  line: number
  language: string
  docComment: string | null
  headSnippet: string
  baseSnippet: string | null
  /** Line count of the whole head declaration; larger than `headSnippet` when it is truncated. */
  headTotalLines?: number
  /** Line count of the whole base declaration. */
  baseTotalLines?: number | null
  /** 1-based line of the declaration in the base file (used to expand `baseSnippet`). */
  baseLine?: number | null
  /** Full head declaration text when it is already in memory (repo fallback). */
  headFullSnippet?: string | null
  isModifiedInPR: boolean
  /** True when the symbol existed in the base file but was removed or renamed in the PR. */
  isRemovedInPR?: boolean
  source?: 'pr' | 'repo'
  /** Value expression of a constant / enum member as written (collapsed, truncated). */
  value?: string | null
  /** Value before the PR, when it differs from `value`'s declaration in the base. */
  baseValue?: string | null
  valueNote?: ConstValueNote | null
  /** Type annotation for parameters, local variables, and class fields. */
  typeAnnotation?: string | null
  /** Enclosing class / function / method label (e.g. `WebhookDispatcher.dispatch`). */
  scopeLabel?: string | null
  /** Only resolvable from its own file (non-exported / private declarations). */
  fileLocal?: boolean
}

export type SymbolUsageChange = 'add' | 'del' | 'context'

export interface SymbolUsage {
  path: string
  line: number
  preview: string
  /** Whether this reference is on an added (+), deleted (-), or untouched line in the PR. */
  change: SymbolUsageChange
}

export interface SymbolUsageFileGroup {
  path: string
  /** Usages in this file, ordered with changed (+/-) lines first, then untouched lines. */
  usages: SymbolUsage[]
  addedCount: number
  deletedCount: number
  contextCount: number
  changedCount: number
}

export interface SymbolUsagesResult {
  usages: SymbolUsage[]
  total: number
}

export type HoverSide = 'head' | 'base'

export interface HoverSymbolInfo {
  declaration: SymbolDeclaration
  usages: SymbolUsage[]
  /** Total matching PR locations (may exceed `usages.length` when capped). */
  totalUsages?: number
  isSameFile: boolean
}

const DECL_REGEX =
  /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:(?:pub(?:\([^)]*\))?|public|internal|private|protected|static|sealed|partial|abstract|readonly|ref|new|async|unsafe)\s+)*(?:const\s+(?=enum\b))?(record\s+(?:struct|class)|record|interface|type|class|enum|function|const|def|fn|func|struct)\s+([A-Za-z_$][\w$]*)/

function normalizeKind(raw: string): SymbolKind {
  switch (raw) {
    case 'interface':
      return 'interface'
    case 'type':
      return 'type'
    case 'class':
    case 'struct':
    case 'record':
    case 'record class':
    case 'record struct':
      return 'class'
    case 'enum':
      return 'enum'
    case 'function':
    case 'def':
    case 'fn':
    case 'func':
      return 'function'
    case 'method':
      return 'method'
    case 'const':
    case 'static':
      return 'const'
    case 'enumMember':
    case 'enum_member':
      return 'enumMember'
    case 'parameter':
      return 'parameter'
    case 'variable':
      return 'variable'
    case 'field':
      return 'field'
    case 'component':
      return 'component'
    case 'cssClass':
      return 'cssClass'
    case 'cssVar':
      return 'cssVar'
    default:
      return 'other'
  }
}

function extractLeadingDocComment(lines: string[], declLineIdx: number): string | null {
  const collected: string[] = []
  let i = declLineIdx - 1
  // Skip C# / Rust attributes (e.g. [ApiController], [Serializable], #[derive(...)]) right above the declaration
  while (i >= 0 && /^\s*#?\[.*\]\s*$/.test(lines[i])) {
    i -= 1
  }
  while (i >= 0 && lines[i].trim() === '') {
    // Allow at most 0 blank lines between doc comment and declaration
    break
  }

  // Block comment ending at i: */
  if (i >= 0 && lines[i].trim().endsWith('*/')) {
    while (i >= 0) {
      collected.unshift(lines[i])
      if (lines[i].trim().startsWith('/*')) break
      i -= 1
    }
    return collected.join('\n').trim()
  }

  // Line comments: /// or // or # or --
  while (i >= 0 && /^\s*(\/\/\/?|#|--)/.test(lines[i])) {
    collected.unshift(lines[i])
    i -= 1
  }
  return collected.length > 0 ? collected.join('\n').trim() : null
}

/** Lines shown in the hover popover before the user asks for more. */
export const DEFAULT_SNIPPET_LINES = 12
const REPO_SNIPPET_LINES = 16
/** How far a brace-delimited declaration is followed when measuring its full length. */
const EXTENT_SCAN_LIMIT = 2000

interface SlicedDeclaration {
  snippet: string
  fullText: string
  totalLines: number
}

/** First `maxLines` of `lines[startIdx..=endIdx]`, plus the full text and extent length minus trailing blanks. */
function sliceDeclaration(
  lines: string[],
  startIdx: number,
  endIdx: number,
  maxLines: number,
): SlicedDeclaration {
  let end = Math.min(endIdx, lines.length - 1)
  while (end > startIdx && lines[end].trim() === '') end--
  const fullText = lines
    .slice(startIdx, end + 1)
    .join('\n')
    .trimEnd()
  const snippet =
    end - startIdx + 1 <= maxLines
      ? fullText
      : lines
          .slice(startIdx, startIdx + maxLines)
          .join('\n')
          .trimEnd()
  return { snippet, fullText, totalLines: Math.max(1, end - startIdx + 1) }
}

/** Last line of a declaration: its matching closing brace, or the line before the first blank one. */
function declarationExtentEnd(lines: string[], startIdx: number): number {
  let braceDepth = 0
  let sawOpenBrace = false
  const last = Math.min(lines.length, startIdx + EXTENT_SCAN_LIMIT) - 1

  for (let i = startIdx; i <= last; i++) {
    const line = lines[i]
    if (!sawOpenBrace && i > startIdx && line.trim() === '') return i - 1

    for (const ch of line) {
      if (ch === '{') {
        braceDepth += 1
        sawOpenBrace = true
      } else if (ch === '}') {
        braceDepth -= 1
      }
    }

    if (sawOpenBrace && braceDepth <= 0) return i
  }

  return last
}

function extractDeclarationSnippet(
  lines: string[],
  startIdx: number,
  maxLines = DEFAULT_SNIPPET_LINES,
): SlicedDeclaration {
  return sliceDeclaration(lines, startIdx, declarationExtentEnd(lines, startIdx), maxLines)
}

function toPascalCase(name: string): string {
  return name
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

interface ExtractedDeclaration {
  line: number
  kind: SymbolKind
  docComment: string | null
  snippet: string
  /** Line count of the whole declaration (`snippet` may be a prefix of it). */
  totalLines: number
  /** What `isModifiedInPR` compares between base and head. */
  signature: string
  value: string | null
  valueNote: ConstValueNote | null
  scopeLabel?: string | null
  fileLocal: boolean
  language?: string
}

/** Enum header (+ opening brace), an ellipsis for skipped members, then the member itself. */
function buildEnumMemberSnippet(
  lines: string[],
  containerIdx: number,
  startIdx: number,
  endIdx: number,
): string {
  const out: string[] = []
  let i = containerIdx
  while (i < startIdx && i <= containerIdx + 3) {
    out.push(lines[i])
    if (lines[i].includes('{') || lines[i].trimEnd().endsWith(':')) break
    i++
  }
  const memberLines = lines.slice(startIdx, Math.min(endIdx, startIdx + 5) + 1)
  if (startIdx > i + 1) {
    const indent = memberLines[0]?.match(/^\s*/)?.[0] ?? '  '
    out.push(`${indent}…`)
  }
  out.push(...memberLines)
  return out.join('\n').trimEnd()
}

function extractDeclarationsFromContent(
  content: string,
  path: string,
  language: string,
): Map<string, ExtractedDeclaration> {
  const map = new Map<string, ExtractedDeclaration>()
  const lines = content.split('\n')
  const family = constLanguageFamily(language, path)
  const constStartLines = new Set<number>()

  for (const decl of extractConstDeclarations(content, language, path)) {
    if (decl.kind === 'const') constStartLines.add(decl.startIdx)
    if (map.has(decl.name)) continue
    let snippet: string
    let fullText: string
    let totalLines: number
    if (decl.containerIdx !== null) {
      // Enum header + member excerpt: not a contiguous range, so nothing to expand.
      snippet = buildEnumMemberSnippet(lines, decl.containerIdx, decl.startIdx, decl.endIdx)
      fullText = snippet
      totalLines = snippet.split('\n').length
    } else {
      ;({ snippet, fullText, totalLines } = sliceDeclaration(
        lines,
        decl.startIdx,
        decl.endIdx,
        DEFAULT_SNIPPET_LINES,
      ))
    }
    map.set(decl.name, {
      line: decl.startIdx + 1,
      kind: decl.kind,
      docComment: extractLeadingDocComment(lines, decl.startIdx),
      snippet,
      totalLines,
      signature:
        decl.kind === 'enumMember' ? `${decl.value ?? ''}|${decl.valueNote ?? ''}` : fullText,
      value: decl.value,
      valueNote: decl.valueNote,
      fileLocal: decl.fileLocal,
    })
  }

  const methodStartLines = new Set<number>()
  for (const method of extractClassMethods(content, language, path)) {
    methodStartLines.add(method.startIdx)
    if (map.has(method.name)) continue
    const { snippet, totalLines } = sliceDeclaration(
      lines,
      method.startIdx,
      method.endIdx,
      DEFAULT_SNIPPET_LINES,
    )
    map.set(method.name, {
      line: method.startIdx + 1,
      kind: 'method',
      docComment: extractLeadingDocComment(lines, method.startIdx),
      snippet,
      totalLines,
      signature: snippet,
      value: null,
      valueNote: null,
      scopeLabel: method.containerName,
      fileLocal: method.fileLocal,
    })
  }

  for (const decl of extractCssDeclarations(content, language, path)) {
    if (map.has(decl.name)) continue
    const { snippet, fullText, totalLines } = sliceDeclaration(
      lines,
      decl.startIdx,
      decl.endIdx,
      DEFAULT_SNIPPET_LINES,
    )
    map.set(decl.name, {
      line: decl.startIdx + 1,
      kind: decl.kind,
      docComment: extractLeadingDocComment(lines, decl.startIdx),
      snippet,
      totalLines,
      signature: fullText,
      value: decl.value,
      valueNote: null,
      fileLocal: decl.fileLocal,
      language: decl.language,
    })
  }

  lines.forEach((line, idx) => {
    if (constStartLines.has(idx) || methodStartLines.has(idx)) return
    const match = line.match(DECL_REGEX)
    if (!match) return
    const rawKind = match[1]
    const name = match[2]
    if (rawKind === 'const') {
      // C# / Rust / Python constants are handled above (the regex would capture the type).
      if (family !== 'ts' && family !== null) return
      // Skip very short or local-looking lowercase consts unless exported
      if (!/^\s*export\b/.test(line)) return
    }
    if (map.has(name)) return

    const { snippet, fullText, totalLines } = extractDeclarationSnippet(lines, idx)
    map.set(name, {
      line: idx + 1,
      kind: normalizeKind(rawKind),
      docComment: extractLeadingDocComment(lines, idx),
      snippet,
      totalLines,
      signature: fullText,
      value: null,
      valueNote: null,
      fileLocal: false,
    })
  })

  if (path.toLowerCase().endsWith('.vue')) {
    const baseName = path.split('/').pop() ?? ''
    const stem = baseName.replace(/\.vue$/i, '')
    const componentName =
      stem.toLowerCase() === 'index'
        ? toPascalCase(path.split('/').slice(-2, -1)[0] ?? '')
        : toPascalCase(stem)
    if (componentName && !map.has(componentName)) {
      const firstBlockIdx = lines.findIndex((l) => /^\s*<(?:script|template)\b/i.test(l))
      const startIdx = firstBlockIdx >= 0 ? firstBlockIdx : 0
      let closeIdx = -1
      for (let i = lines.length - 1; i > startIdx; i--) {
        if (/^\s*<\/(?:script|template)>/i.test(lines[i])) {
          closeIdx = i
          break
        }
      }
      const { snippet, fullText, totalLines } = sliceDeclaration(
        lines,
        startIdx,
        closeIdx >= 0 ? closeIdx : lines.length - 1,
        14,
      )
      map.set(componentName, {
        line: startIdx + 1,
        kind: 'component',
        docComment: extractLeadingDocComment(lines, startIdx),
        snippet,
        totalLines,
        signature: fullText,
        value: null,
        valueNote: null,
        fileLocal: false,
      })
    }
  }

  return map
}

export type PRSymbolIndex = Map<string, SymbolDeclaration[]>

function firstLines(text: string, n: number): string {
  return text.split('\n').slice(0, n).join('\n')
}

function lineCount(text: string | null | undefined): number {
  return text ? text.split('\n').length : 0
}

/** How many lines of the declaration `snippet` leaves out (0 when it is complete). */
export function hiddenSnippetLines(
  snippet: string | null | undefined,
  totalLines: number | null | undefined,
): number {
  if (!snippet || !totalLines) return 0
  return Math.max(0, totalLines - lineCount(snippet))
}

function expandSide(
  current: string | null,
  content: string | null | undefined,
  line: number | null | undefined,
  totalLines: number | null | undefined,
  maxLines: number,
): string | null {
  if (current === null || !content || !line || !totalLines) return current
  if (lineCount(current) >= Math.min(maxLines, totalLines)) return current
  const lines = content.split('\n')
  const start = line - 1
  return lines
    .slice(start, start + Math.min(maxLines, totalLines))
    .join('\n')
    .trimEnd()
}

/**
 * Returns a copy of `decl` whose head / base snippets show up to `maxLines` lines of the
 * declaration, read from the PR file contents (or the full text held for repo symbols).
 * Both sides grow together so the Before / After toggle keeps comparing like with like.
 */
export function expandDeclarationSnippets(
  decl: SymbolDeclaration,
  maxLines: number,
  files: PRFile[],
): SymbolDeclaration {
  if (decl.headFullSnippet) {
    return { ...decl, headSnippet: firstLines(decl.headFullSnippet, maxLines) }
  }
  const file = files.find((f) => f.path === decl.path)
  if (!file) return decl
  return {
    ...decl,
    headSnippet:
      expandSide(decl.headSnippet, file.headContent, decl.line, decl.headTotalLines, maxLines) ??
      decl.headSnippet,
    baseSnippet: expandSide(
      decl.baseSnippet,
      file.baseContent,
      decl.baseLine,
      decl.baseTotalLines,
      maxLines,
    ),
  }
}

/**
 * Builds an index of symbol declarations across all changed files in the PR,
 * comparing `headContent` against `baseContent` to detect modified signatures/definitions.
 */
export function buildPRSymbolIndex(files: PRFile[]): PRSymbolIndex {
  const index: PRSymbolIndex = new Map()

  for (const file of files) {
    const headText = file.headContent ?? ''
    const baseText = file.baseContent ?? ''
    const headDecls = headText
      ? extractDeclarationsFromContent(headText, file.path, file.language)
      : new Map()
    const baseDecls = baseText
      ? extractDeclarationsFromContent(baseText, file.path, file.language)
      : new Map()

    for (const [name, headInfo] of headDecls.entries()) {
      const baseInfo = baseDecls.get(name) ?? null
      const isModifiedInPR =
        file.status === 'added' ||
        baseInfo === null ||
        baseInfo.signature.trim() !== headInfo.signature.trim()

      const decl: SymbolDeclaration = {
        name,
        kind: headInfo.kind,
        path: file.path,
        line: headInfo.line,
        language: headInfo.language ?? file.language,
        docComment: headInfo.docComment,
        headSnippet: headInfo.snippet,
        baseSnippet: baseInfo?.snippet ?? null,
        headTotalLines: headInfo.totalLines,
        baseTotalLines: baseInfo?.totalLines ?? null,
        baseLine: baseInfo?.line ?? null,
        isModifiedInPR,
        value: headInfo.value,
        baseValue: baseInfo?.value ?? null,
        valueNote: headInfo.valueNote,
        scopeLabel: headInfo.scopeLabel ?? null,
        fileLocal: headInfo.fileLocal,
      }

      if (!index.has(name)) index.set(name, [])
      index.get(name)!.push(decl)
    }

    for (const [name, baseInfo] of baseDecls.entries()) {
      if (headDecls.has(name)) continue
      const decl: SymbolDeclaration = {
        name,
        kind: baseInfo.kind,
        path: file.path,
        line: baseInfo.line,
        language: baseInfo.language ?? file.language,
        docComment: baseInfo.docComment,
        headSnippet: '',
        baseSnippet: baseInfo.snippet,
        headTotalLines: 0,
        baseTotalLines: baseInfo.totalLines,
        baseLine: baseInfo.line,
        isModifiedInPR: true,
        isRemovedInPR: true,
        value: null,
        baseValue: baseInfo.value,
        valueNote: baseInfo.valueNote,
        fileLocal: baseInfo.fileLocal,
      }

      if (!index.has(name)) index.set(name, [])
      index.get(name)!.push(decl)
    }
  }

  return index
}

const HASH_COMMENT_LANGUAGES = new Set([
  'python',
  'ruby',
  'shell',
  'yaml',
  'toml',
  'dockerfile',
])

const HTML_COMMENT_LANGUAGES = new Set(['vue', 'html', 'xml'])

/**
 * Replaces comments and string literal contents with spaces while preserving newlines,
 * so line-by-line identifier searches skip comments/strings while keeping 1-to-1 line numbers.
 */
export function maskCommentsAndStrings(content: string, language: string): string {
  const lang = language.toLowerCase()
  const isHashLang = HASH_COMMENT_LANGUAGES.has(lang)
  const isSql = lang === 'sql'
  const isRust = lang === 'rust'
  const isCSharp = lang === 'csharp'
  const isPython = lang === 'python'
  const isHtmlLike = HTML_COMMENT_LANGUAGES.has(lang)
  const supportsBacktickTemplates =
    lang === 'typescript' || lang === 'javascript' || lang === 'vue' || lang === 'html' || lang === ''

  const len = content.length
  const out: string[] = new Array(len)
  let i = 0

  // Stack of brace depths for active JS/TS `${...}` template interpolations.
  const templateBraceStack: number[] = []
  // Stack of brace depths for active Python f-string `{...}` interpolations.
  const pyFStringStack: Array<{ quote: string; depth: number }> = []

  const maskChar = (idx: number) => {
    out[idx] = content[idx] === '\n' ? '\n' : ' '
  }

  const scanTemplateString = () => {
    // Assumes content[i] === '`' or resuming after `}`
    while (i < len) {
      const ch = content[i]
      if (ch === '\\' && i + 1 < len) {
        maskChar(i)
        maskChar(i + 1)
        i += 2
        continue
      }
      if (ch === '`') {
        maskChar(i)
        i += 1
        return
      }
      if (supportsBacktickTemplates && ch === '$' && content[i + 1] === '{') {
        out[i] = ' '
        out[i + 1] = ' '
        i += 2
        templateBraceStack.push(0)
        return
      }
      maskChar(i)
      i += 1
    }
  }

  const scanPythonString = (quote: string, isFString: boolean) => {
    const qLen = quote.length
    while (i < len) {
      if (content[i] === '\\' && i + 1 < len) {
        maskChar(i)
        maskChar(i + 1)
        i += 2
        continue
      }
      if (content.startsWith(quote, i)) {
        for (let k = 0; k < qLen; k++) maskChar(i + k)
        i += qLen
        return
      }
      if (isFString && content[i] === '{') {
        if (content[i + 1] === '{') {
          maskChar(i)
          maskChar(i + 1)
          i += 2
          continue
        }
        out[i] = ' '
        i += 1
        pyFStringStack.push({ quote, depth: 0 })
        return
      }
      maskChar(i)
      i += 1
    }
  }

  while (i < len) {
    const ch = content[i]
    const next = i + 1 < len ? content[i + 1] : ''

    // Track braces when inside a JS/TS template interpolation `${ ... }`
    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] += 1
        out[i] = ch
        i += 1
        continue
      }
      if (ch === '}') {
        const top = templateBraceStack[templateBraceStack.length - 1]
        if (top === 0) {
          templateBraceStack.pop()
          out[i] = ' '
          i += 1
          scanTemplateString()
          continue
        }
        templateBraceStack[templateBraceStack.length - 1] = top - 1
        out[i] = ch
        i += 1
        continue
      }
    }

    // Track braces when inside a Python f-string interpolation `{ ... }`
    if (pyFStringStack.length > 0) {
      if (ch === '{') {
        pyFStringStack[pyFStringStack.length - 1].depth += 1
        out[i] = ch
        i += 1
        continue
      }
      if (ch === '}') {
        const top = pyFStringStack[pyFStringStack.length - 1]
        if (top.depth === 0) {
          pyFStringStack.pop()
          out[i] = ' '
          i += 1
          scanPythonString(top.quote, true)
          continue
        }
        top.depth -= 1
        out[i] = ch
        i += 1
        continue
      }
    }

    // HTML / Vue / XML comments: <!-- ... -->
    if (isHtmlLike && ch === '<' && content.startsWith('<!--', i)) {
      const end = content.indexOf('-->', i + 4)
      const stop = end === -1 ? len : end + 3
      while (i < stop) {
        maskChar(i)
        i += 1
      }
      continue
    }

    // Hash line comments: # ...
    if (isHashLang && ch === '#') {
      while (i < len && content[i] !== '\n') {
        maskChar(i)
        i += 1
      }
      continue
    }

    // SQL line comments: -- ...
    if (isSql && ch === '-' && next === '-') {
      while (i < len && content[i] !== '\n') {
        maskChar(i)
        i += 1
      }
      continue
    }

    // C-style line comments: // ...
    if (!isHashLang && !isSql && ch === '/' && next === '/') {
      while (i < len && content[i] !== '\n') {
        maskChar(i)
        i += 1
      }
      continue
    }

    // Block comments: /* ... */ (supports nested comments in Rust)
    if (!isHashLang && ch === '/' && next === '*') {
      maskChar(i)
      maskChar(i + 1)
      i += 2
      let depth = 1
      while (i < len && depth > 0) {
        if (isRust && content[i] === '/' && content[i + 1] === '*') {
          maskChar(i)
          maskChar(i + 1)
          i += 2
          depth += 1
        } else if (content[i] === '*' && content[i + 1] === '/') {
          maskChar(i)
          maskChar(i + 1)
          i += 2
          depth -= 1
        } else {
          maskChar(i)
          i += 1
        }
      }
      continue
    }

    // Rust raw strings: r"...", r#"..."#
    if (isRust && ch === 'r' && (next === '"' || next === '#')) {
      let hashes = 0
      let j = i + 1
      while (j < len && content[j] === '#') {
        hashes += 1
        j += 1
      }
      if (j < len && content[j] === '"') {
        const closing = '"' + '#'.repeat(hashes)
        while (i <= j) {
          maskChar(i)
          i += 1
        }
        const end = content.indexOf(closing, i)
        const stop = end === -1 ? len : end + closing.length
        while (i < stop) {
          maskChar(i)
          i += 1
        }
        continue
      }
    }

    // C# verbatim strings: @"..." (escaped with "")
    if (isCSharp && ch === '@' && next === '"') {
      maskChar(i)
      maskChar(i + 1)
      i += 2
      while (i < len) {
        if (content[i] === '"') {
          maskChar(i)
          i += 1
          if (i < len && content[i] === '"') {
            maskChar(i)
            i += 1
            continue
          }
          break
        }
        maskChar(i)
        i += 1
      }
      continue
    }

    // Python strings (triple-quoted, f-strings, regular quotes)
    if (isPython && (ch === '"' || ch === "'")) {
      const prev = i > 0 ? content[i - 1] : ''
      const prev2 = i > 1 ? content[i - 2] : ''
      const isFString =
        ((prev === 'f' || prev === 'F') && !/[A-Za-z0-9_]/.test(prev2)) ||
        (((prev === 'r' || prev === 'R') && (prev2 === 'f' || prev2 === 'F')) ||
          ((prev === 'f' || prev === 'F') && (prev2 === 'r' || prev2 === 'R')))
      const quote = content.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch
      for (let k = 0; k < quote.length; k++) maskChar(i + k)
      i += quote.length
      scanPythonString(quote, isFString)
      continue
    }

    // Triple-quoted strings (C#, Kotlin, Swift, etc.)
    if ((ch === '"' || ch === "'") && content.startsWith(ch.repeat(3), i)) {
      const delim = ch.repeat(3)
      maskChar(i)
      maskChar(i + 1)
      maskChar(i + 2)
      i += 3
      const end = content.indexOf(delim, i)
      const stop = end === -1 ? len : end + 3
      while (i < stop) {
        maskChar(i)
        i += 1
      }
      continue
    }

    // Backtick strings / template literals
    if (ch === '`') {
      maskChar(i)
      i += 1
      scanTemplateString()
      continue
    }

    // Single-quoted strings (skip Rust lifetimes like `'a` or `'static`)
    if (ch === "'") {
      if (isRust) {
        // Char literal: `'x'` or `'\n'` or `'\u{...}'`
        if (next === '\\') {
          maskChar(i)
          i += 1
          while (i < len && content[i] !== "'" && content[i] !== '\n') {
            if (content[i] === '\\' && i + 1 < len) {
              maskChar(i)
              maskChar(i + 1)
              i += 2
              continue
            }
            maskChar(i)
            i += 1
          }
          if (i < len && content[i] === "'") {
            maskChar(i)
            i += 1
          }
          continue
        }
        if (i + 2 < len && content[i + 2] === "'") {
          maskChar(i)
          maskChar(i + 1)
          maskChar(i + 2)
          i += 3
          continue
        }
        // Otherwise it's a Rust lifetime (`'a`), leave intact
        out[i] = ch
        i += 1
        continue
      }

      maskChar(i)
      i += 1
      while (i < len && content[i] !== '\n') {
        if (isSql && content[i] === "'" && content[i + 1] === "'") {
          maskChar(i)
          maskChar(i + 1)
          i += 2
          continue
        }
        if (!isSql && content[i] === '\\' && i + 1 < len) {
          maskChar(i)
          maskChar(i + 1)
          i += 2
          continue
        }
        const cur = content[i]
        maskChar(i)
        i += 1
        if (cur === "'") break
      }
      continue
    }

    // Double-quoted strings
    if (ch === '"') {
      maskChar(i)
      i += 1
      while (i < len && content[i] !== '\n') {
        if (content[i] === '\\' && i + 1 < len) {
          maskChar(i)
          maskChar(i + 1)
          i += 2
          continue
        }
        const cur = content[i]
        maskChar(i)
        i += 1
        if (cur === '"') break
      }
      continue
    }

    out[i] = ch
    i += 1
  }

  return out.join('')
}

interface PatchLineChanges {
  addedLineNumbers: Set<number>
  deletedLineNumbers: Set<number>
  addedLines: Array<{ line: number; content: string }>
  deletedLines: Array<{ line: number; content: string }>
  contextLines: Array<{ line: number; content: string }>
}

function extractPatchLineChanges(patch: string | null | undefined): PatchLineChanges {
  const addedLineNumbers = new Set<number>()
  const deletedLineNumbers = new Set<number>()
  const addedLines: Array<{ line: number; content: string }> = []
  const deletedLines: Array<{ line: number; content: string }> = []
  const contextLines: Array<{ line: number; content: string }> = []

  if (!patch || !patch.trim()) {
    return { addedLineNumbers, deletedLineNumbers, addedLines, deletedLines, contextLines }
  }

  let oldLine = 0
  let newLine = 0
  let inHunk = false

  for (const raw of patch.split('\n')) {
    const headerMatch = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (headerMatch) {
      oldLine = Number(headerMatch[1])
      newLine = Number(headerMatch[2])
      inHunk = true
      continue
    }

    if (!inHunk) continue
    if (raw.startsWith('\\ No newline at end of file')) continue

    const prefix = raw[0]
    const content = raw.slice(1)
    if (prefix === '+') {
      addedLineNumbers.add(newLine)
      addedLines.push({ line: newLine, content })
      newLine += 1
    } else if (prefix === '-') {
      deletedLineNumbers.add(oldLine)
      deletedLines.push({ line: oldLine, content })
      oldLine += 1
    } else {
      contextLines.push({ line: newLine, content: prefix === ' ' ? content : raw })
      oldLine += 1
      newLine += 1
    }
  }

  return { addedLineNumbers, deletedLineNumbers, addedLines, deletedLines, contextLines }
}

function isChangedUsage(usage: SymbolUsage): boolean {
  return usage.change === 'add' || usage.change === 'del'
}

function compareUsageWithinFile(a: SymbolUsage, b: SymbolUsage): number {
  const aChanged = isChangedUsage(a)
  const bChanged = isChangedUsage(b)
  if (aChanged !== bChanged) return aChanged ? -1 : 1
  if (a.line !== b.line) return a.line - b.line
  if (a.change !== b.change) {
    if (a.change === 'del') return -1
    if (b.change === 'del') return 1
  }
  return 0
}

/**
 * Groups symbol usages by file for blast-radius inspection:
 * - Files with changed (+/-) line usages come first, ordered by changed count desc, then total count desc.
 * - Within each file, changed (+/-) usages come before untouched lines.
 */
export function groupUsagesByFile(usages: SymbolUsage[]): SymbolUsageFileGroup[] {
  if (usages.length === 0) return []

  const byPath = new Map<string, { firstIndex: number; usages: SymbolUsage[] }>()
  usages.forEach((usage, idx) => {
    const existing = byPath.get(usage.path)
    if (existing) {
      existing.usages.push(usage)
    } else {
      byPath.set(usage.path, { firstIndex: idx, usages: [usage] })
    }
  })

  const groups: Array<SymbolUsageFileGroup & { firstIndex: number }> = []
  for (const [path, entry] of byPath.entries()) {
    const sorted = [...entry.usages].sort(compareUsageWithinFile)
    let addedCount = 0
    let deletedCount = 0
    let contextCount = 0
    for (const u of sorted) {
      if (u.change === 'add') addedCount += 1
      else if (u.change === 'del') deletedCount += 1
      else contextCount += 1
    }
    groups.push({
      path,
      usages: sorted,
      addedCount,
      deletedCount,
      contextCount,
      changedCount: addedCount + deletedCount,
      firstIndex: entry.firstIndex,
    })
  }

  groups.sort((a, b) => {
    const aHasChanged = a.changedCount > 0
    const bHasChanged = b.changedCount > 0
    if (aHasChanged !== bHasChanged) return aHasChanged ? -1 : 1
    if (a.changedCount !== b.changedCount) return b.changedCount - a.changedCount
    if (a.usages.length !== b.usages.length) return b.usages.length - a.usages.length
    return a.firstIndex - b.firstIndex
  })

  return groups.map(({ firstIndex: _firstIndex, ...group }) => group)
}

function isSameSymbolDeclarationLine(line: string, symbolName: string): boolean {
  const m = line.match(DECL_REGEX)
  return Boolean(m && m[2] === symbolName)
}

/**
 * Finds call sites / references to `symbolName` across all PR files (excluding the declaration
 * line itself and ignoring matches inside comments or string literals), classifying each
 * location as added (`+`), deleted (`-`), or untouched (`context`) and prioritizing
 * changed-line usages first.
 * Returns up to `limit` usages (or all when omitted) plus the exact `total` count across the PR.
 */
export function findUsagesInPR(
  symbolName: string,
  declPath: string,
  declLine: number,
  files: PRFile[],
  limit?: number,
  side: HoverSide = 'head',
  baseDeclLine?: number | null,
  kind?: SymbolKind,
): SymbolUsagesResult {
  const rawUsages: SymbolUsage[] = []
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wordRegex = new RegExp(`\\b${escaped}\\b`)
  const isCssSymbol =
    kind === 'cssClass' || kind === 'cssVar' || symbolName.startsWith('--')
  const matchesLine = (originalLine: string, maskedLine: string): boolean =>
    isCssSymbol
      ? hasCssSymbolUsageInLine(originalLine, maskedLine, symbolName)
      : wordRegex.test(maskedLine)

  for (const file of files) {
    const patchChanges = extractPatchLineChanges(file.patch)

    if (side === 'base') {
      const content = file.baseContent ?? ''
      if (!content) continue
      const originalLines = content.split('\n')
      const maskedLines = maskCommentsAndStrings(content, file.language).split('\n')
      const allDeleted = file.status === 'deleted'

      for (let i = 0; i < originalLines.length; i++) {
        const lineNum = i + 1
        if (file.path === declPath && lineNum === declLine) continue
        if (matchesLine(originalLines[i], maskedLines[i] ?? '')) {
          rawUsages.push({
            path: file.path,
            line: lineNum,
            preview: originalLines[i].trim(),
            change: allDeleted || patchChanges.deletedLineNumbers.has(lineNum) ? 'del' : 'context',
          })
        }
      }
      continue
    }

    if (file.status === 'deleted') {
      if (file.baseContent) {
        const originalLines = file.baseContent.split('\n')
        const maskedLines = maskCommentsAndStrings(file.baseContent, file.language).split('\n')
        for (let i = 0; i < originalLines.length; i++) {
          const lineNum = i + 1
          if (file.path === declPath && (lineNum === declLine || lineNum === baseDeclLine)) continue
          if (matchesLine(originalLines[i], maskedLines[i] ?? '')) {
            rawUsages.push({
              path: file.path,
              line: lineNum,
              preview: originalLines[i].trim(),
              change: 'del',
            })
          }
        }
      } else {
        for (const del of patchChanges.deletedLines) {
          if (file.path === declPath && (del.line === declLine || del.line === baseDeclLine)) continue
          const masked = maskCommentsAndStrings(del.content, file.language)
          if (matchesLine(del.content, masked)) {
            rawUsages.push({
              path: file.path,
              line: del.line,
              preview: del.content.trim(),
              change: 'del',
            })
          }
        }
      }
      continue
    }

    if (file.headContent != null) {
      const originalLines = file.headContent.split('\n')
      const maskedLines = maskCommentsAndStrings(file.headContent, file.language).split('\n')
      const allAdded = file.status === 'added'
      for (let i = 0; i < originalLines.length; i++) {
        const lineNum = i + 1
        if (file.path === declPath && lineNum === declLine) continue
        if (matchesLine(originalLines[i], maskedLines[i] ?? '')) {
          rawUsages.push({
            path: file.path,
            line: lineNum,
            preview: originalLines[i].trim(),
            change: allAdded || patchChanges.addedLineNumbers.has(lineNum) ? 'add' : 'context',
          })
        }
      }
    } else {
      for (const added of patchChanges.addedLines) {
        if (file.path === declPath && added.line === declLine) continue
        if (matchesLine(added.content, maskCommentsAndStrings(added.content, file.language))) {
          rawUsages.push({
            path: file.path,
            line: added.line,
            preview: added.content.trim(),
            change: 'add',
          })
        }
      }
      for (const ctx of patchChanges.contextLines) {
        if (file.path === declPath && ctx.line === declLine) continue
        if (matchesLine(ctx.content, maskCommentsAndStrings(ctx.content, file.language))) {
          rawUsages.push({
            path: file.path,
            line: ctx.line,
            preview: ctx.content.trim(),
            change: 'context',
          })
        }
      }
    }

    // Also include deleted (-) lines from modified/renamed files
    for (const del of patchChanges.deletedLines) {
      if (
        file.path === declPath &&
        ((baseDeclLine != null && del.line === baseDeclLine) ||
          (baseDeclLine == null && isSameSymbolDeclarationLine(del.content, symbolName)))
      ) {
        continue
      }
      if (matchesLine(del.content, maskCommentsAndStrings(del.content, file.language))) {
        rawUsages.push({
          path: file.path,
          line: del.line,
          preview: del.content.trim(),
          change: 'del',
        })
      }
    }
  }

  const total = rawUsages.length
  const grouped = groupUsagesByFile(rawUsages)
  if (limit === undefined) {
    return { usages: grouped.flatMap((g) => g.usages), total }
  }
  const changed = grouped.flatMap((g) => g.usages.filter(isChangedUsage))
  if (changed.length >= limit) {
    return { usages: changed.slice(0, limit), total }
  }
  const untouched = grouped.flatMap((g) => g.usages.filter((u) => !isChangedUsage(u)))
  return { usages: [...changed, ...untouched.slice(0, limit - changed.length)], total }
}

/**
 * Resolves hover context for an identifier in `currentFile`.
 * Prefers declarations in `currentFile`, otherwise resolves to other PR files.
 */
export interface QualifiedName {
  qualifier: string
  separator: '.' | '::'
  member: string
}

/** Splits `Status.Active` / `Status::Active` into qualifier and member (`null` for bare names). */
export function splitQualifiedName(identifier: string): QualifiedName | null {
  const m = identifier.match(/^([A-Za-z_$][\w$]*)(\.|::)([A-Za-z_$][\w$]*)$/)
  if (!m) return null
  return { qualifier: m[1], separator: m[2] as '.' | '::', member: m[3] }
}

function isVisibleFrom(
  decl: SymbolDeclaration,
  currentPath: string,
  side: HoverSide = 'head',
): boolean {
  if (side === 'head' && decl.isRemovedInPR) return false
  return !decl.fileLocal || decl.path === currentPath
}

const CONST_LIKE_KINDS: ReadonlySet<SymbolKind> = new Set<SymbolKind>(['const', 'enumMember'])

function normalizePosixPath(path: string): string {
  const parts = path.split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      stack.pop()
    } else {
      stack.push(part)
    }
  }
  return stack.join('/')
}

function stripFileExt(path: string): string {
  return path.replace(/\.[^./]+$/, '')
}

function matchesModuleBase(candidatePath: string, targetBase: string): boolean {
  const normCandidate = normalizePosixPath(candidatePath)
  const normTarget = normalizePosixPath(targetBase)
  if (!normTarget) return false
  if (normCandidate === normTarget) return true
  const candNoExt = stripFileExt(normCandidate)
  const targetNoExt = stripFileExt(normTarget)
  if (candNoExt === targetNoExt) return true
  if (
    candNoExt === `${targetNoExt}/index` ||
    candNoExt === `${targetNoExt}/__init__` ||
    candNoExt === `${targetNoExt}/mod`
  ) {
    return true
  }
  return false
}

/**
 * Matches a candidate declaration against an import specifier (relative, `@/`/`~/`,
 * Python dotted module, Rust module path, C# namespace, or suffix alias).
 */
function matchCandidateByImportSpecifier(
  candidates: SymbolDeclaration[],
  importerPath: string,
  specifier: string,
  allFiles: PRFile[],
): SymbolDeclaration | null {
  if (candidates.length === 0 || !specifier) return null

  const dir = importerPath.includes('/')
    ? importerPath.slice(0, importerPath.lastIndexOf('/'))
    : ''

  // 1. Relative JS/TS/Vue specifier (`./foo`, `../bar`)
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const targetBase = normalizePosixPath(dir ? `${dir}/${specifier}` : specifier)
    return candidates.find((c) => matchesModuleBase(c.path, targetBase)) ?? null
  }

  // 2. `@/` or `~/` alias specifier
  if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    const rest = specifier.slice(2)
    const bases: string[] = []
    const srcIdx = importerPath.indexOf('/src/')
    if (srcIdx > 0) {
      bases.push(normalizePosixPath(`${importerPath.slice(0, srcIdx)}/src/${rest}`))
    }
    bases.push(normalizePosixPath(`src/${rest}`))
    bases.push(normalizePosixPath(rest))
    for (const base of bases) {
      const hit = candidates.find((c) => matchesModuleBase(c.path, base))
      if (hit) return hit
    }
    return null
  }

  // 3. Rust module path (`crate::a::b`, `super::a`, `self::a`)
  if (specifier.includes('::')) {
    const segs = specifier.split('::').filter(Boolean)
    let targetBase = ''
    if (segs[0] === 'crate') {
      const rel = segs.slice(1).join('/')
      const srcIdx = importerPath.indexOf('/src/')
      const prefix = srcIdx >= 0 ? `${importerPath.slice(0, srcIdx)}/src` : 'src'
      targetBase = normalizePosixPath(`${prefix}/${rel}`)
    } else if (segs[0] === 'super' || segs[0] === 'self') {
      let baseDir = dir
      let idx = 0
      while (idx < segs.length && (segs[idx] === 'super' || segs[idx] === 'self')) {
        if (segs[idx] === 'super') {
          baseDir = baseDir.includes('/') ? baseDir.slice(0, baseDir.lastIndexOf('/')) : ''
        }
        idx += 1
      }
      const rest = segs.slice(idx).join('/')
      targetBase = normalizePosixPath(baseDir ? `${baseDir}/${rest}` : rest)
    } else {
      targetBase = segs.join('/')
    }
    const exact = candidates.find((c) => matchesModuleBase(c.path, targetBase))
    if (exact) return exact
    const suffix = `/${segs.join('/')}`
    return (
      candidates.find((c) => {
        const noExt = `/${stripFileExt(normalizePosixPath(c.path))}`
        return noExt.endsWith(suffix) || noExt.endsWith(`${suffix}/mod`)
      }) ?? null
    )
  }

  // 4. Python relative dotted specifier (`.foo`, `..bar.baz`)
  if (specifier.startsWith('.')) {
    const dotMatch = specifier.match(/^(\.+)(.*)$/)
    if (dotMatch) {
      const ups = dotMatch[1].length - 1
      let baseDir = dir
      for (let k = 0; k < ups; k++) {
        baseDir = baseDir.includes('/') ? baseDir.slice(0, baseDir.lastIndexOf('/')) : ''
      }
      const rest = dotMatch[2].replace(/\./g, '/')
      const targetBase = normalizePosixPath(baseDir ? `${baseDir}/${rest}` : rest)
      const hit = candidates.find((c) => matchesModuleBase(c.path, targetBase))
      if (hit) return hit
    }
  }

  // 5. C# namespace / dotted type (`MyApp.Models` or `MyApp.Models.Order`)
  if (specifier.includes('.') && !specifier.includes('/')) {
    const nsCandidates = [specifier]
    const lastDot = specifier.lastIndexOf('.')
    if (lastDot > 0) nsCandidates.push(specifier.slice(0, lastDot))

    for (const ns of nsCandidates) {
      const escapedNs = ns.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const nsRe = new RegExp(`^\\s*namespace\\s+${escapedNs}\\b`, 'm')
      const nsHit = candidates.find((c) => {
        const f = allFiles.find((file) => file.path === c.path)
        const text = f?.headContent ?? f?.baseContent ?? ''
        return nsRe.test(text)
      })
      if (nsHit) return nsHit
    }

    // Python absolute dotted module (`app.models.user`)
    const dottedPath = specifier.replace(/\./g, '/')
    const exactPy = candidates.find((c) => matchesModuleBase(c.path, dottedPath))
    if (exactPy) return exactPy
    const suffixPy = `/${dottedPath}`
    const suffixHit = candidates.find((c) => {
      const noExt = `/${stripFileExt(normalizePosixPath(c.path))}`
      return noExt.endsWith(suffixPy) || noExt.endsWith(`${suffixPy}/__init__`)
    })
    if (suffixHit) return suffixHit
  }

  // 6. Custom path alias / trailing path segment fallback (e.g. `@ui/ActionCard.vue`)
  const cleanedSpec = specifier.replace(/^@[^/]+\//, '')
  const specNoExt = stripFileExt(normalizePosixPath(cleanedSpec))
  if (specNoExt) {
    const suffix = `/${specNoExt}`
    const suffixHit = candidates.find((c) => {
      const noExt = `/${stripFileExt(normalizePosixPath(c.path))}`
      return noExt === suffix || noExt.endsWith(suffix) || noExt.endsWith(`${suffix}/index`)
    })
    if (suffixHit) return suffixHit
  }

  return null
}

/**
 * For `Qualifier.Member` with no qualified entry in the index, finds a bare constant
 * `Member` (e.g. a C# `public const` inside `class Qualifier`), preferring declarations
 * whose file declares a type named `Qualifier`.
 */
function findQualifiedMemberCandidates(
  q: QualifiedName,
  currentPath: string,
  allFiles: PRFile[],
  index: PRSymbolIndex,
  side: HoverSide = 'head',
): SymbolDeclaration[] {
  const bare = (index.get(q.member) ?? []).filter(
    (d) => CONST_LIKE_KINDS.has(d.kind) && isVisibleFrom(d, currentPath, side),
  )
  if (bare.length <= 1) return bare
  const escaped = q.qualifier.replace(/[$]/g, '\\$')
  const typeRe = new RegExp(
    `\\b(?:class|struct|record|interface|enum|object|impl|trait|namespace)\\s+${escaped}\\b`,
  )
  const declaring = bare.filter((d) => {
    const file = allFiles.find((f) => f.path === d.path)
    const text =
      side === 'base'
        ? (file?.baseContent ?? file?.headContent ?? '')
        : (file?.headContent ?? file?.baseContent ?? '')
    return typeRe.test(text)
  })
  return declaring.length > 0 ? declaring : bare
}

function lookupVisibleCandidates(
  identifier: string,
  currentPath: string,
  allFiles: PRFile[],
  index: PRSymbolIndex,
  side: HoverSide = 'head',
): SymbolDeclaration[] {
  const direct = (index.get(identifier) ?? []).filter((d) => isVisibleFrom(d, currentPath, side))
  if (direct.length > 0) return direct
  const q = splitQualifiedName(identifier)
  return q ? findQualifiedMemberCandidates(q, currentPath, allFiles, index, side) : []
}

function pickBestCandidate(
  candidates: SymbolDeclaration[],
  currentFile: PRFile,
  allFiles: PRFile[],
  importSpecifier: string | null,
  preferImported: boolean,
): SymbolDeclaration | null {
  if (candidates.length === 0) return null

  const sameFile = candidates.find((c) => c.path === currentFile.path)
  if (sameFile && !preferImported) return sameFile

  if (importSpecifier) {
    const importedHit = matchCandidateByImportSpecifier(
      candidates,
      currentFile.path,
      importSpecifier,
      allFiles,
    )
    if (importedHit) return importedHit
  }

  return sameFile ?? candidates[0]
}

export interface HoverLineContext {
  /** 1-based line number in the file version (`head` or `base`). */
  lineNumber: number
  side: 'head' | 'base'
  localScope?: FileLocalScope | null
}

/**
 * Resolves a line-scoped parameter, local variable, or class field in `currentFile`.
 */
export function resolveLocalHoverSymbol(
  identifier: string,
  currentFile: PRFile,
  lineCtx: HoverLineContext,
): HoverSymbolInfo | null {
  const sourceContent =
    lineCtx.side === 'base'
      ? (currentFile.baseContent ?? currentFile.headContent)
      : (currentFile.headContent ?? currentFile.baseContent)
  if (!sourceContent) return null

  const scope =
    lineCtx.localScope ?? buildFileLocalScope(sourceContent, currentFile.language, currentFile.path)
  const binding = scope.resolveAtLine(identifier, lineCtx.lineNumber)
  if (!binding) return null

  const declaration: SymbolDeclaration = {
    name: binding.name,
    kind: binding.kind,
    path: currentFile.path,
    line: binding.line,
    language: currentFile.language,
    docComment: null,
    headSnippet: binding.snippet,
    baseSnippet: null,
    headTotalLines: binding.snippet.split('\n').length,
    isModifiedInPR: false,
    typeAnnotation: binding.typeAnnotation,
    scopeLabel: binding.scopeLabel,
    fileLocal: true,
  }

  const patchChanges = extractPatchLineChanges(currentFile.patch)
  const rawUsages = findLocalUsagesInScope(binding, sourceContent, currentFile.path)
  const usages: SymbolUsage[] = rawUsages.map((u) => ({
    ...u,
    change:
      lineCtx.side === 'base'
        ? currentFile.status === 'deleted' || patchChanges.deletedLineNumbers.has(u.line)
          ? 'del'
          : 'context'
        : currentFile.status === 'added' || patchChanges.addedLineNumbers.has(u.line)
          ? 'add'
          : 'context',
  }))

  return {
    declaration,
    usages,
    totalUsages: usages.length,
    isSameFile: true,
  }
}

export function resolveHoverSymbol(
  identifier: string,
  currentFile: PRFile,
  allFiles: PRFile[],
  index: PRSymbolIndex,
  side: HoverSide = 'head',
  lineCtx: HoverLineContext | null = null,
): HoverSymbolInfo | null {
  if (lineCtx) {
    const localHit = resolveLocalHoverSymbol(identifier, currentFile, lineCtx)
    if (localHit) return localHit
  }

  const sourceContent =
    side === 'base'
      ? (currentFile.baseContent ?? currentFile.headContent)
      : (currentFile.headContent ?? currentFile.baseContent)

  const qualified = splitQualifiedName(identifier)
  const bindingTarget = qualified?.qualifier ?? identifier
  const binding = findImportBindingForSymbol(sourceContent, bindingTarget)

  let declaration: SymbolDeclaration | null = null

  // 1. Check direct lookup first, preferring same-file declarations, then import-matched files.
  const directCandidates = lookupVisibleCandidates(
    identifier,
    currentFile.path,
    allFiles,
    index,
    side,
  )
  const directSameFile = directCandidates.find((c) => c.path === currentFile.path) ?? null

  // 2. If the identifier (or its qualifier) is an aliased import (`import { Foo as Bar }`),
  //    resolve the original exported name in PRSymbolIndex before falling back.
  if (!directSameFile && binding && binding.importedName !== bindingTarget) {
    const aliasedIdent = qualified
      ? `${binding.importedName}${qualified.separator}${qualified.member}`
      : binding.importedName
    const aliasedCandidates = lookupVisibleCandidates(
      aliasedIdent,
      currentFile.path,
      allFiles,
      index,
      side,
    )
    declaration = pickBestCandidate(
      aliasedCandidates,
      currentFile,
      allFiles,
      binding.specifier,
      true,
    )
  }

  if (!declaration) {
    declaration = pickBestCandidate(
      directCandidates,
      currentFile,
      allFiles,
      binding?.specifier ?? null,
      false,
    )
  }

  if (!declaration) return null

  const usageSide: HoverSide = declaration.isRemovedInPR ? 'base' : 'head'
  const { usages, total } = findUsagesInPR(
    declaration.name,
    declaration.path,
    declaration.line,
    allFiles,
    undefined,
    usageSide,
    declaration.baseLine,
    declaration.kind,
  )

  return {
    declaration,
    usages,
    totalUsages: total,
    isSameFile: declaration.path === currentFile.path,
  }
}

export interface HoverableSymbols {
  has(name: string, ctx?: { isMemberAccess?: boolean; qualifier?: string | null }): boolean
}

export interface HoverableSymbolsOptions {
  index: PRSymbolIndex
  currentPath: string
  /** Names resolvable via the local repo (imported names, C# repo types). */
  repoNames?: ReadonlySet<string> | null
  /** Source text of the current file (used to recognize aliased PR imports). */
  currentContent?: string | null
  /** Diff side being tokenized: `'base'` includes symbols removed in the PR. */
  side?: HoverSide
}

/**
 * Decides which identifiers in the current file get hover affordances. Bare names follow the
 * PR index (minus other files' file-local declarations), aliased PR imports, and repo-resolvable
 * names. Qualified names (`Status.Active`, `Limits::MAX`) are hoverable when indexed, when the
 * member is a visible PR constant, or when the PascalCase qualifier itself is repo-resolvable.
 */
export function createHoverableSymbols(opts: HoverableSymbolsOptions): HoverableSymbols {
  const { index, currentPath } = opts
  const repoNames = opts.repoNames ?? null
  const side: HoverSide = opts.side ?? 'head'
  const aliases = extractImportAliases(opts.currentContent)

  const visible = (name: string) =>
    (index.get(name) ?? []).some((d) => isVisibleFrom(d, currentPath, side))

  return {
    has(name: string): boolean {
      const q = splitQualifiedName(name)
      if (!q) {
        if (visible(name) || Boolean(repoNames?.has(name))) return true
        const unaliased = aliases.get(name)
        return unaliased ? visible(unaliased) : false
      }
      if (visible(name)) return true
      const unaliasedQualifier = aliases.get(q.qualifier)
      if (unaliasedQualifier && visible(`${unaliasedQualifier}${q.separator}${q.member}`)) {
        return true
      }
      const memberIsConst = (index.get(q.member) ?? []).some(
        (d) => CONST_LIKE_KINDS.has(d.kind) && isVisibleFrom(d, currentPath, side),
      )
      if (memberIsConst) return true
      return /^[A-Z]/.test(q.qualifier) && Boolean(repoNames?.has(q.qualifier))
    },
  }
}

/** Fills `value` / `valueNote` for a constant resolved from a bare snippet (repo fallback). */
function withSnippetValue(decl: SymbolDeclaration): SymbolDeclaration {
  if (!CONST_LIKE_KINDS.has(decl.kind)) return decl
  const extracted = extractConstValueFromSnippet(decl.headSnippet, decl.name, decl.language)
  if (!extracted) return decl
  return { ...decl, value: extracted.value, valueNote: extracted.valueNote }
}

export interface ImportBinding {
  specifier: string
  importedName: string
}

function parseEsImportClause(
  clause: string,
): Array<{ local: string; imported: string }> {
  const bindings: Array<{ local: string; imported: string }> = []
  const cleaned = clause.replace(/\btype\s+/g, '').trim()
  if (!cleaned) return bindings

  const braceStart = cleaned.indexOf('{')
  const braceEnd = cleaned.lastIndexOf('}')

  const beforeBrace = (braceStart >= 0 ? cleaned.slice(0, braceStart) : cleaned)
    .replace(/,\s*$/, '')
    .trim()
  if (beforeBrace) {
    const nsMatch = beforeBrace.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/)
    if (nsMatch) {
      bindings.push({ local: nsMatch[1], imported: nsMatch[1] })
    } else if (/^[A-Za-z_$][\w$]*$/.test(beforeBrace)) {
      bindings.push({ local: beforeBrace, imported: beforeBrace })
    }
  }

  if (braceStart >= 0 && braceEnd > braceStart) {
    const inside = cleaned.slice(braceStart + 1, braceEnd)
    for (const rawItem of inside.split(',')) {
      const item = rawItem.trim()
      if (!item) continue
      const aliasMatch = item.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/)
      if (aliasMatch) {
        bindings.push({
          local: aliasMatch[2],
          imported: aliasMatch[1] === 'default' ? aliasMatch[2] : aliasMatch[1],
        })
      } else if (/^[A-Za-z_$][\w$]*$/.test(item)) {
        bindings.push({ local: item, imported: item })
      }
    }
  }

  return bindings
}

function parsePythonImportItems(itemsText: string): Array<{ local: string; imported: string }> {
  const bindings: Array<{ local: string; imported: string }> = []
  const cleaned = itemsText.replace(/[()]/g, '')
  for (const rawItem of cleaned.split(',')) {
    const item = rawItem.trim()
    if (!item) continue
    const aliasMatch = item.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/)
    if (aliasMatch) {
      bindings.push({ local: aliasMatch[2], imported: aliasMatch[1] })
    } else if (/^[A-Za-z_]\w*$/.test(item)) {
      bindings.push({ local: item, imported: item })
    }
  }
  return bindings
}

/**
 * Extracts local alias -> original imported symbol name mappings from import statements
 * in `content` (only entries where `local !== imported`).
 */
export function extractImportAliases(content: string | null | undefined): Map<string, string> {
  const aliases = new Map<string, string>()
  if (!content) return aliases

  const joined = content.replace(/\r\n/g, '\n')
  const esImportRegex =
    /^[ \t]*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm
  let match: RegExpExecArray | null
  while ((match = esImportRegex.exec(joined)) !== null) {
    for (const b of parseEsImportClause(match[1])) {
      if (b.local !== b.imported) aliases.set(b.local, b.imported)
    }
  }

  for (const line of joined.split('\n')) {
    const pyMatch = line.match(/^\s*from\s+[A-Za-z0-9_.]+\s+import\s+(.+)$/)
    if (pyMatch) {
      for (const b of parsePythonImportItems(pyMatch[1])) {
        if (b.local !== b.imported) aliases.set(b.local, b.imported)
      }
    }

    const rustAliasMatch = line.match(
      /^\s*(?:pub\s+)?use\s+[A-Za-z0-9_:]+::([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)\s*;/,
    )
    if (rustAliasMatch && rustAliasMatch[2] !== rustAliasMatch[1]) {
      aliases.set(rustAliasMatch[2], rustAliasMatch[1])
    }

    const csAliasMatch = line.match(
      /^\s*(?:global\s+)?using\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_][\w.]*)\s*;/,
    )
    if (csAliasMatch) {
      const original = csAliasMatch[2].split('.').pop() ?? csAliasMatch[2]
      if (csAliasMatch[1] !== original) aliases.set(csAliasMatch[1], original)
    }
  }

  return aliases
}

/**
 * Extracts all local symbol names brought into scope by import statements in `content`.
 */
export function extractImportedSymbolNames(content: string | null | undefined): Set<string> {
  const names = new Set<string>()
  if (!content) return names

  const joined = content.replace(/\r\n/g, '\n')
  const esImportRegex =
    /^[ \t]*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm
  let match: RegExpExecArray | null
  while ((match = esImportRegex.exec(joined)) !== null) {
    for (const b of parseEsImportClause(match[1])) {
      names.add(b.local)
    }
  }

  for (const line of joined.split('\n')) {
    const pyMatch = line.match(/^\s*from\s+[A-Za-z0-9_.]+\s+import\s+(.+)$/)
    if (pyMatch) {
      for (const b of parsePythonImportItems(pyMatch[1])) {
        names.add(b.local)
      }
    }

    const rustMatch = line.match(/^\s*(?:pub\s+)?use\s+([A-Za-z0-9_:{}*,\s]+)\s*;/)
    if (rustMatch) {
      const segs = rustMatch[1].match(/[A-Za-z_]\w*/g)
      if (segs && segs.length > 0) {
        names.add(segs[segs.length - 1])
      }
    }
  }

  return names
}

/**
 * Finds both the import specifier and the original exported symbol name for `symbolName`.
 */
export function findImportBindingForSymbol(
  content: string | null | undefined,
  symbolName: string,
): ImportBinding | null {
  if (!content || !symbolName) return null
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wordRegex = new RegExp(`\\b${escaped}\\b`)

  const joined = content.replace(/\r\n/g, '\n')
  const esImportRegex =
    /^[ \t]*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm
  let match: RegExpExecArray | null
  while ((match = esImportRegex.exec(joined)) !== null) {
    const bindings = parseEsImportClause(match[1])
    const hit = bindings.find((b) => b.local === symbolName)
    if (hit) {
      return { specifier: match[2], importedName: hit.imported }
    }
    if (bindings.length === 0 && wordRegex.test(match[1])) {
      return { specifier: match[2], importedName: symbolName }
    }
  }

  const lines = joined.split('\n')
  const csharpUsings: string[] = []
  for (const line of lines) {
    const pyMatch = line.match(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\s+(.+)$/)
    if (pyMatch) {
      const pyBindings = parsePythonImportItems(pyMatch[2])
      const pyHit = pyBindings.find((b) => b.local === symbolName)
      if (pyHit) {
        return { specifier: pyMatch[1], importedName: pyHit.imported }
      }
    }

    const rustAliasMatch = line.match(
      /^\s*(?:pub\s+)?use\s+([A-Za-z0-9_:]+)::([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)\s*;/,
    )
    if (rustAliasMatch && rustAliasMatch[3] === symbolName) {
      return { specifier: rustAliasMatch[1], importedName: rustAliasMatch[2] }
    }

    const rustMatch = line.match(/^\s*(?:pub\s+)?use\s+([A-Za-z0-9_:]+)\s*;/)
    if (rustMatch && wordRegex.test(rustMatch[1])) {
      // Strip trailing `::Symbol` to get module path
      return {
        specifier: rustMatch[1].replace(new RegExp(`::${escaped}$`), ''),
        importedName: symbolName,
      }
    }

    // C# `using Alias = Ns.Type;` or `using static Ns.Type;` or `using Ns.SubNs;`
    const csAliasMatch = line.match(
      /^\s*(?:global\s+)?using\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_][\w.]*)\s*;/,
    )
    if (csAliasMatch && (csAliasMatch[1] === symbolName || wordRegex.test(csAliasMatch[2]))) {
      const original =
        csAliasMatch[1] === symbolName
          ? (csAliasMatch[2].split('.').pop() ?? symbolName)
          : symbolName
      return { specifier: csAliasMatch[2], importedName: original }
    }

    const csStaticMatch = line.match(/^\s*(?:global\s+)?using\s+static\s+([A-Za-z_][\w.]*)\s*;/)
    if (csStaticMatch && wordRegex.test(csStaticMatch[1])) {
      return { specifier: csStaticMatch[1], importedName: symbolName }
    }

    const csUsingMatch = line.match(/^\s*(?:global\s+)?using\s+([A-Za-z_][\w.]*)\s*;/)
    if (csUsingMatch) {
      csharpUsings.push(csUsingMatch[1])
    }
  }

  if (csharpUsings.length > 0) {
    const nonSystem = csharpUsings.filter((ns) => ns !== 'System' && !ns.startsWith('System.'))
    const pool = nonSystem.length > 0 ? nonSystem : csharpUsings
    return { specifier: pool[0], importedName: symbolName }
  }

  return null
}

/**
 * Finds the import specifier (e.g. `'../types/webhook'`, `'@/services/storage'`, `'crate::commands::git'`)
 * that brings `symbolName` into scope in `content`.
 */
export function findImportSpecifierForSymbol(
  content: string | null | undefined,
  symbolName: string,
): string | null {
  return findImportBindingForSymbol(content, symbolName)?.specifier ?? null
}

const MAX_REPO_SYMBOL_CACHE = 500
const repoSymbolCache = new Map<string, ResolvedRepoSymbol | null>()

export function clearRepoSymbolCache(): void {
  repoSymbolCache.clear()
}

/**
 * Resolves hover context: first checks the in-memory `PRSymbolIndex`, and if not found
 * and a local `repoPath` is configured in Tauri, falls back to native `tree-sitter` resolution
 * (memoized per request + `cacheVersion` so repeated hovers don't re-read/re-parse from disk).
 */
export async function resolveHoverSymbolWithRepoFallback(
  identifier: string,
  currentFile: PRFile,
  allFiles: PRFile[],
  index: PRSymbolIndex,
  repoPath: string | null,
  csharpIndex: CSharpTypeIndex | null = null,
  cacheVersion = '',
  side: HoverSide = 'head',
  lineCtx: HoverLineContext | null = null,
): Promise<HoverSymbolInfo | null> {
  const fastResult = resolveHoverSymbol(identifier, currentFile, allFiles, index, side, lineCtx)
  if (fastResult) return fastResult

  if (!repoPath || !isTauriRuntime()) return null

  const sourceContent =
    side === 'base'
      ? (currentFile.baseContent ?? currentFile.headContent)
      : (currentFile.headContent ?? currentFile.baseContent)
  const qualified = splitQualifiedName(identifier)
  // For `Type.Member`, resolve the type the usual way and look the member up inside it.
  const lookupName = qualified?.qualifier ?? identifier

  const csharpEntry =
    csharpIndex && isCSharpPath(currentFile.path)
      ? pickCSharpTypeEntry(
          lookupName,
          csharpIndex,
          extractCSharpScopeContext(sourceContent),
          currentFile.path,
        )
      : null

  const binding = csharpEntry ? null : findImportBindingForSymbol(sourceContent, lookupName)
  const containerName = csharpEntry?.name ?? binding?.importedName ?? lookupName

  const request = {
    repoPath,
    importerPath: currentFile.path,
    symbolName: qualified ? qualified.member : containerName,
    container: qualified ? containerName : null,
    importSpecifier: csharpEntry?.namespace ?? binding?.specifier ?? null,
    targetPath: csharpEntry?.path ?? null,
  }
  const cacheKey = JSON.stringify([
    cacheVersion,
    request.repoPath,
    request.importerPath,
    request.symbolName,
    request.container ?? '',
    request.importSpecifier ?? '',
    request.targetPath ?? '',
  ])

  let resolved: ResolvedRepoSymbol | null
  if (repoSymbolCache.has(cacheKey)) {
    resolved = repoSymbolCache.get(cacheKey) ?? null
  } else {
    resolved = await resolveRepoSymbol(request)
    if (repoSymbolCache.size >= MAX_REPO_SYMBOL_CACHE) {
      const oldestKey = repoSymbolCache.keys().next().value
      if (oldestKey !== undefined) repoSymbolCache.delete(oldestKey)
    }
    repoSymbolCache.set(cacheKey, resolved)
  }

  if (!resolved) {
    // `Namespace.Type` etc.: not a member we can find, so behave like hovering the bare name.
    return qualified
      ? resolveHoverSymbolWithRepoFallback(
          qualified.member,
          currentFile,
          allFiles,
          index,
          repoPath,
          csharpIndex,
          cacheVersion,
          side,
        )
      : null
  }

  const declaration: SymbolDeclaration = withSnippetValue({
    name: qualified ? identifier : resolved.name,
    kind: normalizeKind(resolved.kind),
    path: resolved.path,
    line: resolved.line,
    language: resolved.language,
    docComment: resolved.docComment,
    headSnippet: firstLines(resolved.snippet, REPO_SNIPPET_LINES),
    baseSnippet: null,
    headFullSnippet: resolved.snippet,
    headTotalLines: resolved.totalLines ?? resolved.snippet.split('\n').length,
    isModifiedInPR: false,
    source: 'repo',
  })

  const { usages, total } = findUsagesInPR(
    declaration.name,
    declaration.path,
    declaration.line,
    allFiles,
    undefined,
    'head',
    declaration.baseLine,
    declaration.kind,
  )

  return {
    declaration,
    usages,
    totalUsages: total,
    isSameFile: declaration.path === currentFile.path,
  }
}

export const MAX_HOVER_STACK_DEPTH = 12

function isSameDeclaration(a: SymbolDeclaration, b: SymbolDeclaration): boolean {
  return a.name === b.name && a.path === b.path && a.line === b.line
}

/**
 * Pushes a drilled-down symbol onto the hover breadcrumb stack.
 * If the target symbol is already in the stack, collapses back to that entry
 * instead of creating a cycle.
 */
export function pushHoverStack(
  stack: readonly HoverSymbolInfo[],
  next: HoverSymbolInfo,
  maxDepth = MAX_HOVER_STACK_DEPTH,
): HoverSymbolInfo[] {
  const existingIdx = stack.findIndex((entry) =>
    isSameDeclaration(entry.declaration, next.declaration),
  )
  if (existingIdx >= 0) {
    return stack.slice(0, existingIdx + 1)
  }
  const updated = [...stack, next]
  return updated.length > maxDepth ? updated.slice(updated.length - maxDepth) : updated
}

/**
 * Navigates to a specific breadcrumb index in the hover stack, trimming deeper entries.
 */
export function navigateHoverStack(
  stack: readonly HoverSymbolInfo[],
  index: number,
): HoverSymbolInfo[] {
  if (stack.length === 0) return []
  const clamped = Math.max(0, Math.min(index, stack.length - 1))
  return stack.slice(0, clamped + 1)
}

/**
 * Steps one level back in the hover stack while keeping the root entry intact.
 */
export function popHoverStack(stack: readonly HoverSymbolInfo[]): HoverSymbolInfo[] {
  if (stack.length <= 1) return [...stack]
  return stack.slice(0, -1)
}

/**
 * Builds the set of hoverable/clickable identifiers inside a popover's definition snippet,
 * scoped to `decl.path` and excluding self-references to `decl.name`.
 */
export function createHoverableSymbolsForDeclaration(
  decl: SymbolDeclaration,
  allFiles: PRFile[],
  index: PRSymbolIndex,
  repoPath: string | null = null,
  csharpIndex: CSharpTypeIndex | null = null,
  side: HoverSide = decl.isRemovedInPR ? 'base' : 'head',
): HoverableSymbols {
  const contextFile = allFiles.find((f) => f.path === decl.path)
  const currentContent = contextFile
    ? side === 'base'
      ? (contextFile.baseContent ?? contextFile.headContent)
      : (contextFile.headContent ?? contextFile.baseContent)
    : (decl.headFullSnippet ?? decl.headSnippet)

  let repoNames: Set<string> | null = null
  if (repoPath && isTauriRuntime()) {
    repoNames = new Set<string>()
    if (contextFile) {
      for (const name of extractImportedSymbolNames(currentContent)) {
        repoNames.add(name)
      }
    }
    if (csharpIndex && isCSharpPath(decl.path)) {
      for (const name of csharpIndex.keys()) repoNames.add(name)
    }
  }

  const base = createHoverableSymbols({
    index,
    currentPath: decl.path,
    currentContent,
    repoNames,
    side,
  })
  return {
    has(name: string): boolean {
      if (name === decl.name) return false
      return base.has(name)
    },
  }
}

/**
 * Resolves an identifier clicked inside a popover's definition snippet.
 * Uses `fromDecl`'s file as the import/visibility scope, while computing `isSameFile`
 * relative to `diffFilePath` (the file currently open in the diff viewer).
 */
export async function resolveNestedHoverSymbol(
  identifier: string,
  fromDecl: SymbolDeclaration,
  diffFilePath: string,
  allFiles: PRFile[],
  index: PRSymbolIndex,
  repoPath: string | null = null,
  csharpIndex: CSharpTypeIndex | null = null,
  cacheVersion = '',
  side: HoverSide = fromDecl.isRemovedInPR ? 'base' : 'head',
): Promise<HoverSymbolInfo | null> {
  if (!identifier || identifier === fromDecl.name) return null
  const contextFile: PRFile =
    allFiles.find((f) => f.path === fromDecl.path) ?? {
      path: fromDecl.path,
      status: 'modified',
      additions: 0,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: fromDecl.headFullSnippet ?? fromDecl.headSnippet,
      language: fromDecl.language,
    }

  const resolved = await resolveHoverSymbolWithRepoFallback(
    identifier,
    contextFile,
    allFiles,
    index,
    repoPath,
    csharpIndex,
    cacheVersion,
    side,
  )
  if (!resolved) return null
  return {
    ...resolved,
    isSameFile: resolved.declaration.path === diffFilePath,
  }
}

const SCOPE_PATTERNS: Array<{ regex: RegExp; format: (m: RegExpMatchArray) => string }> = [
  {
    regex: /^\s*namespace\s+([A-Za-z_][\w.]*)/,
    format: (m) => `namespace ${m[1]}`,
  },
  {
    regex:
      /^\s*(?:export\s+)?(?:(?:public|internal|private|protected|static|sealed|partial|abstract|readonly|ref|new)\s+)*(?:record\s+(?:struct|class)|record)\s+([A-Za-z_$][\w$]*)/,
    format: (m) => `record ${m[1]}`,
  },
  {
    regex:
      /^\s*(?:export\s+)?(?:(?:public|internal|private|protected|static|sealed|partial|abstract|readonly|ref|new)\s+)*class\s+([A-Za-z_$][\w$]*)/,
    format: (m) => `class ${m[1]}`,
  },
  {
    regex:
      /^\s*(?:export\s+)?(?:(?:public|internal|private|protected|static|sealed|partial|abstract|readonly|ref|new)\s+)*struct\s+([A-Za-z_$][\w$]*)/,
    format: (m) => `struct ${m[1]}`,
  },
  {
    regex:
      /^\s*(?:export\s+)?(?:(?:public|internal|private|protected|static|sealed|partial|abstract|new)\s+)*interface\s+([A-Za-z_$][\w$]*)/,
    format: (m) => `interface ${m[1]}`,
  },
  {
    regex:
      /^\s*(?:export\s+)?(?:(?:public|internal|private|protected|new)\s+)*enum\s+([A-Za-z_$][\w$]*)/,
    format: (m) => `enum ${m[1]}`,
  },
  {
    regex: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
    format: (m) => `fn ${m[1]}()`,
  },
  {
    // C# / Java typed method: `public async Task<Order> CreateOrderAsync(...)`
    regex:
      /^\s*(?:(?:public|internal|private|protected|static|async|virtual|override|sealed|abstract|new|partial)\s+)+(?:[\w<>?[\],.]+(?:\s+[\w<>?[\],.]+)?)\s+([A-Za-z_]\w*)(?:<[^>]+>)?\s*\(/,
    format: (m) => `${m[1]}()`,
  },
  {
    regex: /^\s*(?:(?:public|private|protected|static|async)\s+)+([A-Za-z_$][\w$]*)\s*\(/,
    format: (m) => `${m[1]}()`,
  },
  {
    regex: /^\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{;]+)?\s*\{/,
    format: (m) => `${m[1]}()`,
  },
  {
    regex: /^\s*(?:describe|it|test)\s*\(\s*['"`]([^'"`]+)['"`]/,
    format: (m) => `${m[1]}`,
  },
  {
    regex: /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)/i,
    format: (m) => `table ${m[1]}`,
  },
]

const SCOPE_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'constructor'])

/**
 * Computes the enclosing scope breadcrumb (e.g. `['class WebhookDispatcher', 'dispatch()']`)
 * for a given 1-based line number in `file`.
 */
export function getEnclosingScope(file: PRFile, lineNumber: number): string[] {
  const content = file.status === 'deleted' ? file.baseContent : file.headContent
  if (!content || lineNumber < 1) return []

  const lines = content.split('\n')
  const targetIdx = Math.min(lines.length - 1, lineNumber - 1)
  const targetIndent = lines[targetIdx].search(/\S/)
  const effectiveIndent = targetIndent === -1 ? 999 : targetIndent

  const scopes: string[] = []
  let minIndentSeen = effectiveIndent

  for (let i = targetIdx; i >= 0; i--) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed === '{' || trimmed === '}') continue

    const indent = line.search(/\S/)
    if (indent > minIndentSeen && i !== targetIdx) continue

    for (const pat of SCOPE_PATTERNS) {
      const m = line.match(pat.regex)
      if (!m) continue
      const name = m[1]
      if (SCOPE_KEYWORDS.has(name)) continue
      scopes.unshift(pat.format(m))
      minIndentSeen = indent - 1
      break
    }

    if (indent === 0 && scopes.length > 0) break
  }

  return scopes
}

/**
 * Given a `+` line inside a hunk, finds the contiguous `-` lines immediately
 * preceding its `+` block (if any) so the reviewer can peek what was replaced.
 */
export function getReplacedLinesForAddedLine(
  hunkLines: DiffLine[],
  lineIndex: number,
): string[] {
  const target = hunkLines[lineIndex]
  if (!target || target.type !== 'add') return []

  // Walk backwards past contiguous '+' lines
  let i = lineIndex
  while (i >= 0 && hunkLines[i].type === 'add') {
    i -= 1
  }

  // Collect contiguous '-' lines right before the '+' block
  const deleted: string[] = []
  while (i >= 0 && hunkLines[i].type === 'del') {
    deleted.unshift(hunkLines[i].content)
    i -= 1
  }

  return deleted
}
