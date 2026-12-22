import { registerSignedAssetUrlsFromHtml } from './assets'
import { httpFetch } from '../http'
import { gitReadBlobs, isTauriRuntime, type GitBlobSpec } from '../native'
import { isGeneratedOrLockfile } from '../readingOrder'
import {
  detectLanguage,
  getGitHubEndpoints,
  getImageMimeType,
  graphql,
  isBinaryFilePath,
  isImageFilePath,
  parseNextLinkUrl,
  type PageInfo,
} from './client'
import {
  fetchRemainingReviewThreads,
  mapReactionGroups,
  mapReviewThreads,
  type RawReactionGroup,
  type RawThreadNode,
} from './comments'
import type {
  CheckRollupState,
  FileChangeStatus,
  FileViewedState,
  GitHubUser,
  PRCommit,
  PRFile,
  PRFileCommit,
  PRIssueComment,
  PRLabel,
  PRMergeableState,
  PRMergeStateStatus,
  PRRequestedReviewer,
  PRReview,
  PRReviewDecision,
  PRReviewState,
  PRStatusCheck,
  PRStatusCheckRollup,
  PullRequestData,
  RepoPermission,
  ReviewThread,
} from '@/types/pr'

const MAX_PR_FILES = 3000
const MAX_COMMIT_PAGES = 10
const MAX_FILE_VIEWED_PAGES = 30

export interface RestPRFile {
  sha?: string
  filename: string
  previous_filename?: string
  status: string
  additions: number
  deletions: number
  patch?: string
}

/**
 * Fetches all changed files for a PR via GitHub REST API, following pagination
 * (`Link: <...>; rel="next"` or incrementing `page`) up to GitHub's 3,000-file cap.
 */
export async function fetchRestPRFiles(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  maxFiles = MAX_PR_FILES,
): Promise<RestPRFile[]> {
  const { restUrl } = getGitHubEndpoints()
  const perPage = 100
  const allFiles: RestPRFile[] = []
  let page = 1
  let nextUrl: string | null =
    `${restUrl}/repos/${owner}/${repo}/pulls/${number}/files?per_page=${perPage}&page=${page}`

  while (nextUrl && allFiles.length < maxFiles) {
    const res = await httpFetch(nextUrl, {
      headers: {
        Authorization: `Bearer ${pat}`,
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'Stroll-Desktop',
      },
    })
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`GitHub REST /files error (${res.status}): ${text}`)
    }

    const batch = (await res.json()) as RestPRFile[]
    if (!Array.isArray(batch) || batch.length === 0) break

    allFiles.push(...batch)
    if (allFiles.length >= maxFiles) break

    const linkHeader = res.headers?.get?.('link') ?? res.headers?.get?.('Link') ?? null
    const linkNext = parseNextLinkUrl(linkHeader)
    if (linkNext) {
      nextUrl = linkNext
    } else if (linkHeader) {
      // Server provided Link header without rel="next" -> last page reached
      nextUrl = null
    } else if (batch.length === perPage) {
      page += 1
      nextUrl = `${restUrl}/repos/${owner}/${repo}/pulls/${number}/files?per_page=${perPage}&page=${page}`
    } else {
      nextUrl = null
    }
  }

  return allFiles.slice(0, maxFiles)
}

/**
 * Fetches a binary/image file from GitHub using the user's PAT and returns
 * an inline `data:<mime>;base64,...` URL so private repositories work seamlessly.
 */
export async function fetchFileBlobDataUrl(
  pat: string,
  owner: string,
  repo: string,
  path: string,
  refOid: string,
  blobSha?: string,
): Promise<string | null> {
  const { restUrl } = getGitHubEndpoints()
  const mime = getImageMimeType(path) ?? 'application/octet-stream'
  const headers = {
    Authorization: `Bearer ${pat}`,
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'Stroll-Desktop',
  }

  // Prefer Git Blobs API when blob SHA is already known (works for files > 1MB too)
  if (blobSha) {
    const blobRes = await httpFetch(
      `${restUrl}/repos/${owner}/${repo}/git/blobs/${encodeURIComponent(blobSha)}`,
      { headers },
    )
    if (blobRes.ok) {
      const blobJson = (await blobRes.json()) as { content?: string; encoding?: string }
      if (blobJson.content && blobJson.encoding === 'base64') {
        const clean = blobJson.content.replace(/\s+/g, '')
        return `data:${mime};base64,${clean}`
      }
    }
  }

  const encodedPath = path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  const contentsRes = await httpFetch(
    `${restUrl}/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(refOid)}`,
    { headers },
  )
  if (!contentsRes.ok) return null

  const contentsJson = (await contentsRes.json()) as {
    content?: string
    encoding?: string
    sha?: string
  }

  if (contentsJson.content && contentsJson.encoding === 'base64') {
    const clean = contentsJson.content.replace(/\s+/g, '')
    return `data:${mime};base64,${clean}`
  }

  // Fallback to git blob endpoint for files > 1MB where /contents omits `content`
  if (contentsJson.sha) {
    const blobRes = await httpFetch(
      `${restUrl}/repos/${owner}/${repo}/git/blobs/${encodeURIComponent(contentsJson.sha)}`,
      { headers },
    )
    if (blobRes.ok) {
      const blobJson = (await blobRes.json()) as { content?: string; encoding?: string }
      if (blobJson.content && blobJson.encoding === 'base64') {
        const clean = blobJson.content.replace(/\s+/g, '')
        return `data:${mime};base64,${clean}`
      }
    }
  }

  return null
}

