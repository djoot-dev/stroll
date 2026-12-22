import type { PullRequestData } from '@/types/pr'

const MIGRATION_HEAD = `-- Migration: add webhook_deliveries table for retryable delivery tracking
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id UUID NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_retry
  ON webhook_deliveries (status, next_retry_at)
  WHERE status IN ('pending', 'retrying');`

const TYPES_BASE = `export type WebhookEventType = 'invoice.paid' | 'subscription.updated'

export interface WebhookEndpoint {
  id: string
  url: string
  secret: string
  enabled: boolean
}

export interface WebhookEventPayload {
  id: string
  type: string
  createdAt: string
  data: Record<string, any>
}`

const TYPES_HEAD = `export type WebhookEventType =
  | 'invoice.paid'
  | 'subscription.updated'
  | 'delivery.failed'

export interface WebhookEndpoint {
  readonly id: string
  url: string
  secret: string
  enabled: boolean
  maxRequestsPerMinute: number
}

export type DeliveryStatus = 'pending' | 'retrying' | 'delivered' | 'failed'

export interface RetryPolicy {
  maxAttempts: number
  baseDelayMs: number
  maxDelayMs: number
}

export interface WebhookDeliveryResult {
  deliveryId: string
  status: DeliveryStatus
  attemptCount: number
  nextRetryAt: string | null
  errorMessage?: string
}

export interface WebhookEventPayload {
  readonly id: string
  type: WebhookEventType
  createdAt: string // ISO-8601 UTC timestamp
  data: Record<string, unknown>
}`

const DOCS_BASE = `# Webhook Delivery Guide

Outgoing webhooks are dispatched sequentially using best-effort HTTP POST requests.

## Retry & Rate Limiting

- Failed deliveries are dropped after the first timeout.
- Requests are sent without per-endpoint throttling.
- Payloads include an \`id\` and \`type\` field.

## Delivery Statuses

| Status | Meaning | Retried |
| :--- | :--- | :---: |
| \`delivered\` | Endpoint returned 2xx | No |
| \`dropped\` | Timeout after 5s | No |

## Legacy Signing Note

Earlier versions used an unversioned HMAC header without timestamp validation.

## SDK Example

\`\`\`ts
const endpoint = {
  id: 'ep_123',
  url: 'https://hooks.example.com',
}
\`\`\``

const DOCS_HEAD = `# Webhook Delivery Guide

Outgoing webhooks use an in-memory token bucket rate limiter and persist retryable attempts in Postgres.

## Retry & Rate Limiting

- Failed deliveries retry with exponential backoff and jitter.
- Requests respect each endpoint's \`maxRequestsPerMinute\` limit.
- Payloads include an \`id\` and \`type\` field.
- New \`delivery.failed\` event fires once max attempts are exhausted.

> [!NOTE]
> Tune \`maxRequestsPerMinute\` in the **Webhook Endpoint** settings card.

## Delivery Statuses

| Status | Meaning | Retried |
| :--- | :--- | :---: |
| \`delivered\` | Endpoint returned 2xx | No |
| \`retrying\` | Scheduled via \`nextRetryAt\` | Yes |
| \`failed\` | Exhausted retry budget | No |

## SDK Example

\`\`\`ts
const endpoint = {
  id: 'ep_123',
  url: 'https://hooks.example.com',
  maxRequestsPerMinute: 120,
}
\`\`\``

const RATE_LIMITER_HEAD = `import type { WebhookEndpoint } from '../types/webhook'

interface BucketState {
  tokens: number
  lastRefillMs: number
}

/**
 * Simple in-memory token bucket rate limiter keyed by webhook endpoint ID.
 */
export class EndpointRateLimiter {
  private buckets = new Map<string, BucketState>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  canConsume(endpoint: WebhookEndpoint): boolean {
    const capacity = Math.max(1, endpoint.maxRequestsPerMinute)
    const refillPerMs = capacity / 60_000
    const currentNow = this.now()

    const existing = this.buckets.get(endpoint.id) ?? {
      tokens: capacity,
      lastRefillMs: currentNow,
    }

    const elapsed = Math.max(0, currentNow - existing.lastRefillMs)
    const refilled = Math.min(capacity, existing.tokens + elapsed * refillPerMs)

    if (refilled < 1) {
      this.buckets.set(endpoint.id, { tokens: refilled, lastRefillMs: currentNow })
      return false
    }

    this.buckets.set(endpoint.id, { tokens: refilled - 1, lastRefillMs: currentNow })
    return true
  }

  reset(endpointId: string): void {
    this.buckets.delete(endpointId)
  }
}`

