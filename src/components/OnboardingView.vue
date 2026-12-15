<script setup lang="ts">
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Code2,
  Compass,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  FolderOpen,
  Globe,
  KeyRound,
  Keyboard,
  Layers,
  ListOrdered,
  Loader2,
  Monitor,
  Moon,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
} from '@lucide/vue'
import { computed, ref } from 'vue'
import { isTauriRuntime, inspectLocalRepo, openExternalUrl, pickLocalDirectory } from '@/services/native'
import { useAuthStore } from '@/stores/auth'
import { useReviewStore } from '@/stores/review'
import {
  useSettingsStore,
  type ExternalEditorPreset,
  type ThemeMode,
} from '@/stores/settings'
import type { TourDirection } from '@/types/pr'

type OnboardingStep = 1 | 2 | 3 | 4

const auth = useAuthStore()
const review = useReviewStore()
const settings = useSettingsStore()

const currentStep = ref<OnboardingStep>(1)

const steps: Array<{ id: OnboardingStep; label: string }> = [
  { id: 1, label: 'Welcome' },
  { id: 2, label: 'Style' },
  { id: 3, label: 'GitHub' },
  { id: 4, label: 'Checkouts' },
]

// Step 1: Feature rundown
const features = [
  {
    icon: ListOrdered,
    title: 'Dependency-Ordered Tours',
    description:
      'Files are grouped and sorted logically—config & types, core logic, UI, then tests—instead of alphabetically.',
    accent: 'bg-sage-soft text-sage-text',
  },
  {
    icon: Code2,
    title: 'Inline Context & Symbol Hover',
    description:
      'Inspect referenced definitions, callers, and surrounding lines without losing your place in the diff.',
    accent: 'bg-terra-soft text-terra-text',
  },
  {
    icon: FolderGit2,
    title: 'Local Checkout Sync',
    description:
      'Check out PR branches in one click, see local status, and jump straight into your editor at the exact line.',
    accent: 'bg-pine-soft text-pine-text',
  },
  {
    icon: Keyboard,
    title: 'Keyboard-First Review',
    description:
      'Glide through steps (n / p), scroll hunks (j / k), and submit reviews without leaving the keyboard.',
    accent: 'bg-ochre-soft text-ochre-text',
  },
]

// Step 2: Theme & Reading Style
const themeOptions: Array<{
  value: ThemeMode
  label: string
  subtitle: string
  icon: typeof Sun
  swatches: [string, string, string]
}> = [
  {
    value: 'light',
    label: 'Warm Parchment',
    subtitle: 'Sunlit cream, sage & pine',
    icon: Sun,
    swatches: ['#f7f1e5', '#245e48', '#c86130'],
  },
  {
    value: 'dark',
    label: 'Deep Pine',
    subtitle: 'Night forest & warm clay',
    icon: Moon,
    swatches: ['#0f1915', '#2d7a5b', '#de7b47'],
  },
  {
    value: 'system',
    label: 'System',
    subtitle: 'Match OS appearance',
    icon: Monitor,
    swatches: ['#f7f1e5', '#0f1915', '#c86130'],
  },
]

const directionOptions: Array<{
  value: TourDirection
  label: string
  subtitle: string
  badge: string
}> = [
  {
    value: 'bottom-up',
    label: 'Bottom-Up',
    subtitle: 'Foundations first: config & types → core logic → UI → tests.',
    badge: 'Recommended',
  },
  {
    value: 'top-down',
    label: 'Top-Down',
    subtitle: 'Entry points first: UI & handlers → core logic → types → tests.',
    badge: 'Context-first',
  },
]

async function selectDirection(direction: TourDirection): Promise<void> {
  await settings.setDefaultTourDirection(direction)
  await review.setTourDirection(direction)
}

// Step 3: GitHub Auth
const tokenInput = ref(auth.pat)
const showToken = ref(false)
const showEnterpriseHost = ref(settings.githubHost !== 'github.com')
const githubHostInput = ref(settings.githubHost)

