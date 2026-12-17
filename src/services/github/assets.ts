import { getGitHubEndpoints, getGitHubHost, graphql } from './client'
import { httpFetch } from '../http'

const DEFAULT_SIGNED_TTL_MS = 4 * 60 * 1000 // 4 minutes (GitHub JWTs typically live ~5 min)
const EXPIRY_SAFETY_MARGIN_MS = 30 * 1000
const PR_REFRESH_COOLDOWN_MS = 15 * 1000

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

interface CachedSignedUrl {
  url: string
  expiresAt: number
}

const signedAssetCache = new Map<string, CachedSignedUrl>()
const inFlightPRRefreshes = new Map<string, Promise<number>>()
const lastPRRefreshAt = new Map<string, number>()

export interface PRRefreshContext {
  owner: string
  repo: string
  number: number
}

function unescapeHtmlAttr(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

/**
 * Extracts a lowercase UUID from a GitHub asset URL if present.
 * Matches both `user-attachments/assets/<uuid>`, `<owner>/<repo>/assets/<id>/<uuid>`,
 * and `private-user-images.githubusercontent.com/<uid>/<aid>-<uuid>.<ext>`.
 */
export function extractGitHubAssetUuid(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    const match = parsed.pathname.match(UUID_RE)
    return match ? match[0].toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * Normalizes a GitHub user-image URL to a query-free path key (e.g. `/12345/67890.png`)
 * so legacy non-UUID user-images can still be matched against refreshed signed URLs.
 */
function normalizeUserImagePathKey(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (
      parsed.hostname === 'private-user-images.githubusercontent.com' ||
      parsed.hostname === 'user-images.githubusercontent.com'
    ) {
      return `user-image-path:${parsed.pathname}`
    }
    return null
  } catch {
    return null
  }
}

function isAllowedGitHubWebHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'github.com' || lower === getGitHubHost().toLowerCase()
}

/**
 * Returns true if the URL is a GitHub user-uploaded asset (image/video) that in a
 * private repository requires a short-lived signed URL from GitHub's rendered HTML
 * rather than direct Bearer-token fetching.
 */
export function isGitHubAssetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    if (isAllowedGitHubWebHost(parsed.hostname)) {
      if (/^\/user-attachments\/assets\/[A-Za-z0-9-]+\/?$/i.test(parsed.pathname)) {
        return true
      }
      // Legacy repo-scoped attachments: https://github.com/<owner>/<repo>/assets/<userId>/<uuid>
      if (/^\/[^/]+\/[^/]+\/assets\/\d+\/[0-9a-f-]+\/?$/i.test(parsed.pathname)) {
        return true
      }
    }
    return (
      parsed.hostname === 'private-user-images.githubusercontent.com' ||
      parsed.hostname === 'user-images.githubusercontent.com'
    )
  } catch {
    return false
  }
}

function isSignedAssetTargetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    if (host === 'private-user-images.githubusercontent.com') {
      return parsed.searchParams.has('jwt') || parsed.search.length > 1
    }
    if (host === 'objects.githubusercontent.com' || host.endsWith('.s3.amazonaws.com')) {
      return true
    }
    if (host === 'user-images.githubusercontent.com') {
      return true
    }
    return false
  } catch {
    return false
  }
}

function computeSignedUrlExpiry(signedUrl: string, now = Date.now()): number {
  try {
    const parsed = new URL(signedUrl)
    const jwt = parsed.searchParams.get('jwt')
    if (jwt) {
      const parts = jwt.split('.')
      if (parts.length >= 2) {
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
        const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
        const payload = JSON.parse(atob(padded)) as { exp?: number }
        if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
          const expMs = payload.exp * 1000 - EXPIRY_SAFETY_MARGIN_MS
          if (expMs > now) return expMs
        }
      }
    }
  } catch {
    // Fall back to default TTL
  }
  return now + DEFAULT_SIGNED_TTL_MS
}

function cacheSignedEntry(key: string, signedUrl: string, expiresAt: number): void {
  const existing = signedAssetCache.get(key)
  // Prefer private-user-images signed URLs over plain unsigned user-images URLs,
  // or newer expirations when replacing an existing entry.
  if (existing && existing.expiresAt > expiresAt && existing.url.includes('jwt=')) {
    return
  }
  signedAssetCache.set(key, { url: signedUrl, expiresAt })
}

/**
 * Extracts signed GitHub asset URLs from server-rendered GitHub HTML (`bodyHTML` or
 * `POST /markdown` output) and returns a map of lookup keys -> signed URLs.
 */