const DISPATCHER_BASE = `import type { WebhookEndpoint, WebhookEventPayload } from '../types/webhook'

export class WebhookDispatcher {
  async dispatch(endpoint: WebhookEndpoint, event: WebhookEventPayload): Promise<boolean> {
    if (!endpoint.enabled) return false

    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Event': event.type,
      },
      body: JSON.stringify(event),
    })

    return res.ok
  }
}`

const DISPATCHER_HEAD = `import type {
  RetryPolicy,
  WebhookDeliveryResult,
  WebhookEndpoint,
  WebhookEventPayload,
} from '../types/webhook'
import { EndpointRateLimiter } from './rateLimiter'

const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
}

export function computeBackoffMs(attempt: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY): number {
  const exp = policy.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1))
  return Math.min(policy.maxDelayMs, exp)
}

export class WebhookDispatcher {
  constructor(
    private readonly rateLimiter: EndpointRateLimiter = new EndpointRateLimiter(),
    private readonly policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  ) {}

  async dispatch(
    endpoint: WebhookEndpoint,
    event: WebhookEventPayload,
    attempt = 1,
  ): Promise<WebhookDeliveryResult> {
    const deliveryId = \`del_\${event.id}_\${attempt}\`
    if (!endpoint.enabled) {
      return { deliveryId, status: 'failed', attemptCount: attempt, nextRetryAt: null }
    }

    if (!this.rateLimiter.canConsume(endpoint)) {
      const delayMs = computeBackoffMs(attempt, this.policy)
      return {
        deliveryId,
        status: 'retrying',
        attemptCount: attempt,
        nextRetryAt: new Date(Date.now() + delayMs).toISOString(),
        errorMessage: 'Rate limit exceeded for endpoint',
      }
    }

    let res: Response
    try {
      res = await fetch(endpoint.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Event': event.type,
          'X-Webhook-Attempt': String(attempt),
        },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(5_000),
      })
    } catch (err) {
      const canRetry = attempt < this.policy.maxAttempts
      return {
        deliveryId,
        status: canRetry ? 'retrying' : 'failed',
        attemptCount: attempt,
        nextRetryAt: canRetry
          ? new Date(Date.now() + computeBackoffMs(attempt, this.policy)).toISOString()
          : null,
        errorMessage: err instanceof Error ? err.message : 'Network error',
      }
    }

    if (res.ok) {
      return { deliveryId, status: 'delivered', attemptCount: attempt, nextRetryAt: null }
    }

    const canRetry = attempt < this.policy.maxAttempts
    return {
      deliveryId,
      status: canRetry ? 'retrying' : 'failed',
      attemptCount: attempt,
      nextRetryAt: canRetry
        ? new Date(Date.now() + computeBackoffMs(attempt, this.policy)).toISOString()
        : null,
      errorMessage: \`HTTP \${res.status}\`,
    }
  }
}`

const DISPATCHER_TEST_HEAD = `import { describe, expect, it } from 'vitest'
import { EndpointRateLimiter } from '../services/rateLimiter'
import { computeBackoffMs, WebhookDispatcher } from '../services/webhookDispatcher'
import type { WebhookEndpoint } from '../types/webhook'

const baseEndpoint: WebhookEndpoint = {
  id: 'ep_1',
  url: 'https://example.com/hook',
  secret: 'sec_123',
  enabled: true,
  maxRequestsPerMinute: 2,
}

describe('WebhookDispatcher', () => {
  it('computes capped exponential backoff', () => {
    expect(computeBackoffMs(1)).toBe(1000)
    expect(computeBackoffMs(3)).toBe(4000)
    expect(computeBackoffMs(10)).toBe(60000)
  })

  it('queues retry when endpoint rate limit is exhausted', async () => {
    let clock = 1_000_000
    const limiter = new EndpointRateLimiter(() => clock)
    const dispatcher = new WebhookDispatcher(limiter)

    expect(limiter.canConsume(baseEndpoint)).toBe(true)
    expect(limiter.canConsume(baseEndpoint)).toBe(true)

    const result = await dispatcher.dispatch(baseEndpoint, {
      id: 'evt_1',
      type: 'invoice.paid',
      createdAt: new Date(clock).toISOString(),
      data: {},
    })

    expect(result.status).toBe('retrying')
    expect(result.nextRetryAt).not.toBeNull()
  })
})`

const SETTINGS_VUE_BASE = `<script setup lang="ts">
import type { WebhookEndpoint } from '../types/webhook'

const props = defineProps<{
  endpoint: WebhookEndpoint
}>()
</script>

<template>
  <div class="rounded border border-slate-700 p-4">
    <h3 class="text-sm font-semibold">{{ props.endpoint.url }}</h3>
    <p class="text-xs text-slate-400">Status: {{ props.endpoint.enabled ? 'Active' : 'Paused' }}</p>
  </div>
</template>`

