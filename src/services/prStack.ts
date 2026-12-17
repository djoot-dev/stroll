import type { CheckRollupState, PRReviewDecision, PRSummary, PullRequestData } from '@/types/pr'

export interface PRStackCandidate {
  owner: string
  repo: string
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  baseRefName: string
  headRefName: string
  isCrossRepository: boolean
  reviewDecision: PRReviewDecision
  ciState: CheckRollupState | null
}

export interface PRStackNode extends PRStackCandidate {
  isCurrent: boolean
  children: PRStackNode[]
}

export interface InferredPRStack {
  rootBaseRef: string
  ancestors: PRStackNode[]
  current: PRStackNode
  descendants: PRStackNode[]
  flatChain: PRStackNode[]
  totalCount: number
  currentPosition: number
  isBranching: boolean
  baseIsNotDefault: boolean
}

interface PRStackBadge {
  position: number | null
  total: number
}

export function formatInboxStackBadge({ position, total }: PRStackBadge): string {
  return position === null ? `stack ${total} PRs` : `stack ${position}/${total}`
}

function toNode(c: PRStackCandidate, isCurrent: boolean): PRStackNode {
  return { ...c, isCurrent, children: [] }
}

/**
 * Infers a PR stack from branch (`baseRefName` / `headRefName`) relationships
 * among same-repository open PRs. Returns `null` when the PR has no parent or
 * child PRs in the stack.
 */
export function inferPRStack(
  currentPR: Pick<
    PullRequestData,
    | 'owner'
    | 'repo'
    | 'number'
    | 'title'
    | 'url'
    | 'state'
    | 'isDraft'
    | 'baseRefName'
    | 'headRefName'
    | 'isCrossRepository'
    | 'reviewDecision'
    | 'statusCheckRollup'
  >,
  candidates: PRStackCandidate[],
  defaultBranchName = 'main',
): InferredPRStack | null {
  if (currentPR.isCrossRepository) return null

  const sameRepo = candidates.filter(
    (c) =>
      !c.isCrossRepository &&
      c.owner.toLowerCase() === currentPR.owner.toLowerCase() &&
      c.repo.toLowerCase() === currentPR.repo.toLowerCase(),
  )

  const currentCandidate: PRStackCandidate = {
    owner: currentPR.owner,
    repo: currentPR.repo,
    number: currentPR.number,
    title: currentPR.title,
    url: currentPR.url,
    state: currentPR.state,
    isDraft: currentPR.isDraft,
    baseRefName: currentPR.baseRefName,
    headRefName: currentPR.headRefName,
    isCrossRepository: currentPR.isCrossRepository,
    reviewDecision: currentPR.reviewDecision,
    ciState: currentPR.statusCheckRollup?.state ?? null,
  }

  const byNumber = new Map(sameRepo.map((candidate) => [candidate.number, candidate]))
  byNumber.set(currentPR.number, currentCandidate)
  const currentNode = toNode(currentCandidate, true)
  const nodes = Array.from(byNumber.values())
    .sort((a, b) => a.number - b.number)
    .map((candidate) =>
      candidate.number === currentPR.number ? currentNode : toNode(candidate, false),
    )

  const byHeadRef = new Map<string, PRStackNode>()
  const parentByNumber = new Map<number, PRStackNode>()
  const childrenByNumber = new Map<number, PRStackNode[]>()
  for (const node of nodes) {
    if (!byHeadRef.has(node.headRefName)) byHeadRef.set(node.headRefName, node)
  }
  for (const node of nodes) {
    if (!node.baseRefName || node.baseRefName === defaultBranchName) continue
    const parent = byHeadRef.get(node.baseRefName)
    if (!parent || parent === node) continue
    parentByNumber.set(node.number, parent)
    const children = childrenByNumber.get(parent.number) ?? []
    children.push(node)
    childrenByNumber.set(parent.number, children)
  }

  const ancestors: PRStackNode[] = []
  const seenAncestors = new Set([currentNode.number])
  for (
    let parent = parentByNumber.get(currentNode.number);
    parent && !seenAncestors.has(parent.number);
    parent = parentByNumber.get(parent.number)
  ) {
    seenAncestors.add(parent.number)
    ancestors.unshift(parent)
  }

  const root = ancestors[0] ?? currentNode
  const flatChain: PRStackNode[] = []
  const descendants: PRStackNode[] = []
  const visited = new Set<number>()
  function attachChildren(node: PRStackNode, belowCurrent: boolean) {
    visited.add(node.number)
    flatChain.push(node)
    if (belowCurrent) descendants.push(node)
    for (const kid of childrenByNumber.get(node.number) ?? []) {
      if (visited.has(kid.number)) continue
      node.children.push(kid)
      attachChildren(kid, belowCurrent || node.isCurrent)
    }
  }
  attachChildren(root, false)
  if (flatChain.length < 2) return null

  return {
    rootBaseRef: root.baseRefName,
    ancestors,
    current: currentNode,
    descendants,
    flatChain,
    totalCount: flatChain.length,
    currentPosition: ancestors.length + 1,
    isBranching: flatChain.some((node) => node.children.length > 1),
    baseIsNotDefault: currentPR.baseRefName !== defaultBranchName,
  }
}

/**
 * Computes stack badges from the PRs available in the inbox.
 */
export function annotateInboxStacks(prs: PRSummary[]): Map<string, PRStackBadge> {
  const result = new Map<string, PRStackBadge>()
  const byRepo = new Map<string, PRSummary[]>()

  for (const pr of prs) {
    if (pr.isCrossRepository || !pr.baseRefName) continue
    const key = `${pr.owner.toLowerCase()}/${pr.repo.toLowerCase()}`
    const list = byRepo.get(key) ?? []
    list.push(pr)
    byRepo.set(key, list)
  }

  for (const [, repoPRs] of byRepo) {
    if (repoPRs.length < 2) continue
    const candidates: PRStackCandidate[] = repoPRs.map((p) => ({
      owner: p.owner,
      repo: p.repo,
      number: p.number,
      title: p.title,
      url: p.url,
      state: 'OPEN',
      isDraft: p.isDraft,
      baseRefName: p.baseRefName!,
      headRefName: p.headRefName,
      isCrossRepository: p.isCrossRepository,
      reviewDecision: p.reviewDecision,
      ciState: p.ciState,
    }))

    for (const pr of repoPRs) {
      const stack = inferPRStack(
        {
          owner: pr.owner,
          repo: pr.repo,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          state: 'OPEN',
          isDraft: pr.isDraft,
          baseRefName: pr.baseRefName!,
          headRefName: pr.headRefName,
          isCrossRepository: pr.isCrossRepository,
          reviewDecision: pr.reviewDecision,
          statusCheckRollup: null,
        },
        candidates,
      )
      if (stack && stack.totalCount > 1) {
        result.set(`${pr.owner}/${pr.repo}#${pr.number}`, {
          position: stack.isBranching ? null : stack.currentPosition,
          total: stack.totalCount,
        })
      }
    }
  }

  return result
}
