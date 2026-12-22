import { graphql } from './client'
import type { PRStackCandidate } from '../prStack'
import type {
  CheckRollupState,
  GitHubUser,
  PRFilterMode,
  PRReviewDecision,
  PRSummary,
} from '@/types/pr'

const PR_SEARCH_QUERIES: Record<PRFilterMode, string> = {
  'review-requested': 'is:pr is:open review-requested:@me sort:updated-desc',
  authored: 'is:pr is:open author:@me sort:updated-desc',
  assigned: 'is:pr is:open assignee:@me sort:updated-desc',
  involves: 'is:pr is:open involves:@me sort:updated-desc',
}

export async function fetchViewerAndRequestedPRs(
  pat: string,
  filter: PRFilterMode = 'review-requested',
  after: string | null = null,
  pageSize = 30,
): Promise<{
  viewer: GitHubUser
  requestedPRs: PRSummary[]
  hasNextPage: boolean
  endCursor: string | null
}> {
  const searchQuery = PR_SEARCH_QUERIES[filter]
  const query = `
    query ViewerAndRequestedPRs($searchQuery: String!, $first: Int!, $after: String) {
      viewer {
        login
        name
        avatarUrl
      }
      search(query: $searchQuery, type: ISSUE, first: $first, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          ... on PullRequest {
            id
            number
            title
            url
            createdAt
            updatedAt
            additions
            deletions
            changedFiles
            isDraft
            reviewDecision
            totalCommentsCount
            baseRefName
            headRefName
            isCrossRepository
            commits(last: 1) {
              nodes {
                commit {
                  statusCheckRollup {
                    state
                  }
                }
              }
            }
            author {
              login
              avatarUrl
            }
            assignees(first: 10) {
              nodes {
                login
                name
                avatarUrl
              }
            }
            repository {
              name
              owner {
                login
              }
            }
          }
        }
      }
    }
  `

  interface RawResp {
    viewer: GitHubUser
    search: {
      pageInfo: {
        hasNextPage: boolean
        endCursor: string | null
      }
      nodes: Array<{
        id: string
        number: number
        title: string
        url: string
        createdAt: string
        updatedAt: string
        additions: number
        deletions: number
        changedFiles: number
        isDraft: boolean
        reviewDecision: PRReviewDecision
        totalCommentsCount: number | null
        baseRefName: string
        headRefName: string
        isCrossRepository: boolean | null
        commits: {
          nodes: Array<{
            commit: {
              statusCheckRollup: {
                state: CheckRollupState
              } | null
            }
          }>
        } | null
        author: GitHubUser | null
        assignees?: { nodes: Array<GitHubUser | null> } | null
        repository: { name: string; owner: { login: string } }
      } | null>
    }
  }

  const data = await graphql<RawResp>(pat, query, {
    searchQuery,
    first: pageSize,
    after,
  })
  const requestedPRs: PRSummary[] = data.search.nodes
    .filter((n): n is NonNullable<typeof n> => Boolean(n && n.repository))
    .map((n) => ({
      id: n.id,
      owner: n.repository.owner.login,
      repo: n.repository.name,
      number: n.number,
      title: n.title,
      url: n.url,
      author: n.author ?? { login: 'ghost', avatarUrl: '' },
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      additions: n.additions,
      deletions: n.deletions,
      changedFiles: n.changedFiles,
      isDraft: Boolean(n.isDraft),
      reviewDecision: n.reviewDecision ?? null,
      ciState: n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
      totalCommentsCount: n.totalCommentsCount ?? 0,
      baseRefName: n.baseRefName,
      headRefName: n.headRefName,
      isCrossRepository: Boolean(n.isCrossRepository),
      assignees: (n.assignees?.nodes ?? []).filter((u): u is GitHubUser => Boolean(u?.login)),
    }))

  return {
    viewer: data.viewer,
    requestedPRs,
    hasNextPage: data.search.pageInfo.hasNextPage,
    endCursor: data.search.pageInfo.endCursor,
  }
}

export interface PRReferenceMeta {
  owner: string
  repo: string
  number: number
  title: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  kind: 'pull' | 'issue'
  url: string
}

const mentionableUsersCache = new Map<string, GitHubUser[]>()
const prRefSearchCache = new Map<string, PRReferenceMeta[]>()
const prRefMetaCache = new Map<string, PRReferenceMeta>()

export function getCachedPRReferenceMeta(
  owner: string,
  repo: string,
  number: number,
): PRReferenceMeta | undefined {
  return prRefMetaCache.get(`${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`)
}