const SETTINGS_VUE_HEAD = `<script setup lang="ts">
import { ref } from 'vue'
import type { WebhookEndpoint } from '../types/webhook'

const props = defineProps<{
  endpoint: WebhookEndpoint
}>()

const emit = defineEmits<{
  (e: 'update:rateLimit', value: number): void
}>()

const rateLimit = ref(props.endpoint.maxRequestsPerMinute)

function saveLimit() {
  emit('update:rateLimit', Math.max(1, rateLimit.value))
}
</script>

<template>
  <div class="rounded border border-slate-700 p-4 space-y-3">
    <div class="flex items-center justify-between">
      <h3 class="text-sm font-semibold">{{ props.endpoint.url }}</h3>
      <span class="text-xs text-slate-400">
        {{ props.endpoint.enabled ? 'Active' : 'Disabled' }}
      </span>
    </div>
    <label class="flex items-center gap-2 text-xs text-slate-300">
      <span>Max req / min</span>
      <input
        v-model.number="rateLimit"
        type="number"
        min="1"
        class="rate-limit-input w-20 rounded bg-slate-900 px-2 py-1 text-xs"
        @change="saveLimit"
      />
    </label>
  </div>
</template>

<style scoped>
.rate-limit-input {
  --rate-input-border: #334155;
  border: 1px solid var(--rate-input-border);
}
</style>`

