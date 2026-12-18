import { invoke } from '@tauri-apps/api/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification'
import { openUrl } from '@tauri-apps/plugin-opener'
import type { LocalEditor, PullRequestData } from '@/types/pr'

export interface RuntimeInfo {
  app_version: string
  os: string
  arch: string
  git_supported: boolean
  ast_supported: boolean
}

export interface ResolveRepoSymbolRequest {
  repoPath: string
  importerPath: string
  symbolName: string
  importSpecifier?: string | null
  /** Repo-relative file known to declare the symbol; skips import-path resolution. */
  targetPath?: string | null
  /** When set, `symbolName` is a member looked up inside this type/enum (e.g. `Status.Active`). */
  container?: string | null
}

export interface CSharpTypeEntry {
  name: string
  namespace: string | null
  path: string
}

export interface ResolvedRepoSymbol {
  name: string
  kind: string
  path: string
  line: number
  language: string
  docComment: string | null
  /** Declaration text (capped on the native side); the UI shows a prefix of it. */
  snippet: string
  /** Line count of the whole declaration. Absent from older native builds. */
  totalLines?: number
}

export interface GitBlameLineRequest {
  repoPath: string
  filePath: string
  line: number
  refOid?: string | null
}

export interface GitBlameInfo {
  commitOid: string
  shortOid: string
  authorName: string
  authorEmail: string
  timestamp: number
  summary: string
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export async function getRuntimeInfo(): Promise<RuntimeInfo | null> {
  if (!isTauriRuntime()) return null
  try {
    return await invoke<RuntimeInfo>('get_runtime_info')
  } catch {
    return null
  }
}

export async function resolveRepoSymbol(
  request: ResolveRepoSymbolRequest,
): Promise<ResolvedRepoSymbol | null> {
  if (!isTauriRuntime()) return null
  try {
    return await invoke<ResolvedRepoSymbol | null>('resolve_repo_symbol', { request })
  } catch {
    return null
  }
}

export async function indexCSharpTypes(repoPath: string): Promise<CSharpTypeEntry[] | null> {
  if (!isTauriRuntime()) return null
  try {
    return await invoke<CSharpTypeEntry[]>('index_csharp_types', { request: { repoPath } })
  } catch {
    return null
  }
}

export async function gitBlameLine(
  request: GitBlameLineRequest,
): Promise<GitBlameInfo | null> {
  if (!isTauriRuntime()) return null
  try {
    return await invoke<GitBlameInfo>('git_blame_line', { request })
  } catch {
    return null
  }
}

export interface GitBlobSpec {
  oid: string
  path: string
}

export async function gitReadBlobs(
  repoPath: string,
  specs: GitBlobSpec[],
): Promise<Array<string | null> | null> {
  if (!isTauriRuntime() || specs.length === 0) return null
  try {
    return await invoke<Array<string | null>>('git_read_blobs', {
      request: { repoPath, specs },
    })
  } catch {
    return null
  }
}

export async function getGhAuthToken(): Promise<{ token: string | null; error: string | null }> {
  if (!isTauriRuntime()) {
    return {
      token: null,
      error: 'GitHub CLI sign-in is only available in the Tauri desktop app.',
    }
  }
  try {
    const token = await invoke<string>('get_gh_auth_token')
    return { token, error: null }
  } catch (err) {
    return {
      token: null,
      error: typeof err === 'string' ? err : err instanceof Error ? err.message : 'Failed to read gh auth token',
    }
  }
}

export async function openFileInEditor(
  repoPath: string,
  filePath: string,
  line: number,
  editor: LocalEditor,
): Promise<void> {
  const safeLine = Math.max(1, Math.floor(line || 1))
  if (isTauriRuntime()) {
    await invoke<void>('open_in_local_editor', {
      repoPath,
      filePath,
      line: safeLine,
      editor,
    })
    return
  }

  const fallbackUrl = buildExternalEditorUrl(editor, '', repoPath, filePath, safeLine)
  if (fallbackUrl && typeof window !== 'undefined') {
    window.open(`${fallbackUrl}:1`, '_blank', 'noopener,noreferrer')
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim()
  if (!trimmed) return

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return
  }

  if (isTauriRuntime()) {
    await openUrl(parsed.toString())
    return
  }

  if (typeof window !== 'undefined') {
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer')
  }
}

/**
 * Builds a URI to open a local file (and optional 1-based line) in an external editor.
 */
export function buildExternalEditorUrl(
  preset: 'vscode' | 'cursor' | 'zed' | 'custom',
  customTemplate: string,
  repoRoot: string,
  relativePath: string,
  line = 1,
): string | null {
  const strippedRoot = repoRoot
    .replace(/^\\\\\?\\UNC\\/i, '\\\\')
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const fullPath = `${strippedRoot}/${cleanRel}`
  const safeLine = Math.max(1, Math.floor(line))

  if (preset === 'custom') {
    const template = customTemplate.trim()
    if (!template) return null
    return template
      .replace(/\{file\}/g, fullPath)
      .replace(/\{line\}/g, String(safeLine))
  }

  const scheme = preset === 'zed' ? 'zed://file' : `${preset}://file`
  const encodedPath = fullPath
    .split('/')
    .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/')
  return `${scheme}${encodedPath.startsWith('/') ? '' : '/'}${encodedPath}:${safeLine}`
}

const ALLOWED_EDITOR_PROTOCOLS = new Set([
  'vscode:',
  'vscode-insiders:',
  'cursor:',
  'zed:',
  'idea:',
  'phpstorm:',
  'webstorm:',
  'pycharm:',
  'goland:',
  'rider:',
  'clion:',
  'rubymine:',
  'sublime:',
  'subl:',
  'atom:',
  'nova:',
])

export async function openInExternalEditor(editorUrl: string): Promise<boolean> {
  const trimmed = editorUrl.trim()
  if (!trimmed) return false

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }

  if (!ALLOWED_EDITOR_PROTOCOLS.has(parsed.protocol)) {
    return false
  }

  if (isTauriRuntime()) {
    await openUrl(parsed.toString())
    return true
  }

  if (typeof window !== 'undefined') {
    window.open(parsed.toString(), '_blank', 'noopener,noreferrer')
    return true
  }
  return false
}

export interface LocalRepoInspection {
  isGitRepo: boolean
  ownerRepo: string | null
}

export async function pickLocalDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) return null
  try {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: 'Select Local Git Repository',
    })
    return typeof selected === 'string' ? selected : null
  } catch {
    return null
  }
}

export async function inspectLocalRepo(path: string): Promise<LocalRepoInspection | null> {
  if (!isTauriRuntime()) return null
  try {
    return await invoke<LocalRepoInspection>('inspect_local_repo', { path })
  } catch {
    return null
  }
}

export async function saveGitHubTokenKeychain(token: string): Promise<void> {
  if (!isTauriRuntime()) return
  await invoke<void>('save_github_token', { token })
}

export async function loadGitHubTokenKeychain(): Promise<string | null> {
  if (!isTauriRuntime()) return null
  return invoke<string | null>('load_github_token')
}

export async function deleteGitHubTokenKeychain(): Promise<void> {
  if (!isTauriRuntime()) return
  await invoke<void>('delete_github_token')
}

export interface LocalRepoStatus {
  /** Current branch, or `null` when HEAD is detached. */
  branch: string | null
  headOid: string | null
  /** Tracked files with uncommitted changes. */
  dirtyFiles: string[]
}

export interface GitCheckoutPRRequest {
  repoPath: string
  expectedOwnerRepo: string
  number: number
  headRefName: string
  isCrossRepository: boolean
}

export interface GitCheckoutPRResult {
  branch: string
  headOid: string
  created: boolean
  fastForwarded: boolean
  localAhead: boolean
}

function nativeErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  return fallback
}

/** Reads branch / HEAD / dirty files of a linked checkout. `null` outside Tauri. */
export async function gitLocalStatus(repoPath: string): Promise<LocalRepoStatus | null> {
  if (!isTauriRuntime()) return null
  try {
    return await invoke<LocalRepoStatus>('git_local_status', { repoPath })
  } catch (err) {
    throw new Error(nativeErrorMessage(err, 'Failed to read local checkout status'))
  }
}

/** Fetches a PR's head and checks it out in the linked checkout. Throws with git's reason on failure. */
export async function gitCheckoutPR(request: GitCheckoutPRRequest): Promise<GitCheckoutPRResult> {
  if (!isTauriRuntime()) {
    throw new Error('Checking out branches is only available in the desktop app.')
  }
  try {
    return await invoke<GitCheckoutPRResult>('git_checkout_pr', { request })
  } catch (err) {
    throw new Error(nativeErrorMessage(err, 'Failed to check out the PR branch'))
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      let granted = await isPermissionGranted()
      if (!granted) {
        const result = await requestPermission()
        granted = result === 'granted'
      }
      return granted
    } catch {
      return false
    }
  }
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  try {
    const result = await Notification.requestPermission()
    return result === 'granted'
  } catch {
    return false
  }
}

export async function sendDesktopNotification(title: string, body: string): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      const granted = await isPermissionGranted()
      if (!granted) return false
      sendNotification({ title, body })
      return true
    } catch {
      return false
    }
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      new Notification(title, { body })
      return true
    } catch {
      return false
    }
  }
  return false
}

/**
 * Copy text to the system clipboard, using `navigator.clipboard` with a
 * `document.execCommand('copy')` fallback for restricted webviews.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

export interface DiskPRCacheKey {
  owner: string
  repo: string
  number: number
}

let diskPRCacheWriteQueue: Promise<void> = Promise.resolve()

/**
 * Persists a full `PullRequestData` payload to Tauri's app cache directory.
 * Writes are serialized to avoid concurrent temp-file collisions.
 * No-ops in browser-only mode.
 */