export function seedPRReferenceMetaCache(items: PRReferenceMeta[]): void {
  for (const item of items) {
    prRefMetaCache.set(
      `${item.owner.toLowerCase()}/${item.repo.toLowerCase()}#${item.number}`,
      item,
    )
  }
}

export async function fetchMentionableUsers(
  pat: string,
  owner: string,
  repo: string,
  query: string,
): Promise<GitHubUser[]> {
  const key = `${owner.toLowerCase()}/${repo.toLowerCase()}:${query.toLowerCase()}`
  const cached = mentionableUsersCache.get(key)
  if (cached) return cached

  const gql = `
    query MentionableUsers($owner: String!, $repo: String!, $q: String!) {
      repository(owner: $owner, name: $repo) {
        mentionableUsers(query: $q, first: 10) {
          nodes {
            login
            name
            avatarUrl
          }
        }
      }
    }
  `
  const data = await graphql<{
    repository: {
      mentionableUsers: {
        nodes: Array<{ login: string; name?: string | null; avatarUrl: string } | null>
      }
    } | null
  }>(pat, gql, { owner, repo, q: query })

  const users: GitHubUser[] = (data.repository?.mentionableUsers?.nodes ?? [])
    .filter((u): u is { login: string; name?: string | null; avatarUrl: string } => Boolean(u?.login))
    .map((u) => ({
      login: u.login,
      name: u.name ?? null,
      avatarUrl: u.avatarUrl,
    }))
  mentionableUsersCache.set(key, users)
  return users
}

export async function searchRepoPRReferences(
  pat: string,
  owner: string,
  repo: string,
  query: string,
): Promise<PRReferenceMeta[]> {
  const trimmed = query.trim()
  const key = `${owner.toLowerCase()}/${repo.toLowerCase()}:${trimmed.toLowerCase()}`
  const cached = prRefSearchCache.get(key)
  if (cached) return cached

  const searchQ = trimmed
    ? `repo:${owner}/${repo} ${trimmed} sort:updated-desc`
    : `repo:${owner}/${repo} is:pr is:open sort:updated-desc`
  const gql = `
    query SearchPRRefs($q: String!) {
      search(query: $q, type: ISSUE, first: 12) {
        nodes {
          __typename
          ... on PullRequest {
            number
            title
            state
            isDraft
            url
          }
          ... on Issue {
            number
            title
            state
            url
          }
        }
      }
    }
  `
  const data = await graphql<{
    search: {
      nodes: Array<
        | {
            __typename: 'PullRequest'
            number: number
            title: string
            state: 'OPEN' | 'CLOSED' | 'MERGED'
            isDraft: boolean
            url: string
          }
        | {
            __typename: 'Issue'
            number: number
            title: string
            state: 'OPEN' | 'CLOSED'
            url: string
          }
        | { __typename: string }
        | null
      >
    }
  }>(pat, gql, { q: searchQ })

  const results: PRReferenceMeta[] = []
  for (const node of data.search?.nodes ?? []) {
    if (!node || !('number' in node)) continue
    const meta: PRReferenceMeta =
      node.__typename === 'PullRequest'
        ? {
            owner,
            repo,
            number: node.number,
            title: node.title,
            state: node.state,
            isDraft: Boolean((node as { isDraft?: boolean }).isDraft),
            kind: 'pull',
            url: node.url,
          }
        : {
            owner,
            repo,
            number: node.number,
            title: node.title,
            state: node.state as 'OPEN' | 'CLOSED',
            isDraft: false,
            kind: 'issue',
            url: node.url,
          }
    results.push(meta)
  }

  // Sort PRs before issues
  results.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'pull' ? -1 : 1))
  prRefSearchCache.set(key, results)
  seedPRReferenceMetaCache(results)
  return results
}