export const MOCK_REPO_LABELS: import('@/types/pr').PRLabel[] = [
  { name: 'rate-limiting', color: '0e8a16', description: 'Token bucket & throttling logic' },
  { name: 'webhooks', color: '1d76db', description: 'Webhook delivery and retries' },
  { name: 'database', color: 'd93f0b', description: 'Schema changes and migrations' },
  { name: 'bug', color: 'd73a4a', description: 'Something is not working' },
  { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
  { name: 'performance', color: 'fbca04', description: 'Latency or throughput improvement' },
  { name: 'security', color: 'b60205', description: 'Security-sensitive change' },
  { name: 'documentation', color: '0075ca', description: 'Improvements or additions to docs' },
]

export const MOCK_STACK_CANDIDATES: import('@/services/prStack').PRStackCandidate[] = [
  {
    owner: 'acme-cloud',
    repo: 'webhook-engine',
    number: 185,
    title: 'feat(webhooks): dead-letter queue replay UI',
    url: 'https://github.com/acme-cloud/webhook-engine/pull/185',
    state: 'OPEN',
    isDraft: false,
    baseRefName: 'feat/webhook-rate-limiter',
    headRefName: 'feat/webhook-dlq-ui',
    isCrossRepository: false,
    reviewDecision: 'REVIEW_REQUIRED',
    ciState: 'SUCCESS',
  },
  {
    owner: 'acme-cloud',
    repo: 'webhook-engine',
    number: 186,
    title: 'feat(metrics): delivery latency histograms',
    url: 'https://github.com/acme-cloud/webhook-engine/pull/186',
    state: 'OPEN',
    isDraft: true,
    baseRefName: 'feat/webhook-dlq-ui',
    headRefName: 'feat/webhook-metrics',
    isCrossRepository: false,
    reviewDecision: null,
    ciState: 'PENDING',
  },
]

export const MOCK_PR: PullRequestData = {
  id: 'PR_mock_428',
  owner: 'acme-cloud',
  repo: 'webhook-engine',
  number: 428,
  title: 'feat: add rate-limited webhook dispatcher with exponential retry queue',
  body: `## Summary

Adds per-endpoint token bucket rate limiting, exponential backoff retries, and a \`webhook_deliveries\` table so transient downstream errors don't drop customer events.

### Key Changes
- **Database:** New migration \`004_webhook_deliveries.sql\` with a partial index on \`(status, next_retry_at)\`.
- **Rate Limiter:** Added \`EndpointRateLimiter\` using a per-endpoint token bucket keyed by \`endpoint.id\`.
- **Dispatcher:** Updated \`WebhookDispatcher.dispatch()\` to return a structured \`WebhookDeliveryResult\` with capped backoff via \`computeBackoffMs\`.
- **UI:** Exposed \`maxRequestsPerMinute\` in \`WebhookEndpointCard.vue\`.

### Backoff Formula
\`\`\`ts
const delayMs = computeBackoffMs(attempt, {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
})
\`\`\`

### Rollout Checklist
- [x] Unit tests for backoff cap and rate-limit exhaustion
- [x] Backwards-compatible migration (additive table + index)
- [ ] Verify staging metrics dashboard at [Grafana Webhook Overview](https://github.com/acme-cloud/webhook-engine/wiki/Webhook-Metrics)`,
  url: 'https://github.com/acme-cloud/webhook-engine/pull/428',
  state: 'OPEN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  viewerCanMergeAsAdmin: false,
  reviewDecision: 'REVIEW_REQUIRED',
  labels: [
    { name: 'feature', color: '245e48' },
    { name: 'backend', color: 'c86130' },
    { name: 'webhooks', color: '5f3c78' },
  ],
  createdAt: '2026-11-17T14:20:00Z',
  updatedAt: '2026-11-18T11:30:00Z',
  author: {
    login: 'elena-rostova',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
  },
  baseRefName: 'main',
  headRefName: 'feat/webhook-rate-limiter',
  isCrossRepository: false,
  baseRefOid: 'a1b2c3d',
  headRefOid: 'e4f5a6b',
  isMock: true,
  pendingReviewId: null,
  assignees: [
    {
      login: 'elena-rostova',
      name: 'Elena Rostova',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
    },
    {
      login: 'samira-okafor',
      name: 'Samira Okafor',
      avatarUrl: 'https://avatars.githubusercontent.com/u/4?v=4',
    },
  ],
  requestedReviewers: [
    {
      type: 'user',
      login: 'priya-nair',
      name: 'Priya Nair',
      avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4',
    },
    {
      type: 'team',
      login: 'platform-reliability',
      name: 'Platform Reliability',
      avatarUrl: '',
    },
  ],
  reviews: [
    {
      id: 'review-mock-1',
      author: {
        login: 'marcus-chen',
        avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4',
      },
      state: 'COMMENTED',
      body: 'Overall architecture looks super clean! Left one inline question on `EndpointRateLimiter` memory bounds before approving.',
      submittedAt: '2026-11-18T11:16:00Z',
      reactions: [
        {
          content: 'THUMBS_UP',
          count: 2,
          viewerHasReacted: false,
          reactors: ['elena-rostova', 'samira-okafor'],
        },
      ],
    },
    {
      id: 'review-mock-2',
      author: {
        login: 'samira-okafor',
        avatarUrl: 'https://avatars.githubusercontent.com/u/4?v=4',
      },
      state: 'APPROVED',
      body: 'Migration and partial index look great—tested against a 2M-row staging snapshot and query plan stays under 2ms.',
      submittedAt: '2026-11-18T11:28:00Z',
    },
  ],
  issueComments: [
    {
      id: 'issue-comment-mock-1',
      author: {
        login: 'elena-rostova',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
      },
      body: 'Heads up for reviewers: start with `src/types/webhook.ts` and `db/migrations/004_webhook_deliveries.sql` — Stroll’s bottom-up reading order already puts them first!\n\nHere is a quick recording of the retry backoff in action:\n\nhttps://github.com/user-attachments/assets/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      createdAt: '2026-11-17T14:25:00Z',
      reactions: [
        {
          content: 'ROCKET',
          count: 2,
          viewerHasReacted: true,
          reactors: ['marcus-chen', 'you (demo)'],
        },
        {
          content: 'EYES',
          count: 1,
          viewerHasReacted: false,
          reactors: ['samira-okafor'],
        },
      ],
    },
    {
      id: 'issue-comment-mock-2',
      author: {
        login: 'marcus-chen',
        avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4',
      },
      body: 'Thanks for the context! Once we confirm the bucket map eviction strategy, this looks ready to ship.',
      createdAt: '2026-11-18T11:20:00Z',
    },
  ],
  statusCheckRollup: {
    state: 'PENDING',
    checks: [
      {
        id: 'chk-1',
        name: 'Typecheck & Lint',
        kind: 'check-run',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        url: 'https://github.com/acme-cloud/webhook-engine/actions/runs/1001',
        description: 'vue-tsc and eslint passed',
        isRequired: true,
      },
      {
        id: 'chk-2',
        name: 'Unit Tests (Vitest)',
        kind: 'check-run',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        url: 'https://github.com/acme-cloud/webhook-engine/actions/runs/1002',
        description: '48 passed in 1.4s',
        isRequired: true,
      },
      {
        id: 'chk-3',
        name: 'SQL Migration Dry-Run',
        kind: 'check-run',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        url: 'https://github.com/acme-cloud/webhook-engine/actions/runs/1003',
        description: 'Zero lock-timeout warnings',
      },
      {
        id: 'chk-4',
        name: 'Security & Dependency Audit',
        kind: 'check-run',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        url: 'https://github.com/acme-cloud/webhook-engine/actions/runs/1004',
        description: 'No vulnerabilities found',
      },
      {
        id: 'chk-5',
        name: 'Staging E2E Webhook Replay',
        kind: 'check-run',
        status: 'IN_PROGRESS',
        conclusion: null,
        url: 'https://github.com/acme-cloud/webhook-engine/actions/runs/1005',
        description: 'Running replay suite...',
      },
    ],
  },
  commits: [
    {
      oid: 'c111111',
      shortOid: 'c111111',
      messageHeadline: 'db: add webhook_deliveries migration',
      authorName: 'Elena Rostova',
      committedDate: '2026-11-17T14:10:00Z',
    },
    {
      oid: 'e4f5a6b',
      shortOid: 'e4f5a6b',
      messageHeadline: 'feat: add EndpointRateLimiter and retryable WebhookDispatcher',
      authorName: 'Elena Rostova',
      committedDate: '2026-11-18T09:30:00Z',
    },
  ],
  threads: [
    {
      id: 'thread-mock-1',
      path: 'src/services/rateLimiter.ts',
      line: 16,
      side: 'RIGHT',
      isResolved: false,
      isOutdated: false,
      comments: [
        {
          id: 'comment-mock-1',
          author: {
            login: 'marcus-chen',
            avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4',
          },
          body: 'Should we cap `this.buckets` size or add an LRU eviction if there are thousands of endpoints?',
          createdAt: '2026-11-18T11:15:00Z',
          reactions: [
            {
              content: 'THUMBS_UP',
              count: 2,
              viewerHasReacted: false,
              reactors: ['elena-rostova', 'samira-okafor'],
            },
            {
              content: 'HEART',
              count: 1,
              viewerHasReacted: true,
              reactors: ['you (demo)'],
            },
          ],
        },
      ],
    },
    {
      id: 'thread-mock-outdated',
      path: 'src/legacy/oldDispatcher.ts',
      line: 42,
      side: 'RIGHT',
      isResolved: false,
      isOutdated: true,
      diffHunk: '@@ -39,4 +39,6 @@ export function dispatchLegacy(job: WebhookJob) {\n   return retrySync(job)\n+  // TODO: replace with async queue\n }',
      comments: [
        {
          id: 'comment-mock-outdated-1',
          author: {
            login: 'elena-rostova',
            avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4',
          },
          body: 'Can we remove `oldDispatcher.ts` entirely now that the new queue handles retries?',
          createdAt: '2026-11-18T10:05:00Z',
        },
      ],
    },
    {
      id: 'thread-mock-docs',
      path: 'docs/webhooks.md',
      line: 13,
      side: 'RIGHT',
      isResolved: false,
      isOutdated: false,
      diffHunk: '@@ -7,3 +7,7 @@\n > [!NOTE]\n+> Tune `maxRequestsPerMinute` in the **Webhook Endpoint** settings card.',
      comments: [
        {
          id: 'comment-mock-docs-1',
          author: {
            login: 'samira-okafor',
            avatarUrl: 'https://avatars.githubusercontent.com/u/4?v=4',
          },
          body: 'Should we also mention the default `maxRequestsPerMinute` value here so operators know what to expect?',
          createdAt: '2026-11-18T12:05:00Z',
        },
      ],
    },
  ],
  files: [
    // Intentionally listed in alphabetical order (like GitHub) so the Reading Order Engine visibly reorders them!
    {
      path: 'db/migrations/004_webhook_deliveries.sql',
      status: 'added',
      additions: 16,
      deletions: 0,
      language: 'sql',
      baseContent: null,
      headContent: MIGRATION_HEAD,
      patch: `@@ -0,0 +1,16 @@
+-- Migration: add webhook_deliveries table for retryable delivery tracking
+CREATE TABLE IF NOT EXISTS webhook_deliveries (
+  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
+  endpoint_id UUID NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
+  event_type TEXT NOT NULL,
+  payload JSONB NOT NULL,
+  attempt_count INTEGER NOT NULL DEFAULT 0,
+  next_retry_at TIMESTAMPTZ,
+  status TEXT NOT NULL DEFAULT 'pending',
+  last_error TEXT,
+  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
+);
+
+CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_retry
+  ON webhook_deliveries (status, next_retry_at)
+  WHERE status IN ('pending', 'retrying');`,
    },
    {
      path: 'src/components/WebhookEndpointCard.vue',
      status: 'modified',
      additions: 35,
      deletions: 3,
      language: 'vue',
      baseContent: SETTINGS_VUE_BASE,
      headContent: SETTINGS_VUE_HEAD,
      patch: `@@ -1,14 +1,46 @@
 <script setup lang="ts">
+import { ref } from 'vue'
 import type { WebhookEndpoint } from '../types/webhook'
 
 const props = defineProps<{
   endpoint: WebhookEndpoint
 }>()
+
+const emit = defineEmits<{
+  (e: 'update:rateLimit', value: number): void
+}>()
+
+const rateLimit = ref(props.endpoint.maxRequestsPerMinute)
+
+function saveLimit() {
+  emit('update:rateLimit', Math.max(1, rateLimit.value))
+}
 </script>
 
 <template>
-  <div class="rounded border border-slate-700 p-4">
-    <h3 class="text-sm font-semibold">{{ props.endpoint.url }}</h3>
-    <p class="text-xs text-slate-400">Status: {{ props.endpoint.enabled ? 'Active' : 'Paused' }}</p>
+  <div class="rounded border border-slate-700 p-4 space-y-3">
+    <div class="flex items-center justify-between">
+      <h3 class="text-sm font-semibold">{{ props.endpoint.url }}</h3>
+      <span class="text-xs text-slate-400">
+        {{ props.endpoint.enabled ? 'Active' : 'Disabled' }}
+      </span>
+    </div>
+    <label class="flex items-center gap-2 text-xs text-slate-300">
+      <span>Max req / min</span>
+      <input
+        v-model.number="rateLimit"
+        type="number"
+        min="1"
+        class="rate-limit-input w-20 rounded bg-slate-900 px-2 py-1 text-xs"
+        @change="saveLimit"
+      />
+    </label>
   </div>
 </template>
+
+<style scoped>
+.rate-limit-input {
+  --rate-input-border: #334155;
+  border: 1px solid var(--rate-input-border);
+}
+</style>`,
    },
    {
      path: 'src/services/rateLimiter.ts',
      status: 'added',
      additions: 41,
      deletions: 0,
      language: 'typescript',
      baseContent: null,
      headContent: RATE_LIMITER_HEAD,
      patch: `@@ -0,0 +1,41 @@
+import type { WebhookEndpoint } from '../types/webhook'
+
+interface BucketState {
+  tokens: number
+  lastRefillMs: number
+}
+
+/**
+ * Simple in-memory token bucket rate limiter keyed by webhook endpoint ID.
+ */
+export class EndpointRateLimiter {
+  private buckets = new Map<string, BucketState>()
+
+  constructor(private readonly now: () => number = () => Date.now()) {}
+
+  canConsume(endpoint: WebhookEndpoint): boolean {
+    const capacity = Math.max(1, endpoint.maxRequestsPerMinute)
+    const refillPerMs = capacity / 60_000
+    const currentNow = this.now()
+
+    const existing = this.buckets.get(endpoint.id) ?? {
+      tokens: capacity,
+      lastRefillMs: currentNow,
+    }
+
+    const elapsed = Math.max(0, currentNow - existing.lastRefillMs)
+    const refilled = Math.min(capacity, existing.tokens + elapsed * refillPerMs)
+
+    if (refilled < 1) {
+      this.buckets.set(endpoint.id, { tokens: refilled, lastRefillMs: currentNow })
+      return false
+    }
+
+    this.buckets.set(endpoint.id, { tokens: refilled - 1, lastRefillMs: currentNow })
+    return true
+  }
+
+  reset(endpointId: string): void {
+    this.buckets.delete(endpointId)
+  }
+}`,
    },
    {
      path: 'src/services/webhookDispatcher.ts',
      status: 'modified',
      additions: 81,
      deletions: 12,
      language: 'typescript',
      baseContent: DISPATCHER_BASE,
      headContent: DISPATCHER_HEAD,
      patch: `@@ -1,18 +1,87 @@
-import type { WebhookEndpoint, WebhookEventPayload } from '../types/webhook'
+import type {
+  RetryPolicy,
+  WebhookDeliveryResult,
+  WebhookEndpoint,
+  WebhookEventPayload,
+} from '../types/webhook'
+import { EndpointRateLimiter } from './rateLimiter'
+
+const DEFAULT_RETRY_POLICY: RetryPolicy = {
+  maxAttempts: 5,
+  baseDelayMs: 1_000,
+  maxDelayMs: 60_000,
+}
+
+export function computeBackoffMs(attempt: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY): number {
+  const exp = policy.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1))
+  return Math.min(policy.maxDelayMs, exp)
+}
 
 export class WebhookDispatcher {
-  async dispatch(endpoint: WebhookEndpoint, event: WebhookEventPayload): Promise<boolean> {
-    if (!endpoint.enabled) return false
+  constructor(
+    private readonly rateLimiter: EndpointRateLimiter = new EndpointRateLimiter(),
+    private readonly policy: RetryPolicy = DEFAULT_RETRY_POLICY,
+  ) {}
+
+  async dispatch(
+    endpoint: WebhookEndpoint,
+    event: WebhookEventPayload,
+    attempt = 1,
+  ): Promise<WebhookDeliveryResult> {
+    const deliveryId = \`del_\${event.id}_\${attempt}\`
+    if (!endpoint.enabled) {
+      return { deliveryId, status: 'failed', attemptCount: attempt, nextRetryAt: null }
+    }
+
+    if (!this.rateLimiter.canConsume(endpoint)) {
+      const delayMs = computeBackoffMs(attempt, this.policy)
+      return {
+        deliveryId,
+        status: 'retrying',
+        attemptCount: attempt,
+        nextRetryAt: new Date(Date.now() + delayMs).toISOString(),
+        errorMessage: 'Rate limit exceeded for endpoint',
+      }
+    }
 
-    const res = await fetch(endpoint.url, {
-      method: 'POST',
-      headers: {
-        'Content-Type': 'application/json',
-        'X-Webhook-Event': event.type,
-      },
-      body: JSON.stringify(event),
-    })
+    let res: Response
+    try {
+      res = await fetch(endpoint.url, {
+        method: 'POST',
+        headers: {
+          'Content-Type': 'application/json',
+          'X-Webhook-Event': event.type,
+          'X-Webhook-Attempt': String(attempt),
+        },
+        body: JSON.stringify(event),
+        signal: AbortSignal.timeout(5_000),
+      })
+    } catch (err) {
+      const canRetry = attempt < this.policy.maxAttempts
+      return {
+        deliveryId,
+        status: canRetry ? 'retrying' : 'failed',
+        attemptCount: attempt,
+        nextRetryAt: canRetry
+          ? new Date(Date.now() + computeBackoffMs(attempt, this.policy)).toISOString()
+          : null,
+        errorMessage: err instanceof Error ? err.message : 'Network error',
+      }
+    }
 
-    return res.ok
+    if (res.ok) {
+      return { deliveryId, status: 'delivered', attemptCount: attempt, nextRetryAt: null }
+    }
+
+    const canRetry = attempt < this.policy.maxAttempts
+    return {
+      deliveryId,
+      status: canRetry ? 'retrying' : 'failed',
+      attemptCount: attempt,
+      nextRetryAt: canRetry
+        ? new Date(Date.now() + computeBackoffMs(attempt, this.policy)).toISOString()
+        : null,
+      errorMessage: \`HTTP \${res.status}\`,
+    }
   }
 }`,
    },
    {
      path: 'src/tests/webhookDispatcher.test.ts',
      status: 'added',
      additions: 39,
      deletions: 0,
      language: 'typescript',
      baseContent: null,
      headContent: DISPATCHER_TEST_HEAD,
      patch: `@@ -0,0 +1,39 @@
+import { describe, expect, it } from 'vitest'
+import { EndpointRateLimiter } from '../services/rateLimiter'
+import { computeBackoffMs, WebhookDispatcher } from '../services/webhookDispatcher'
+import type { WebhookEndpoint } from '../types/webhook'
+
+const baseEndpoint: WebhookEndpoint = {
+  id: 'ep_1',
+  url: 'https://example.com/hook',
+  secret: 'sec_123',
+  enabled: true,
+  maxRequestsPerMinute: 2,
+}
+
+describe('WebhookDispatcher', () => {
+  it('computes capped exponential backoff', () => {
+    expect(computeBackoffMs(1)).toBe(1000)
+    expect(computeBackoffMs(3)).toBe(4000)
+    expect(computeBackoffMs(10)).toBe(60000)
+  })
+
+  it('queues retry when endpoint rate limit is exhausted', async () => {
+    let clock = 1_000_000
+    const limiter = new EndpointRateLimiter(() => clock)
+    const dispatcher = new WebhookDispatcher(limiter)
+
+    expect(limiter.canConsume(baseEndpoint)).toBe(true)
+    expect(limiter.canConsume(baseEndpoint)).toBe(true)
+
+    const result = await dispatcher.dispatch(baseEndpoint, {
+      id: 'evt_1',
+      type: 'invoice.paid',
+      createdAt: new Date(clock).toISOString(),
+      data: {},
+    })
+
+    expect(result.status).toBe('retrying')
+    expect(result.nextRetryAt).not.toBeNull()
+  })
+})`,
    },
    {
      path: 'src/types/webhook.ts',
      status: 'modified',
      additions: 26,
      deletions: 6,
      language: 'typescript',
      baseContent: TYPES_BASE,
      headContent: TYPES_HEAD,
      patch: `@@ -1,15 +1,35 @@
-export type WebhookEventType = 'invoice.paid' | 'subscription.updated'
+export type WebhookEventType =
+  | 'invoice.paid'
+  | 'subscription.updated'
+  | 'delivery.failed'
 
 export interface WebhookEndpoint {
-  id: string
+  readonly id: string
   url: string
   secret: string
   enabled: boolean
+  maxRequestsPerMinute: number
+}
+
+export type DeliveryStatus = 'pending' | 'retrying' | 'delivered' | 'failed'
+
+export interface RetryPolicy {
+  maxAttempts: number
+  baseDelayMs: number
+  maxDelayMs: number
+}
+
+export interface WebhookDeliveryResult {
+  deliveryId: string
+  status: DeliveryStatus
+  attemptCount: number
+  nextRetryAt: string | null
+  errorMessage?: string
 }
 
 export interface WebhookEventPayload {
-  id: string
-  type: string
-  createdAt: string
-  data: Record<string, any>
+  readonly id: string
+  type: WebhookEventType
+  createdAt: string // ISO-8601 UTC timestamp
+  data: Record<string, unknown>
 }`,
    },
    {
      path: 'docs/webhooks.md',
      status: 'modified',
      additions: 10,
      deletions: 8,
      language: 'markdown',
      baseContent: DOCS_BASE,
      headContent: DOCS_HEAD,
      patch: `@@ -1,29 +1,31 @@
 # Webhook Delivery Guide
 
-Outgoing webhooks are dispatched sequentially using best-effort HTTP POST requests.
+Outgoing webhooks use an in-memory token bucket rate limiter and persist retryable attempts in Postgres.
 
 ## Retry & Rate Limiting
 
-- Failed deliveries are dropped after the first timeout.
-- Requests are sent without per-endpoint throttling.
+- Failed deliveries retry with exponential backoff and jitter.
+- Requests respect each endpoint's \`maxRequestsPerMinute\` limit.
 - Payloads include an \`id\` and \`type\` field.
+- New \`delivery.failed\` event fires once max attempts are exhausted.
+
+> [!NOTE]
+> Tune \`maxRequestsPerMinute\` in the **Webhook Endpoint** settings card.
 
 ## Delivery Statuses
 
 | Status | Meaning | Retried |
 | :--- | :--- | :---: |
 | \`delivered\` | Endpoint returned 2xx | No |
-| \`dropped\` | Timeout after 5s | No |
-
-## Legacy Signing Note
-
-Earlier versions used an unversioned HMAC header without timestamp validation.
+| \`retrying\` | Scheduled via \`nextRetryAt\` | Yes |
+| \`failed\` | Exhausted retry budget | No |
 
 ## SDK Example
 
 \`\`\`ts
 const endpoint = {
   id: 'ep_123',
   url: 'https://hooks.example.com',
+  maxRequestsPerMinute: 120,
 }
 \`\`\``,
    },
  ],
}

/**
 * Offline stand-ins for GitHub's reviewer lookup: `suggested` mirrors
 * `pullRequest.suggestedReviewers`, `assignable` mirrors `repository.assignableUsers`.
 */
export const MOCK_REVIEWER_CANDIDATES: {
  suggested: Array<{ login: string; name: string; avatarUrl: string }>
  assignable: Array<{ login: string; name: string; avatarUrl: string }>
} = {
  suggested: [
    { login: 'marcus-chen', name: 'Marcus Chen', avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4' },
    { login: 'samira-okafor', name: 'Samira Okafor', avatarUrl: 'https://avatars.githubusercontent.com/u/4?v=4' },
  ],
  assignable: [
    { login: 'elena-rostova', name: 'Elena Rostova', avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4' },
    { login: 'marcus-chen', name: 'Marcus Chen', avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4' },
    { login: 'priya-nair', name: 'Priya Nair', avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4' },
    { login: 'samira-okafor', name: 'Samira Okafor', avatarUrl: 'https://avatars.githubusercontent.com/u/4?v=4' },
    { login: 'jonas-berg', name: 'Jonas Berg', avatarUrl: '' },
    { login: 'ana-lima', name: 'Ana Lima', avatarUrl: '' },
    { login: 'kenji-watanabe', name: 'Kenji Watanabe', avatarUrl: '' },
    { login: 'tomas-novak', name: 'Tomáš Novák', avatarUrl: '' },
  ],
}

/**
 * Which mock commits touched each mock file, with full commit messages, so the
 * per-file commit panel can be demoed offline. Newest commit first.
 */
export const MOCK_COMMIT_BODIES: Record<string, string> = {
  c111111:
    'Adds the webhook_deliveries table so each delivery attempt is persisted\nand can be retried after a crash. Indexed on (endpoint_id, status).',
  e4f5a6b:
    'Introduces a token-bucket EndpointRateLimiter and makes WebhookDispatcher\nretry failed deliveries with exponential backoff.\n\nThe settings card gains a per-endpoint rate limit input.',
}

export const MOCK_FILE_COMMIT_OIDS: Record<string, string[]> = {
  'db/migrations/004_webhook_deliveries.sql': ['c111111'],
  'docs/webhooks.md': ['e4f5a6b'],
  'src/types/webhook.ts': ['e4f5a6b', 'c111111'],
  'src/services/rateLimiter.ts': ['e4f5a6b'],
  'src/services/webhookDispatcher.ts': ['e4f5a6b'],
  'src/tests/webhookDispatcher.test.ts': ['e4f5a6b'],
  'src/components/WebhookEndpointCard.vue': ['e4f5a6b'],
}