function mapFileStatus(status: string): FileChangeStatus {
  switch (status.toLowerCase()) {
    case 'added':
      return 'added'
    case 'removed':
    case 'deleted':
      return 'deleted'
    case 'renamed':
      return 'renamed'
    default:
      return 'modified'
  }
}

/**
 * Fetches full base & head blob contents for changed files in batches using GraphQL aliases.
 */
const MAX_BLOB_BATCH_CONCURRENCY = 5

async function fetchFileContentsBatch(
  pat: string,
  owner: string,
  repo: string,
  baseOid: string,
  headOid: string,
  files: RestPRFile[],
): Promise<Map<string, { base: string | null; head: string | null; isBinary: boolean }>> {
  const result = new Map<string, { base: string | null; head: string | null; isBinary: boolean }>()
  const chunkSize = 20
  const chunks: RestPRFile[][] = []
  for (let i = 0; i < files.length; i += chunkSize) {
    chunks.push(files.slice(i, i + chunkSize))
  }

  let nextChunkIndex = 0
  const workerCount = Math.min(MAX_BLOB_BATCH_CONCURRENCY, chunks.length)

  async function runWorker(): Promise<void> {
    while (nextChunkIndex < chunks.length) {
      const chunk = chunks[nextChunkIndex++]!
      const fields: string[] = []

      chunk.forEach((f, idx) => {
        const status = mapFileStatus(f.status)
        if (status !== 'added') {
          const basePath = f.previous_filename ?? f.filename
          const expr = `${baseOid}:${basePath}`.replace(/"/g, '\\"')
          fields.push(`b_${idx}: object(expression: "${expr}") { ... on Blob { text isBinary } }`)
        }
        if (status !== 'deleted') {
          const expr = `${headOid}:${f.filename}`.replace(/"/g, '\\"')
          fields.push(`h_${idx}: object(expression: "${expr}") { ... on Blob { text isBinary } }`)
        }
      })

      if (fields.length === 0) continue

      const query = `
        query FileContents($owner: String!, $repo: String!) {
          repository(owner: $owner, name: $repo) {
            ${fields.join('\n')}
          }
        }
      `

      interface BlobResp {
        repository: Record<string, { text?: string | null; isBinary?: boolean } | null>
      }

      const data = await graphql<BlobResp>(pat, query, { owner, repo })
      chunk.forEach((f, idx) => {
        const baseBlob = data.repository[`b_${idx}`]
        const headBlob = data.repository[`h_${idx}`]
        result.set(f.filename, {
          base: baseBlob?.text ?? null,
          head: headBlob?.text ?? null,
          isBinary: Boolean(baseBlob?.isBinary || headBlob?.isBinary),
        })
      })
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

  return result
}

async function loadFileContentsMap(
  pat: string,
  owner: string,
  repo: string,
  baseOid: string,
  headOid: string,
  blobEligibleFiles: RestPRFile[],
  localRepoPath?: string | null,
): Promise<Map<string, { base: string | null; head: string | null; isBinary: boolean }>> {
  const contentsMap = new Map<
    string,
    { base: string | null; head: string | null; isBinary: boolean }
  >()
  let remainingFiles = blobEligibleFiles

  if (localRepoPath && isTauriRuntime() && blobEligibleFiles.length > 0) {
    const specs: GitBlobSpec[] = []
    const specTargets: Array<{ filename: string; side: 'base' | 'head'; idx: number }> = []

    for (const f of blobEligibleFiles) {
      const status = mapFileStatus(f.status)
      if (status !== 'added') {
        specTargets.push({ filename: f.filename, side: 'base', idx: specs.length })
        specs.push({ oid: baseOid, path: f.previous_filename ?? f.filename })
      }
      if (status !== 'deleted') {
        specTargets.push({ filename: f.filename, side: 'head', idx: specs.length })
        specs.push({ oid: headOid, path: f.filename })
      }
    }

    const localBlobs = await gitReadBlobs(localRepoPath, specs)
    if (localBlobs) {
      const missingFiles = new Set<string>()
      for (const f of blobEligibleFiles) {
        contentsMap.set(f.filename, { base: null, head: null, isBinary: false })
      }
      for (const target of specTargets) {
        const text = localBlobs[target.idx] ?? null
        if (text === null) {
          missingFiles.add(target.filename)
        } else {
          contentsMap.get(target.filename)![target.side] = text
        }
      }
      remainingFiles = blobEligibleFiles.filter((f) => missingFiles.has(f.filename))
    }
  }

  if (remainingFiles.length > 0) {
    const remoteMap = await fetchFileContentsBatch(
      pat,
      owner,
      repo,
      baseOid,
      headOid,
      remainingFiles,
    )
    for (const [k, v] of remoteMap.entries()) {
      contentsMap.set(k, v)
    }
  }

  return contentsMap
}

export interface FileHistoryTarget {
  path: string
  previousPath?: string
}

export interface RawHistoryCommit {
  oid: string
  abbreviatedOid: string
  messageHeadline: string
  messageBody: string
  committedDate: string
  author: { name?: string | null } | null
  parents: { totalCount: number } | null
}

type RawHistoryObject = Record<string, { nodes?: RawHistoryCommit[] | null } | null>

/** Max files per GraphQL request; renamed files cost two history lookups. */
const FILE_HISTORY_CHUNK_SIZE = 20
/** Commits fetched per path. History starts at head, so PR commits come first. */
const FILE_HISTORY_DEPTH = 50

/**
 * Builds a GraphQL query that looks up the commit history of several paths at
 * once, starting from `$headOid`. Paths are passed as variables (`$p0`, `$p1`, …)
 * so they never need escaping inside the query text.
 */
export function buildFileHistoryQuery(targets: FileHistoryTarget[]): {
  query: string
  pathVariables: Record<string, string>
} {
  const pathVariables: Record<string, string> = {}
  const declarations: string[] = []
  const fields: string[] = []

  const addAlias = (alias: string, path: string) => {
    const name = `p${declarations.length}`
    pathVariables[name] = path
    declarations.push(`$${name}: String!`)
    fields.push(
      `${alias}: history(first: ${FILE_HISTORY_DEPTH}, path: $${name}) { nodes { ...FileHistoryCommit } }`,
    )
  }

  targets.forEach((t, idx) => {
    addAlias(`f${idx}`, t.path)
    if (t.previousPath && t.previousPath !== t.path) addAlias(`r${idx}`, t.previousPath)
  })

  const query = `
    query FileCommitHistory($owner: String!, $repo: String!, $headOid: GitObjectID!, ${declarations.join(', ')}) {
      repository(owner: $owner, name: $repo) {
        object(oid: $headOid) {
          ... on Commit {
            ${fields.join('\n            ')}
          }
        }
      }
    }
    fragment FileHistoryCommit on Commit {
      oid
      abbreviatedOid
      messageHeadline
      messageBody
      committedDate
      author { name }
      parents { totalCount }
    }
  `
  return { query, pathVariables }
}

/**
 * Turns raw history results into per-file commit lists. Only commits belonging
 * to the PR are kept (history also walks into the base branch), and each list
 * is deduplicated and sorted newest first.
 */
export function mapFileHistoryResult(
  targets: FileHistoryTarget[],
  commitObject: RawHistoryObject | null,
  prCommitOids: Set<string>,
): Map<string, PRFileCommit[]> {
  const result = new Map<string, PRFileCommit[]>()
  targets.forEach((t, idx) => {
    const raw = [
      ...(commitObject?.[`f${idx}`]?.nodes ?? []),
      ...(commitObject?.[`r${idx}`]?.nodes ?? []),
    ]
    const byOid = new Map<string, PRFileCommit>()
    for (const c of raw) {
      if (!c || !prCommitOids.has(c.oid) || byOid.has(c.oid)) continue
      byOid.set(c.oid, {
        oid: c.oid,
        shortOid: c.abbreviatedOid,
        messageHeadline: c.messageHeadline,
        messageBody: c.messageBody ?? '',
        authorName: c.author?.name ?? 'Unknown',
        committedDate: c.committedDate,
        isMerge: (c.parents?.totalCount ?? 0) > 1,
      })
    }
    result.set(
      t.path,
      [...byOid.values()].sort((a, b) => b.committedDate.localeCompare(a.committedDate)),
    )
  })
  return result
}

/**
 * Finds which PR commits touched each of the given files, using batched
 * GraphQL `history(path:)` lookups from the PR head.
 */
export async function fetchFileCommitHistory(
  pat: string,
  owner: string,
  repo: string,
  headOid: string,
  targets: FileHistoryTarget[],
  prCommitOids: Set<string>,
): Promise<Map<string, PRFileCommit[]>> {
  const result = new Map<string, PRFileCommit[]>()
  for (let i = 0; i < targets.length; i += FILE_HISTORY_CHUNK_SIZE) {
    const chunk = targets.slice(i, i + FILE_HISTORY_CHUNK_SIZE)
    const { query, pathVariables } = buildFileHistoryQuery(chunk)

    interface HistoryResp {
      repository: { object: RawHistoryObject | null } | null
    }

    const data = await graphql<HistoryResp>(pat, query, {
      owner,
      repo,
      headOid,
      ...pathVariables,
    })
    const mapped = mapFileHistoryResult(chunk, data.repository?.object ?? null, prCommitOids)
    for (const [path, commits] of mapped) result.set(path, commits)
  }
  return result
}

interface RawCommitNode {
  commit: {
    oid: string
    abbreviatedOid: string
    messageHeadline: string
    committedDate: string
    author: { name?: string | null } | null
  }
}

interface RawFileViewedNode {
  path: string
  viewerViewedState: FileViewedState
}

async function fetchRemainingFileViewedStates(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  initialCursor: string,
): Promise<RawFileViewedNode[]> {
  const extra: RawFileViewedNode[] = []
  let cursor: string | null = initialCursor
  let pages = 0

  const query = `
    query PullRequestFilesViewedPage($owner: String!, $repo: String!, $number: Int!, $after: String!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          files(first: 100, after: $after) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              path
              viewerViewedState
            }
          }
        }
      }
    }
  `

  while (cursor && pages < MAX_FILE_VIEWED_PAGES) {
    pages += 1
    const resp: {
      repository: {
        pullRequest: {
          files: { pageInfo: PageInfo; nodes: RawFileViewedNode[] }
        } | null
      } | null
    } = await graphql(pat, query, { owner, repo, number, after: cursor })
    const conn = resp.repository?.pullRequest?.files
    if (!conn) break
    extra.push(...conn.nodes)
    cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null
  }

  return extra
}

async function fetchRemainingCommits(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  initialCursor: string,
): Promise<RawCommitNode[]> {
  const extra: RawCommitNode[] = []
  let cursor: string | null = initialCursor
  let pages = 0

  const query = `
    query PullRequestCommitsPage($owner: String!, $repo: String!, $number: Int!, $after: String!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          commits(first: 100, after: $after) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              commit {
                oid
                abbreviatedOid
                messageHeadline
                committedDate
                author {
                  name
                }
              }
            }
          }
        }
      }
    }
  `

  interface CommitsPageResp {
    repository: {
      pullRequest: {
        commits: { pageInfo: PageInfo; nodes: RawCommitNode[] }
      } | null
    } | null
  }

  while (cursor && pages < MAX_COMMIT_PAGES) {
    pages += 1
    const resp: CommitsPageResp = await graphql<CommitsPageResp>(pat, query, {
      owner,
      repo,
      number,
      after: cursor,
    })
    const conn = resp.repository?.pullRequest?.commits
    if (!conn) break
    extra.push(...conn.nodes)
    cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null
  }

  return extra
}

export async function fetchPullRequest(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  localRepoPath?: string | null,
): Promise<PullRequestData> {
  const query = `
    query PullRequestDetails($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        viewerPermission
        pullRequest(number: $number) {
          id
          number
          title
          body
          bodyHTML
          url
          state
          isDraft
          mergeable
          mergeStateStatus
          viewerCanMergeAsAdmin
          reviewDecision
          createdAt
          updatedAt
          baseRefName
          headRefName
          isCrossRepository
          baseRefOid
          headRefOid
          author {
            login
            avatarUrl
          }
          assignees(first: 20) {
            nodes {
              login
              name
              avatarUrl
            }
          }
          labels(first: 20) {
            nodes {
              name
              color
            }
          }
          reviewRequests(first: 20) {
            nodes {
              requestedReviewer {
                __typename
                ... on User {
                  login
                  name
                  avatarUrl
                }
                ... on Team {
                  name
                  slug
                  avatarUrl
                }
              }
            }
          }
          commits(first: 100) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              commit {
                oid
                abbreviatedOid
                messageHeadline
                committedDate
                author {
                  name
                }
              }
            }
          }
          headCommit: commits(last: 1) {
            nodes {
              commit {
                statusCheckRollup {
                  state
                  contexts(first: 50) {
                    nodes {
                      __typename
                      ... on CheckRun {
                        id
                        name
                        status
                        conclusion
                        detailsUrl
                        title
                        isRequired(pullRequestNumber: $number)
                      }
                      ... on StatusContext {
                        id
                        context
                        state
                        targetUrl
                        description
                        isRequired(pullRequestNumber: $number)
                      }
                    }
                  }
                }
              }
            }
          }
          pendingReviews: reviews(first: 20, states: [PENDING]) {
            nodes {
              id
              author {
                login
              }
            }
          }
          reviews(last: 50) {
            nodes {
              id
              state
              body
              bodyHTML
              submittedAt
              commit {
                oid
              }
              author {
                login
                avatarUrl
              }
              reactionGroups {
                content
                viewerHasReacted
                reactors(first: 10) {
                  totalCount
                  nodes {
                    ... on User {
                      login
                    }
                    ... on Bot {
                      login
                    }
                  }
                }
              }
            }
          }
          comments(first: 50) {
            nodes {
              id
              body
              bodyHTML
              createdAt
              author {
                login
                avatarUrl
              }
              reactionGroups {
                content
                viewerHasReacted
                reactors(first: 10) {
                  totalCount
                  nodes {
                    ... on User {
                      login
                    }
                    ... on Bot {
                      login
                    }
                  }
                }
              }
            }
          }
          reviewThreads(first: 100) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              id
              path
              line
              originalLine
              diffSide
              startLine
              originalStartLine
              startDiffSide
              subjectType
              isResolved
              isOutdated
              comments(first: 30) {
                nodes {
                  id
                  body
                  bodyHTML
                  createdAt
                  state
                  diffHunk
                  author {
                    login
                    avatarUrl
                  }
                  reactionGroups {
                    content
                    viewerHasReacted
                    reactors(first: 10) {
                      totalCount
                      nodes {
                        ... on User {
                          login
                        }
                        ... on Bot {
                          login
                        }
                      }
                    }
                  }
                }
              }
            }
          }
          files(first: 100) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              path
              viewerViewedState
            }
          }
        }
      }
    }
  `

  interface RawCheckRun {
    __typename: 'CheckRun'
    id: string
    name: string
    status: string
    conclusion: string | null
    detailsUrl: string | null
    title: string | null
    isRequired?: boolean | null
  }

  interface RawStatusContext {
    __typename: 'StatusContext'
    id: string
    context: string
    state: string
    targetUrl: string | null
    description: string | null
    isRequired?: boolean | null
  }

  interface RawPRResp {
    repository: {
      viewerPermission?: RepoPermission | null
      pullRequest: {
        id: string
        number: number
        title: string
        body: string
        bodyHTML?: string | null
        url: string
        state: 'OPEN' | 'CLOSED' | 'MERGED'
        isDraft: boolean
        mergeable: PRMergeableState
        mergeStateStatus?: PRMergeStateStatus | null
        viewerCanMergeAsAdmin?: boolean | null
        reviewDecision: PRReviewDecision
        createdAt: string
        updatedAt: string
        baseRefName: string
        headRefName: string
        isCrossRepository: boolean | null
        baseRefOid: string
        headRefOid: string
        author: GitHubUser | null
        assignees?: {
          nodes: Array<GitHubUser | null>
        } | null
        labels: {
          nodes: Array<PRLabel | null>
        }
        reviewRequests: {
          nodes: Array<{
            requestedReviewer:
              | { __typename: 'User'; login: string; name?: string | null; avatarUrl: string }
              | { __typename: 'Team'; name: string; slug: string; avatarUrl?: string | null }
              | { __typename: string }
              | null
          } | null>
        }
        commits: {
          pageInfo?: PageInfo
          nodes: RawCommitNode[]
        }
        headCommit: {
          nodes: Array<{
            commit: {
              statusCheckRollup: {
                state: CheckRollupState
                contexts: {
                  nodes: Array<RawCheckRun | RawStatusContext | { __typename: string } | null>
                }
              } | null
            }
          }>
        }
        pendingReviews: {
          nodes: Array<{ id: string; author: { login: string } | null }>
        }
        reviews: {
          nodes: Array<{
            id: string
            state: PRReviewState
            body: string
            bodyHTML?: string | null
            submittedAt: string | null
            commit?: { oid?: string | null } | null
            author: GitHubUser | null
            reactionGroups?: RawReactionGroup[]
          } | null>
        }
        comments: {
          nodes: Array<{
            id: string
            body: string
            bodyHTML?: string | null
            createdAt: string
            author: GitHubUser | null
            reactionGroups?: RawReactionGroup[]
          } | null>
        }
        reviewThreads: {
          pageInfo?: PageInfo
          nodes: RawThreadNode[]
        }
        files?: {
          pageInfo?: PageInfo
          nodes: RawFileViewedNode[]
        }
      } | null
    } | null
  }

  const [prResp, restFiles] = await Promise.all([
    graphql<RawPRResp>(pat, query, { owner, repo, number }),
    fetchRestPRFiles(pat, owner, repo, number),
  ])

  const pr = prResp.repository?.pullRequest
  if (!pr) {
    throw new Error(`Pull Request ${owner}/${repo}#${number} not found`)
  }

  // Avoid fetching full text blobs for binary or generated/lockfiles where unnecessary
  const blobEligibleFiles = restFiles.filter(
    (rf) => !isBinaryFilePath(rf.filename) && !isGeneratedOrLockfile(rf.filename),
  )

  // Overlap GraphQL pagination with hybrid local-first / batched remote blob loading
  const [extraCommits, extraThreads, extraFileViewed, contentsMap] = await Promise.all([
    pr.commits.pageInfo?.hasNextPage && pr.commits.pageInfo.endCursor
      ? fetchRemainingCommits(pat, owner, repo, number, pr.commits.pageInfo.endCursor)
      : Promise.resolve([] as RawCommitNode[]),
    pr.reviewThreads.pageInfo?.hasNextPage && pr.reviewThreads.pageInfo.endCursor
      ? fetchRemainingReviewThreads(pat, owner, repo, number, pr.reviewThreads.pageInfo.endCursor)
      : Promise.resolve([] as RawThreadNode[]),
    pr.files?.pageInfo?.hasNextPage && pr.files.pageInfo.endCursor
      ? fetchRemainingFileViewedStates(pat, owner, repo, number, pr.files.pageInfo.endCursor)
      : Promise.resolve([] as RawFileViewedNode[]),
    loadFileContentsMap(
      pat,
      owner,
      repo,
      pr.baseRefOid,
      pr.headRefOid,
      blobEligibleFiles,
      localRepoPath,
    ),
  ])

  const viewedStateMap = new Map<string, FileViewedState>()
  for (const node of [...(pr.files?.nodes ?? []), ...extraFileViewed]) {
    if (node?.path && node.viewerViewedState) {
      viewedStateMap.set(node.path, node.viewerViewedState)
    }
  }

  const files: PRFile[] = restFiles.map((rf) => {
    const content = contentsMap.get(rf.filename) ?? { base: null, head: null, isBinary: false }
    const status = mapFileStatus(rf.status)
    const patch = rf.patch ?? ''
    const isImage = isImageFilePath(rf.filename)
    const isGenerated = isGeneratedOrLockfile(rf.filename)
    const isPureMove =
      status === 'renamed' && !patch.trim() && rf.additions === 0 && rf.deletions === 0
    const isBinary =
      content.isBinary ||
      isBinaryFilePath(rf.filename) ||
      (!patch.trim() &&
        !isPureMove &&
        !isGenerated &&
        content.base === null &&
        content.head === null &&
        rf.additions === 0 &&
        rf.deletions === 0)

    return {
      path: rf.filename,
      previousPath: rf.previous_filename,
      status,
      additions: rf.additions,
      deletions: rf.deletions,
      sha: rf.sha,
      patch,
      baseContent: content.base,
      headContent: content.head,
      language: detectLanguage(rf.filename),
      isBinary: isBinary || undefined,
      isImage: isImage || undefined,
      isGenerated: isGenerated || undefined,
      viewerViewedState: viewedStateMap.get(rf.filename),
    }
  })

  const allCommitNodes = [...pr.commits.nodes, ...extraCommits]
  const commits: PRCommit[] = allCommitNodes.map((n) => ({
    oid: n.commit.oid,
    shortOid: n.commit.abbreviatedOid,
    messageHeadline: n.commit.messageHeadline,
    authorName: n.commit.author?.name ?? 'Unknown',
    committedDate: n.commit.committedDate,
  }))

  const allThreadNodes = [...pr.reviewThreads.nodes, ...extraThreads]
  const threads: ReviewThread[] = mapReviewThreads(allThreadNodes)

  // Register short-lived signed URLs for private GitHub attachments from bodyHTML
  registerSignedAssetUrlsFromHtml(pr.bodyHTML)
  for (const r of pr.reviews?.nodes ?? []) {
    registerSignedAssetUrlsFromHtml(r?.bodyHTML)
  }
  for (const c of pr.comments?.nodes ?? []) {
    registerSignedAssetUrlsFromHtml(c?.bodyHTML)
  }
  for (const t of allThreadNodes) {
    for (const c of t.comments.nodes) {
      registerSignedAssetUrlsFromHtml(c.bodyHTML)
    }
  }

  const labels: PRLabel[] = (pr.labels?.nodes ?? [])
    .filter((l): l is PRLabel => Boolean(l && l.name))
    .map((l) => ({ name: l.name, color: l.color }))

  const assignees: GitHubUser[] = (pr.assignees?.nodes ?? []).filter((u): u is GitHubUser =>
    Boolean(u?.login),
  )

  const requestedReviewers: PRRequestedReviewer[] = []
  for (const node of pr.reviewRequests?.nodes ?? []) {
    const reviewer = node?.requestedReviewer
    if (!reviewer) continue
    if (reviewer.__typename === 'User' && 'login' in reviewer) {
      requestedReviewers.push({
        type: 'user',
        login: reviewer.login,
        name: reviewer.name ?? null,
        avatarUrl: reviewer.avatarUrl,
      })
    } else if (reviewer.__typename === 'Team' && 'slug' in reviewer) {
      requestedReviewers.push({
        type: 'team',
        login: reviewer.slug,
        name: reviewer.name,
        avatarUrl: reviewer.avatarUrl ?? '',
      })
    }
  }

  const reviews: PRReview[] = (pr.reviews?.nodes ?? [])
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map((r) => ({
      id: r.id,
      author: r.author ?? { login: 'ghost', avatarUrl: '' },
      state: r.state,
      body: r.body ?? '',
      submittedAt: r.submittedAt,
      commitOid: r.commit?.oid ?? null,
      reactions: mapReactionGroups(r.reactionGroups),
    }))

  const issueComments: PRIssueComment[] = (pr.comments?.nodes ?? [])
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => ({
      id: c.id,
      author: c.author ?? { login: 'ghost', avatarUrl: '' },
      body: c.body,
      createdAt: c.createdAt,
      reactions: mapReactionGroups(c.reactionGroups),
    }))

  const rawRollup = pr.headCommit?.nodes?.[0]?.commit?.statusCheckRollup ?? null
  let statusCheckRollup: PRStatusCheckRollup | null = null
  if (rawRollup) {
    const checks: PRStatusCheck[] = []
    for (const ctx of rawRollup.contexts?.nodes ?? []) {
      if (!ctx) continue
      if (ctx.__typename === 'CheckRun' && 'name' in ctx) {
        checks.push({
          id: ctx.id,
          name: ctx.name,
          kind: 'check-run',
          status: ctx.status,
          conclusion: ctx.conclusion,
          url: ctx.detailsUrl,
          description: ctx.title,
          isRequired: Boolean(ctx.isRequired),
        })
      } else if (ctx.__typename === 'StatusContext' && 'context' in ctx) {
        checks.push({
          id: ctx.id,
          name: ctx.context,
          kind: 'status-context',
          status: ctx.state,
          conclusion: ctx.state,
          url: ctx.targetUrl,
          description: ctx.description,
          isRequired: Boolean(ctx.isRequired),
        })
      }
    }
    statusCheckRollup = {
      state: rawRollup.state,
      checks,
    }
  }

  return {
    id: pr.id,
    owner,
    repo,
    number: pr.number,
    title: pr.title,
    body: pr.body,
    url: pr.url,
    state: pr.state,
    isDraft: Boolean(pr.isDraft),
    mergeable: pr.mergeable ?? 'UNKNOWN',
    mergeStateStatus: pr.mergeStateStatus ?? undefined,
    viewerCanMergeAsAdmin: Boolean(pr.viewerCanMergeAsAdmin),
    reviewDecision: pr.reviewDecision ?? null,
    labels,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    author: pr.author ?? { login: 'ghost', avatarUrl: '' },
    baseRefName: pr.baseRefName,
    headRefName: pr.headRefName,
    isCrossRepository: Boolean(pr.isCrossRepository),
    baseRefOid: pr.baseRefOid,
    headRefOid: pr.headRefOid,
    commits,
    files,
    threads,
    requestedReviewers,
    assignees,
    reviews,
    issueComments,
    statusCheckRollup,
    pendingReviewId: pr.pendingReviews?.nodes?.[0]?.id ?? null,
    viewerPermission: prResp.repository?.viewerPermission ?? null,
  }
}

async function hydrateRestFiles(
  pat: string,
  owner: string,
  repo: string,
  baseOid: string,
  headOid: string,
  restFiles: RestPRFile[],
): Promise<PRFile[]> {
  const blobEligible = restFiles.filter(
    (rf) => !isBinaryFilePath(rf.filename) && !isGeneratedOrLockfile(rf.filename),
  )
  const contentsMap =
    blobEligible.length > 0 && baseOid && headOid
      ? await fetchFileContentsBatch(pat, owner, repo, baseOid, headOid, blobEligible)
      : new Map<string, { base: string | null; head: string | null; isBinary: boolean }>()

  return restFiles.map((rf) => {
    const content = contentsMap.get(rf.filename) ?? { base: null, head: null, isBinary: false }
    const status = mapFileStatus(rf.status)
    const patch = rf.patch ?? ''
    const isImage = isImageFilePath(rf.filename)
    const isGenerated = isGeneratedOrLockfile(rf.filename)
    const isPureMove =
      status === 'renamed' && !patch.trim() && rf.additions === 0 && rf.deletions === 0
    const isBinary =
      content.isBinary ||
      isBinaryFilePath(rf.filename) ||
      (!patch.trim() &&
        !isPureMove &&
        !isGenerated &&
        content.base === null &&
        content.head === null &&
        rf.additions === 0 &&
        rf.deletions === 0)

    return {
      path: rf.filename,
      previousPath: rf.previous_filename,
      status,
      additions: rf.additions,
      deletions: rf.deletions,
      sha: rf.sha,
      patch,
      baseContent: content.base,
      headContent: content.head,
      language: detectLanguage(rf.filename),
      isBinary: isBinary || undefined,
      isImage: isImage || undefined,
      isGenerated: isGenerated || undefined,
    }
  })
}

export async function fetchCommitDiffFiles(
  pat: string,
  owner: string,
  repo: string,
  commitOid: string,
): Promise<PRFile[]> {
  const { restUrl } = getGitHubEndpoints()
  const res = await httpFetch(`${restUrl}/repos/${owner}/${repo}/commits/${commitOid}`, {
    headers: {
      Authorization: `Bearer ${pat}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'Stroll-Desktop',
    },
  })
  if (!res.ok) {
    throw new Error(`Failed to fetch commit ${commitOid.slice(0, 7)} (${res.status})`)
  }
  const data = (await res.json()) as {
    parents?: Array<{ sha: string }>
    files?: RestPRFile[]
  }
  const baseOid = data.parents?.[0]?.sha ?? ''
  return hydrateRestFiles(pat, owner, repo, baseOid, commitOid, data.files ?? [])
}

export async function fetchCompareDiffFiles(
  pat: string,
  owner: string,
  repo: string,
  baseOid: string,
  headOid: string,
): Promise<PRFile[]> {
  const { restUrl } = getGitHubEndpoints()
  const res = await httpFetch(
    `${restUrl}/repos/${owner}/${repo}/compare/${encodeURIComponent(baseOid)}...${encodeURIComponent(headOid)}`,
    {
      headers: {
        Authorization: `Bearer ${pat}`,
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'Stroll-Desktop',
      },
    },
  )
  if (!res.ok) {
    throw new Error(`Failed to compare ${baseOid.slice(0, 7)}...${headOid.slice(0, 7)} (${res.status})`)
  }
  const data = (await res.json()) as { files?: RestPRFile[] }
  return hydrateRestFiles(pat, owner, repo, baseOid, headOid, data.files ?? [])
}

export interface PRHeadPulse {
  headRefOid: string
  updatedAt: string
  commentCount: number
  threadCount: number
  checkState?: string | null
  assigneeLogins?: string[]
}

export async function fetchPRHeadPulse(
  pat: string,
  owner: string,
  repo: string,
  number: number,
): Promise<PRHeadPulse | null> {
  const query = `
    query PRHeadPulse($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          headRefOid
          updatedAt
          comments { totalCount }
          reviewThreads { totalCount }
          assignees(first: 20) {
            nodes { login }
          }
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
  `
  const resp = await graphql<{
    repository: {
      pullRequest: {
        headRefOid: string
        updatedAt: string
        comments: { totalCount: number }
        reviewThreads: { totalCount: number }
        assignees?: { nodes?: Array<{ login: string } | null> } | null
        commits?: {
          nodes?: Array<{
            commit?: {
              statusCheckRollup?: { state: string | null } | null
            } | null
          }>
        } | null
      } | null
    } | null
  }>(pat, query, { owner, repo, number })
  const pr = resp.repository?.pullRequest
  if (!pr) return null
  const checkState = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null
  const assigneeLogins = pr.assignees?.nodes
    ?.filter((u): u is { login: string } => Boolean(u?.login))
    .map((u) => u.login)
  return {
    headRefOid: pr.headRefOid,
    updatedAt: pr.updatedAt,
    commentCount: pr.comments.totalCount,
    threadCount: pr.reviewThreads.totalCount,
    checkState,
    ...(assigneeLogins !== undefined ? { assigneeLogins } : {}),
  }
}