const createPatUrl = computed(() => {
  const host = settings.githubHost || 'github.com'
  const params = new URLSearchParams({
    description: 'Stroll Desktop',
    scopes: 'repo,read:user',
  })
  return `https://${host}/settings/tokens/new?${params.toString()}`
})

async function handleSignInWithGh(): Promise<void> {
  await settings.setGithubHost(githubHostInput.value)
  githubHostInput.value = settings.githubHost
  const ok = await auth.signInWithGh()
  if (ok) {
    tokenInput.value = auth.pat
  }
}

async function handleSavePat(): Promise<void> {
  const trimmed = tokenInput.value.trim()
  if (!trimmed) return
  await settings.setGithubHost(githubHostInput.value)
  githubHostInput.value = settings.githubHost
  await auth.verifyAndLoadProfile(trimmed)
}

function handleOpenCreatePat(): void {
  void openExternalUrl(createPatUrl.value)
}

// Step 4: Local Checkouts
const pendingRepoName = ref('')
const pendingLocalPath = ref('')
const pathError = ref<string | null>(null)
const isInspectingPath = ref(false)

const linkedRepos = computed(() => Object.entries(review.repoPaths))

const suggestedRepos = computed(() => {
  const seen = new Set<string>()
  const suggestions: string[] = []
  for (const pr of auth.requestedPRs) {
    const key = `${pr.owner}/${pr.repo}`
    if (!review.repoPaths[key] && !seen.has(key)) {
      seen.add(key)
      suggestions.push(key)
    }
  }
  for (const recent of review.recentPRs) {
    const key = `${recent.summary.owner}/${recent.summary.repo}`
    if (!review.repoPaths[key] && !seen.has(key)) {
      seen.add(key)
      suggestions.push(key)
    }
  }
  return suggestions.slice(0, 5)
})

const customEditorInput = ref(settings.externalEditorCustomCommand)

const editorOptions: Array<{ value: ExternalEditorPreset; label: string }> = [
  { value: 'vscode', label: 'VS Code' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'zed', label: 'Zed' },
  { value: 'custom', label: 'Custom' },
]

async function selectEditor(preset: ExternalEditorPreset): Promise<void> {
  await settings.setExternalEditor(preset)
  if (preset !== 'custom') {
    await settings.setLocalEditor(preset)
  }
}

async function saveCustomEditor(): Promise<void> {
  if (settings.externalEditor === 'custom') {
    await settings.setExternalEditorCustomCommand(customEditorInput.value)
  }
}

async function handleBrowseForSuggestion(ownerRepo: string): Promise<void> {
  pathError.value = null
  const selected = await pickLocalDirectory()
  if (!selected) return

  if (isTauriRuntime()) {
    isInspectingPath.value = true
    try {
      const result = await inspectLocalRepo(selected)
      if (result && !result.isGitRepo) {
        pathError.value = 'Selected folder is not a valid Git repository.'
        return
      }
    } finally {
      isInspectingPath.value = false
    }
  }

  await review.linkRepoPath(ownerRepo, selected)
}

async function handleBrowseNewRepo(): Promise<void> {
  pathError.value = null
  pendingRepoName.value = ''
  pendingLocalPath.value = ''

  const selected = await pickLocalDirectory()
  if (!selected) return

  if (isTauriRuntime()) {
    isInspectingPath.value = true
    try {
      const result = await inspectLocalRepo(selected)
      if (result && !result.isGitRepo) {
        pathError.value = 'Selected folder is not a valid Git repository.'
        return
      }
      if (result?.ownerRepo) {
        await review.linkRepoPath(result.ownerRepo, selected)
        return
      }
    } finally {
      isInspectingPath.value = false
    }
  }

  pendingLocalPath.value = selected
}

async function handleConfirmPendingRepo(): Promise<void> {
  const repo = pendingRepoName.value.trim()
  const localPath = pendingLocalPath.value.trim()
  if (!repo || !localPath) return
  await review.linkRepoPath(repo, localPath)
  pendingRepoName.value = ''
  pendingLocalPath.value = ''
  pathError.value = null
}

