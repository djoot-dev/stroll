import { httpFetch } from '../http'
import { encodeUtf8Base64, getGitHubEndpoints, graphql, restJsonRequest } from './client'
import type {
  FileViewedState,
  GitHubUser,
  PRLabel,
  PRMergeMethod,
  PRRequestedReviewer,
} from '@/types/pr'

export async function setFileViewedState(
  pat: string,
  pullRequestId: string,
  path: string,
  viewed: boolean,
): Promise<FileViewedState> {
  const mutation = viewed
    ? `
      mutation MarkFileAsViewed($pullRequestId: ID!, $path: String!) {
        markFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
          pullRequest { id }
        }
      }
    `
    : `
      mutation UnmarkFileAsViewed($pullRequestId: ID!, $path: String!) {
        unmarkFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
          pullRequest { id }
        }
      }
    `
  await graphql(pat, mutation, { pullRequestId, path })
  return viewed ? 'VIEWED' : 'UNVIEWED'
}

export async function mergePullRequest(
  pat: string,
  pullRequestId: string,
  mergeMethod: PRMergeMethod,
  commitHeadline?: string,
): Promise<'MERGED'> {
  const mutation = `
    mutation MergePullRequest(
      $pullRequestId: ID!
      $mergeMethod: PullRequestMergeMethod!
      $commitHeadline: String
    ) {
      mergePullRequest(
        input: {
          pullRequestId: $pullRequestId
          mergeMethod: $mergeMethod
          commitHeadline: $commitHeadline
        }
      ) {
        pullRequest {
          state
        }
      }
    }
  `
  const data = await graphql<{ mergePullRequest: { pullRequest: { state: 'MERGED' } } }>(
    pat,
    mutation,
    {
      pullRequestId,
      mergeMethod,
      ...(commitHeadline?.trim() ? { commitHeadline: commitHeadline.trim() } : {}),
    },
  )
  return data.mergePullRequest.pullRequest.state
}

export async function updatePullRequestBody(
  pat: string,
  pullRequestId: string,
  body: string,
): Promise<string> {
  const mutation = `
    mutation UpdatePullRequestBody($pullRequestId: ID!, $body: String!) {
      updatePullRequest(input: { pullRequestId: $pullRequestId, body: $body }) {
        pullRequest { body }
      }
    }
  `
  const data = await graphql<{ updatePullRequest: { pullRequest: { body: string | null } } }>(
    pat,
    mutation,
    { pullRequestId, body },
  )
  return data.updatePullRequest.pullRequest.body ?? ''
}

export async function updatePullRequestTitle(
  pat: string,
  pullRequestId: string,
  title: string,
): Promise<string> {
  const mutation = `
    mutation UpdatePullRequestTitle($pullRequestId: ID!, $title: String!) {
      updatePullRequest(input: { pullRequestId: $pullRequestId, title: $title }) {
        pullRequest { title }
      }
    }
  `
  const data = await graphql<{ updatePullRequest: { pullRequest: { title: string } } }>(
    pat,
    mutation,
    { pullRequestId, title },
  )
  return data.updatePullRequest.pullRequest.title
}

export async function updatePullRequestBase(
  pat: string,
  pullRequestId: string,
  baseRefName: string,
): Promise<string> {
  const mutation = `
    mutation UpdatePullRequestBase($pullRequestId: ID!, $baseRefName: String!) {
      updatePullRequest(input: { pullRequestId: $pullRequestId, baseRefName: $baseRefName }) {
        pullRequest { baseRefName }
      }
    }
  `
  const data = await graphql<{ updatePullRequest: { pullRequest: { baseRefName: string } } }>(
    pat,
    mutation,
    { pullRequestId, baseRefName },
  )
  return data.updatePullRequest.pullRequest.baseRefName
}

export async function closePullRequest(pat: string, pullRequestId: string): Promise<'CLOSED'> {
  const mutation = `
    mutation ClosePullRequest($pullRequestId: ID!) {
      closePullRequest(input: { pullRequestId: $pullRequestId }) {
        pullRequest { state }
      }
    }
  `
  const data = await graphql<{ closePullRequest: { pullRequest: { state: 'CLOSED' } } }>(
    pat,
    mutation,
    { pullRequestId },
  )
  return data.closePullRequest.pullRequest.state
}

