import { describe, expect, it } from 'vitest'
import {
  appendMarkdownSection,
  createDemoBranchInfo,
  formatCommitListMarkdown,
  formatTourBreakdownMarkdown,
  groupChangedFilesByLayer,
  humanizeBranchName,
  suggestPRBody,
  suggestPRTitle,
} from '@/services/prCreate'
import type { LocalChangedFile, LocalCommitInfo } from '@/services/native'

describe('prCreate deterministic helpers', () => {
  it('humanizes branch names by stripping prefixes and preserving acronyms', () => {
    expect(humanizeBranchName('feat/pr-creation-flow')).toBe('PR creation flow')
    expect(humanizeBranchName('fix/oauth_api_url')).toBe('OAUTH API URL')
    expect(humanizeBranchName('daniel/add-ui-modal')).toBe('Add UI modal')
    expect(humanizeBranchName('chore/ABC123-clean-up')).toBe('ABC123 clean up')
    expect(humanizeBranchName('')).toBe('')
  })

  it('suggests title from single commit subject or humanized branch name', () => {
    const single: LocalCommitInfo[] = [
      { oid: '1111111', shortOid: '1111111', subject: 'Add PR creation modal', body: '' },
    ]
    const multi: LocalCommitInfo[] = [
      ...single,
      { oid: '2222222', shortOid: '2222222', subject: 'Wire shortcuts', body: '' },
    ]

    expect(suggestPRTitle('feat/pr-creation-flow', single)).toBe('Add PR creation modal')
    expect(suggestPRTitle('feat/pr-creation-flow', multi)).toBe('PR creation flow')
    expect(suggestPRTitle('feat/pr-creation-flow', [])).toBe('PR creation flow')
  })

  it('suggests body from template first, then single commit body', () => {
    const singleWithBody: LocalCommitInfo[] = [
      {
        oid: '1111111',
        shortOid: '1111111',
        subject: 'Add feature',
        body: 'Detailed explanation of the commit.',
      },
    ]

    expect(suggestPRBody('## Summary\n\n- ', singleWithBody)).toBe('## Summary\n\n-')
    expect(suggestPRBody(null, singleWithBody)).toBe('Detailed explanation of the commit.')
    expect(suggestPRBody(null, [])).toBe('')
  })

  it('formats commit list markdown', () => {
    const commits: LocalCommitInfo[] = [
      { oid: 'aaaaaaa1', shortOid: 'aaaaaaa', subject: 'First change', body: '' },
      { oid: 'bbbbbbb2', shortOid: 'bbbbbbb', subject: 'Second change', body: '' },
    ]
    expect(formatCommitListMarkdown(commits)).toBe(
      '- First change (`aaaaaaa`)\n- Second change (`bbbbbbb`)',
    )
    expect(formatCommitListMarkdown([])).toBe('')
  })

  it('groups changed files by architectural layer in guided-tour order', () => {
    const files: LocalChangedFile[] = [
      { path: 'src/services/__tests__/prCreate.test.ts', status: 'added', additions: 40, deletions: 0 },
      { path: 'src/components/CreatePRModal.vue', status: 'added', additions: 120, deletions: 0 },
      { path: 'src/services/prCreate.ts', status: 'added', additions: 80, deletions: 5 },
      { path: 'src/types/pr.ts', status: 'modified', additions: 10, deletions: 2 },
      { path: 'package.json', status: 'modified', additions: 2, deletions: 1 },
    ]

    const groups = groupChangedFilesByLayer(files)
    expect(groups.map((g) => g.layer)).toEqual(['config', 'types', 'core', 'ui', 'tests'])
    expect(groups[2].additions).toBe(80)
    expect(groups[2].deletions).toBe(5)

    const md = formatTourBreakdownMarkdown(files)
    expect(md).toContain('### Changes')
    expect(md).toContain('**Config & Schemas** (1 file)')
    expect(md).toContain('**Core Logic** (1 file)')
    expect(md).toContain('`src/services/prCreate.ts` (+80 / -5)')
  })

  it('appends markdown sections cleanly without extra blank lines', () => {
    expect(appendMarkdownSection('', '### Commits\n- A')).toBe('### Commits\n- A')
    expect(appendMarkdownSection('## Summary\n', '### Commits\n- A')).toBe(
      '## Summary\n\n### Commits\n- A',
    )
    expect(appendMarkdownSection('## Summary', '   ')).toBe('## Summary')
  })

  it('provides coherent demo branch info for offline preview', () => {
    const demo = createDemoBranchInfo()
    expect(demo.headBranch).toBe('feat/pr-creation-flow')
    expect(demo.commits.length).toBeGreaterThan(0)
    expect(demo.changedFiles.length).toBeGreaterThan(0)
    expect(demo.uncommittedFiles.length).toBeGreaterThan(0)
  })
})
