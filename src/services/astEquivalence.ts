import type { DiffSegment } from '@/services/diffParser'
import {
  analyzeAstEquivalenceNative,
  isTauriRuntime,
  type AstEquivalenceKind,
  type HunkEquivalenceResult,
  type HunkLineInput,
} from '@/services/native'
import type { PRFile } from '@/types/pr'

export type { AstEquivalenceKind, HunkEquivalenceResult }

export interface FileEquivalenceResult {
  supported: boolean
  fileMechanicalOnly: boolean
  byHunkId: Map<string, HunkEquivalenceResult>
}

const SUPPORTED_EXTS = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'rs',
  'py',
  'cs',
])

function getExtension(path: string): string {
  const idx = path.lastIndexOf('.')
  return idx >= 0 ? path.slice(idx + 1).toLowerCase() : ''
}

export function isAstEquivalenceSupported(path: string): boolean {
  return SUPPORTED_EXTS.has(getExtension(path))
}

export function extractHunkLineInputs(segments: DiffSegment[]): HunkLineInput[] {
  const inputs: HunkLineInput[] = []
  for (const seg of segments) {
    if (seg.kind !== 'hunk') continue
    const oldLines: number[] = []
    const newLines: number[] = []
    for (const line of seg.lines) {
      if (line.type === 'del' && line.oldLineNumber != null) {
        oldLines.push(line.oldLineNumber)
      } else if (line.type === 'add' && line.newLineNumber != null) {
        newLines.push(line.newLineNumber)
      }
    }
    inputs.push({ id: seg.id, oldLines, newLines })
  }
  return inputs
}

/**
 * Tokenizes a code snippet while stripping comments and whitespace.
 * String-literal-aware so `//` or `/*` inside strings is preserved.
 */
function tokenizeWithoutComments(source: string, isPython: boolean): string[] {
  const tokens: string[] = []
  let i = 0
  const len = source.length

  while (i < len) {
    const ch = source[i]!

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1
      continue
    }

    // Comments
    if (isPython && ch === '#') {
      while (i < len && source[i] !== '\n') i += 1
      continue
    }
    if (!isPython && ch === '/' && source[i + 1] === '/') {
      while (i < len && source[i] !== '\n') i += 1
      continue
    }
    if (!isPython && ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }

    // String / template / char literals
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      let end = i + 1
      while (end < len) {
        if (source[end] === '\\') {
          end += 2
          continue
        }
        if (source[end] === quote) {
          end += 1
          break
        }
        end += 1
      }
      tokens.push(source.slice(i, end))
      i = end
      continue
    }

    // Identifiers / numbers
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let end = i + 1
      while (end < len && /[A-Za-z0-9_$]/.test(source[end]!)) end += 1
      tokens.push(source.slice(i, end))
      i = end
      continue
    }

    // Single punctuation / operator char
    tokens.push(ch)
    i += 1
  }

  // Strip safe trailing commas before closing delimiters (except Python tuples)
  if (!isPython) {
    const filtered: string[] = []
    for (let idx = 0; idx < tokens.length; idx += 1) {
      const tok = tokens[idx]!
      const next = tokens[idx + 1]
      if (tok === ',' && (next === ')' || next === ']' || next === '}')) {
        continue
      }
      filtered.push(tok)
    }
    return filtered
  }

  return tokens
}

function tokensEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isImportStatementLine(line: string, ext: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  if (ext === 'rs') return /^(?:pub\s+)?use\s+/.test(trimmed)
  if (ext === 'py') return /^(?:import|from)\s+/.test(trimmed)
  if (ext === 'cs') return /^(?:global\s+)?using\s+/.test(trimmed)
  return /^import\s+/.test(trimmed)
}

function sliceLines(content: string, lineNumbers: number[]): string[] {
  if (lineNumbers.length === 0) return []
  const allLines = content.split('\n')
  return lineNumbers.map((ln) => allLines[ln - 1] ?? '')
}

/**
 * Browser / test fallback when Tauri's native tree-sitter engine is unavailable.
 * Uses conservative comment-stripping + token comparison so it never emits false positives.
 */