export async function reopenPullRequest(pat: string, pullRequestId: string): Promise<'OPEN'> {
  const mutation = `
    mutation ReopenPullRequest($pullRequestId: ID!) {
      reopenPullRequest(input: { pullRequestId: $pullRequestId }) {
        pullRequest { state }
      }
    }
  `
  const data = await graphql<{ reopenPullRequest: { pullRequest: { state: 'OPEN' } } }>(
    pat,
    mutation,
    { pullRequestId },
  )
  return data.reopenPullRequest.pullRequest.state
}

export async function setPullRequestDraft(
  pat: string,
  pullRequestId: string,
  isDraft: boolean,
): Promise<boolean> {
  const mutation = isDraft
    ? `
      mutation ConvertPullRequestToDraft($pullRequestId: ID!) {
        convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) {
          pullRequest { isDraft }
        }
      }
    `
    : `
      mutation MarkPullRequestReadyForReview($pullRequestId: ID!) {
        markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
          pullRequest { isDraft }
        }
      }
    `
  const data = await graphql<Record<string, { pullRequest: { isDraft: boolean } }>>(
    pat,
    mutation,
    { pullRequestId },
  )
  const key = isDraft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview'
  return data[key].pullRequest.isDraft
}

export interface ReviewerCandidate {
  login: string
  name: string | null
  avatarUrl: string
  /** True when GitHub suggested this person based on the PR's changed files. */
  suggested: boolean
}

interface RawReviewerUser {
  login: string
  name?: string | null
  avatarUrl?: string | null
}

/**
 * Merges GitHub's suggested reviewers with assignable-user search results,
 * dropping duplicates, the PR author and anyone already requested. When a
 * query is given, only logins/names containing it are kept, with prefix
 * matches ranked first.
 */
export function mergeReviewerCandidates(
  suggested: RawReviewerUser[],
  assignable: RawReviewerUser[],
  options: { query?: string; exclude?: string[]; limit?: number } = {},
): ReviewerCandidate[] {
  const query = options.query?.trim().replace(/^@/, '').toLowerCase() ?? ''
  const exclude = new Set((options.exclude ?? []).map((l) => l.toLowerCase()))
  const limit = options.limit ?? 8
  const seen = new Set<string>()
  const out: ReviewerCandidate[] = []

  const push = (u: RawReviewerUser, isSuggested: boolean) => {
    if (!u?.login) return
    const key = u.login.toLowerCase()
    if (seen.has(key) || exclude.has(key)) return
    if (query) {
      const name = (u.name ?? '').toLowerCase()
      if (!key.includes(query) && !name.includes(query)) return
    }
    seen.add(key)
    out.push({
      login: u.login,
      name: u.name ?? null,
      avatarUrl: u.avatarUrl ?? '',
      suggested: isSuggested,
    })
  }

  for (const u of suggested) push(u, true)
  for (const u of assignable) push(u, false)

  if (query) {
    const rank = (c: ReviewerCandidate) => {
      const login = c.login.toLowerCase()
      const name = (c.name ?? '').toLowerCase()
      if (login === query) return 0
      if (login.startsWith(query)) return 1
      if (name.split(/\s+/).some((w) => w.startsWith(query))) return 2
      return 3
    }
    // Array.prototype.sort is stable, so suggested reviewers stay ahead within a rank.
    out.sort((a, b) => rank(a) - rank(b))
  }

  return out.slice(0, limit)
}

/**
 * Looks up reviewer candidates for the reviewer picker. With an empty query it
 * returns GitHub's suggested reviewers followed by assignable users; with a
 * query it searches the repository's assignable users by login and name.
 */
export async function fetchReviewerCandidates(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  query: string,
  exclude: string[] = [],
): Promise<ReviewerCandidate[]> {
  const q = query.trim().replace(/^@/, '')
  interface Resp {
    repository: {
      pullRequest?: {
        suggestedReviewers: Array<{ reviewer: RawReviewerUser | null } | null>
      } | null
      assignableUsers: { nodes: Array<RawReviewerUser | null> }
    } | null
  }
  const data = await graphql<Resp>(
    pat,
    `query ReviewerCandidates($owner: String!, $repo: String!, $number: Int!, $query: String, $withSuggestions: Boolean!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) @include(if: $withSuggestions) {
          suggestedReviewers {
            reviewer { login name avatarUrl }
          }
        }
        assignableUsers(query: $query, first: 20) {
          nodes { login name avatarUrl }
        }
      }
    }`,
    { owner, repo, number, query: q || null, withSuggestions: !q },
  )
  const suggested = (data.repository?.pullRequest?.suggestedReviewers ?? [])
    .map((s) => s?.reviewer)
    .filter((u): u is RawReviewerUser => Boolean(u?.login))
  const assignable = (data.repository?.assignableUsers?.nodes ?? []).filter(
    (u): u is RawReviewerUser => Boolean(u?.login),
  )
  return mergeReviewerCandidates(suggested, assignable, { query: q, exclude })
}

