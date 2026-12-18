import type { PRCommit, PRFile, PRFileCommit, PRReview } from '@/types/pr'

const MERGE_NOISE_HEADLINE_RE =
  /^(?:Merge (?:(?:remote-tracking )?branch\b|pull request #\d+|tag\b|commit\b)|Auto-?merge\b)/i

/**
 * Returns true when a commit is merge or rebase noise rather than a material
 * author edit (e.g. a multi-parent merge commit or an automated merge headline).
 */
export function isMergeOrRebaseNoiseCommit(commit: PRFileCommit | PRCommit): boolean {
  if ('isMerge' in commit && commit.isMerge) return true
  return MERGE_NOISE_HEADLINE_RE.test(commit.messageHeadline.trim())
}

export interface FilteredCommitsResult {
  commits: PRFileCommit[]
  noiseCount: number
}

/**
 * Filters out merge/rebase noise commits from a file's commit list while
 * preserving the original ordering (newest first) and reporting how many
 * noise commits were removed.
 */
export function filterMaterialCommits(commits: PRFileCommit[]): FilteredCommitsResult {
  const material: PRFileCommit[] = []
  let noiseCount = 0
  for (const commit of commits) {
    if (isMergeOrRebaseNoiseCommit(commit)) {
      noiseCount += 1
    } else {
      material.push(commit)
    }
  }
  return { commits: material, noiseCount }
}

/**
 * Finds the reviewer's most recent submitted (non-PENDING) review.
 */
export function findLatestSubmittedReview(
  reviews: PRReview[],
  viewerLogin?: string | null,
): PRReview | null {
  if (!viewerLogin) return null
  const submitted = reviews
    .filter((r) => r.author.login === viewerLogin && r.state !== 'PENDING' && Boolean(r.submittedAt))
    .sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? ''))
  return submitted[0] ?? null
}

interface ParsedPatchHunk {
  header: string
  lines: string[]
  addedLines: string[]
  removedLines: string[]
}

function splitPatchIntoHunks(patch: string): ParsedPatchHunk[] {
  if (!patch.trim()) return []
  const hunks: ParsedPatchHunk[] = []
  let current: ParsedPatchHunk | null = null

  for (const line of patch.split('\n')) {
    if (line.startsWith('@@ ')) {
      current = {
        header: line,
        lines: [],
        addedLines: [],
        removedLines: [],
      }
      hunks.push(current)
      continue
    }
    if (!current) continue
    current.lines.push(line)
    if (line.startsWith('+') && !line.startsWith('+++')) {
      current.addedLines.push(line.slice(1))
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      current.removedLines.push(line.slice(1))
    }
  }
  return hunks
}

function countChangedLinesInPatch(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const hunk of splitPatchIntoHunks(patch)) {
    additions += hunk.addedLines.length
    deletions += hunk.removedLines.length
  }
  return { additions, deletions }
}

/**
 * Filters a compare diff (`lastReviewedOid...headRefOid`) against the PR's own
 * diff (`baseRefOid...headRefOid`) so upstream base-branch changes pulled in by
 * a merge or rebase are excluded, leaving only the material PR delta.
 */
export function filterRebaseNoiseFromPatch(
  comparePatch: string,
  prPatch: string,
): { patch: string; additions: number; deletions: number } {
  if (!comparePatch.trim()) {
    return { patch: '', additions: 0, deletions: 0 }
  }
  if (!prPatch.trim()) {
    return { patch: '', additions: 0, deletions: 0 }
  }

  const prHunks = splitPatchIntoHunks(prPatch)
  const prAddedSet = new Set<string>()
  const prRemovedSet = new Set<string>()
  for (const hunk of prHunks) {
    for (const line of hunk.addedLines) prAddedSet.add(line)
    for (const line of hunk.removedLines) prRemovedSet.add(line)
  }

  const compareHunks = splitPatchIntoHunks(comparePatch)
  if (compareHunks.length === 0) {
    const counts = countChangedLinesInPatch(comparePatch)
    return { patch: comparePatch, ...counts }
  }

  const keptHunks = compareHunks.filter((hunk) => {
    const hasMaterialAdd = hunk.addedLines.some((line) => prAddedSet.has(line))
    const hasMaterialDel = hunk.removedLines.some((line) => prRemovedSet.has(line))
    return hasMaterialAdd || hasMaterialDel
  })

  if (keptHunks.length === 0) {
    return { patch: '', additions: 0, deletions: 0 }
  }

  let additions = 0
  let deletions = 0
  const rebuilt = keptHunks
    .map((hunk) => {
      additions += hunk.addedLines.length
      deletions += hunk.removedLines.length
      return [hunk.header, ...hunk.lines].join('\n')
    })
    .join('\n')

  return { patch: rebuilt, additions, deletions }
}

