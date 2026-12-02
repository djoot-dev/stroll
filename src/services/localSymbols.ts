/**
 * Lexical extractor for:
 * 1. Class / struct / impl methods in PR files (TS/JS/Vue, C#, Java, Rust, Python, Go)
 * 2. Line-scoped local bindings: function/method parameters, typed local variables,
 *    and class fields — so hovering an identifier deep inside a function shows its
 *    type annotation and declaration even when the signature has scrolled off screen.
 */

export type LocalLangFamily = 'ts' | 'csharp' | 'java' | 'rust' | 'python' | 'go' | null

export function localLanguageFamily(language: string, path = ''): LocalLangFamily {
  const lower = path.toLowerCase()
  if (language === 'typescript' || language === 'javascript' || language === 'vue') return 'ts'
  if (language === 'csharp' || lower.endsWith('.cs')) return 'csharp'
  if (language === 'java' || lower.endsWith('.java')) return 'java'
  if (language === 'rust' || lower.endsWith('.rs')) return 'rust'
  if (language === 'python' || lower.endsWith('.py')) return 'python'
  if (language === 'go' || lower.endsWith('.go')) return 'go'
  if (/\.(?:[cm]?[jt]sx?|vue)$/.test(lower)) return 'ts'
  return null
}

export interface ExtractedClassMethod {
  name: string
  containerName: string
  /** 0-based first line of the method declaration. */
  startIdx: number
  /** 0-based last line of the method body / declaration. */
  endIdx: number
  /** 0-based last line of the method signature. */
  signatureEndIdx: number
  /** Private / unexported / Object-prototype methods stay file-local. */
  fileLocal: boolean
}

export type LocalBindingKind = 'parameter' | 'variable' | 'field'

export interface LocalBinding {
  name: string
  kind: LocalBindingKind
  /** 1-based line where the parameter / variable / field is declared. */
  line: number
  /** Extracted type annotation (collapsed to a single line), or null if untyped. */
  typeAnnotation: string | null
  /** 1-based inclusive start line where this binding is in scope. */
  scopeStartLine: number
  /** 1-based inclusive end line where this binding is in scope. */
  scopeEndLine: number
  /** Enclosing function / method / class label, e.g. `WebhookDispatcher.dispatch`. */
  scopeLabel: string | null
  /** Snippet shown in the hover popover (enclosing signature for params, decl line for locals). */
  snippet: string
  /** True when the binding should only resolve via `this.name` / `self.name` (e.g. TS fields). */
  memberOnly: boolean
}

export interface LocalUsage {
  path: string
  line: number
  preview: string
}

export interface FileLocalScope {
  readonly bindings: readonly LocalBinding[]
  resolveAtLine(
    identifier: string,
    lineNumber: number,
    ctx?: { isMemberAccess?: boolean; qualifier?: string | null },
  ): LocalBinding | null
  hasAtLine(
    identifier: string,
    lineNumber: number,
    ctx?: { isMemberAccess?: boolean; qualifier?: string | null },
  ): boolean
}

// ---------------------------------------------------------------------------
// Shared lexical helpers
// ---------------------------------------------------------------------------

const MAX_TYPE_CHARS = 100

const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'foreach',
  'while',
  'do',
  'switch',
  'case',
  'catch',
  'finally',
  'try',
  'with',
  'return',
  'throw',
  'new',
  'delete',
  'typeof',
  'void',
  'await',
  'yield',
  'super',
  'this',
  'self',
  'cls',
  'constructor',
  'function',
  'class',
  'interface',
  'struct',
  'record',
  'enum',
  'namespace',
  'using',
  'import',
  'export',
  'from',
  'as',
  'in',
  'of',
  'is',
  'lock',
  'fixed',
  'checked',
  'unchecked',
  'unsafe',
  'sizeof',
  'nameof',
  'default',
  'match',
  'loop',
  'where',
  'select',
  'defer',
  'go',
])

const NOISY_CROSS_FILE_METHODS = new Set([
  'toString',
  'valueOf',
  'toJSON',
  'equals',
  'Equals',
  'hashCode',
  'GetHashCode',
  'ToString',
  'dispose',
  'Dispose',
  'DisposeAsync',
])

function collapseType(raw: string): string | null {
  const cleaned = raw
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[;,\s]+$/, '')
  if (!cleaned) return null
  if (cleaned.length <= MAX_TYPE_CHARS) return cleaned
  return `${cleaned.slice(0, MAX_TYPE_CHARS - 1).trimEnd()}…`
}

/**
 * Replaces string/char literals and comments with spaces while preserving character offsets,
 * so bracket/brace counting is not fooled by `{`, `}`, `(`, `)` inside strings or comments.
 */
function stripCLikeLine(
  line: string,
  inBlockComment: boolean,
): { clean: string; inBlockComment: boolean } {
  let out = ''
  let i = 0
  let inBlock = inBlockComment

  while (i < line.length) {
    const ch = line[i]
    const next = line[i + 1]

    if (inBlock) {
      if (ch === '*' && next === '/') {
        out += '  '
        i += 2
        inBlock = false
      } else {
        out += ' '
        i++
      }
      continue
    }

    if (ch === '/' && next === '/') {
      out += ' '.repeat(line.length - i)
      break
    }

    if (ch === '/' && next === '*') {
      out += '  '
      i += 2
      inBlock = true
      continue
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      out += ' '
      i++
      while (i < line.length) {
        if (line[i] === '\\' && i + 1 < line.length) {
          out += '  '
          i += 2
          continue
        }
        const cur = line[i]
        out += ' '
        i++
        if (cur === quote) break
      }
      continue
    }

    out += ch
    i++
  }

  return { clean: out, inBlockComment: inBlock }
}

function stripPythonLine(line: string): string {
  let out = ''
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === '#') {
      out += ' '.repeat(line.length - i)
      break
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      const triple = line[i + 1] === quote && line[i + 2] === quote
      if (triple) {
        out += '   '
        i += 3
        while (i < line.length) {
          if (line[i] === quote && line[i + 1] === quote && line[i + 2] === quote) {
            out += '   '
            i += 3
            break
          }
          out += ' '
          i++
        }
      } else {
        out += ' '
        i++
        while (i < line.length) {
          if (line[i] === '\\' && i + 1 < line.length) {
            out += '  '
            i += 2
            continue
          }
          const cur = line[i]
          out += ' '
          i++
          if (cur === quote) break
        }
      }
      continue
    }
    out += ch
    i++
  }
  return out
}

function preprocessLines(lines: string[], lang: LocalLangFamily): string[] {
  if (lang === 'python') {
    return lines.map(stripPythonLine)
  }
  const clean: string[] = []
  let inBlock = false
  for (const line of lines) {
    const res = stripCLikeLine(line, inBlock)
    clean.push(res.clean)
    inBlock = res.inBlockComment
  }
  return clean
}

