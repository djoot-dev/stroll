import type { LocalChangedFile, LocalCommitInfo, LocalPrBranchInfo } from '@/services/native'
import { classifyLayer, LAYER_META } from '@/services/readingOrder'
import type { ArchitecturalLayer } from '@/types/pr'

const BRANCH_PREFIXES = new Set([
  'feat',
  'feature',
  'fix',
  'bugfix',
  'hotfix',
  'chore',
  'refactor',
  'docs',
  'doc',
  'perf',
  'test',
  'tests',
  'ci',
  'build',
  'style',
  'wip',
  'release',
  'spike',
])

const ACRONYMS = new Set([
  'pr',
  'api',
  'ui',
  'ux',
  'url',
  'uri',
  'cli',
  'ast',
  'sql',
  'css',
  'html',
  'json',
  'pat',
  'ci',
  'cd',
  'id',
  'sdk',
  'http',
  'https',
  'oauth',
  'jwt',
])

const LAYER_ORDER: readonly ArchitecturalLayer[] = ['config', 'types', 'core', 'ui', 'tests']

export interface LayerFileGroup {
  layer: ArchitecturalLayer
  label: string
  shortLabel: string
  badgeClass: string
  files: LocalChangedFile[]
  additions: number
  deletions: number
}

/**
 * Turns a git branch name (e.g. `feat/pr-creation-flow` or `daniel/fix_auth_pat`)
 * into a clean, readable PR title candidate.
 */
export function humanizeBranchName(branch: string): string {
  const trimmed = branch.trim()
  if (!trimmed) return ''

  const segments = trimmed.split('/').filter(Boolean)
  let body = trimmed
  if (segments.length >= 2) {
    const first = segments[0].toLowerCase()
    if (BRANCH_PREFIXES.has(first) || segments.length === 2) {
      body = segments.slice(1).join(' ')
    } else {
      body = segments.join(' ')
    }
  }

  // Replace separators with spaces and collapse whitespace.
  const words = body
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)

  if (words.length === 0) return trimmed

  const formatted = words.map((word, index) => {
    const lower = word.toLowerCase()
    if (ACRONYMS.has(lower)) return lower.toUpperCase()
    // Keep ticket keys like ABC-123 or #123 as-is.
    if (/^[a-z]{2,6}\d+$/i.test(word)) return word.toUpperCase()
    if (index === 0) {
      return word.charAt(0).toUpperCase() + word.slice(1)
    }
    return word
  })

  return formatted.join(' ')
}

/**
 * Pure deterministic PR title suggestion:
 * - Single commit ahead of base -> use the commit subject directly.
 * - Multiple commits (or 0 commits yet) -> humanize the branch name.
 */
export function suggestPRTitle(branch: string, commits: readonly LocalCommitInfo[]): string {
  if (commits.length === 1 && commits[0].subject.trim()) {
    return commits[0].subject.trim()
  }
  return humanizeBranchName(branch)
}

/**
 * Pure deterministic PR description seed:
 * - If the repository has a PR template, start from it.
 * - Else if there is a single commit with a body, use that commit body.
 * - Otherwise start blank.
 */
export function suggestPRBody(
  prTemplate: string | null,
  commits: readonly LocalCommitInfo[],
): string {
  if (prTemplate && prTemplate.trim()) {
    return prTemplate.trim()
  }
  if (commits.length === 1 && commits[0].body.trim()) {
    return commits[0].body.trim()
  }
  return ''
}

/**
 * Formats commits ahead of base as a Markdown bullet list.
 */
export function formatCommitListMarkdown(commits: readonly LocalCommitInfo[]): string {
  if (commits.length === 0) return ''
  return commits.map((c) => `- ${c.subject} (\`${c.shortOid}\`)`).join('\n')
}

/**
 * Groups changed files into Stroll's 5 architectural layers in guided-tour order.
 */