/**
 * Computes the rebase-aware material delta files from a raw GitHub compare
 * result (`lastReviewedOid...headRefOid`) by intersecting with `prFiles` and
 * stripping upstream merge/rebase noise hunks.
 */
export function computeRebaseAwareDeltaFiles(
  compareFiles: PRFile[],
  prFiles: PRFile[],
): PRFile[] {
  const prByPath = new Map<string, PRFile>()
  for (const file of prFiles) {
    prByPath.set(file.path, file)
  }

  const deltaFiles: PRFile[] = []
  for (const cf of compareFiles) {
    const prFile = prByPath.get(cf.path)
    if (!prFile) continue

    if (!cf.patch.trim()) {
      if (cf.status === 'renamed' || cf.isBinary || cf.isImage) {
        deltaFiles.push(cf)
      }
      continue
    }

    if (!prFile.patch.trim()) {
      // PR file itself has no patch (e.g. pure rename or binary metadata); skip text hunks
      if (prFile.isBinary || prFile.isImage || prFile.status === 'renamed') {
        deltaFiles.push(cf)
      }
      continue
    }

    const filtered = filterRebaseNoiseFromPatch(cf.patch, prFile.patch)
    if (!filtered.patch || (filtered.additions === 0 && filtered.deletions === 0)) {
      continue
    }

    deltaFiles.push({
      ...cf,
      additions: filtered.additions,
      deletions: filtered.deletions,
      patch: filtered.patch,
    })
  }

  return deltaFiles
}

export interface FileMaterialDelta {
  /** Whether a prior submitted review / reviewed SHA baseline exists for this PR. */
  hasBaseline: boolean
  /** Material delta file since the last submitted review, or null if unchanged / no baseline. */
  deltaFile: PRFile | null
  /** Whether the delta computation for the PR has finished loading. */
  deltaLoaded: boolean
  /** Commits touching this file with merge/rebase noise removed. */
  materialCommits: PRFileCommit[]
  /** Subset of materialCommits that occurred after the last submitted review (when known). */
  sinceReviewCommits: PRFileCommit[]
  /** Number of merge/rebase noise commits filtered out. */
  noiseFilteredCount: number
  /** True when commits exist after the review timestamp, yet the file has 0 material delta (pure rebase). */
  isRebaseOnly: boolean
}

/**
 * Computes the per-file material delta view model for `FileCommitsBar.vue`.
 */
export function computeFileMaterialDelta(options: {
  rawCommits: PRFileCommit[]
  hasBaseline: boolean
  latestReviewSubmittedAt?: string | null
  deltaFile: PRFile | null
  deltaLoaded: boolean
}): FileMaterialDelta {
  const { commits: materialCommits, noiseCount } = filterMaterialCommits(options.rawCommits)

  if (!options.hasBaseline) {
    return {
      hasBaseline: false,
      deltaFile: null,
      deltaLoaded: options.deltaLoaded,
      materialCommits,
      sinceReviewCommits: [],
      noiseFilteredCount: noiseCount,
      isRebaseOnly: false,
    }
  }

  const reviewAt = options.latestReviewSubmittedAt ?? null
  const commitsAfterReview = reviewAt
    ? materialCommits.filter((c) => c.committedDate > reviewAt)
    : materialCommits

  // If delta has loaded and there is no material delta for this file, any
  // post-review commits on this file were rebase-only (or already reviewed).
  const isRebaseOnly =
    options.deltaLoaded && options.deltaFile === null && commitsAfterReview.length > 0

  const sinceReviewCommits =
    options.deltaLoaded && options.deltaFile === null ? [] : commitsAfterReview

  const extraRebaseNoise = isRebaseOnly ? commitsAfterReview.length : 0

  return {
    hasBaseline: true,
    deltaFile: options.deltaFile,
    deltaLoaded: options.deltaLoaded,
    materialCommits,
    sinceReviewCommits,
    noiseFilteredCount: noiseCount + extraRebaseNoise,
    isRebaseOnly,
  }
}
