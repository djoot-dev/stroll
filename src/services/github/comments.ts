import { graphql, type PageInfo } from './client'
import type {
  DiffSide,
  GitHubUser,
  PRIssueComment,
  ReactionContent,
  ReactionGroup,
  ReviewComment,
  ReviewEvent,
  ReviewThread,
} from '@/types/pr'

const MAX_THREAD_PAGES = 20

export interface RawReactionGroup {
  content: ReactionContent
  viewerHasReacted: boolean
  reactors: {
    totalCount: number
    nodes?: Array<{ login?: string | null } | null> | null
  }
}

export function mapReactionGroups(groups?: RawReactionGroup[] | null): ReactionGroup[] | undefined {
  if (!groups || groups.length === 0) return undefined
  const mapped = groups
    .filter((g) => g.reactors.totalCount > 0)
    .map((g) => {
      const reactors = (g.reactors.nodes ?? [])
        .map((n) => n?.login)
        .filter((login): login is string => Boolean(login))
      return {
        content: g.content,
        count: g.reactors.totalCount,
        viewerHasReacted: g.viewerHasReacted,
        ...(reactors.length > 0 ? { reactors } : {}),
      }
    })
  return mapped.length > 0 ? mapped : undefined
}

export interface RawThreadNode {
  id: string
  path: string
  subjectType?: 'LINE' | 'FILE' | null
  line: number | null
  originalLine?: number | null
  diffSide: DiffSide | null
  startLine: number | null
  originalStartLine?: number | null
  startDiffSide: DiffSide | null
  isResolved: boolean
  isOutdated: boolean
  comments: {
    nodes: Array<{
      id: string
      body: string
      bodyHTML?: string | null
      createdAt: string
      state: string
      diffHunk?: string | null
      author: GitHubUser | null
      reactionGroups?: RawReactionGroup[]
    }>
  }
}

export function mapReviewThreads(nodes: RawThreadNode[]): ReviewThread[] {
  return nodes.map((t) => {
    const isFile = t.subjectType === 'FILE'
    const isOutdated = Boolean(t.isOutdated || (!isFile && t.line === null))
    return {
      id: t.id,
      path: t.path,
      subjectType: isFile ? ('FILE' as const) : ('LINE' as const),
      line: isFile ? 0 : (t.line ?? t.originalLine ?? 1),
      side: t.diffSide ?? 'RIGHT',
      startLine: t.startLine ?? t.originalStartLine ?? null,
      startSide: t.startDiffSide,
      isResolved: t.isResolved,
      isOutdated,
      diffHunk: t.comments.nodes[0]?.diffHunk ?? null,
      comments: t.comments.nodes.map((c) => ({
        id: c.id,
        body: c.body,
        createdAt: c.createdAt,
        isPending: c.state === 'PENDING',
        author: c.author ?? { login: 'ghost', avatarUrl: '' },
        reactions: mapReactionGroups(c.reactionGroups),
      })),
    }
  })
}

export async function fetchRemainingReviewThreads(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  initialCursor: string,
): Promise<RawThreadNode[]> {
  const extra: RawThreadNode[] = []
  let cursor: string | null = initialCursor
  let pages = 0

  const query = `
    query PullRequestThreadsPage($owner: String!, $repo: String!, $number: Int!, $after: String!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          reviewThreads(first: 100, after: $after) {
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
        }
      }
    }
  `

  interface ThreadsPageResp {
    repository: {
      pullRequest: {
        reviewThreads: { pageInfo: PageInfo; nodes: RawThreadNode[] }
      } | null
    } | null
  }

  while (cursor && pages < MAX_THREAD_PAGES) {
    pages += 1
    const resp: ThreadsPageResp = await graphql<ThreadsPageResp>(pat, query, {
      owner,
      repo,
      number,
      after: cursor,
    })
    const conn = resp.repository?.pullRequest?.reviewThreads
    if (!conn) break
    extra.push(...conn.nodes)
    cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null
  }

  return extra
}

export async function createPendingReview(
  pat: string,
  pullRequestId: string,
): Promise<string> {
  const mutation = `
    mutation CreatePendingReview($pullRequestId: ID!) {
      addPullRequestReview(input: { pullRequestId: $pullRequestId }) {
        pullRequestReview {
          id
        }
      }
    }
  `
  const data = await graphql<{
    addPullRequestReview: { pullRequestReview: { id: string } }
  }>(pat, mutation, { pullRequestId })
  return data.addPullRequestReview.pullRequestReview.id
}