export async function saveDiskPRCache(data: PullRequestData): Promise<void> {
  if (!isTauriRuntime() || data.isMock) return
  const writeTask = diskPRCacheWriteQueue.then(async () => {
    try {
      await invoke('save_pr_cache', {
        owner: data.owner,
        repo: data.repo,
        number: data.number,
        data,
      })
    } catch {
      // Disk cache persistence is best-effort
    }
  })
  diskPRCacheWriteQueue = writeTask.catch(() => {})
  return writeTask
}

/**
 * Loads a persisted `PullRequestData` payload from Tauri's app cache directory.
 * Returns `null` in browser-only mode or when missing/expired.
 */
export async function loadDiskPRCache(
  owner: string,
  repo: string,
  number: number,
): Promise<PullRequestData | null> {
  if (!isTauriRuntime()) return null
  try {
    const data = await invoke<PullRequestData | null>('load_pr_cache', {
      owner,
      repo,
      number,
    })
    return data ?? null
  } catch {
    return null
  }
}

/**
 * Lists keys (`owner/repo#number`) of PRs currently cached on disk in Tauri.
 * Returns an empty array in browser-only mode.
 */
export async function listDiskPRCacheKeys(): Promise<string[]> {
  if (!isTauriRuntime()) return []
  try {
    const keys = await invoke<DiskPRCacheKey[]>('list_pr_cache_keys')
    return keys.map((k) => `${k.owner}/${k.repo}#${k.number}`)
  } catch {
    return []
  }
}

/**
 * Deletes all persisted PR cache files from Tauri's app cache directory.
 * No-ops in browser-only mode.
 */
export async function clearDiskPRCache(): Promise<void> {
  if (!isTauriRuntime()) return
  try {
    await invoke('clear_pr_cache')
  } catch {
    // Best-effort cleanup
  }
}

export interface LocalCommitInfo {
  oid: string
  shortOid: string
  subject: string
  body: string
}

export interface LocalChangedFile {
  path: string
  status: string
  additions: number
  deletions: number
}

export interface LocalUncommittedFile {
  path: string
  status: string
  staged: boolean
  untracked: boolean
}

export interface LocalPrBranchInfo {
  ownerRepo: string | null
  headBranch: string | null
  defaultBranch: string
  baseBranch: string
  remoteBranches: string[]
  hasUpstream: boolean
  aheadOfUpstream: number
  commits: LocalCommitInfo[]
  changedFiles: LocalChangedFile[]
  uncommittedFiles: LocalUncommittedFile[]
  prTemplate: string | null
  mergeBaseOid: string | null
}

export interface GitCommitResult {
  commitOid: string
  shortOid: string
}

export interface GitPushResult {
  branch: string
  remote: string
}

export async function gitInspectPrBranch(
  repoPath: string,
  baseBranch?: string | null,
): Promise<LocalPrBranchInfo> {
  if (!isTauriRuntime()) {
    throw new Error('Local branch inspection is only available in the Tauri desktop app.')
  }
  return await invoke<LocalPrBranchInfo>('git_inspect_pr_branch', {
    request: { repoPath, baseBranch: baseBranch ?? null },
  })
}

export async function gitStageAndCommit(
  repoPath: string,
  paths: string[],
  message: string,
): Promise<GitCommitResult> {
  if (!isTauriRuntime()) {
    throw new Error('Local git commit is only available in the Tauri desktop app.')
  }
  return await invoke<GitCommitResult>('git_stage_and_commit', {
    request: { repoPath, paths, message },
  })
}

export async function gitPushBranch(
  repoPath: string,
  branch: string,
  setUpstream: boolean,
): Promise<GitPushResult> {
  if (!isTauriRuntime()) {
    throw new Error('Local git push is only available in the Tauri desktop app.')
  }
  return await invoke<GitPushResult>('git_push_branch', {
    request: { repoPath, branch, setUpstream },
  })
}

export interface HunkLineInput {
  id: string
  oldLines: number[]
  newLines: number[]
}

export interface AnalyzeAstEquivalenceRequest {
  path: string
  baseContent: string
  headContent: string
  hunks: HunkLineInput[]
}

export type AstEquivalenceKind = 'none' | 'format_only' | 'import_order'

export interface HunkEquivalenceResult {
  id: string
  kind: AstEquivalenceKind
  reason: string | null
}

export interface AnalyzeAstEquivalenceResponse {
  supported: boolean
  fileMechanicalOnly: boolean
  hunks: HunkEquivalenceResult[]
}

export async function analyzeAstEquivalenceNative(
  request: AnalyzeAstEquivalenceRequest,
): Promise<AnalyzeAstEquivalenceResponse | null> {
  if (!isTauriRuntime()) return null
  try {
    return await invoke<AnalyzeAstEquivalenceResponse>('analyze_ast_equivalence', { request })
  } catch {
    return null
  }
}
