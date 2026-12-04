import { httpFetch } from '../http'

const DEFAULT_GITHUB_HOST = 'github.com'
let configuredGitHubHost = DEFAULT_GITHUB_HOST

export function normalizeGitHubHost(rawHost: string): string {
  const cleaned = rawHost
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase()
  return cleaned || DEFAULT_GITHUB_HOST
}

export function setGitHubHost(host: string): void {
  configuredGitHubHost = normalizeGitHubHost(host)
}

export function getGitHubHost(): string {
  return configuredGitHubHost
}

export function getGitHubEndpoints(host?: string): { graphqlUrl: string; restUrl: string } {
  const normalized = normalizeGitHubHost(host ?? configuredGitHubHost)
  if (normalized === DEFAULT_GITHUB_HOST) {
    return {
      graphqlUrl: 'https://api.github.com/graphql',
      restUrl: 'https://api.github.com',
    }
  }
  return {
    graphqlUrl: `https://${normalized}/api/graphql`,
    restUrl: `https://${normalized}/api/v3`,
  }
}

export interface PageInfo {
  hasNextPage: boolean
  endCursor: string | null
}

interface GraphQLResponse<T> {
  data?: T
  errors?: Array<{ message: string; type?: string }>
}

export async function graphql<T>(
  pat: string,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const { graphqlUrl } = getGitHubEndpoints()
  const res = await httpFetch(graphqlUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${pat}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Stroll-Desktop',
    },
    body: JSON.stringify({ query, variables }),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`GitHub GraphQL error (${res.status}): ${text}`)
  }

  const json = (await res.json()) as GraphQLResponse<T>
  if (json.errors?.length) {
    throw new Error(json.errors.map((e) => e.message).join('; '))
  }
  if (!json.data) {
    throw new Error('GitHub GraphQL returned empty data')
  }
  return json.data
}

export async function restJsonRequest<T>(
  pat: string,
  method: 'POST' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const { restUrl } = getGitHubEndpoints()
  const res = await httpFetch(`${restUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${pat}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'Stroll-Desktop',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`GitHub REST ${method} ${path} failed (${res.status}): ${text}`)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export function parseNextLinkUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null
  const match = linkHeader.match(/<([^>]+)>;\s*rel="next"/i)
  return match ? match[1] : null
}

export function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) {
    binary += String.fromCharCode(b)
  }
  return btoa(binary)
}

export function parsePRUrl(
  rawUrl: string,
  customHost?: string,
): { owner: string; repo: string; number: number } | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null

  const shorthand = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/)
  if (shorthand) {
    return {
      owner: shorthand[1],
      repo: shorthand[2],
      number: Number(shorthand[3]),
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null
  }

  const allowedHosts = new Set<string>([
    DEFAULT_GITHUB_HOST,
    normalizeGitHubHost(customHost ?? configuredGitHubHost),
  ])

  const urlHost = parsed.host.toLowerCase()
  const urlHostname = parsed.hostname.toLowerCase()
  if (!allowedHosts.has(urlHost) && !allowedHosts.has(urlHostname)) {
    return null
  }

  const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/.*)?$/i)
  if (!match) return null
  return {
    owner: match[1],
    repo: match[2],
    number: Number(match[3]),
  }
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  avif: 'image/avif',
  bmp: 'image/bmp',
}

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'avif',
  'bmp',
  'pdf',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'icns',
  'exe',
  'dll',
  'so',
  'dylib',
  'wasm',
  'mp3',
  'mp4',
  'mov',
  'webm',
  'wav',
  'ogg',
  'sqlite',
  'db',
  'jar',
  'class',
  'pyc',
  'o',
  'a',
  'bin',
  'dmg',
  'pkg',
  'apk',
  'ipa',
  'lockb',
  'xls',
  'xlsx',
  'doc',
  'docx',
  'ppt',
  'pptx',
])

export function getImageMimeType(path: string): string | null {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return IMAGE_MIME_TYPES[ext] ?? null
}

export function isImageFilePath(path: string): boolean {
  return getImageMimeType(path) !== null
}

export function isBinaryFilePath(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return BINARY_EXTENSIONS.has(ext)
}

export function detectLanguage(path: string): string {
  const fileName = (path.split('/').pop() ?? path).toLowerCase()
  if (fileName === 'dockerfile' || fileName.startsWith('dockerfile.')) {
    return 'dockerfile'
  }
  if (
    fileName === '.bashrc' ||
    fileName === '.zshrc' ||
    fileName === '.bash_profile' ||
    fileName === '.profile'
  ) {
    return 'shell'
  }

  const ext = fileName.includes('.') ? (fileName.split('.').pop() ?? '') : ''
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    vue: 'vue',
    rs: 'rust',
    py: 'python',
    cs: 'csharp',
    go: 'go',
    java: 'java',
    c: 'cpp',
    h: 'cpp',
    cc: 'cpp',
    cpp: 'cpp',
    cxx: 'cpp',
    hpp: 'cpp',
    hxx: 'cpp',
    hh: 'cpp',
    php: 'php',
    xml: 'xml',
    svg: 'xml',
    plist: 'xml',
    csproj: 'xml',
    props: 'xml',
    targets: 'xml',
    xaml: 'xml',
    resx: 'xml',
    sql: 'sql',
    json: 'json',
    jsonc: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    css: 'css',
    scss: 'scss',
    sass: 'sass',
    html: 'html',
    htm: 'html',
    md: 'markdown',
    markdown: 'markdown',
    toml: 'toml',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    fish: 'shell',
    rb: 'ruby',
    rake: 'ruby',
    gemspec: 'ruby',
    swift: 'swift',
    kt: 'kotlin',
    kts: 'kotlin',
    dockerfile: 'dockerfile',
  }
  return map[ext] ?? 'text'
}