export function analyzeEquivalenceFallback(
  path: string,
  baseContent: string,
  headContent: string,
  hunks: HunkLineInput[],
): FileEquivalenceResult {
  if (!isAstEquivalenceSupported(path) || hunks.length === 0) {
    return { supported: false, fileMechanicalOnly: false, byHunkId: new Map() }
  }

  const ext = getExtension(path)
  const isPython = ext === 'py'
  const byHunkId = new Map<string, HunkEquivalenceResult>()

  for (const hunk of hunks) {
    if (hunk.oldLines.length === 0 && hunk.newLines.length === 0) {
      byHunkId.set(hunk.id, { id: hunk.id, kind: 'none', reason: null })
      continue
    }

    const oldSnippetLines = sliceLines(baseContent, hunk.oldLines)
    const newSnippetLines = sliceLines(headContent, hunk.newLines)

    const oldTokens = tokenizeWithoutComments(oldSnippetLines.join('\n'), isPython)
    const newTokens = tokenizeWithoutComments(newSnippetLines.join('\n'), isPython)

    if (tokensEqual(oldTokens, newTokens)) {
      byHunkId.set(hunk.id, {
        id: hunk.id,
        kind: 'format_only',
        reason:
          oldTokens.length === 0
            ? 'Comments or whitespace only'
            : 'Formatting or whitespace only — identical AST tokens',
      })
      continue
    }

    // Check single-line import reordering
    const nonEmptyOld = oldSnippetLines.filter((l) => l.trim().length > 0)
    const nonEmptyNew = newSnippetLines.filter((l) => l.trim().length > 0)
    if (
      nonEmptyOld.length > 0 &&
      nonEmptyOld.length === nonEmptyNew.length &&
      nonEmptyOld.every((l) => isImportStatementLine(l, ext)) &&
      nonEmptyNew.every((l) => isImportStatementLine(l, ext))
    ) {
      const sortedOld = nonEmptyOld
        .map((l) => tokenizeWithoutComments(l, isPython).join(' '))
        .sort()
      const sortedNew = nonEmptyNew
        .map((l) => tokenizeWithoutComments(l, isPython).join(' '))
        .sort()
      if (tokensEqual(sortedOld, sortedNew)) {
        byHunkId.set(hunk.id, {
          id: hunk.id,
          kind: 'import_order',
          reason: 'Reordered imports only — identical import set',
        })
        continue
      }
    }

    byHunkId.set(hunk.id, { id: hunk.id, kind: 'none', reason: null })
  }

  const fileMechanicalOnly =
    byHunkId.size > 0 &&
    Array.from(byHunkId.values()).every((res) => res.kind !== 'none')

  return { supported: true, fileMechanicalOnly, byHunkId }
}

export async function analyzeFileEquivalence(
  file: PRFile,
  segments: DiffSegment[],
): Promise<FileEquivalenceResult> {
  if (
    file.isBinary ||
    !file.baseContent ||
    !file.headContent ||
    !isAstEquivalenceSupported(file.path)
  ) {
    return { supported: false, fileMechanicalOnly: false, byHunkId: new Map() }
  }

  const hunks = extractHunkLineInputs(segments)
  if (hunks.length === 0) {
    return { supported: false, fileMechanicalOnly: false, byHunkId: new Map() }
  }

  if (isTauriRuntime()) {
    const nativeResp = await analyzeAstEquivalenceNative({
      path: file.path,
      baseContent: file.baseContent,
      headContent: file.headContent,
      hunks,
    })
    if (nativeResp) {
      const byHunkId = new Map<string, HunkEquivalenceResult>()
      for (const h of nativeResp.hunks) {
        byHunkId.set(h.id, h)
      }
      return {
        supported: nativeResp.supported,
        fileMechanicalOnly: nativeResp.fileMechanicalOnly,
        byHunkId,
      }
    }
  }

  return analyzeEquivalenceFallback(file.path, file.baseContent, file.headContent, hunks)
}