/** For `.vue` files, returns `[startIdx, endIdx]` of `<script>` blocks; otherwise full file. */
function getActiveLineRanges(
  lines: string[],
  path: string,
): Array<{ start: number; end: number }> {
  if (!path.toLowerCase().endsWith('.vue')) {
    return [{ start: 0, end: lines.length - 1 }]
  }
  const ranges: Array<{ start: number; end: number }> = []
  let scriptStart = -1
  for (let i = 0; i < lines.length; i++) {
    if (scriptStart < 0 && /^\s*<script\b/i.test(lines[i])) {
      scriptStart = i + 1
    } else if (scriptStart >= 0 && /^\s*<\/script>/i.test(lines[i])) {
      if (i - 1 >= scriptStart) ranges.push({ start: scriptStart, end: i - 1 })
      scriptStart = -1
    }
  }
  if (scriptStart >= 0 && scriptStart < lines.length) {
    ranges.push({ start: scriptStart, end: lines.length - 1 })
  }
  return ranges
}

/** Finds matching `)` starting at `openCol` on `startIdx` in `cleanLines`. */
function findMatchingParen(
  cleanLines: string[],
  rawLines: string[],
  startIdx: number,
  openCol: number,
  maxLineIdx: number,
): { endIdx: number; endCol: number; rawInside: string } | null {
  let depth = 0
  const chunks: string[] = []

  for (let i = startIdx; i <= Math.min(maxLineIdx, startIdx + 40); i++) {
    const clean = cleanLines[i]
    const raw = rawLines[i]
    const colStart = i === startIdx ? openCol : 0

    for (let c = colStart; c < clean.length; c++) {
      const ch = clean[c]
      if (ch === '(') {
        depth++
        if (depth === 1) continue
      } else if (ch === ')') {
        depth--
        if (depth === 0) {
          if (i === startIdx) {
            chunks.push(raw.slice(openCol + 1, c))
          } else {
            chunks.push(raw.slice(0, c))
          }
          return { endIdx: i, endCol: c, rawInside: chunks.join('\n') }
        }
      }
    }

    if (depth > 0) {
      chunks.push(i === startIdx ? raw.slice(openCol + 1) : raw)
    }
  }

  return null
}

/** Finds the 0-based line where a brace-delimited block starting at/after `startIdx` ends. */
function findBraceBlockEnd(
  cleanLines: string[],
  startIdx: number,
  maxLineIdx: number,
): { openIdx: number; endIdx: number } | null {
  let depth = 0
  let openIdx = -1

  for (let i = startIdx; i <= Math.min(maxLineIdx, startIdx + 2000); i++) {
    const line = cleanLines[i]
    for (let c = 0; c < line.length; c++) {
      const ch = line[c]
      if (ch === '{') {
        if (openIdx < 0) openIdx = i
        depth++
      } else if (ch === '}') {
        depth--
        if (openIdx >= 0 && depth <= 0) {
          return { openIdx, endIdx: i }
        }
      } else if (openIdx < 0 && ch === ';') {
        // Statement/abstract/expression-bodied declaration without `{}` block
        return null
      }
    }
    // If we haven't seen `{` within 15 lines of the header, stop searching
    if (openIdx < 0 && i - startIdx > 15) return null
  }

  return openIdx >= 0 ? { openIdx, endIdx: Math.min(maxLineIdx, startIdx + 2000) } : null
}

/** Finds the 0-based last line of an indentation-delimited Python block. */
function findPythonBlockEnd(
  lines: string[],
  headerEndIdx: number,
  headerIndent: number,
  maxLineIdx: number,
): number {
  let lastNonEmpty = headerEndIdx
  for (let i = headerEndIdx + 1; i <= maxLineIdx; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = lines[i].search(/\S/)
    if (indent <= headerIndent) break
    lastNonEmpty = i
  }
  return lastNonEmpty
}

/** Splits `text` on `sep` at nesting depth 0 across `()`, `<>`, `{}`, `[]` and strings. */
function splitTopLevel(text: string, sep = ','): string[] {
  const parts: string[] = []
  let start = 0
  let paren = 0
  let bracket = 0
  let brace = 0
  let angle = 0

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch
      i++
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === q) break
        i++
      }
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end === -1 ? text.length : end + 1
      continue
    }
    if (ch === '(') paren++
    else if (ch === ')') paren = Math.max(0, paren - 1)
    else if (ch === '[') bracket++
    else if (ch === ']') bracket = Math.max(0, bracket - 1)
    else if (ch === '{') brace++
    else if (ch === '}') brace = Math.max(0, brace - 1)
    else if (ch === '<') angle++
    else if (ch === '>') {
      // Ignore `=>` arrow
      if (text[i - 1] !== '=') angle = Math.max(0, angle - 1)
    } else if (
      ch === sep &&
      paren === 0 &&
      bracket === 0 &&
      brace === 0 &&
      angle === 0
    ) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

/** Finds first index of `target` character at nesting depth 0 (ignoring `=>` for `=`). */
function findTopLevelChar(text: string, target: string): number {
  let paren = 0
  let bracket = 0
  let brace = 0
  let angle = 0

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch
      i++
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === q) break
        i++
      }
      continue
    }
    if (ch === '(') paren++
    else if (ch === ')') paren = Math.max(0, paren - 1)
    else if (ch === '[') bracket++
    else if (ch === ']') bracket = Math.max(0, bracket - 1)
    else if (ch === '{') brace++
    else if (ch === '}') brace = Math.max(0, brace - 1)
    else if (ch === '<') angle++
    else if (ch === '>') {
      if (text[i - 1] !== '=') angle = Math.max(0, angle - 1)
    } else if (
      ch === target &&
      paren === 0 &&
      bracket === 0 &&
      brace === 0 &&
      angle === 0
    ) {
      if (target === '=' && (text[i + 1] === '=' || text[i + 1] === '>' || text[i - 1] === '!' || text[i - 1] === '<' || text[i - 1] === '>')) {
        continue
      }
      if (target === ':' && (text[i + 1] === ':' || text[i - 1] === ':')) {
        continue
      }
      return i
    }
  }
  return -1
}

// ---------------------------------------------------------------------------
// Container & method detection
// ---------------------------------------------------------------------------

interface ContainerInfo {
  name: string
  kind: 'class' | 'interface' | 'impl'
  /** Brace depth of the container's body (or indentation for Python). */
  bodyDepth: number
  startIdx: number
  endIdx: number
}

const CONTAINER_RE_TS =
  /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/

const CONTAINER_RE_CSHARP =
  /^\s*(?:(?:public|internal|private|protected|static|sealed|partial|abstract|readonly|ref|new|unsafe|file)\s+)*(?:(interface)|class|struct|record\s+(?:struct|class)|record)\s+([A-Za-z_]\w*)/

const CONTAINER_RE_RUST =
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:(trait)\s+([A-Za-z_]\w*)|impl(?:<[^>]*>)?\s+(?:[A-Za-z_][\w:<>]*\s+for\s+)?([A-Za-z_]\w*))/

