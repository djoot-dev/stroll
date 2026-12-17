import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as httpModule from '@/services/http'
import {
  clearSignedAssetUrlCache,
  extractGitHubAssetUuid,
  extractSignedAssetUrlsFromHtml,
  getCachedSignedAssetUrl,
  isGitHubAssetUrl,
  refreshPRSignedAssetUrls,
  registerSignedAssetUrlsFromHtml,
  resolveGitHubAssetUrl,
} from '../github/assets'

function makeJwt(expSeconds: number): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  const payload = btoa(JSON.stringify({ exp: expSeconds }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `${header}.${payload}.sig`
}

describe('GitHub private asset URL resolution', () => {
  beforeEach(() => {
    clearSignedAssetUrlCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearSignedAssetUrlCache()
  })

  it('recognizes modern and legacy GitHub asset URLs', () => {
    expect(
      isGitHubAssetUrl(
        'https://github.com/user-attachments/assets/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      ),
    ).toBe(true)
    expect(
      isGitHubAssetUrl(
        'https://github.com/acme/private-repo/assets/12345/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      ),
    ).toBe(true)
    expect(
      isGitHubAssetUrl('https://private-user-images.githubusercontent.com/123/456.png?jwt=abc'),
    ).toBe(true)
    expect(isGitHubAssetUrl('https://user-images.githubusercontent.com/123/456.png')).toBe(true)

    expect(isGitHubAssetUrl('https://github.com/acme/private-repo/pull/42')).toBe(false)
    expect(isGitHubAssetUrl('https://example.com/user-attachments/assets/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d')).toBe(false)
    expect(isGitHubAssetUrl('http://github.com/user-attachments/assets/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d')).toBe(false)
  })

  it('extracts lowercase UUIDs from GitHub asset and private-user-images URLs', () => {
    expect(
      extractGitHubAssetUuid(
        'https://github.com/user-attachments/assets/1A2B3C4D-5E6F-7A8B-9C0D-1E2F3A4B5C6D',
      ),
    ).toBe('1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d')
    expect(
      extractGitHubAssetUuid(
        'https://private-user-images.githubusercontent.com/71591824/286707243-b6b47ca0-f77c-432a-8c0f-942a9b204b0a.png?jwt=eyJ123',
      ),
    ).toBe('b6b47ca0-f77c-432a-8c0f-942a9b204b0a')
    expect(extractGitHubAssetUuid('https://example.com/no-uuid.png')).toBeNull()
  })

  it('extracts and unescapes signed URLs from GitHub bodyHTML', () => {
    const uuid = 'b6b47ca0-f77c-432a-8c0f-942a9b204b0a'
    const html = `
      <p>
        <a href="https://private-user-images.githubusercontent.com/71591824/286707243-${uuid}.png?jwt=tok123&amp;sig=xyz">
          <img src="https://private-user-images.githubusercontent.com/71591824/286707243-${uuid}.png?jwt=tok123&amp;sig=xyz" alt="Screenshot" />
        </a>
      </p>
    `
    const map = extractSignedAssetUrlsFromHtml(html)
    const expected = `https://private-user-images.githubusercontent.com/71591824/286707243-${uuid}.png?jwt=tok123&sig=xyz`
    expect(map.get(`uuid:${uuid}`)).toBe(expected)

    registerSignedAssetUrlsFromHtml(html)
    expect(
      getCachedSignedAssetUrl(`https://github.com/user-attachments/assets/${uuid}`),
    ).toBe(expected)
    expect(
      getCachedSignedAssetUrl(`https://github.com/acme/private-repo/assets/71591824/${uuid}`),
    ).toBe(expected)
  })

  it('respects JWT exp claim for cache expiration', () => {
    const now = 1_700_000_000_000
    const uuid = '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d'
    const jwt = makeJwt(Math.floor(now / 1000) + 120) // expires in 120s (minus 30s margin => 90s)
    const signedUrl = `https://private-user-images.githubusercontent.com/1/2-${uuid}.png?jwt=${jwt}`

    registerSignedAssetUrlsFromHtml(`<img src="${signedUrl}" />`, now)

    expect(
      getCachedSignedAssetUrl(`https://github.com/user-attachments/assets/${uuid}`, now + 60_000),
    ).toBe(signedUrl)
    expect(
      getCachedSignedAssetUrl(`https://github.com/user-attachments/assets/${uuid}`, now + 95_000),
    ).toBeNull()
  })

  it('refreshes signed URLs via GraphQL bodyHTML and deduplicates concurrent requests', async () => {
    const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const signedUrl = `https://private-user-images.githubusercontent.com/9/10-${uuid}.png?jwt=fresh`
    const fetchMock = vi.spyOn(httpModule, 'httpFetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          repository: {
            pullRequest: {
              bodyHTML: `<img src="${signedUrl}" />`,
              reviews: { nodes: [] },
              comments: { nodes: [] },
              reviewThreads: { nodes: [] },
            },
          },
        },
      }),
    } as Response)

    const [a, b] = await Promise.all([
      refreshPRSignedAssetUrls('ghp_test', 'acme', 'secret', 7),
      refreshPRSignedAssetUrls('ghp_test', 'acme', 'secret', 7),
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a).toBeGreaterThan(0)
    expect(b).toBe(a)
    expect(
      getCachedSignedAssetUrl(`https://github.com/user-attachments/assets/${uuid}`),
    ).toBe(signedUrl)
  })

  it('falls back to REST POST /markdown when asset is not found in PR bodyHTML', async () => {
    const uuid = '11111111-2222-3333-4444-555555555555'
    const rawUrl = `https://github.com/user-attachments/assets/${uuid}`
    const signedUrl = `https://private-user-images.githubusercontent.com/42/99-${uuid}.png?jwt=md_jwt`

    const fetchMock = vi
      .spyOn(httpModule, 'httpFetch')
      // 1st call: GraphQL PR bodyHTML refresh (empty)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            repository: {
              pullRequest: {
                bodyHTML: '<p>No images here</p>',
                reviews: { nodes: [] },
                comments: { nodes: [] },
                reviewThreads: { nodes: [] },
              },
            },
          },
        }),
      } as Response)
      // 2nd call: REST POST /markdown
      .mockResolvedValueOnce({
        ok: true,
        text: async () => `<p><img src="${signedUrl}" /></p>`,
      } as Response)

    const resolved = await resolveGitHubAssetUrl('ghp_test', rawUrl, {
      owner: 'acme',
      repo: 'secret',
      number: 9,
    })

    expect(resolved).toBe(signedUrl)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1][0])).toBe('https://api.github.com/markdown')
  })
})