export function extractSignedAssetUrlsFromHtml(html: string): Map<string, string> {
  const found = new Map<string, string>()
  if (!html) return found

  // 1. Scan <img> / <video> tags that carry both `src` and `data-canonical-src`
  const tagRe = /<(?:img|video|source)\b[^>]*>/gi
  let tagMatch: RegExpExecArray | null
  while ((tagMatch = tagRe.exec(html)) !== null) {
    const tag = tagMatch[0]
    const srcMatch = tag.match(/\bsrc=["']([^"']+)["']/i)
    if (!srcMatch) continue
    const src = unescapeHtmlAttr(srcMatch[1])
    if (!isSignedAssetTargetUrl(src)) continue

    const canonicalMatch = tag.match(/\bdata-canonical-src=["']([^"']+)["']/i)
    if (canonicalMatch) {
      const canonical = unescapeHtmlAttr(canonicalMatch[1])
      found.set(canonical, src)
      const canonicalUuid = extractGitHubAssetUuid(canonical)
      if (canonicalUuid) found.set(`uuid:${canonicalUuid}`, src)
    }

    const srcUuid = extractGitHubAssetUuid(src)
    if (srcUuid) found.set(`uuid:${srcUuid}`, src)
    const pathKey = normalizeUserImagePathKey(src)
    if (pathKey) found.set(pathKey, src)
  }

  // 2. Scan any remaining `src="..."` or `href="..."` pointing to signed private asset hosts
  const attrRe = /\b(?:src|href)=["'](https:\/\/[^"']+)["']/gi
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = attrRe.exec(html)) !== null) {
    const url = unescapeHtmlAttr(attrMatch[1])
    if (!isSignedAssetTargetUrl(url)) continue
    const uuid = extractGitHubAssetUuid(url)
    if (uuid && !found.has(`uuid:${uuid}`)) {
      found.set(`uuid:${uuid}`, url)
    }
    const pathKey = normalizeUserImagePathKey(url)
    if (pathKey && !found.has(pathKey)) {
      found.set(pathKey, url)
    }
  }

  return found
}

/**
 * Parses a GitHub `bodyHTML` string and registers all discovered signed asset URLs
 * in the TTL-aware in-memory cache.
 */
export function registerSignedAssetUrlsFromHtml(
  html: string | null | undefined,
  now = Date.now(),
): number {
  if (!html) return 0
  const extracted = extractSignedAssetUrlsFromHtml(html)
  for (const [key, signedUrl] of extracted.entries()) {
    const expiresAt = computeSignedUrlExpiry(signedUrl, now)
    cacheSignedEntry(key, signedUrl, expiresAt)
  }
  return extracted.size
}

/**
 * Looks up a non-expired signed URL for a GitHub asset URL from the in-memory cache.
 */
export function getCachedSignedAssetUrl(rawUrl: string, now = Date.now()): string | null {
  const candidates: string[] = [rawUrl]
  const uuid = extractGitHubAssetUuid(rawUrl)
  if (uuid) candidates.push(`uuid:${uuid}`)
  const pathKey = normalizeUserImagePathKey(rawUrl)
  if (pathKey) candidates.push(pathKey)

  for (const key of candidates) {
    const entry = signedAssetCache.get(key)
    if (!entry) continue
    if (entry.expiresAt > now) {
      return entry.url
    }
    signedAssetCache.delete(key)
  }
  return null
}

/**
 * Clears all cached signed asset URLs and refresh timestamps (e.g. on sign-out or tests).
 */
export function clearSignedAssetUrlCache(): void {
  signedAssetCache.clear()
  inFlightPRRefreshes.clear()
  lastPRRefreshAt.clear()
}

/**
 * Lightweight GraphQL query that fetches only `bodyHTML` fields for a PR and its
 * conversation items so expired or cache-missed private asset JWTs can be refreshed.
 */