// Navigation & Completion
function goNext(): void {
  if (currentStep.value < 4) {
    currentStep.value = (currentStep.value + 1) as OnboardingStep
  }
}

function goBack(): void {
  if (currentStep.value > 1) {
    currentStep.value = (currentStep.value - 1) as OnboardingStep
  }
}

async function finishToInbox(): Promise<void> {
  await saveCustomEditor()
  await settings.completeOnboarding()
  review.screen = 'inbox'
}

async function finishToDemo(): Promise<void> {
  await saveCustomEditor()
  await settings.completeOnboarding()
  await review.loadMockPR()
}
</script>

<template>
  <div class="relative flex h-screen flex-col items-center justify-center overflow-y-auto bg-canvas px-4 py-6 text-ink">
    <!-- Ambient sage & terracotta halos -->
    <div class="pointer-events-none fixed h-96 w-96 -translate-x-24 -translate-y-16 rounded-full bg-sage-soft/75 blur-3xl" />
    <div class="pointer-events-none fixed h-64 w-64 translate-x-28 translate-y-24 rounded-full bg-terra-soft/90 blur-3xl" />

    <div
      class="stroll-elevated animate-pop-in relative flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-canvas-subtle"
    >
      <!-- Top Header & Step Indicator -->
      <header class="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-canvas px-6 py-4">
        <div class="flex items-center gap-2.5">
          <img src="/logo.svg" alt="Stroll" class="h-8 w-8 rounded-lg" />
          <div>
            <p class="text-sm font-bold tracking-tight text-ink">Welcome to Stroll</p>
            <p class="text-[11px] text-ink-muted">Step {{ currentStep }} of 4</p>
          </div>
        </div>

        <nav aria-label="Onboarding steps" class="flex items-center gap-1.5">
          <button
            v-for="step in steps"
            :key="step.id"
            type="button"
            :aria-current="currentStep === step.id ? 'step' : undefined"
            class="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors"
            :class="
              currentStep === step.id
                ? 'bg-terra-soft text-terra-text'
                : currentStep > step.id
                  ? 'bg-sage-soft/70 text-sage-text hover:bg-sage-soft'
                  : 'text-ink-faint hover:text-ink-muted'
            "
            @click="currentStep = step.id"
          >
            <span
              class="flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-semibold"
              :class="
                currentStep === step.id
                  ? 'bg-terra text-white'
                  : currentStep > step.id
                    ? 'bg-pine text-white'
                    : 'bg-canvas-elevated text-ink-faint'
              "
            >
              <Check v-if="currentStep > step.id" class="h-2.5 w-2.5" />
              <template v-else>{{ step.id }}</template>
            </span>
            <span class="hidden sm:inline">{{ step.label }}</span>
          </button>
        </nav>

        <button
          type="button"
          class="rounded-lg px-2.5 py-1 text-xs font-medium text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink"
          @click="finishToInbox"
        >
          Skip setup
        </button>
      </header>

      <!-- Step Content -->
      <div class="flex-1 px-6 py-6">
        <!-- STEP 1: Welcome & Feature Rundown -->
        <section v-if="currentStep === 1" class="space-y-5">
          <div class="space-y-1.5">
            <div class="inline-flex items-center gap-1.5 rounded-full bg-sage-soft px-2.5 py-0.5 text-[11px] font-medium text-sage-text">
              <Compass class="h-3 w-3" />
              <span>Guided PR Review</span>
            </div>
            <h1 class="text-xl font-bold tracking-tight text-ink">
              Code review as a guided walk, not a wall of diffs.
            </h1>
            <p class="text-xs leading-relaxed text-ink-muted">
              Stroll turns pull requests into a structured, dependency-aware tour so you always understand
              the foundation before the call sites.
            </p>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <div
              v-for="feat in features"
              :key="feat.title"
              class="rounded-xl border border-border bg-canvas p-3.5 transition-colors"
            >
              <div class="flex items-start gap-3">
                <div
                  class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                  :class="feat.accent"
                >
                  <component :is="feat.icon" class="h-4 w-4" />
                </div>
                <div class="min-w-0 space-y-1">
                  <h2 class="text-xs font-semibold text-ink">{{ feat.title }}</h2>
                  <p class="text-[11px] leading-relaxed text-ink-muted">{{ feat.description }}</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- STEP 2: Appearance & Reading Style -->
        <section v-else-if="currentStep === 2" class="space-y-5">
          <div class="space-y-1">
            <h1 class="text-lg font-bold tracking-tight text-ink">Choose your look & reading style</h1>
            <p class="text-xs text-ink-muted">
              Changes apply live. You can adjust any of these later in Settings.
            </p>
          </div>

          <div class="space-y-2">
            <label class="block text-xs font-semibold text-ink-secondary">Theme</label>
            <div class="grid gap-2.5 sm:grid-cols-3">
              <button
                v-for="opt in themeOptions"
                :key="opt.value"
                type="button"
                class="flex flex-col items-start gap-2 rounded-xl border p-3 text-left transition-all"
                :class="
                  settings.theme === opt.value
                    ? 'border-terra bg-terra-soft/40 ring-1 ring-terra/30'
                    : 'border-border bg-canvas hover:border-border-strong'
                "
                @click="settings.setTheme(opt.value)"
              >
                <div class="flex w-full items-center justify-between">
                  <component
                    :is="opt.icon"
                    class="h-4 w-4"
                    :class="settings.theme === opt.value ? 'text-terra-text' : 'text-ink-muted'"
                  />
                  <div class="flex -space-x-1">
                    <span
                      v-for="(swatch, idx) in opt.swatches"
                      :key="idx"
                      class="h-3 w-3 rounded-full border border-border"
                      :style="{ backgroundColor: swatch }"
                    />
                  </div>
                </div>
                <div>
                  <p class="text-xs font-semibold text-ink">{{ opt.label }}</p>
                  <p class="text-[11px] text-ink-muted">{{ opt.subtitle }}</p>
                </div>
              </button>
            </div>
          </div>

          <div class="space-y-2">
            <label class="flex items-center gap-1.5 text-xs font-semibold text-ink-secondary">
              <Layers class="h-3.5 w-3.5 text-ink-muted" />
              <span>Default Tour Order</span>
            </label>
            <div class="grid gap-2.5 sm:grid-cols-2">
              <button
                v-for="dir in directionOptions"
                :key="dir.value"
                type="button"
                class="flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-all"
                :class="
                  settings.defaultTourDirection === dir.value
                    ? 'border-terra bg-terra-soft/40 ring-1 ring-terra/30'
                    : 'border-border bg-canvas hover:border-border-strong'
                "
                @click="selectDirection(dir.value)"
              >
                <div class="flex w-full items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-ink">{{ dir.label }}</span>
                  <span
                    class="rounded-full px-2 py-0.5 text-[10px] font-medium"
                    :class="
                      settings.defaultTourDirection === dir.value
                        ? 'bg-terra text-white'
                        : 'bg-canvas-elevated text-ink-muted'
                    "
                  >
                    {{ dir.badge }}
                  </span>
                </div>
                <p class="text-[11px] leading-relaxed text-ink-muted">{{ dir.subtitle }}</p>
              </button>
            </div>
          </div>
        </section>

        <!-- STEP 3: Connect GitHub -->
        <section v-else-if="currentStep === 3" class="space-y-4">
          <div class="space-y-1">
            <h1 class="text-lg font-bold tracking-tight text-ink">Connect your GitHub account</h1>
            <p class="text-xs text-ink-muted">
              Fetch pull requests awaiting your review and submit comments directly. Tokens are stored
              locally on your machine.
            </p>
          </div>

          <div
            v-if="auth.isAuthenticated && auth.viewer"
            class="flex items-center justify-between gap-3 rounded-xl border border-pine-border bg-pine-soft px-4 py-3 text-xs text-pine-text"
          >
            <div class="flex items-center gap-2.5">
              <CheckCircle2 class="h-4 w-4 shrink-0" />
              <span>
                Connected as <strong class="font-mono">@{{ auth.viewer.login }}</strong>
                <span v-if="auth.requestedPRs.length > 0" class="opacity-85">
                  · {{ auth.requestedPRs.length }} PR{{ auth.requestedPRs.length === 1 ? '' : 's' }} in inbox
                </span>
              </span>
            </div>
          </div>

          <div v-else class="space-y-3.5">
            <div v-if="isTauriRuntime()">
              <button
                type="button"
                class="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-terra-border bg-terra-soft px-4 py-2.5 text-xs font-semibold text-terra-text transition-colors hover:bg-terra hover:text-white disabled:opacity-50"
                :disabled="auth.isLoading"
                :aria-busy="auth.isLoading"
                @click="handleSignInWithGh"
              >
                <Loader2 v-if="auth.isLoading" class="h-3.5 w-3.5 animate-spin" />
                <Terminal v-else class="h-3.5 w-3.5" />
                <span>Sign in with GitHub CLI (gh auth token)</span>
              </button>

              <div class="mt-3 flex items-center gap-2 text-[10px] uppercase tracking-wider text-ink-faint">
                <span class="h-px flex-1 bg-border-muted" />
                <span>or use a Personal Access Token</span>
                <span class="h-px flex-1 bg-border-muted" />
              </div>
            </div>

            <div class="space-y-2 rounded-xl border border-border bg-canvas p-3.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <label for="onboarding-pat-input" class="text-xs font-medium text-ink-secondary">
                  Personal Access Token
                </label>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 text-[11px] font-medium text-terra-text hover:underline"
                  @click="handleOpenCreatePat"
                >
                  <span>Create token on GitHub (repo, read:user)</span>
                  <ExternalLink class="h-3 w-3" />
                </button>
              </div>

              <div class="flex gap-2">
                <div class="relative flex-1">
                  <input
                    id="onboarding-pat-input"
                    v-model="tokenInput"
                    :type="showToken ? 'text' : 'password'"
                    placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                    class="w-full rounded-xl border border-border bg-canvas-inset py-2 pr-9 pl-3 font-mono text-xs text-ink placeholder-ink-faint focus:border-terra focus:outline-none"
                    @keydown.enter="handleSavePat"
                  />
                  <button
                    type="button"
                    class="absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-faint hover:text-ink"
                    :title="showToken ? 'Hide token' : 'Show token'"
                    :aria-label="showToken ? 'Hide token' : 'Show token'"
                    @click="showToken = !showToken"
                  >
                    <EyeOff v-if="showToken" class="h-3.5 w-3.5" />
                    <Eye v-else class="h-3.5 w-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  class="inline-flex items-center gap-1.5 rounded-xl bg-terra px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-terra-hover disabled:opacity-40"
                  :disabled="!tokenInput.trim() || auth.isLoading"
                  @click="handleSavePat"
                >
                  <Loader2 v-if="auth.isLoading" class="h-3.5 w-3.5 animate-spin" />
                  <KeyRound v-else class="h-3.5 w-3.5" />
                  <span>Connect</span>
                </button>
              </div>

              <div class="pt-1">
                <button
                  type="button"
                  class="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink"
                  @click="showEnterpriseHost = !showEnterpriseHost"
                >
                  <Globe class="h-3 w-3" />
                  <span>{{ showEnterpriseHost ? 'Hide GitHub Enterprise host' : 'Using GitHub Enterprise?' }}</span>
                </button>

                <div v-if="showEnterpriseHost" class="mt-2">
                  <input
                    v-model="githubHostInput"
                    type="text"
                    placeholder="github.company.com"
                    class="w-full rounded-xl border border-border bg-canvas-inset px-3 py-1.5 font-mono text-xs text-ink placeholder-ink-faint focus:border-terra focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div
              v-if="auth.error"
              role="alert"
              class="flex items-start gap-2 rounded-xl border border-crimson-border bg-crimson-soft px-3 py-2 text-xs text-crimson-text"
            >
              <AlertCircle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{{ auth.error }}</span>
            </div>

            <p class="text-[11px] text-ink-faint">
              No token handy? You can skip this step and explore with the interactive Demo PR.
            </p>
          </div>
        </section>

        <!-- STEP 4: Map Local Checkouts -->
        <section v-else class="space-y-4">
          <div class="space-y-1">
            <h1 class="text-lg font-bold tracking-tight text-ink">Map your local checkouts</h1>
            <p class="text-xs leading-relaxed text-ink-muted">
              Linking a local clone unlocks one-click PR branch checkouts, richer symbol hover, and
              <strong class="font-medium text-ink-secondary">Open in Editor</strong> from any diff line.
            </p>
          </div>

          <!-- Smart Suggestions from Inbox / Recent PRs -->
          <div v-if="suggestedRepos.length > 0" class="space-y-2">
            <p class="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
              Detected from your PRs
            </p>
            <div class="space-y-1.5">
              <div
                v-for="repo in suggestedRepos"
                :key="repo"
                class="flex items-center justify-between gap-3 rounded-xl border border-border bg-canvas px-3 py-2"
              >
                <span class="truncate font-mono text-xs font-medium text-ink">{{ repo }}</span>
                <button
                  type="button"
                  class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-terra-border bg-terra-soft px-2.5 py-1 text-[11px] font-semibold text-terra-text transition-colors hover:bg-terra hover:text-white"
                  :disabled="isInspectingPath"
                  @click="handleBrowseForSuggestion(repo)"
                >
                  <FolderOpen class="h-3 w-3" />
                  <span>Link Folder…</span>
                </button>
              </div>
            </div>
          </div>

          <!-- Browse Local Repo (auto-detects owner/repo) -->
          <div class="space-y-2.5 rounded-xl border border-border bg-canvas p-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p class="text-xs font-semibold text-ink">Add a local Git repository</p>
                <p class="text-[11px] text-ink-muted">
                  Pick any cloned folder—Stroll reads its git remote automatically.
                </p>
              </div>
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-canvas-subtle px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:bg-canvas-elevated disabled:opacity-50"
                :disabled="isInspectingPath"
                @click="handleBrowseNewRepo"
              >
                <Loader2 v-if="isInspectingPath" class="h-3.5 w-3.5 animate-spin" />
                <FolderOpen v-else class="h-3.5 w-3.5 text-terra" />
                <span>Browse Local Repo…</span>
              </button>
            </div>

            <!-- Fallback if folder has no detectable GitHub remote -->
            <div
              v-if="pendingLocalPath"
              class="flex flex-wrap items-center gap-2 border-t border-border-muted pt-2.5"
            >
              <input
                v-model="pendingRepoName"
                type="text"
                placeholder="owner/repo"
                class="min-w-[160px] flex-1 rounded-lg border border-border bg-canvas-inset px-2.5 py-1.5 font-mono text-xs text-ink placeholder-ink-faint focus:border-terra focus:outline-none"
                @keydown.enter="handleConfirmPendingRepo"
              />
              <span class="max-w-[200px] truncate font-mono text-[11px] text-ink-muted">
                {{ pendingLocalPath }}
              </span>
              <button
                type="button"
                class="rounded-lg bg-terra px-3 py-1.5 text-xs font-semibold text-white hover:bg-terra-hover disabled:opacity-40"
                :disabled="!pendingRepoName.trim()"
                @click="handleConfirmPendingRepo"
              >
                Link
              </button>
            </div>

            <p v-if="pathError" class="text-[11px] text-crimson-text">
              {{ pathError }}
            </p>
          </div>

          <!-- Linked Repositories List -->
          <div v-if="linkedRepos.length > 0" class="space-y-1.5">
            <p class="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
              Linked ({{ linkedRepos.length }})
            </p>
            <div class="max-h-28 space-y-1.5 overflow-y-auto pr-1">
              <div
                v-for="[ownerRepo, localPath] in linkedRepos"
                :key="ownerRepo"
                class="flex items-center justify-between gap-2 rounded-xl border border-pine-border/60 bg-pine-soft/40 px-3 py-1.5 text-xs"
              >
                <div class="min-w-0 flex-1">
                  <span class="font-mono font-semibold text-ink">{{ ownerRepo }}</span>
                  <span class="mx-1.5 text-ink-faint">→</span>
                  <span class="truncate font-mono text-[11px] text-ink-muted">{{ localPath }}</span>
                </div>
                <button
                  type="button"
                  class="rounded p-1 text-ink-faint transition-colors hover:bg-canvas hover:text-crimson-text"
                  :aria-label="`Unlink ${ownerRepo}`"
                  @click="review.unlinkRepoPath(ownerRepo)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          <!-- Preferred External Editor -->
          <div class="space-y-2 pt-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-medium text-ink-secondary">Preferred Editor</span>
              <div class="inline-flex rounded-xl border border-border bg-canvas p-0.5">
                <button
                  v-for="ed in editorOptions"
                  :key="ed.value"
                  type="button"
                  class="rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors"
                  :class="
                    settings.externalEditor === ed.value
                      ? 'bg-canvas-subtle text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  "
                  @click="selectEditor(ed.value)"
                >
                  {{ ed.label }}
                </button>
              </div>
            </div>

            <div
              v-if="settings.externalEditor === 'custom'"
              class="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-canvas px-3 py-2"
            >
              <label
                for="onboarding-custom-editor"
                class="text-[11px] font-medium text-ink-secondary"
              >
                URI Template
              </label>
              <input
                id="onboarding-custom-editor"
                v-model="customEditorInput"
                type="text"
                placeholder="vscode://file/{file}:{line}"
                class="min-w-[200px] flex-1 rounded-lg border border-border bg-canvas-inset px-2.5 py-1 font-mono text-xs text-ink placeholder-ink-faint focus:border-terra focus:outline-none"
                @blur="saveCustomEditor"
                @keydown.enter.prevent="saveCustomEditor"
              />
              <button
                type="button"
                class="rounded-lg border border-border bg-canvas-subtle px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-canvas-elevated hover:text-ink"
                @click="saveCustomEditor"
              >
                Save
              </button>
            </div>
          </div>
        </section>
      </div>

      <!-- Footer Navigation -->
      <footer class="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-canvas px-6 py-3.5">
        <button
          v-if="currentStep > 1"
          type="button"
          class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-canvas-subtle px-3.5 py-2 text-xs font-medium text-ink transition-colors hover:bg-canvas-elevated"
          @click="goBack"
        >
          <ArrowLeft class="h-3.5 w-3.5" />
          <span>Back</span>
        </button>
        <div v-else />

        <div class="flex items-center gap-2.5">
          <template v-if="currentStep < 4">
            <button
              v-if="currentStep === 3 && !auth.isAuthenticated"
              type="button"
              class="rounded-xl px-3 py-2 text-xs font-medium text-ink-muted transition-colors hover:text-ink"
              @click="goNext"
            >
              Skip for now
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-xl bg-terra px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-terra-hover active:scale-[0.98]"
              @click="goNext"
            >
              <span>Continue</span>
              <ArrowRight class="h-3.5 w-3.5" />
            </button>
          </template>

          <template v-else>
            <button
              v-if="!auth.isAuthenticated"
              type="button"
              class="rounded-xl px-3 py-2 text-xs font-medium text-ink-muted transition-colors hover:text-ink"
              @click="finishToInbox"
            >
              Go to Inbox
            </button>
            <button
              v-if="auth.isAuthenticated"
              type="button"
              class="inline-flex items-center gap-1.5 rounded-xl bg-terra px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-terra-hover active:scale-[0.98]"
              @click="finishToInbox"
            >
              <span>Open PR Inbox</span>
              <ArrowRight class="h-3.5 w-3.5" />
            </button>
            <button
              v-else
              type="button"
              class="inline-flex items-center gap-1.5 rounded-xl bg-terra px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-terra-hover active:scale-[0.98]"
              @click="finishToDemo"
            >
              <Sparkles class="h-3.5 w-3.5" />
              <span>Try Interactive Demo PR</span>
            </button>
          </template>
        </div>
      </footer>
    </div>
  </div>
</template>