const CONTAINER_RE_PYTHON = /^\s*class\s+([A-Za-z_]\w*)\s*(?:\(|:)/

const TS_METHOD_RE =
  /^\s*(?:((?:(?:public|private|protected|static|readonly|override|abstract|async|get|set|declare)\s+)*))?([A-Za-z_$#][\w$]*)\s*(?:<[^>]*>)?\s*\(/

const CSHARP_METHOD_RE =
  /^\s*((?:(?:public|internal|private|protected|static|async|virtual|override|sealed|abstract|new|partial|extern|unsafe|readonly|final|synchronized)\s+)*)(?:([A-Za-z_][\w$.<>?[\],\s()]*?)\s+)([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/

const RUST_FN_RE =
  /^\s*(?:(pub(?:\([^)]*\))?)\s+)?(?:(?:const|async|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/

const PYTHON_DEF_RE = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/

const GO_FUNC_RE = /^\s*func\s+(?:\(\s*[A-Za-z_]\w*\s+\*?([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s+)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/

const TS_FUNC_RE =
  /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/

function isPlausibleCSharpReturnType(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  // Reject control statements or expressions like `return Foo(` or `await Bar(`
  const firstWord = trimmed.match(/^([A-Za-z_]\w*)/)?.[1]
  if (!firstWord || CONTROL_KEYWORDS.has(firstWord)) return false
  // Must not contain assignment/comparison operators
  if (/[=;&|!]/.test(trimmed)) return false
  return true
}

function isValidMethodTail(
  cleanLines: string[],
  parenEndIdx: number,
  parenEndCol: number,
  maxLineIdx: number,
  lang: LocalLangFamily,
): { signatureEndIdx: number; hasBlock: boolean } | null {
  for (let i = parenEndIdx; i <= Math.min(maxLineIdx, parenEndIdx + 6); i++) {
    const slice = i === parenEndIdx ? cleanLines[i].slice(parenEndCol + 1) : cleanLines[i]
    const trimmed = slice.trim()
    if (!trimmed) continue

    // Check for `{`, `=>` (C# expression-bodied), or `;` (abstract/interface)
    if (trimmed.includes('{')) return { signatureEndIdx: i, hasBlock: true }
    if (lang === 'csharp' && trimmed.includes('=>')) return { signatureEndIdx: i, hasBlock: false }
    if (trimmed.endsWith(';')) return { signatureEndIdx: i, hasBlock: false }
    if (lang === 'python' && trimmed.endsWith(':')) return { signatureEndIdx: i, hasBlock: true }
    // Allow return type annotation lines (`: ReturnType`, `-> ReturnType`, `where T : ...`)
    if (
      lang === 'ts' &&
      !trimmed.startsWith(':') &&
      i === parenEndIdx &&
      /^[.=+\-*/&|?]/.test(trimmed)
    ) {
      return null
    }
  }
  return null
}

/**
 * Extracts class / struct / impl / receiver methods from a PR file.
 */
export function extractClassMethods(
  content: string,
  language: string,
  path = '',
): ExtractedClassMethod[] {
  const lang = localLanguageFamily(language, path)
  if (!lang || !content) return []

  const rawLines = content.split('\n')
  const cleanLines = preprocessLines(rawLines, lang)
  const ranges = getActiveLineRanges(rawLines, path)
  const methods: ExtractedClassMethod[] = []

  if (lang === 'python') {
    for (const range of ranges) {
      const classStack: Array<{ name: string; indent: number }> = []
      for (let i = range.start; i <= range.end; i++) {
        const raw = rawLines[i]
        const trimmed = raw.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const indent = raw.search(/\S/)

        while (classStack.length > 0 && indent <= classStack[classStack.length - 1].indent) {
          classStack.pop()
        }

        const clsMatch = raw.match(CONTAINER_RE_PYTHON)
        if (clsMatch) {
          classStack.push({ name: clsMatch[1], indent })
          continue
        }

        if (classStack.length > 0) {
          const defMatch = raw.match(PYTHON_DEF_RE)
          if (defMatch) {
            const name = defMatch[1]
            if (name === '__init__') continue
            const openCol = cleanLines[i].indexOf('(')
            const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, range.end) : null
            const sigEnd = paren ? paren.endIdx : i
            const endIdx = findPythonBlockEnd(rawLines, sigEnd, indent, range.end)
            const isPrivate = name.startsWith('_') && !name.endsWith('__')
            methods.push({
              name,
              containerName: classStack[classStack.length - 1].name,
              startIdx: i,
              endIdx,
              signatureEndIdx: sigEnd,
              fileLocal: isPrivate || NOISY_CROSS_FILE_METHODS.has(name),
            })
          }
        }
      }
    }
    return methods
  }

  if (lang === 'go') {
    for (const range of ranges) {
      for (let i = range.start; i <= range.end; i++) {
        const m = cleanLines[i].match(GO_FUNC_RE)
        if (!m || !m[1]) continue // m[1] is receiver type -> method
        const containerName = m[1]
        const name = m[2]
        const block = findBraceBlockEnd(cleanLines, i, range.end)
        if (!block) continue
        methods.push({
          name,
          containerName,
          startIdx: i,
          endIdx: block.endIdx,
          signatureEndIdx: block.openIdx,
          fileLocal: /^[a-z]/.test(name) || NOISY_CROSS_FILE_METHODS.has(name),
        })
      }
    }
    return methods
  }

  // Brace-delimited languages: TS/JS, C#, Java, Rust
  for (const range of ranges) {
    let braceDepth = 0
    const containers: ContainerInfo[] = []
    let pendingContainer: { name: string; kind: 'class' | 'interface' | 'impl'; startIdx: number } | null = null

    for (let i = range.start; i <= range.end; i++) {
      const clean = cleanLines[i]
      const raw = rawLines[i]

      // Pop containers that have already ended
      while (containers.length > 0 && i > containers[containers.length - 1].endIdx) {
        containers.pop()
      }

      const activeContainer = containers.length > 0 ? containers[containers.length - 1] : null

      // Detect new container headers
      if (lang === 'ts') {
        const m = clean.match(CONTAINER_RE_TS)
        if (m) pendingContainer = { name: m[1], kind: 'class', startIdx: i }
      } else if (lang === 'csharp' || lang === 'java') {
        const m = clean.match(CONTAINER_RE_CSHARP)
        if (m) {
          pendingContainer = {
            name: m[2],
            kind: m[1] === 'interface' ? 'interface' : 'class',
            startIdx: i,
          }
        }
      } else if (lang === 'rust') {
        const m = clean.match(CONTAINER_RE_RUST)
        if (m) {
          pendingContainer = {
            name: m[2] ?? m[3],
            kind: m[1] === 'trait' ? 'interface' : 'impl',
            startIdx: i,
          }
        }
      }

      // Check for method declarations at the active container's member depth
      if (activeContainer && braceDepth === activeContainer.bodyDepth && !pendingContainer) {
        if (lang === 'ts') {
          const m = clean.match(TS_METHOD_RE)
          if (m) {
            const modifiers = (m[1] ?? '').trim()
            const name = m[2]
            if (!CONTROL_KEYWORDS.has(name) && !raw.trimStart().startsWith('new ')) {
              const openCol = clean.indexOf('(', clean.indexOf(name) + name.length)
              const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, activeContainer.endIdx) : null
              if (paren) {
                const tail = isValidMethodTail(cleanLines, paren.endIdx, paren.endCol, activeContainer.endIdx, lang)
                if (tail) {
                  const block = tail.hasBlock
                    ? findBraceBlockEnd(cleanLines, tail.signatureEndIdx, activeContainer.endIdx)
                    : null
                  const endIdx = block ? block.endIdx : tail.signatureEndIdx
                  const isPrivate = /\bprivate\b/.test(modifiers) || name.startsWith('#')
                  methods.push({
                    name,
                    containerName: activeContainer.name,
                    startIdx: i,
                    endIdx,
                    signatureEndIdx: tail.signatureEndIdx,
                    fileLocal: isPrivate || NOISY_CROSS_FILE_METHODS.has(name),
                  })
                }
              }
            }
          }
        } else if (lang === 'csharp' || lang === 'java') {
          const m = clean.match(CSHARP_METHOD_RE)
          if (m) {
            const modifiers = (m[1] ?? '').trim()
            const returnType = m[2] ?? ''
            const name = m[3]
            if (
              !CONTROL_KEYWORDS.has(name) &&
              name !== activeContainer.name &&
              isPlausibleCSharpReturnType(returnType)
            ) {
              const nameIdx = clean.indexOf(name)
              const openCol = clean.indexOf('(', nameIdx + name.length)
              const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, activeContainer.endIdx) : null
              if (paren) {
                const tail = isValidMethodTail(cleanLines, paren.endIdx, paren.endCol, activeContainer.endIdx, lang)
                if (tail) {
                  const block = tail.hasBlock
                    ? findBraceBlockEnd(cleanLines, tail.signatureEndIdx, activeContainer.endIdx)
                    : null
                  let endIdx = block ? block.endIdx : tail.signatureEndIdx
                  // For C# expression-bodied methods (`=> expr;`), scan to `;`
                  if (!block && lang === 'csharp') {
                    for (let k = tail.signatureEndIdx; k <= Math.min(activeContainer.endIdx, tail.signatureEndIdx + 12); k++) {
                      if (cleanLines[k].includes(';')) {
                        endIdx = k
                        break
                      }
                    }
                  }
                  const hasPublicAccess =
                    activeContainer.kind === 'interface' ||
                    /\b(?:public|internal|protected)\b/.test(modifiers)
                  const isPrivate = /\bprivate\b/.test(modifiers) || !hasPublicAccess
                  methods.push({
                    name,
                    containerName: activeContainer.name,
                    startIdx: i,
                    endIdx,
                    signatureEndIdx: tail.signatureEndIdx,
                    fileLocal: isPrivate || NOISY_CROSS_FILE_METHODS.has(name),
                  })
                }
              }
            }
          }
        } else if (lang === 'rust') {
          const m = clean.match(RUST_FN_RE)
          if (m) {
            const pubMod = m[1] ?? ''
            const name = m[2]
            const openCol = clean.indexOf('(')
            const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, activeContainer.endIdx) : null
            if (paren) {
              const block = findBraceBlockEnd(cleanLines, paren.endIdx, activeContainer.endIdx)
              const endIdx = block ? block.endIdx : paren.endIdx
              methods.push({
                name,
                containerName: activeContainer.name,
                startIdx: i,
                endIdx,
                signatureEndIdx: block ? block.openIdx : paren.endIdx,
                fileLocal: !pubMod && activeContainer.kind !== 'interface',
              })
            }
          }
        }
      }

      // Update brace depth and activate pending container when its `{` is seen
      for (let c = 0; c < clean.length; c++) {
        const ch = clean[c]
        if (ch === '{') {
          braceDepth++
          if (pendingContainer) {
            const block = findBraceBlockEnd(cleanLines, i, range.end)
            containers.push({
              name: pendingContainer.name,
              kind: pendingContainer.kind,
              bodyDepth: braceDepth,
              startIdx: pendingContainer.startIdx,
              endIdx: block ? block.endIdx : range.end,
            })
            pendingContainer = null
          }
        } else if (ch === '}') {
          braceDepth = Math.max(0, braceDepth - 1)
        } else if (ch === ';' && pendingContainer && i === pendingContainer.startIdx) {
          // Record/class without body, e.g. `public record Foo(int X);`
          pendingContainer = null
        }
      }
    }
  }

  return methods
}

// ---------------------------------------------------------------------------
// Parameter parsers
// ---------------------------------------------------------------------------

interface ParsedParam {
  name: string
  typeAnnotation: string | null
  /** True for TS constructor parameter properties (`private readonly x: T`). */
  isFieldProperty: boolean
  /** Line offset relative to the start of the parameter list. */
  lineOffset: number
}

function countLineOffset(rawInside: string, paramStartOffset: number): number {
  let count = 0
  for (let i = 0; i < paramStartOffset && i < rawInside.length; i++) {
    if (rawInside[i] === '\n') count++
  }
  return count
}

function parseParameterList(rawInside: string, lang: LocalLangFamily): ParsedParam[] {
  if (!rawInside.trim()) return []
  const rawParts = splitTopLevel(rawInside, ',')
  const result: ParsedParam[] = []
  let searchPos = 0

  for (const part of rawParts) {
    const idxInRaw = rawInside.indexOf(part, searchPos)
    searchPos = idxInRaw >= 0 ? idxInRaw + part.length + 1 : searchPos + part.length + 1
    const trimmed = part
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim()
    if (!trimmed) continue
    const lineOffset = idxInRaw >= 0 ? countLineOffset(rawInside, idxInRaw + part.search(/\S|$/)) : 0

    if (lang === 'ts') {
      // Skip destructured parameters `{ a, b }` or `[a, b]`
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) continue
      let rest = trimmed
      let isFieldProperty = false
      const modMatch = rest.match(/^((?:(?:public|private|protected|readonly|override)\s+)+)/)
      if (modMatch) {
        isFieldProperty = true
        rest = rest.slice(modMatch[1].length).trim()
      }
      if (rest.startsWith('...')) rest = rest.slice(3).trim()

      // Split off default value `= ...`
      const eqIdx = findTopLevelChar(rest, '=')
      const beforeEq = (eqIdx >= 0 ? rest.slice(0, eqIdx) : rest).trim()
      const colonIdx = findTopLevelChar(beforeEq, ':')
      const rawName = (colonIdx >= 0 ? beforeEq.slice(0, colonIdx) : beforeEq)
        .replace(/\?$/, '')
        .trim()
      if (!/^[A-Za-z_$][\w$]*$/.test(rawName) || rawName === 'this') continue

      const typeAnnotation =
        colonIdx >= 0 ? collapseType(beforeEq.slice(colonIdx + 1)) : null
      result.push({ name: rawName, typeAnnotation, isFieldProperty, lineOffset })
    } else if (lang === 'csharp' || lang === 'java') {
      // Strip leading attributes `[FromBody]`, `@NotNull`, etc.
      let rest = trimmed
      while (rest.startsWith('[')) {
        const close = rest.indexOf(']')
        if (close < 0) break
        rest = rest.slice(close + 1).trim()
      }
      while (rest.startsWith('@')) {
        const m = rest.match(/^@[A-Za-z_][\w.]*(?:\([^)]*\))?\s*/)
        if (!m) break
        rest = rest.slice(m[0].length).trim()
      }
      // Strip parameter modifiers
      rest = rest.replace(/^(?:(?:this|ref|out|in|params|scoped|final)\s+)+/, '').trim()
      const eqIdx = findTopLevelChar(rest, '=')
      const beforeEq = (eqIdx >= 0 ? rest.slice(0, eqIdx) : rest).trim()
      const m = beforeEq.match(/^([\s\S]+?)\s+([A-Za-z_]\w*)$/)
      if (!m) continue
      const typeAnnotation = collapseType(m[1])
      const name = m[2]
      if (CONTROL_KEYWORDS.has(name)) continue
      result.push({ name, typeAnnotation, isFieldProperty: false, lineOffset })
    } else if (lang === 'rust') {
      const cleaned = trimmed.replace(/^mut\s+/, '').replace(/^ref\s+/, '').trim()
      if (/^&?\s*(?:mut\s+)?self\b/.test(cleaned) || cleaned === 'self') continue
      const colonIdx = findTopLevelChar(cleaned, ':')
      if (colonIdx < 0) continue
      const rawName = cleaned.slice(0, colonIdx).replace(/^mut\s+/, '').trim()
      if (!/^[A-Za-z_]\w*$/.test(rawName)) continue
      const typeAnnotation = collapseType(cleaned.slice(colonIdx + 1))
      result.push({ name: rawName, typeAnnotation, isFieldProperty: false, lineOffset })
    } else if (lang === 'python') {
      if (trimmed === '/' || trimmed === '*') continue
      const rest = trimmed.replace(/^\*{1,2}/, '').trim()
      if (rest === 'self' || rest === 'cls') continue
      const eqIdx = findTopLevelChar(rest, '=')
      const beforeEq = (eqIdx >= 0 ? rest.slice(0, eqIdx) : rest).trim()
      const colonIdx = findTopLevelChar(beforeEq, ':')
      const rawName = (colonIdx >= 0 ? beforeEq.slice(0, colonIdx) : beforeEq).trim()
      if (!/^[A-Za-z_]\w*$/.test(rawName)) continue
      const typeAnnotation =
        colonIdx >= 0 ? collapseType(beforeEq.slice(colonIdx + 1)) : null
      result.push({ name: rawName, typeAnnotation, isFieldProperty: false, lineOffset })
    } else if (lang === 'go') {
      const m = trimmed.match(/^([A-Za-z_]\w*)(?:\s+([\s\S]+))?$/)
      if (!m) continue
      const name = m[1]
      const typeAnnotation = m[2] ? collapseType(m[2]) : null
      result.push({ name, typeAnnotation, isFieldProperty: false, lineOffset })
    }
  }

  // Go grouped parameters: `a, b string` -> propagate type backwards
  if (lang === 'go') {
    let lastType: string | null = null
    for (let i = result.length - 1; i >= 0; i--) {
      if (result[i].typeAnnotation) {
        lastType = result[i].typeAnnotation
      } else if (lastType) {
        result[i].typeAnnotation = lastType
      }
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// Local variable & class field extractors
// ---------------------------------------------------------------------------

interface FunctionScope {
  label: string | null
  startIdx: number
  endIdx: number
  signatureSnippet: string
}

function buildSignatureSnippet(rawLines: string[], startIdx: number, sigEndIdx: number): string {
  const cappedEnd = Math.min(sigEndIdx, startIdx + 10)
  const slice = rawLines.slice(startIdx, cappedEnd + 1)
  // Strip trailing `{` on the last line for cleaner signature display
  const last = slice[slice.length - 1]
  if (last && last.trimEnd().endsWith('{')) {
    slice[slice.length - 1] = last.replace(/\s*\{\s*$/, '')
  }
  return slice.join('\n').trimEnd()
}

function extractTypedLocalFromLine(
  rawLine: string,
  cleanLine: string,
  lang: LocalLangFamily,
): { name: string; typeAnnotation: string; kind: 'variable' | 'parameter' } | null {
  if (lang === 'ts') {
    // `catch (err)` or `catch (err: unknown)`
    const catchMatch = cleanLine.match(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*(?::\s*([^)]+))?\)/)
    if (catchMatch) {
      const rawCatch = rawLine.match(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*(?::\s*([^)]+))?\)/)
      return {
        name: catchMatch[1],
        typeAnnotation: rawCatch?.[2] ? (collapseType(rawCatch[2]) ?? 'unknown') : 'unknown',
        kind: 'parameter',
      }
    }

    // `const|let|var name: Type`
    const declPrefix = rawLine.match(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*([:=])/)
    if (!declPrefix) return null
    const name = declPrefix[1]
    const sep = declPrefix[2]
    const afterName = rawLine.slice(declPrefix[0].length - 1) // starts with `:` or `=`

    if (sep === ':') {
      const rest = afterName.slice(1)
      const eqIdx = findTopLevelChar(rest, '=')
      const typeRaw = eqIdx >= 0 ? rest.slice(0, eqIdx) : rest
      const typeAnnotation = collapseType(typeRaw)
      if (typeAnnotation) return { name, typeAnnotation, kind: 'variable' }
    } else if (sep === '=') {
      const rhs = afterName.slice(1).trim()
      // `= new TypeName<...>(...)`
      const newMatch = rhs.match(/^(?:await\s+)?new\s+([A-Z][\w$.]*(?:<[^>()]+>)?)\s*\(/)
      if (newMatch) {
        const typeAnnotation = collapseType(newMatch[1])
        if (typeAnnotation) return { name, typeAnnotation, kind: 'variable' }
      }
      // `= expr as TypeName` (excluding `as const`)
      const asMatch = rhs.match(/\bas\s+([A-Za-z_$][\w$.<>[\]|&\s?]+?)\s*;?\s*$/)
      if (asMatch && asMatch[1].trim() !== 'const') {
        const typeAnnotation = collapseType(asMatch[1])
        if (typeAnnotation) return { name, typeAnnotation, kind: 'variable' }
      }
    }
    return null
  }

  if (lang === 'csharp' || lang === 'java') {
    // `catch (ExceptionType ex)`
    const catchMatch = rawLine.match(/\bcatch\s*\(\s*([A-Za-z_][\w$.<>?]*)\s+([A-Za-z_]\w*)\s*\)/)
    if (catchMatch) {
      return {
        name: catchMatch[2],
        typeAnnotation: collapseType(catchMatch[1]) ?? catchMatch[1],
        kind: 'parameter',
      }
    }

    // `foreach (Type name in ...)`
    const foreachMatch = rawLine.match(/\bforeach\s*\(\s*([A-Za-z_][\w$.<>?[\],\s()]*?)\s+([A-Za-z_]\w*)\s+in\b/)
    if (foreachMatch && foreachMatch[1].trim() !== 'var') {
      const typeAnnotation = collapseType(foreachMatch[1])
      if (typeAnnotation) return { name: foreachMatch[2], typeAnnotation, kind: 'variable' }
    }

    // `var name = new Type(...)`
    const varNewMatch = rawLine.match(/^\s*(?:await\s+using\s+|using\s+)?var\s+([A-Za-z_]\w*)\s*=\s*(?:await\s+)?new\s+([A-Z][\w$.]*(?:<[^>()]+>)?)\s*[({]/)
    if (varNewMatch) {
      const typeAnnotation = collapseType(varNewMatch[2])
      if (typeAnnotation) return { name: varNewMatch[1], typeAnnotation, kind: 'variable' }
    }

    // Explicit typed local: `Type name = ...;` or `Type name;`
    const typedMatch = rawLine.match(
      /^\s*(?:(?:await\s+using|using|final|const|readonly)\s+)?([A-Za-z_][\w$.<>?[\],\s()]*?)\s+([A-Za-z_]\w*)\s*(?:=|;)/,
    )
    if (typedMatch) {
      const rawType = typedMatch[1].trim()
      const name = typedMatch[2]
      if (
        rawType !== 'var' &&
        !CONTROL_KEYWORDS.has(name) &&
        isPlausibleCSharpReturnType(rawType) &&
        // Avoid matching method calls or member assignments
        !rawType.includes('(')
      ) {
        const typeAnnotation = collapseType(rawType)
        if (typeAnnotation) return { name, typeAnnotation, kind: 'variable' }
      }
    }
    return null
  }

  if (lang === 'rust') {
    const letMatch = rawLine.match(/^\s*let\s+(?:mut\s+)?([A-Za-z_]\w*)\s*:\s*([^=;]+)/)
    if (letMatch) {
      const typeAnnotation = collapseType(letMatch[2])
      if (typeAnnotation) return { name: letMatch[1], typeAnnotation, kind: 'variable' }
    }
    return null
  }

  if (lang === 'python') {
    const annMatch = rawLine.match(/^\s*([A-Za-z_]\w*)\s*:\s*([^=#]+?)(?:\s*=.*)?$/)
    if (annMatch && !CONTROL_KEYWORDS.has(annMatch[1])) {
      const typeAnnotation = collapseType(annMatch[2])
      if (typeAnnotation) return { name: annMatch[1], typeAnnotation, kind: 'variable' }
    }
    return null
  }

  if (lang === 'go') {
    const varMatch = rawLine.match(/^\s*var\s+([A-Za-z_]\w*)\s+([A-Za-z_*[\].<>]+)/)
    if (varMatch) {
      const typeAnnotation = collapseType(varMatch[2])
      if (typeAnnotation) return { name: varMatch[1], typeAnnotation, kind: 'variable' }
    }
    return null
  }

  return null
}

function extractClassFieldFromLine(
  rawLine: string,
  cleanLine: string,
  lang: LocalLangFamily,
): { name: string; typeAnnotation: string } | null {
  if (lang === 'ts') {
    // Skip lines that look like methods (have `(` before `:` or `=`)
    const m = rawLine.match(
      /^\s*(?:(?:public|private|protected|static|readonly|override|declare)\s+)*([A-Za-z_$#][\w$]*)[?!]?\s*([:=])/,
    )
    if (!m) return null
    const name = m[1].replace(/^#/, '')
    if (CONTROL_KEYWORDS.has(name)) return null
    const sep = m[2]
    const rest = rawLine.slice(m[0].length)
    if (sep === ':') {
      const eqIdx = findTopLevelChar(rest, '=')
      const typeAnnotation = collapseType(eqIdx >= 0 ? rest.slice(0, eqIdx) : rest)
      if (typeAnnotation) return { name, typeAnnotation }
    } else if (sep === '=') {
      const newMatch = rest.trim().match(/^new\s+([A-Z][\w$.]*(?:<[^>()]+>)?)\s*\(/)
      if (newMatch) {
        const typeAnnotation = collapseType(newMatch[1])
        if (typeAnnotation) return { name, typeAnnotation }
      }
    }
    return null
  }

  if (lang === 'csharp' || lang === 'java') {
    // Require at least one access/storage modifier or property `{ get;` to distinguish fields from statements
    const m = rawLine.match(
      /^\s*(?:(?:public|internal|private|protected|static|readonly|volatile|required|virtual|override|new|final)\s+)+([A-Za-z_][\w$.<>?[\],\s()]*?)\s+([A-Za-z_]\w*)\s*(?:=|;|=>|\{\s*(?:get|set|init)\b)/,
    )
    if (!m) return null
    const rawType = m[1].trim()
    const name = m[2]
    if (
      !CONTROL_KEYWORDS.has(name) &&
      isPlausibleCSharpReturnType(rawType) &&
      !cleanLine.slice(0, cleanLine.indexOf(name)).includes('(')
    ) {
      const typeAnnotation = collapseType(rawType)
      if (typeAnnotation) return { name, typeAnnotation }
    }
    return null
  }

  return null
}

// ---------------------------------------------------------------------------
// FileLocalScope builder
// ---------------------------------------------------------------------------

/**
 * Builds a line-scoped index of function/method parameters, typed local variables,
 * and class fields for a single file version (`headContent` or `baseContent`).
 */
export function buildFileLocalScope(
  content: string | null | undefined,
  language: string,
  path = '',
): FileLocalScope {
  const bindings: LocalBinding[] = []
  const lang = localLanguageFamily(language, path)

  if (!content || !lang) {
    return createScopeQuery(bindings)
  }

  const rawLines = content.split('\n')
  const cleanLines = preprocessLines(rawLines, lang)
  const ranges = getActiveLineRanges(rawLines, path)
  const functionScopes: FunctionScope[] = []

  const addParamsFromParen = (
    headerStartIdx: number,
    openCol: number,
    maxIdx: number,
    scopeEndIdx: number,
    scopeLabel: string | null,
    enclosingContainer: ContainerInfo | null,
    isConstructor: boolean,
  ) => {
    const paren = findMatchingParen(cleanLines, rawLines, headerStartIdx, openCol, maxIdx)
    if (!paren) return
    const sigSnippet = buildSignatureSnippet(rawLines, headerStartIdx, paren.endIdx)
    const params = parseParameterList(paren.rawInside, lang)

    functionScopes.push({
      label: scopeLabel,
      startIdx: headerStartIdx,
      endIdx: scopeEndIdx,
      signatureSnippet: sigSnippet,
    })

    for (const p of params) {
      const declLine = headerStartIdx + p.lineOffset + 1
      bindings.push({
        name: p.name,
        kind: 'parameter',
        line: declLine,
        typeAnnotation: p.typeAnnotation,
        scopeStartLine: headerStartIdx + 1,
        scopeEndLine: scopeEndIdx + 1,
        scopeLabel,
        snippet: sigSnippet,
        memberOnly: false,
      })

      // TS constructor parameter properties (`private readonly x: T`) are also class fields
      if (isConstructor && p.isFieldProperty && enclosingContainer) {
        bindings.push({
          name: p.name,
          kind: 'field',
          line: declLine,
          typeAnnotation: p.typeAnnotation,
          scopeStartLine: enclosingContainer.startIdx + 1,
          scopeEndLine: enclosingContainer.endIdx + 1,
          scopeLabel: enclosingContainer.name,
          snippet: rawLines[declLine - 1]?.trimEnd() ?? sigSnippet,
          memberOnly: true,
        })
      }
    }
  }

  if (lang === 'python') {
    for (const range of ranges) {
      const classStack: Array<{ name: string; indent: number; startIdx: number; endIdx: number }> = []
      for (let i = range.start; i <= range.end; i++) {
        const raw = rawLines[i]
        const trimmed = raw.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const indent = raw.search(/\S/)

        while (classStack.length > 0 && indent <= classStack[classStack.length - 1].indent) {
          classStack.pop()
        }

        const clsMatch = raw.match(CONTAINER_RE_PYTHON)
        if (clsMatch) {
          const endIdx = findPythonBlockEnd(rawLines, i, indent, range.end)
          classStack.push({ name: clsMatch[1], indent, startIdx: i, endIdx })
          continue
        }

        const defMatch = raw.match(PYTHON_DEF_RE)
        if (defMatch) {
          const fnName = defMatch[1]
          const openCol = cleanLines[i].indexOf('(')
          if (openCol >= 0) {
            const paren = findMatchingParen(cleanLines, rawLines, i, openCol, range.end)
            const sigEnd = paren ? paren.endIdx : i
            const endIdx = findPythonBlockEnd(rawLines, sigEnd, indent, range.end)
            const containerName = classStack.length > 0 ? classStack[classStack.length - 1].name : null
            const label = containerName ? `${containerName}.${fnName}` : fnName
            addParamsFromParen(i, openCol, range.end, endIdx, label, null, fnName === '__init__')
          }
        }
      }
    }
  } else {
    // Brace-delimited languages: TS/JS, C#, Java, Rust, Go
    for (const range of ranges) {
      let braceDepth = 0
      const containers: ContainerInfo[] = []
      let pendingContainer: { name: string; kind: 'class' | 'interface' | 'impl'; startIdx: number } | null = null

      for (let i = range.start; i <= range.end; i++) {
        const clean = cleanLines[i]
        const raw = rawLines[i]

        while (containers.length > 0 && i > containers[containers.length - 1].endIdx) {
          containers.pop()
        }

        const activeContainer = containers.length > 0 ? containers[containers.length - 1] : null

        // Container headers
        if (lang === 'ts') {
          const m = clean.match(CONTAINER_RE_TS)
          if (m) pendingContainer = { name: m[1], kind: 'class', startIdx: i }
        } else if (lang === 'csharp' || lang === 'java') {
          const m = clean.match(CONTAINER_RE_CSHARP)
          if (m) {
            pendingContainer = {
              name: m[2],
              kind: m[1] === 'interface' ? 'interface' : 'class',
              startIdx: i,
            }
            // C# primary constructor / record parameters: `public record OrderSummary(string Id, decimal Total);`
            const openCol = clean.indexOf('(', clean.indexOf(m[2]) + m[2].length)
            if (openCol >= 0) {
              const block = findBraceBlockEnd(cleanLines, i, range.end)
              const endIdx = block ? block.endIdx : i
              addParamsFromParen(i, openCol, range.end, endIdx, m[2], null, true)
            }
          }
        } else if (lang === 'rust') {
          const m = clean.match(CONTAINER_RE_RUST)
          if (m) {
            pendingContainer = {
              name: m[2] ?? m[3],
              kind: m[1] === 'trait' ? 'interface' : 'impl',
              startIdx: i,
            }
          }
        }

        // Top-level / nested functions & class methods & class fields
        if (lang === 'ts') {
          const fnMatch = clean.match(TS_FUNC_RE)
          if (fnMatch) {
            const fnName = fnMatch[1]
            const openCol = clean.indexOf('(', clean.indexOf(fnName) + fnName.length)
            const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, range.end) : null
            const block = paren ? findBraceBlockEnd(cleanLines, paren.endIdx, range.end) : null
            if (openCol >= 0 && block) {
              addParamsFromParen(i, openCol, range.end, block.endIdx, fnName, activeContainer, false)
            }
          } else if (activeContainer && braceDepth === activeContainer.bodyDepth && !pendingContainer) {
            // Class constructor or method
            const m = clean.match(TS_METHOD_RE)
            if (m) {
              const name = m[2]
              const isCtor = name === 'constructor'
              if (isCtor || (!CONTROL_KEYWORDS.has(name) && !raw.trimStart().startsWith('new '))) {
                const openCol = clean.indexOf('(', clean.indexOf(name) + name.length)
                const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, activeContainer.endIdx) : null
                const tail = paren
                  ? isValidMethodTail(cleanLines, paren.endIdx, paren.endCol, activeContainer.endIdx, lang)
                  : null
                if (openCol >= 0 && paren && tail) {
                  const block = tail.hasBlock
                    ? findBraceBlockEnd(cleanLines, tail.signatureEndIdx, activeContainer.endIdx)
                    : null
                  const endIdx = block ? block.endIdx : tail.signatureEndIdx
                  const label = isCtor ? `${activeContainer.name}.constructor` : `${activeContainer.name}.${name}`
                  addParamsFromParen(i, openCol, activeContainer.endIdx, endIdx, label, activeContainer, isCtor)
                }
              }
            } else {
              // Class field
              const field = extractClassFieldFromLine(raw, clean, lang)
              if (field) {
                bindings.push({
                  name: field.name,
                  kind: 'field',
                  line: i + 1,
                  typeAnnotation: field.typeAnnotation,
                  scopeStartLine: activeContainer.startIdx + 1,
                  scopeEndLine: activeContainer.endIdx + 1,
                  scopeLabel: activeContainer.name,
                  snippet: raw.trimEnd(),
                  memberOnly: true,
                })
              }
            }
          } else {
            // Named arrow function: `const foo = (a: string, b: number) => {`
            const arrowMatch = clean.match(/^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:<[^>]*>\s*)?\(/)
            if (arrowMatch) {
              const fnName = arrowMatch[1]
              const openCol = clean.indexOf('(', clean.indexOf('='))
              const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, range.end) : null
              if (paren && cleanLines[paren.endIdx].slice(paren.endCol).includes('=>')) {
                const block = findBraceBlockEnd(cleanLines, paren.endIdx, range.end)
                const endIdx = block ? block.endIdx : paren.endIdx
                addParamsFromParen(i, openCol, range.end, endIdx, fnName, activeContainer, false)
              }
            }
          }
        } else if (lang === 'csharp' || lang === 'java') {
          if (activeContainer && braceDepth === activeContainer.bodyDepth && !pendingContainer) {
            // Constructor: `[modifiers] ClassName(...)`
            const ctorRe = new RegExp(
              `^\\s*(?:(?:public|internal|private|protected|static)\\s+)*${activeContainer.name}\\s*\\(`,
            )
            if (ctorRe.test(clean)) {
              const openCol = clean.indexOf('(')
              const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, activeContainer.endIdx) : null
              const block = paren ? findBraceBlockEnd(cleanLines, paren.endIdx, activeContainer.endIdx) : null
              if (openCol >= 0 && block) {
                addParamsFromParen(
                  i,
                  openCol,
                  activeContainer.endIdx,
                  block.endIdx,
                  activeContainer.name,
                  activeContainer,
                  true,
                )
              }
            } else {
              const m = clean.match(CSHARP_METHOD_RE)
              if (m && !CONTROL_KEYWORDS.has(m[3]) && isPlausibleCSharpReturnType(m[2] ?? '')) {
                const name = m[3]
                const openCol = clean.indexOf('(', clean.indexOf(name) + name.length)
                const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, activeContainer.endIdx) : null
                const tail = paren
                  ? isValidMethodTail(cleanLines, paren.endIdx, paren.endCol, activeContainer.endIdx, lang)
                  : null
                if (openCol >= 0 && paren && tail) {
                  const block = tail.hasBlock
                    ? findBraceBlockEnd(cleanLines, tail.signatureEndIdx, activeContainer.endIdx)
                    : null
                  let endIdx = block ? block.endIdx : tail.signatureEndIdx
                  if (!block && lang === 'csharp') {
                    for (let k = tail.signatureEndIdx; k <= Math.min(activeContainer.endIdx, tail.signatureEndIdx + 12); k++) {
                      if (cleanLines[k].includes(';')) {
                        endIdx = k
                        break
                      }
                    }
                  }
                  addParamsFromParen(
                    i,
                    openCol,
                    activeContainer.endIdx,
                    endIdx,
                    `${activeContainer.name}.${name}`,
                    activeContainer,
                    false,
                  )
                }
              } else {
                const field = extractClassFieldFromLine(raw, clean, lang)
                if (field) {
                  bindings.push({
                    name: field.name,
                    kind: 'field',
                    line: i + 1,
                    typeAnnotation: field.typeAnnotation,
                    scopeStartLine: activeContainer.startIdx + 1,
                    scopeEndLine: activeContainer.endIdx + 1,
                    scopeLabel: activeContainer.name,
                    snippet: raw.trimEnd(),
                    memberOnly: false,
                  })
                }
              }
            }
          }
        } else if (lang === 'rust') {
          const m = clean.match(RUST_FN_RE)
          if (m) {
            const name = m[2]
            const openCol = clean.indexOf('(')
            const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, range.end) : null
            const block = paren ? findBraceBlockEnd(cleanLines, paren.endIdx, range.end) : null
            if (openCol >= 0 && block) {
              const label = activeContainer ? `${activeContainer.name}::${name}` : name
              addParamsFromParen(i, openCol, range.end, block.endIdx, label, activeContainer, false)
            }
          }
        } else if (lang === 'go') {
          const m = clean.match(GO_FUNC_RE)
          if (m) {
            const recv = m[1]
            const name = m[2]
            const namePos = clean.indexOf(name, recv ? clean.indexOf(recv) + recv.length : 0)
            const openCol = clean.indexOf('(', namePos + name.length)
            const paren = openCol >= 0 ? findMatchingParen(cleanLines, rawLines, i, openCol, range.end) : null
            const block = paren ? findBraceBlockEnd(cleanLines, paren.endIdx, range.end) : null
            if (openCol >= 0 && block) {
              const label = recv ? `${recv}.${name}` : name
              addParamsFromParen(i, openCol, range.end, block.endIdx, label, null, false)
            }
          }
        }

        // Update brace depth and activate pending container
        for (let c = 0; c < clean.length; c++) {
          const ch = clean[c]
          if (ch === '{') {
            braceDepth++
            if (pendingContainer) {
              const block = findBraceBlockEnd(cleanLines, i, range.end)
              containers.push({
                name: pendingContainer.name,
                kind: pendingContainer.kind,
                bodyDepth: braceDepth,
                startIdx: pendingContainer.startIdx,
                endIdx: block ? block.endIdx : range.end,
              })
              pendingContainer = null
            }
          } else if (ch === '}') {
            braceDepth = Math.max(0, braceDepth - 1)
          } else if (ch === ';' && pendingContainer && i === pendingContainer.startIdx) {
            pendingContainer = null
          }
        }
      }
    }
  }

  // Scan inside each function/method body for typed local variables & catch params
  for (const fnScope of functionScopes) {
    for (let i = fnScope.startIdx + 1; i <= fnScope.endIdx; i++) {
      const local = extractTypedLocalFromLine(rawLines[i], cleanLines[i], lang)
      if (!local) continue
      bindings.push({
        name: local.name,
        kind: local.kind,
        line: i + 1,
        typeAnnotation: local.typeAnnotation,
        scopeStartLine: i + 1,
        scopeEndLine: fnScope.endIdx + 1,
        scopeLabel: fnScope.label,
        snippet: rawLines[i].trimEnd(),
        memberOnly: false,
      })
    }
  }

  return createScopeQuery(bindings)
}

function createScopeQuery(bindings: LocalBinding[]): FileLocalScope {
  const byName = new Map<string, LocalBinding[]>()
  for (const b of bindings) {
    const list = byName.get(b.name)
    if (list) list.push(b)
    else byName.set(b.name, [b])
  }

  function resolveAtLine(
    identifier: string,
    lineNumber: number,
    ctx?: { isMemberAccess?: boolean; qualifier?: string | null },
  ): LocalBinding | null {
    if (lineNumber < 1) return null

    // Support `this.field` / `self.field` passed as a qualified identifier
    let lookupName = identifier
    let isMember = ctx?.isMemberAccess ?? false
    let qualifier = ctx?.qualifier ?? null
    const selfMatch = identifier.match(/^(this|self)\.([A-Za-z_$][\w$]*)$/)
    if (selfMatch) {
      qualifier = selfMatch[1]
      lookupName = selfMatch[2]
      isMember = true
    }

    const candidates = byName.get(lookupName)
    if (!candidates || candidates.length === 0) return null

    const isSelfAccess = isMember && (qualifier === 'this' || qualifier === 'self')
    // Non-self member access (`endpoint.id`, `res.status`) must NOT resolve to a local param/var
    if (isMember && !isSelfAccess) return null

    let best: LocalBinding | null = null
    let bestSpan = Infinity

    for (const b of candidates) {
      if (lineNumber < b.scopeStartLine || lineNumber > b.scopeEndLine) continue
      if (isSelfAccess) {
        if (b.kind !== 'field') continue
      } else {
        if (b.memberOnly) continue
      }

      const span = b.scopeEndLine - b.scopeStartLine
      // Prefer innermost scope; on tie (e.g. re-declaration in same function), prefer closest above
      if (
        !best ||
        span < bestSpan ||
        (span === bestSpan && b.line <= lineNumber && b.line > best.line)
      ) {
        best = b
        bestSpan = span
      }
    }

    return best
  }

  return {
    bindings,
    resolveAtLine,
    hasAtLine(identifier, lineNumber, ctx) {
      return resolveAtLine(identifier, lineNumber, ctx) !== null
    },
  }
}

/**
 * Finds references to a local binding within its enclosing scope in the same file
 * (excluding the declaration line itself).
 */
export function findLocalUsagesInScope(
  binding: LocalBinding,
  content: string,
  path: string,
  limit = 8,
): LocalUsage[] {
  const usages: LocalUsage[] = []
  const lines = content.split('\n')
  const escaped = binding.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const wordRegex = binding.memberOnly
    ? new RegExp(`\\b(?:this|self)\\.${escaped}\\b`)
    : new RegExp(`(?<![.\\w$])${escaped}\\b`)

  const startIdx = Math.max(0, binding.scopeStartLine - 1)
  const endIdx = Math.min(lines.length - 1, binding.scopeEndLine - 1)

  for (let i = startIdx; i <= endIdx; i++) {
    const lineNum = i + 1
    if (lineNum === binding.line) continue
    const line = lines[i]
    if (wordRegex.test(line)) {
      usages.push({
        path,
        line: lineNum,
        preview: line.trim(),
      })
      if (usages.length >= limit) break
    }
  }

  return usages
}