export async function refreshPRSignedAssetUrls(
  pat: string,
  owner: string,
  repo: string,
  number: number,
  options?: { bypassCooldown?: boolean },
): Promise<number> {
  const prKey = `${owner}/${repo}#${number}`
  const existing = inFlightPRRefreshes.get(prKey)
  if (existing) return existing

  const lastAt = lastPRRefreshAt.get(prKey) ?? 0
  if (!options?.bypassCooldown && Date.now() - lastAt < PR_REFRESH_COOLDOWN_MS) {
    return 0
  }

  const task = (async () => {
    try {
      const query = `
        query PullRequestAssetHtml($owner: String!, $repo: String!, $number: Int!) {
          repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
              bodyHTML
              reviews(last: 50) {
                nodes {
                  bodyHTML
                }
              }
              comments(first: 50) {
                nodes {
                  bodyHTML
                }
              }
              reviewThreads(first: 100) {
                nodes {
                  comments(first: 30) {
                    nodes {
                      bodyHTML
                    }
                  }
                }
              }
            }
          }
        }
      `
      interface AssetHtmlResp {
        repository: {
          pullRequest: {
            bodyHTML?: string | null
            reviews?: { nodes?: Array<{ bodyHTML?: string | null } | null> }
            comments?: { nodes?: Array<{ bodyHTML?: string | null } | null> }
            reviewThreads?: {
              nodes?: Array<{
                comments?: { nodes?: Array<{ bodyHTML?: string | null } | null> }
              } | null>
            }
          } | null
        } | null
      }

      const resp = await graphql<AssetHtmlResp>(pat, query, { owner, repo, number })
      const pr = resp.repository?.pullRequest
      if (!pr) return 0

      let count = registerSignedAssetUrlsFromHtml(pr.bodyHTML)
      for (const r of pr.reviews?.nodes ?? []) {
        count += registerSignedAssetUrlsFromHtml(r?.bodyHTML)
      }
      for (const c of pr.comments?.nodes ?? []) {
        count += registerSignedAssetUrlsFromHtml(c?.bodyHTML)
      }
      for (const t of pr.reviewThreads?.nodes ?? []) {
        for (const c of t?.comments?.nodes ?? []) {
          count += registerSignedAssetUrlsFromHtml(c?.bodyHTML)
        }
      }
      lastPRRefreshAt.set(prKey, Date.now())
      return count
    } catch {
      return 0
    } finally {
      inFlightPRRefreshes.delete(prKey)
    }
  })()

  inFlightPRRefreshes.set(prKey, task)
  return task
}

/**
 * Fallback resolver using GitHub's `POST /markdown` API in repository context.
 * Useful for private asset URLs embedded in repo markdown files (e.g. README.md)
 * or comments outside the initial GraphQL page.
 */
async function resolveAssetViaMarkdownApi(
  pat: string,
  rawUrl: string,
  repoContext?: { owner: string; repo: string },
): Promise<string | null> {
  try {
    const { restUrl } = getGitHubEndpoints()
    const res = await httpFetch(`${restUrl}/markdown`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pat}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'Stroll-Desktop',
      },
      body: JSON.stringify({
        text: `![](${rawUrl})`,
        mode: 'gfm',
        ...(repoContext ? { context: `${repoContext.owner}/${repoContext.repo}` } : {}),
      }),
    })
    if (!res.ok) return null
    const html = await res.text()
    registerSignedAssetUrlsFromHtml(html)
    const cached = getCachedSignedAssetUrl(rawUrl)
    if (cached) return cached

    // Fallback: if GitHub rewrote the single image to a signed URL without preserving UUID
    const extracted = extractSignedAssetUrlsFromHtml(html)
    const firstSigned = extracted.values().next().value
    if (firstSigned) {
      const expiresAt = computeSignedUrlExpiry(firstSigned)
      cacheSignedEntry(rawUrl, firstSigned, expiresAt)
      return firstSigned
    }
    return null
  } catch {
    return null
  }
}

/**
 * Resolves a GitHub private asset URL (`user-attachments/assets/...`,
 * `<owner>/<repo>/assets/...`, `private-user-images.githubusercontent.com/...`)
 * to a fresh signed URL using:
 *   1. In-memory signed URL cache (populated from PR `bodyHTML`)
 *   2. Lightweight GraphQL `bodyHTML` refresh for the active PR
 *   3. REST `POST /markdown` fallback (for repo markdown files / unindexed comments)
 */
export async function resolveGitHubAssetUrl(
  pat: string,
  rawUrl: string,
  prContext?: PRRefreshContext | null,
  options?: { forceRefresh?: boolean },
): Promise<string | null> {
  if (!isGitHubAssetUrl(rawUrl)) return null

  if (!options?.forceRefresh) {
    const cached = getCachedSignedAssetUrl(rawUrl)
    if (cached) return cached
  }

  if (prContext) {
    await refreshPRSignedAssetUrls(pat, prContext.owner, prContext.repo, prContext.number, {
      bypassCooldown: Boolean(options?.forceRefresh),
    })
    const afterRefresh = getCachedSignedAssetUrl(rawUrl)
    if (afterRefresh) return afterRefresh
  }

  return resolveAssetViaMarkdownApi(
    pat,
    rawUrl,
    prContext ? { owner: prContext.owner, repo: prContext.repo } : undefined,
  )
}