export function groupChangedFilesByLayer(files: readonly LocalChangedFile[]): LayerFileGroup[] {
  const buckets = new Map<ArchitecturalLayer, LocalChangedFile[]>()
  for (const layer of LAYER_ORDER) {
    buckets.set(layer, [])
  }
  for (const file of files) {
    const layer = classifyLayer(file.path)
    buckets.get(layer)!.push(file)
  }

  const groups: LayerFileGroup[] = []
  for (const layer of LAYER_ORDER) {
    const layerFiles = buckets.get(layer) ?? []
    if (layerFiles.length === 0) continue
    const meta = LAYER_META[layer]
    groups.push({
      layer,
      label: meta.label,
      shortLabel: meta.shortLabel,
      badgeClass: meta.badgeClass,
      files: layerFiles,
      additions: layerFiles.reduce((sum, f) => sum + f.additions, 0),
      deletions: layerFiles.reduce((sum, f) => sum + f.deletions, 0),
    })
  }
  return groups
}

/**
 * Formats a deterministic Stroll tour breakdown suitable for inserting into a PR description.
 */
export function formatTourBreakdownMarkdown(files: readonly LocalChangedFile[]): string {
  const groups = groupChangedFilesByLayer(files)
  if (groups.length === 0) return ''

  const sections = groups.map((group) => {
    const countLabel = group.files.length === 1 ? '1 file' : `${group.files.length} files`
    const fileLines = group.files
      .map((f) => `- \`${f.path}\` (+${f.additions} / -${f.deletions})`)
      .join('\n')
    return `**${group.label}** (${countLabel})\n${fileLines}`
  })

  return `### Changes\n\n${sections.join('\n\n')}`
}

/**
 * Appends a Markdown snippet cleanly to an existing PR body.
 */
export function appendMarkdownSection(existing: string, snippet: string): string {
  const trimmedSnippet = snippet.trim()
  if (!trimmedSnippet) return existing
  const trimmedExisting = existing.trimEnd()
  if (!trimmedExisting) return trimmedSnippet
  return `${trimmedExisting}\n\n${trimmedSnippet}`
}

/**
 * Builds deterministic demo branch data for browser-only / offline demo verification.
 */
export function createDemoBranchInfo(ownerRepo = 'acme/stroll-demo'): LocalPrBranchInfo {
  return {
    ownerRepo,
    headBranch: 'feat/pr-creation-flow',
    defaultBranch: 'main',
    baseBranch: 'main',
    remoteBranches: ['main', 'develop', 'feat/auth-refresh', 'fix/checkout-status', 'release/v0.15'],
    hasUpstream: false,
    aheadOfUpstream: 2,
    commits: [
      {
        oid: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        shortOid: 'a1b2c3d',
        subject: 'Add deterministic PR autofill and layer breakdown',
        body: 'Generates PR titles from branch or single commit and groups files by architectural layer.',
      },
      {
        oid: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
        shortOid: 'b2c3d4e',
        subject: 'Wire CreatePRModal into TopBar and Command Palette',
        body: '',
      },
    ],
    changedFiles: [
      { path: 'src/types/pr.ts', status: 'modified', additions: 14, deletions: 2 },
      { path: 'src/services/prCreate.ts', status: 'added', additions: 162, deletions: 0 },
      { path: 'src/components/CreatePRModal.vue', status: 'added', additions: 248, deletions: 0 },
      { path: 'src/services/__tests__/prCreate.test.ts', status: 'added', additions: 84, deletions: 0 },
    ],
    uncommittedFiles: [
      { path: 'src/components/TopBar.vue', status: 'modified', staged: false, untracked: false },
      { path: 'src/components/PRInboxView.vue', status: 'modified', staged: false, untracked: false },
    ],
    prTemplate: '## Summary\n\n<!-- Describe what changed and why -->\n\n## Testing\n\n- [ ] Unit tests\n- [ ] Visual check',
    mergeBaseOid: '000111222333444555666777888999aaabbbccc1',
  }
}