export async function requestPullRequestReviewers(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  reviewers: string[],
): Promise<PRRequestedReviewer[]> {
  interface Resp {
    requested_reviewers?: Array<{ login: string; avatar_url?: string }>
  }
  const data = await restJsonRequest<Resp>(
    pat,
    'POST',
    `/repos/${owner}/${repo}/pulls/${number}/requested_reviewers`,
    { reviewers },
  )
  return (data.requested_reviewers ?? []).map((u) => ({
    type: 'user',
    login: u.login,
    avatarUrl: u.avatar_url ?? '',
  }))
}

export async function removePullRequestReviewers(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  reviewers: string[],
  teamReviewers: string[] = [],
): Promise<void> {
  const payload: { reviewers?: string[]; team_reviewers?: string[] } = {}
  if (reviewers.length > 0) payload.reviewers = reviewers
  if (teamReviewers.length > 0) payload.team_reviewers = teamReviewers
  await restJsonRequest(
    pat,
    'DELETE',
    `/repos/${owner}/${repo}/pulls/${number}/requested_reviewers`,
    payload,
  )
}

export async function addPullRequestAssignees(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  assignees: string[],
): Promise<GitHubUser[]> {
  interface Resp {
    assignees?: Array<{ login: string; avatar_url?: string }>
  }
  const data = await restJsonRequest<Resp>(
    pat,
    'POST',
    `/repos/${owner}/${repo}/issues/${number}/assignees`,
    { assignees },
  )
  return (data.assignees ?? []).map((u) => ({
    login: u.login,
    avatarUrl: u.avatar_url ?? '',
  }))
}

export async function removePullRequestAssignees(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  assignees: string[],
): Promise<GitHubUser[]> {
  interface Resp {
    assignees?: Array<{ login: string; avatar_url?: string }>
  }
  const data = await restJsonRequest<Resp>(
    pat,
    'DELETE',
    `/repos/${owner}/${repo}/issues/${number}/assignees`,
    { assignees },
  )
  return (data.assignees ?? []).map((u) => ({
    login: u.login,
    avatarUrl: u.avatar_url ?? '',
  }))
}

export async function fetchRepoLabels(
  pat: string,
  owner: string,
  repo: string,
): Promise<PRLabel[]> {
  const query = `
    query RepoLabels($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) {
        labels(first: 100, orderBy: { field: NAME, direction: ASC }) {
          nodes {
            name
            color
            description
          }
        }
      }
    }
  `
  const data = await graphql<{
    repository: {
      labels: {
        nodes: Array<{ name: string; color: string; description?: string | null } | null>
      }
    } | null
  }>(pat, query, { owner, repo })
  return (data.repository?.labels?.nodes ?? [])
    .filter((l): l is { name: string; color: string; description?: string | null } => Boolean(l?.name))
    .map((l) => ({
      name: l.name,
      color: l.color,
      description: l.description ?? null,
    }))
}

export async function addPullRequestLabels(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  labels: string[],
): Promise<PRLabel[]> {
  const data = await restJsonRequest<Array<{ name: string; color: string }>>(
    pat,
    'POST',
    `/repos/${owner}/${repo}/issues/${number}/labels`,
    { labels },
  )
  return data.map((l) => ({ name: l.name, color: l.color }))
}

export async function removePullRequestLabel(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  labelName: string,
): Promise<void> {
  await restJsonRequest(
    pat,
    'DELETE',
    `/repos/${owner}/${repo}/issues/${number}/labels/${encodeURIComponent(labelName)}`,
  )
}

/**
 * Commits updated file content to a branch using the GitHub Contents API.
 * Used when applying a review comment's code suggestion.
 */