interface AddedReviewThreadPayload {
  thread: { id: string; comments: { nodes: Array<{ id: string }> } }
}

/** IDs of a newly created pending review thread and its first comment. */
export interface AddedReviewThread {
  threadId: string
  /** The thread's opening comment, needed to edit the body before submitting. */
  commentId?: string
}

function toAddedReviewThread(payload: AddedReviewThreadPayload): AddedReviewThread {
  return {
    threadId: payload.thread.id,
    commentId: payload.thread.comments.nodes[0]?.id,
  }
}

export async function addReviewThread(
  pat: string,
  pullRequestId: string,
  pullRequestReviewId: string,
  path: string,
  line: number,
  side: DiffSide,
  body: string,
  startLine?: number,
  startSide?: DiffSide,
): Promise<AddedReviewThread> {
  const isMultiline = startLine !== undefined && startLine !== line
  const mutation = `
    mutation AddReviewThread(
      $pullRequestId: ID!
      $pullRequestReviewId: ID!
      $path: String!
      $line: Int!
      $side: DiffSide!
      ${isMultiline ? '$startLine: Int!\n      $startSide: DiffSide!' : ''}
      $body: String!
    ) {
      addPullRequestReviewThread(
        input: {
          pullRequestId: $pullRequestId
          pullRequestReviewId: $pullRequestReviewId
          path: $path
          line: $line
          side: $side
          ${isMultiline ? 'startLine: $startLine\n          startSide: $startSide' : ''}
          body: $body
        }
      ) {
        thread {
          id
          comments(first: 1) {
            nodes {
              id
            }
          }
        }
      }
    }
  `
  const data = await graphql<{
    addPullRequestReviewThread: AddedReviewThreadPayload
  }>(pat, mutation, {
    pullRequestId,
    pullRequestReviewId,
    path,
    line,
    side,
    ...(isMultiline ? { startLine, startSide: startSide ?? side } : {}),
    body,
  })
  return toAddedReviewThread(data.addPullRequestReviewThread)
}

/** Adds a file-level (not line-anchored) thread to a pending review. */
export async function addFileReviewThread(
  pat: string,
  pullRequestId: string,
  pullRequestReviewId: string,
  path: string,
  body: string,
): Promise<AddedReviewThread> {
  const mutation = `
    mutation AddFileReviewThread(
      $pullRequestId: ID!
      $pullRequestReviewId: ID!
      $path: String!
      $body: String!
    ) {
      addPullRequestReviewThread(
        input: {
          pullRequestId: $pullRequestId
          pullRequestReviewId: $pullRequestReviewId
          path: $path
          subjectType: FILE
          body: $body
        }
      ) {
        thread {
          id
          comments(first: 1) {
            nodes {
              id
            }
          }
        }
      }
    }
  `
  const data = await graphql<{
    addPullRequestReviewThread: AddedReviewThreadPayload
  }>(pat, mutation, { pullRequestId, pullRequestReviewId, path, body })
  return toAddedReviewThread(data.addPullRequestReviewThread)
}

export async function replyToReviewThread(
  pat: string,
  pullRequestReviewThreadId: string,
  body: string,
): Promise<ReviewComment> {
  const mutation = `
    mutation ReplyToReviewThread($threadId: ID!, $body: String!) {
      addPullRequestReviewThreadReply(
        input: { pullRequestReviewThreadId: $threadId, body: $body }
      ) {
        comment {
          id
          body
          createdAt
          author {
            login
            avatarUrl
          }
        }
      }
    }
  `
  const data = await graphql<{
    addPullRequestReviewThreadReply: {
      comment: {
        id: string
        body: string
        createdAt: string
        author: GitHubUser | null
      }
    }
  }>(pat, mutation, { threadId: pullRequestReviewThreadId, body })

  const c = data.addPullRequestReviewThreadReply.comment
  return {
    id: c.id,
    body: c.body,
    createdAt: c.createdAt,
    author: c.author ?? { login: 'ghost', avatarUrl: '' },
  }
}

export async function setReviewThreadResolved(
  pat: string,
  threadId: string,
  resolved: boolean,
): Promise<boolean> {
  const mutation = resolved
    ? `
      mutation ResolveThread($threadId: ID!) {
        resolveReviewThread(input: { threadId: $threadId }) {
          thread { isResolved }
        }
      }
    `
    : `
      mutation UnresolveThread($threadId: ID!) {
        unresolveReviewThread(input: { threadId: $threadId }) {
          thread { isResolved }
        }
      }
    `
  const data = await graphql<Record<string, { thread: { isResolved: boolean } }>>(
    pat,
    mutation,
    { threadId },
  )
  const key = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
  return data[key].thread.isResolved
}