export async function fetchPRReferenceMetadataBatch(
  pat: string,
  refs: Array<{ owner: string; repo: string; number: number }>,
): Promise<Map<string, PRReferenceMeta>> {
  const out = new Map<string, PRReferenceMeta>()
  const missing: Array<{ owner: string; repo: string; number: number; key: string }> = []

  for (const ref of refs) {
    const key = `${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}#${ref.number}`
    const cached = prRefMetaCache.get(key)
    if (cached) {
      out.set(key, cached)
    } else if (!missing.some((m) => m.key === key)) {
      missing.push({ ...ref, key })
    }
  }

  if (missing.length === 0) return out

  // Batch up to 20 refs in one GraphQL query using aliases
  const batch = missing.slice(0, 20)
  const fields = batch
    .map(
      (r, idx) => `
        r${idx}: repository(owner: ${JSON.stringify(r.owner)}, name: ${JSON.stringify(r.repo)}) {
          issueOrPullRequest(number: ${Math.floor(r.number)}) {
            __typename
            ... on PullRequest {
              number
              title
              state
              isDraft
              url
            }
            ... on Issue {
              number
              title
              state
              url
            }
          }
        }
      `,
    )
    .join('\n')

  try {
    const data = await graphql<
      Record<
        string,
        {
          issueOrPullRequest:
            | {
                __typename: 'PullRequest'
                number: number
                title: string
                state: 'OPEN' | 'CLOSED' | 'MERGED'
                isDraft?: boolean
                url: string
              }
            | {
                __typename: 'Issue'
                number: number
                title: string
                state: 'OPEN' | 'CLOSED'
                url: string
              }
            | null
        } | null
      >
    >(pat, `query BatchRefMeta { ${fields} }`)

    batch.forEach((req, idx) => {
      const item = data[`r${idx}`]?.issueOrPullRequest
      if (!item) return
      const meta: PRReferenceMeta =
        item.__typename === 'PullRequest'
          ? {
              owner: req.owner,
              repo: req.repo,
              number: item.number,
              title: item.title,
              state: item.state,
              isDraft: Boolean((item as { isDraft?: boolean }).isDraft),
              kind: 'pull',
              url: item.url,
            }
          : {
              owner: req.owner,
              repo: req.repo,
              number: item.number,
              title: item.title,
              state: item.state,
              isDraft: false,
              kind: 'issue',
              url: item.url,
            }
      prRefMetaCache.set(req.key, meta)
      out.set(req.key, meta)
    })
  } catch {
    // Best-effort metadata enrichment; links still work as plain #123 links
  }

  return out
}

const MAX_STACK_PR_PAGES = 5

export async function fetchOpenRepoPRsForStack(
  pat: string,
  owner: string,
  repo: string,
): Promise<{
  defaultBranch: string
  prs: PRStackCandidate[]
}> {
  const gql = `
    query RepoOpenPRsForStack($owner: String!, $repo: String!, $cursor: String) {
      repository(owner: $owner, name: $repo) {
        defaultBranchRef {
          name
        }
        pullRequests(
          first: 100
          after: $cursor
          states: OPEN
          orderBy: { field: UPDATED_AT, direction: DESC }
        ) {
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            number
            title
            url
            state
            isDraft
            baseRefName
            headRefName
            isCrossRepository
            reviewDecision
            commits(last: 1) {
              nodes {
                commit {
                  statusCheckRollup {
                    state
                  }
                }
              }
            }
          }
        }
      }
    }
  `

  let defaultBranch = 'main'
  const prs: PRStackCandidate[] = []
  let cursor: string | null = null

  for (let page = 0; page < MAX_STACK_PR_PAGES; page++) {
    const data: {
      repository: {
        defaultBranchRef: { name: string } | null
        pullRequests: {
          pageInfo: {
            hasNextPage: boolean
            endCursor: string | null
          }
          nodes: Array<{
            number: number
            title: string
            url: string
            state: 'OPEN' | 'CLOSED' | 'MERGED'
            isDraft: boolean
            baseRefName: string
            headRefName: string
            isCrossRepository: boolean | null
            reviewDecision: PRReviewDecision
            commits: {
              nodes: Array<{
                commit: {
                  statusCheckRollup: { state: CheckRollupState } | null
                }
              }>
            } | null
          } | null>
        }
      } | null
    } = await graphql(pat, gql, { owner, repo, cursor })

    if (page === 0) {
      defaultBranch = data.repository?.defaultBranchRef?.name ?? 'main'
    }

    const conn = data.repository?.pullRequests
    for (const n of conn?.nodes ?? []) {
      if (!n) continue
      prs.push({
        owner,
        repo,
        number: n.number,
        title: n.title,
        url: n.url,
        state: n.state,
        isDraft: Boolean(n.isDraft),
        baseRefName: n.baseRefName,
        headRefName: n.headRefName,
        isCrossRepository: Boolean(n.isCrossRepository),
        reviewDecision: n.reviewDecision ?? null,
        ciState: n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
      })
    }

    if (!conn?.pageInfo.hasNextPage || !conn.pageInfo.endCursor) {
      break
    }
    cursor = conn.pageInfo.endCursor
  }

  return { defaultBranch, prs }
}