export async function commitFileContentToBranch(
  pat: string,
  owner: string,
  repo: string,
  path: string,
  branch: string,
  message: string,
  content: string,
): Promise<{ commitSha: string }> {
  const { restUrl } = getGitHubEndpoints()
  const encodedPath = path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  const url = `${restUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`

  const headers = {
    Authorization: `Bearer ${pat}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'Stroll-Desktop',
  }

  const getRes = await httpFetch(`${url}?ref=${encodeURIComponent(branch)}`, { headers })
  if (!getRes.ok) {
    const text = await getRes.text()
    throw new Error(`Failed to fetch file metadata (${getRes.status}): ${text}`)
  }
  const meta = (await getRes.json()) as { sha?: string }
  if (!meta.sha) {
    throw new Error('Could not determine current file SHA on branch')
  }

  const putRes = await httpFetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message,
      content: encodeUtf8Base64(content),
      sha: meta.sha,
      branch,
    }),
  })
  if (!putRes.ok) {
    const text = await putRes.text()
    throw new Error(`Failed to commit suggestion (${putRes.status}): ${text}`)
  }
  const putJson = (await putRes.json()) as { commit?: { sha?: string } }
  return { commitSha: putJson.commit?.sha ?? '' }
}

export interface CreatePullRequestInput {
  owner: string
  repo: string
  title: string
  body: string
  head: string
  base: string
  draft?: boolean
}

export interface CreatedPullRequest {
  number: number
  url: string
  title: string
  isDraft: boolean
}

export async function createPullRequest(
  pat: string,
  input: CreatePullRequestInput,
): Promise<CreatedPullRequest> {
  interface Resp {
    number: number
    html_url: string
    title: string
    draft?: boolean
  }
  const data = await restJsonRequest<Resp>(
    pat,
    'POST',
    `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`,
    {
      title: input.title,
      body: input.body,
      head: input.head,
      base: input.base,
      draft: Boolean(input.draft),
    },
  )
  return {
    number: data.number,
    url: data.html_url,
    title: data.title,
    isDraft: Boolean(data.draft),
  }
}

/**
 * Searches assignable users in a repository when no PR number exists yet
 * (e.g. inside the Create PR modal).
 */
export async function fetchRepoReviewerCandidates(
  pat: string,
  owner: string,
  repo: string,
  query: string,
  exclude: string[] = [],
): Promise<ReviewerCandidate[]> {
  const q = query.trim().replace(/^@/, '')
  interface Resp {
    repository: {
      assignableUsers: { nodes: Array<RawReviewerUser | null> }
    } | null
  }
  const data = await graphql<Resp>(
    pat,
    `query RepoReviewerCandidates($owner: String!, $repo: String!, $query: String) {
      repository(owner: $owner, name: $repo) {
        assignableUsers(query: $query, first: 20) {
          nodes { login name avatarUrl }
        }
      }
    }`,
    { owner, repo, query: q || null },
  )
  const assignable = (data.repository?.assignableUsers?.nodes ?? []).filter(
    (u): u is RawReviewerUser => Boolean(u?.login),
  )
  return mergeReviewerCandidates([], assignable, { query: q, exclude })
}

export interface RepoOpenPRRef {
  number: number
  title: string
  headRefName: string
  baseRefName: string
  url: string
}

export interface RepoCreateContext {
  defaultBranch: string
  branches: string[]
  openPRs: RepoOpenPRRef[]
}

/**
 * Fetches repository branches, default branch, and open PRs to power
 * base-branch selection, duplicate-PR detection, and stack hints.
 */
export async function fetchRepoCreateContext(
  pat: string,
  owner: string,
  repo: string,
): Promise<RepoCreateContext> {
  interface Resp {
    repository: {
      defaultBranchRef?: { name: string } | null
      refs?: { nodes: Array<{ name: string } | null> } | null
      pullRequests?: {
        nodes: Array<{
          number: number
          title: string
          headRefName: string
          baseRefName: string
          url: string
        } | null>
      } | null
    } | null
  }
  const data = await graphql<Resp>(
    pat,
    `query RepoCreateContext($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) {
        defaultBranchRef { name }
        refs(refPrefix: "refs/heads/", first: 50, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) {
          nodes { name }
        }
        pullRequests(states: [OPEN], first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes {
            number
            title
            headRefName
            baseRefName
            url
          }
        }
      }
    }`,
    { owner, repo },
  )
  const defaultBranch = data.repository?.defaultBranchRef?.name || 'main'
  const branches = (data.repository?.refs?.nodes ?? [])
    .map((n) => n?.name)
    .filter((n): n is string => Boolean(n))
  const openPRs = (data.repository?.pullRequests?.nodes ?? []).filter(
    (p): p is RepoOpenPRRef => Boolean(p?.headRefName),
  )
  return { defaultBranch, branches, openPRs }
}