export async function submitReview(
  pat: string,
  pullRequestId: string,
  pullRequestReviewId: string,
  event: ReviewEvent,
  body: string,
): Promise<void> {
  const mutation = `
    mutation SubmitReview(
      $pullRequestId: ID!
      $pullRequestReviewId: ID!
      $event: PullRequestReviewEvent!
      $body: String
    ) {
      submitPullRequestReview(
        input: {
          pullRequestId: $pullRequestId
          pullRequestReviewId: $pullRequestReviewId
          event: $event
          body: $body
        }
      ) {
        pullRequestReview {
          id
          state
        }
      }
    }
  `
  await graphql(pat, mutation, {
    pullRequestId,
    pullRequestReviewId,
    event,
    body,
  })
}

export async function addPRComment(
  pat: string,
  pullRequestId: string,
  body: string,
): Promise<PRIssueComment> {
  const mutation = `
    mutation AddPRComment($subjectId: ID!, $body: String!) {
      addComment(input: { subjectId: $subjectId, body: $body }) {
        commentEdge {
          node {
            id
            body
            createdAt
            author {
              login
              avatarUrl
            }
          }
        }
      }
    }
  `
  const data = await graphql<{
    addComment: {
      commentEdge: {
        node: {
          id: string
          body: string
          createdAt: string
          author: GitHubUser | null
        }
      }
    }
  }>(pat, mutation, { subjectId: pullRequestId, body })

  const node = data.addComment.commentEdge.node
  return {
    id: node.id,
    body: node.body,
    createdAt: node.createdAt,
    author: node.author ?? { login: 'ghost', avatarUrl: '' },
  }
}

export async function updateReviewComment(
  pat: string,
  commentId: string,
  body: string,
): Promise<string> {
  const mutation = `
    mutation UpdateReviewComment($commentId: ID!, $body: String!) {
      updatePullRequestReviewComment(
        input: { pullRequestReviewCommentId: $commentId, body: $body }
      ) {
        pullRequestReviewComment {
          id
          body
        }
      }
    }
  `
  const data = await graphql<{
    updatePullRequestReviewComment: {
      pullRequestReviewComment: { id: string; body: string }
    }
  }>(pat, mutation, { commentId, body })
  return data.updatePullRequestReviewComment.pullRequestReviewComment.body
}

export async function deleteReviewComment(pat: string, commentId: string): Promise<void> {
  const mutation = `
    mutation DeleteReviewComment($commentId: ID!) {
      deletePullRequestReviewComment(input: { id: $commentId }) {
        pullRequestReview {
          id
        }
      }
    }
  `
  await graphql(pat, mutation, { commentId })
}

export async function updateIssueComment(
  pat: string,
  commentId: string,
  body: string,
): Promise<string> {
  const mutation = `
    mutation UpdateIssueComment($commentId: ID!, $body: String!) {
      updateIssueComment(input: { id: $commentId, body: $body }) {
        issueComment {
          id
          body
        }
      }
    }
  `
  const data = await graphql<{
    updateIssueComment: {
      issueComment: { id: string; body: string }
    }
  }>(pat, mutation, { commentId, body })
  return data.updateIssueComment.issueComment.body
}

export async function deleteIssueComment(pat: string, commentId: string): Promise<void> {
  const mutation = `
    mutation DeleteIssueComment($commentId: ID!) {
      deleteIssueComment(input: { id: $commentId }) {
        clientMutationId
      }
    }
  `
  await graphql(pat, mutation, { commentId })
}

export async function toggleReaction(
  pat: string,
  subjectId: string,
  content: ReactionContent,
  add: boolean,
): Promise<void> {
  const mutation = add
    ? `
      mutation AddReaction($subjectId: ID!, $content: ReactionContent!) {
        addReaction(input: { subjectId: $subjectId, content: $content }) {
          subject { id }
        }
      }
    `
    : `
      mutation RemoveReaction($subjectId: ID!, $content: ReactionContent!) {
        removeReaction(input: { subjectId: $subjectId, content: $content }) {
          subject { id }
        }
      }
    `
  await graphql(pat, mutation, { subjectId, content })
}
