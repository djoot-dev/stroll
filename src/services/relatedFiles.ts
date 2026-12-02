import type { TourStep } from '@/types/pr'

export type RelatedFileRelation = 'test' | 'impl' | 'dependent' | 'dependency'

export interface RelatedFileItem {
  path: string
  /** Concise display label (basename, or parent/basename when ambiguous) */
  label: string
  relation: RelatedFileRelation
  /** 1-based step number in the current tour */
  stepNumber: number
  isReviewed: boolean
}

export interface RelatedFilesGroups {
  paired: RelatedFileItem[]
  dependents: RelatedFileItem[]
  dependencies: RelatedFileItem[]
  totalCount: number
}

function basename(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? path : path.slice(idx + 1)
}

function parentAndBase(path: string): string {
  const parts = path.split('/')
  if (parts.length <= 2) return path
  return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
}

/**
 * Computes deduplicated, tour-scoped related files for a given step:
 * 1. Paired test(s) or implementation file
 * 2. Downstream dependents ("Used by")
 * 3. Upstream dependencies ("Imports")
 *
 * Only includes files present in `tourSteps` (respecting active commit filters).
 */
export function buildRelatedFiles(
  step: TourStep,
  tourSteps: readonly TourStep[],
  isReviewed: (path: string) => boolean,
): RelatedFilesGroups {
  const stepByPath = new Map<string, TourStep>()
  for (const s of tourSteps) {
    stepByPath.set(s.file.path, s)
  }

  const seen = new Set<string>([step.file.path])
  const raw: { path: string; relation: RelatedFileRelation; stepNumber: number }[] = []

  const add = (path: string, relation: RelatedFileRelation) => {
    if (seen.has(path)) return
    const target = stepByPath.get(path)
    if (!target) return
    seen.add(path)
    raw.push({ path, relation, stepNumber: target.stepIndex + 1 })
  }

  // 1. Paired implementation (when viewing a test) or paired tests (when viewing an impl)
  if (step.pairedWith) {
    add(step.pairedWith, 'impl')
  } else {
    for (const candidate of tourSteps) {
      if (candidate.pairedWith === step.file.path) {
        add(candidate.file.path, 'test')
      }
    }
  }

  // 2. Downstream callers ("Used by")
  for (const depPath of step.dependents) {
    add(depPath, 'dependent')
  }

  // 3. Upstream imports ("Imports")
  for (const depPath of step.dependencies) {
    add(depPath, 'dependency')
  }

  // Disambiguate duplicate basenames across the related set
  const baseCounts = new Map<string, number>()
  for (const entry of raw) {
    const base = basename(entry.path)
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1)
  }

  const paired: RelatedFileItem[] = []
  const dependents: RelatedFileItem[] = []
  const dependencies: RelatedFileItem[] = []

  for (const entry of raw) {
    const base = basename(entry.path)
    const label = (baseCounts.get(base) ?? 0) > 1 ? parentAndBase(entry.path) : base
    const item: RelatedFileItem = {
      path: entry.path,
      label,
      relation: entry.relation,
      stepNumber: entry.stepNumber,
      isReviewed: isReviewed(entry.path),
    }

    if (entry.relation === 'test' || entry.relation === 'impl') {
      paired.push(item)
    } else if (entry.relation === 'dependent') {
      dependents.push(item)
    } else {
      dependencies.push(item)
    }
  }

  return {
    paired,
    dependents,
    dependencies,
    totalCount: raw.length,
  }
}

export interface SlicedRelatedFiles {
  paired: RelatedFileItem[]
  dependents: RelatedFileItem[]
  dependencies: RelatedFileItem[]
  hiddenCount: number
}

/**
 * Caps the visible related-file pills across groups (preserving priority:
 * paired -> dependents -> dependencies) unless `expanded` is true.
 */
export function sliceRelatedFiles(
  groups: RelatedFilesGroups,
  maxVisible: number,
  expanded: boolean,
): SlicedRelatedFiles {
  if (expanded || groups.totalCount <= maxVisible) {
    return {
      paired: groups.paired,
      dependents: groups.dependents,
      dependencies: groups.dependencies,
      hiddenCount: 0,
    }
  }

  let remaining = Math.max(0, maxVisible)
  const paired = groups.paired.slice(0, remaining)
  remaining -= paired.length

  const dependents = groups.dependents.slice(0, remaining)
  remaining -= dependents.length

  const dependencies = groups.dependencies.slice(0, remaining)
  remaining -= dependencies.length

  const shown = paired.length + dependents.length + dependencies.length
  return {
    paired,
    dependents,
    dependencies,
    hiddenCount: Math.max(0, groups.totalCount - shown),
  }
}
