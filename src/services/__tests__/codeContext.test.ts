import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_PR } from '@/data/mockPR'
import {
  buildPRSymbolIndex,
  clearRepoSymbolCache,
  createHoverableSymbols,
  createHoverableSymbolsForDeclaration,
  DEFAULT_SNIPPET_LINES,
  expandDeclarationSnippets,
  extractImportedSymbolNames,
  findImportBindingForSymbol,
  findImportSpecifierForSymbol,
  findUsagesInPR,
  getEnclosingScope,
  getReplacedLinesForAddedLine,
  groupUsagesByFile,
  maskCommentsAndStrings,
  navigateHoverStack,
  popHoverStack,
  pushHoverStack,
  resolveHoverSymbol,
  resolveHoverSymbolWithRepoFallback,
  resolveNestedHoverSymbol,
} from '@/services/codeContext'
import { buildDiffSegments } from '@/services/diffParser'
import * as native from '@/services/native'
import type { PRFile } from '@/types/pr'

describe('codeContext', () => {
  it('indexes PR symbols, detects modified definitions, and finds cross-file usages', () => {
    const index = buildPRSymbolIndex(MOCK_PR.files)
    const dispatcherFile = MOCK_PR.files.find((f) =>
      f.path.endsWith('webhookDispatcher.ts'),
    )!

    const info = resolveHoverSymbol('WebhookEndpoint', dispatcherFile, MOCK_PR.files, index)
    expect(info).not.toBeNull()
    expect(info?.declaration.path).toBe('src/types/webhook.ts')
    expect(info?.declaration.isModifiedInPR).toBe(true)
    expect(info?.declaration.baseSnippet).toContain('enabled: boolean')
    expect(info?.declaration.headSnippet).toContain('maxRequestsPerMinute: number')
    expect(info?.isSameFile).toBe(false)
    expect(info?.usages.length).toBeGreaterThanOrEqual(2)
  })

  it('computes enclosing scope breadcrumbs for nested methods', () => {
    const dispatcherFile = MOCK_PR.files.find((f) =>
      f.path.endsWith('webhookDispatcher.ts'),
    )!
    // Line 35 is inside WebhookDispatcher.dispatch(...)
    const scopes = getEnclosingScope(dispatcherFile, 35)
    expect(scopes).toEqual(['class WebhookDispatcher', 'dispatch()'])
  })

  it('finds preceding deleted lines for an added line in a hunk', () => {
    const dispatcherFile = MOCK_PR.files.find((f) =>
      f.path.endsWith('webhookDispatcher.ts'),
    )!
    const segments = buildDiffSegments(dispatcherFile)
    const hunk = segments.find((s) => s.kind === 'hunk')!
    const addIdx = hunk.lines.findIndex(
      (l) => l.type === 'add' && l.content.includes('RetryPolicy'),
    )
    const replaced = getReplacedLinesForAddedLine(hunk.lines, addIdx)
    expect(replaced.length).toBe(1)
    expect(replaced[0]).toContain("from '../types/webhook'")
  })

  it('extracts import specifiers for TS, Python, and Rust symbols', () => {
    const tsSrc = `import { Foo, Bar as Baz } from '@/types/pr'\nimport DefaultThing from '../utils/thing'`
    expect(findImportSpecifierForSymbol(tsSrc, 'Foo')).toBe('@/types/pr')
    expect(findImportSpecifierForSymbol(tsSrc, 'DefaultThing')).toBe('../utils/thing')

    const pySrc = `from app.models.user import UserAccount`
    expect(findImportSpecifierForSymbol(pySrc, 'UserAccount')).toBe('app.models.user')

    const rsSrc = `use crate::commands::git::GitBlameInfo;`
    expect(findImportSpecifierForSymbol(rsSrc, 'GitBlameInfo')).toBe('crate::commands::git')
  })

  it('falls back gracefully in browser mode for resolveHoverSymbolWithRepoFallback', async () => {
    const index = buildPRSymbolIndex(MOCK_PR.files)
    const dispatcherFile = MOCK_PR.files.find((f) =>
      f.path.endsWith('webhookDispatcher.ts'),
    )!

    // Fast path still resolves PR symbols
    const prHit = await resolveHoverSymbolWithRepoFallback(
      'WebhookEndpoint',
      dispatcherFile,
      MOCK_PR.files,
      index,
      '/tmp/fake-repo',
    )
    expect(prHit?.declaration.path).toBe('src/types/webhook.ts')

    // Unknown symbol returns null safely without __TAURI_INTERNALS__
    const miss = await resolveHoverSymbolWithRepoFallback(
      'NonExistentExternalSymbol',
      dispatcherFile,
      MOCK_PR.files,
      index,
      '/tmp/fake-repo',
    )
    expect(miss).toBeNull()
  })

  it('indexes C# declarations with XML doc comments, computes C# scopes, and parses using directives', () => {
    const csModelFile = {
      path: 'src/Models/OrderSummary.cs',
      status: 'added' as const,
      additions: 15,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: `namespace MyApp.Models;

/// <summary>
/// Immutable order summary DTO.
/// </summary>
public sealed record OrderSummary(string Id, decimal Total);

/// <summary>
/// Order status lifecycle.
/// </summary>
public enum OrderStatus
{
    Pending,
    Shipped
}`,
      language: 'csharp',
    }

    const csServiceFile = {
      path: 'src/Services/OrderService.cs',
      status: 'modified' as const,
      additions: 12,
      deletions: 1,
      patch: '',
      baseContent: '',
      headContent: `using System;
using MyApp.Models;

namespace MyApp.Services
{
    public sealed partial class OrderService
    {
        public async Task<OrderSummary> CreateOrderAsync(string id)
        {
            var summary = new OrderSummary(id, 10m);
            return summary;
        }
    }
}`,
      language: 'csharp',
    }

    const files = [csModelFile, csServiceFile]
    const index = buildPRSymbolIndex(files)

    const resolved = resolveHoverSymbol('OrderSummary', csServiceFile, files, index)
    expect(resolved).not.toBeNull()
    expect(resolved?.declaration.path).toBe('src/Models/OrderSummary.cs')
    expect(resolved?.declaration.kind).toBe('class')
    expect(resolved?.declaration.docComment).toContain('Immutable order summary DTO.')

    const enumResolved = resolveHoverSymbol('OrderStatus', csServiceFile, files, index)
    expect(enumResolved?.declaration.kind).toBe('enum')

    // Line 10 is inside CreateOrderAsync inside OrderService inside namespace MyApp.Services
    const scopes = getEnclosingScope(csServiceFile, 10)
    expect(scopes).toEqual(['namespace MyApp.Services', 'class OrderService', 'CreateOrderAsync()'])

    // C# `using` import specifier resolution
    expect(findImportSpecifierForSymbol(csServiceFile.headContent, 'OrderSummary')).toBe(
      'MyApp.Models',
    )
    expect(
      findImportSpecifierForSymbol('using static MyApp.Utils.HashHelper;', 'HashHelper'),
    ).toBe('MyApp.Utils.HashHelper')
  })

  it('extracts imported symbol names, resolves aliased import bindings, and indexes Vue components', () => {
    const vueSrc = `<script setup lang="ts">
import ActionCard from '@ui/ActionCard.vue'
import {
  useSession,
  type UserProfile as ProfileDTO,
} from '~/composables/useSession'
</script>`

    const imported = extractImportedSymbolNames(vueSrc)
    expect(imported.has('ActionCard')).toBe(true)
    expect(imported.has('useSession')).toBe(true)
    expect(imported.has('ProfileDTO')).toBe(true)

    expect(findImportBindingForSymbol(vueSrc, 'ActionCard')).toEqual({
      specifier: '@ui/ActionCard.vue',
      importedName: 'ActionCard',
    })
    expect(findImportBindingForSymbol(vueSrc, 'ProfileDTO')).toEqual({
      specifier: '~/composables/useSession',
      importedName: 'UserProfile',
    })

    const index = buildPRSymbolIndex(MOCK_PR.files)
    const appFile = {
      path: 'src/App.vue',
      status: 'modified' as const,
      additions: 1,
      deletions: 0,
      patch: '',
      baseContent: '',
      headContent: `<script setup lang="ts">\nimport WebhookEndpointCard from '@/components/WebhookEndpointCard.vue'\n</script>`,
      language: 'vue',
    }
    const vueHit = resolveHoverSymbol('WebhookEndpointCard', appFile, MOCK_PR.files, index)
    expect(vueHit).not.toBeNull()
    expect(vueHit?.declaration.kind).toBe('component')
    expect(vueHit?.declaration.path).toBe('src/components/WebhookEndpointCard.vue')
    expect(vueHit?.declaration.headTotalLines).toBeGreaterThan(20)
  })

  it('includes <template> blocks in Vue component declarations regardless of block order', () => {
    const templateFirstFile = {
      path: 'src/components/StatusBadge.vue',
      status: 'added' as const,
      additions: 8,
      deletions: 0,
      patch: '',
      baseContent: '',
      headContent: [
        '<template>',
        '  <span class="badge">{{ label }}</span>',
        '</template>',
        '',
        '<script setup lang="ts">',
        'defineProps<{ label: string }>()',
        '</script>',
        '',
        '<style scoped>',
        '.badge { color: green; }',
        '</style>',
      ].join('\n'),
      language: 'vue',
    }
    const index = buildPRSymbolIndex([templateFirstFile])
    const decl = index.get('StatusBadge')?.[0]
    expect(decl).toBeDefined()
    expect(decl?.kind).toBe('component')
    expect(decl?.line).toBe(1)
    expect(decl?.headTotalLines).toBe(7)
    expect(decl?.headSnippet).toContain('<template>')
    expect(decl?.headSnippet).toContain('<script setup lang="ts">')
    expect(decl?.headSnippet).toContain('</script>')
    expect(decl?.headSnippet).not.toContain('<style scoped>')
  })

  it('flags long declarations as modified when edits happen past DEFAULT_SNIPPET_LINES', () => {
    const sharedPrefix = Array.from({ length: DEFAULT_SNIPPET_LINES + 4 }, (_, i) => `  const step${i} = ${i}`)
    const baseContent = [
      'export function longWorkflow() {',
      ...sharedPrefix,
      '  return step0 + 1',
      '}',
      '',
      'export function untouchedLong() {',
      ...sharedPrefix,
      '  return step0',
      '}',
    ].join('\n')
    const headContent = [
      'export function longWorkflow() {',
      ...sharedPrefix,
      '  return step0 + 2',
      '}',
      '',
      'export function untouchedLong() {',
      ...sharedPrefix,
      '  return step0',
      '}',
    ].join('\n')

    const longFile: PRFile = {
      path: 'src/workflow.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '',
      baseContent,
      headContent,
      language: 'typescript',
    }

    const index = buildPRSymbolIndex([longFile])
    const modifiedDecl = resolveHoverSymbol('longWorkflow', longFile, [longFile], index)?.declaration
    const unchangedDecl = resolveHoverSymbol('untouchedLong', longFile, [longFile], index)?.declaration

    expect(modifiedDecl?.isModifiedInPR).toBe(true)
    expect(modifiedDecl?.headSnippet).toBe(modifiedDecl?.baseSnippet)
    expect(unchangedDecl?.isModifiedInPR).toBe(false)
  })
})

describe('resolveHoverSymbolWithRepoFallback caching', () => {
  beforeEach(() => {
    clearRepoSymbolCache()
    vi.restoreAllMocks()
  })

  it('memoizes native resolveRepoSymbol calls across repeated hovers and invalidates on cacheVersion change', async () => {
    vi.spyOn(native, 'isTauriRuntime').mockReturnValue(true)
    const resolveSpy = vi.spyOn(native, 'resolveRepoSymbol').mockResolvedValue({
      name: 'ExternalHelper',
      kind: 'function',
      path: 'src/external.ts',
      line: 10,
      language: 'typescript',
      docComment: null,
      snippet: 'export function ExternalHelper() {}',
      totalLines: 1,
    })

    const file: PRFile = {
      path: 'src/consumer.ts',
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: '',
      baseContent: '',
      headContent: `import { ExternalHelper } from './external'\nExternalHelper()`,
      language: 'typescript',
    }
    const index = buildPRSymbolIndex([file])

    const first = await resolveHoverSymbolWithRepoFallback(
      'ExternalHelper',
      file,
      [file],
      index,
      '/repo',
      null,
      'sha-1',
    )
    const second = await resolveHoverSymbolWithRepoFallback(
      'ExternalHelper',
      file,
      [file],
      index,
      '/repo',
      null,
      'sha-1',
    )

    expect(first?.declaration.path).toBe('src/external.ts')
    expect(second?.declaration.path).toBe('src/external.ts')
    expect(resolveSpy).toHaveBeenCalledTimes(1)

    // Different cacheVersion re-queries native resolver
    await resolveHoverSymbolWithRepoFallback(
      'ExternalHelper',
      file,
      [file],
      index,
      '/repo',
      null,
      'sha-2',
    )
    expect(resolveSpy).toHaveBeenCalledTimes(2)
  })

  it('caches null misses so hovering an unresolvable symbol does not re-parse repeatedly', async () => {
    vi.spyOn(native, 'isTauriRuntime').mockReturnValue(true)
    const resolveSpy = vi.spyOn(native, 'resolveRepoSymbol').mockResolvedValue(null)

    const file: PRFile = {
      path: 'src/consumer.ts',
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: '',
      baseContent: '',
      headContent: `import { MissingSym } from './missing'\nMissingSym()`,
      language: 'typescript',
    }
    const index = buildPRSymbolIndex([file])

    expect(
      await resolveHoverSymbolWithRepoFallback('MissingSym', file, [file], index, '/repo', null, 'sha-1'),
    ).toBeNull()
    expect(
      await resolveHoverSymbolWithRepoFallback('MissingSym', file, [file], index, '/repo', null, 'sha-1'),
    ).toBeNull()
    expect(resolveSpy).toHaveBeenCalledTimes(1)
  })

  it('disambiguates duplicate symbol names across PR files using import specifiers', () => {
    const authConfig: PRFile = {
      path: 'src/auth/config.ts',
      status: 'added',
      additions: 3,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: 'export interface Config {\n  tokenTtl: number\n}',
      language: 'typescript',
    }
    const dbConfig: PRFile = {
      path: 'src/db/config.ts',
      status: 'added',
      additions: 3,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: 'export interface Config {\n  poolSize: number\n}',
      language: 'typescript',
    }
    const dbConsumer: PRFile = {
      path: 'src/db/client.ts',
      status: 'added',
      additions: 3,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: `import type { Config } from './config'\nexport function connect(cfg: Config) { return cfg.poolSize }`,
      language: 'typescript',
    }
    const aliasConsumer: PRFile = {
      path: 'src/app/bootstrap.ts',
      status: 'added',
      additions: 3,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: `import type { Config } from '@/db/config'\nexport function init(cfg: Config) { return cfg.poolSize }`,
      language: 'typescript',
    }

    const files = [authConfig, dbConfig, dbConsumer, aliasConsumer]
    const index = buildPRSymbolIndex(files)

    // Even though authConfig is first in `files`, both consumers import from db/config.
    const relHit = resolveHoverSymbol('Config', dbConsumer, files, index)
    expect(relHit?.declaration.path).toBe('src/db/config.ts')
    expect(relHit?.declaration.headSnippet).toContain('poolSize')

    const atHit = resolveHoverSymbol('Config', aliasConsumer, files, index)
    expect(atHit?.declaration.path).toBe('src/db/config.ts')
  })

  it('resolves aliased imports against PRSymbolIndex and marks aliases hoverable', () => {
    const authConfig: PRFile = {
      path: 'src/auth/config.ts',
      status: 'added',
      additions: 3,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: 'export interface Config {\n  tokenTtl: number\n}',
      language: 'typescript',
    }
    const dbConfig: PRFile = {
      path: 'src/db/config.ts',
      status: 'added',
      additions: 3,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: 'export interface Config {\n  poolSize: number\n}',
      language: 'typescript',
    }
    const consumer: PRFile = {
      path: 'src/app/main.ts',
      status: 'added',
      additions: 4,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: [
        `import { Config as AuthConfig } from '@/auth/config'`,
        `import { type Config as DbConfig } from '@/db/config'`,
        `export function boot(a: AuthConfig, d: DbConfig) { return [a, d] }`,
      ].join('\n'),
      language: 'typescript',
    }

    const files = [authConfig, dbConfig, consumer]
    const index = buildPRSymbolIndex(files)

    const hoverable = createHoverableSymbols({
      index,
      currentPath: consumer.path,
      currentContent: consumer.headContent,
    })
    expect(hoverable.has('AuthConfig')).toBe(true)
    expect(hoverable.has('DbConfig')).toBe(true)

    const authHit = resolveHoverSymbol('AuthConfig', consumer, files, index)
    expect(authHit?.declaration.name).toBe('Config')
    expect(authHit?.declaration.path).toBe('src/auth/config.ts')

    const dbHit = resolveHoverSymbol('DbConfig', consumer, files, index)
    expect(dbHit?.declaration.name).toBe('Config')
    expect(dbHit?.declaration.path).toBe('src/db/config.ts')

    // Python and Rust aliased imports also resolve bindings cleanly
    expect(findImportBindingForSymbol('from app.db import Config as DbCfg', 'DbCfg')).toEqual({
      specifier: 'app.db',
      importedName: 'Config',
    })
    expect(findImportBindingForSymbol('use crate::db::Config as DbCfg;', 'DbCfg')).toEqual({
      specifier: 'crate::db',
      importedName: 'Config',
    })
  })

  it('indexes removed/renamed symbols for base (-) lines and keeps them hidden on head (+) lines', () => {
    const typesFile: PRFile = {
      path: 'src/types.ts',
      status: 'modified',
      additions: 3,
      deletions: 3,
      patch: '',
      baseContent: [
        'export interface LegacyPayload {',
        '  oldField: string',
        '}',
        'export interface Shared {',
        '  v: 1',
        '}',
      ].join('\n'),
      headContent: [
        'export interface ModernPayload {',
        '  newField: string',
        '}',
        'export interface Shared {',
        '  v: 2',
        '}',
      ].join('\n'),
      language: 'typescript',
    }
    const consumer: PRFile = {
      path: 'src/consumer.ts',
      status: 'modified',
      additions: 2,
      deletions: 2,
      patch: '',
      baseContent: `import { LegacyPayload, Shared } from './types'\nfunction handle(p: LegacyPayload, s: Shared) {}`,
      headContent: `import { ModernPayload, Shared } from './types'\nfunction handle(p: ModernPayload, s: Shared) {}`,
      language: 'typescript',
    }

    const files = [typesFile, consumer]
    const index = buildPRSymbolIndex(files)

    // Removed symbol is NOT hoverable/resolvable on head (+) lines
    const headHoverable = createHoverableSymbols({
      index,
      currentPath: consumer.path,
      currentContent: consumer.headContent,
      side: 'head',
    })
    expect(headHoverable.has('LegacyPayload')).toBe(false)
    expect(headHoverable.has('ModernPayload')).toBe(true)
    expect(resolveHoverSymbol('LegacyPayload', consumer, files, index, 'head')).toBeNull()

    // Removed symbol IS hoverable/resolvable on base (-) lines
    const baseHoverable = createHoverableSymbols({
      index,
      currentPath: consumer.path,
      currentContent: consumer.baseContent,
      side: 'base',
    })
    expect(baseHoverable.has('LegacyPayload')).toBe(true)

    const removedHit = resolveHoverSymbol('LegacyPayload', consumer, files, index, 'base')
    expect(removedHit).not.toBeNull()
    expect(removedHit?.declaration.isRemovedInPR).toBe(true)
    expect(removedHit?.declaration.baseSnippet).toContain('oldField: string')
    expect(removedHit?.declaration.headSnippet).toBe('')
    expect(removedHit?.usages.map((u) => u.path)).toContain('src/consumer.ts')

    // Base snippet expansion works for removed declarations
    const expanded = expandDeclarationSnippets(removedHit!.declaration, 50, files)
    expect(expanded.baseSnippet).toContain('oldField: string')
  })

  it('reports exact total usages beyond the display cap and excludes comments and strings', () => {
    const declFile: PRFile = {
      path: 'src/config.ts',
      status: 'added',
      additions: 1,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: 'export const Config = { retries: 3 }',
      language: 'typescript',
    }

    const usageLines: string[] = [
      `import { Config } from './config'`,
      `// Config mentioned in a line comment should not count`,
      `/*`,
      ` * Config inside a block comment should not count`,
      ` */`,
      `const label = "Config inside double-quoted string"`,
      `const single = 'Config inside single-quoted string'`,
      'const tpl = `Config inside template text ${Config.retries}`',
      `const inlineComment = "Config" // Config`,
    ]
    // Add 12 real code usages (plus import + template interpolation = 14 real usages total)
    for (let i = 0; i < 12; i++) {
      usageLines.push(`const v${i} = Config.retries + ${i}`)
    }

    const consumerFile: PRFile = {
      path: 'src/usage.ts',
      status: 'added',
      additions: usageLines.length,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: usageLines.join('\n'),
      language: 'typescript',
    }

    const files = [declFile, consumerFile]
    const result = findUsagesInPR('Config', declFile.path, 1, files, 8)
    expect(result.usages).toHaveLength(8)
    expect(result.total).toBe(14)
    expect(result.usages.every((u) => !u.preview.startsWith('//'))).toBe(true)
    expect(result.usages.every((u) => !u.preview.includes('double-quoted'))).toBe(true)
    expect(result.usages.some((u) => u.preview.includes('${Config.retries}'))).toBe(true)

    const index = buildPRSymbolIndex(files)
    const hover = resolveHoverSymbol('Config', consumerFile, files, index)
    expect(hover?.usages).toHaveLength(14)
    expect(hover?.totalUsages).toBe(14)

    // Verify maskCommentsAndStrings handles Python comments/f-strings and Rust lifetimes
    const pyMasked = maskCommentsAndStrings(
      ['# Config', 's = "Config"', 'f = f"Config {Config}"'].join('\n'),
      'python',
    )
    expect(pyMasked.split('\n')[0]).not.toContain('Config')
    expect(pyMasked.split('\n')[1]).not.toContain('Config')
    expect(pyMasked.split('\n')[2]).toContain('Config')

    const rsMasked = maskCommentsAndStrings(
      `fn foo<'a>(c: &'a Config) -> &'static str { "Config" }`,
      'rust',
    )
    expect(rsMasked).toContain('Config')
    expect(rsMasked.match(/Config/g)).toHaveLength(1)
  })

  it('supports nested drill-down resolution and cycle-free hover breadcrumb stacks', async () => {
    const index = buildPRSymbolIndex(MOCK_PR.files)
    const dispatcherFile = MOCK_PR.files.find((f) =>
      f.path.endsWith('webhookDispatcher.ts'),
    )!

    // Step 1: hover WebhookDispatcher in webhookDispatcher.ts
    const root = resolveHoverSymbol('WebhookDispatcher', dispatcherFile, MOCK_PR.files, index)!
    expect(root.declaration.name).toBe('WebhookDispatcher')
    expect(root.isSameFile).toBe(true)

    const rootHoverable = createHoverableSymbolsForDeclaration(
      root.declaration,
      MOCK_PR.files,
      index,
    )
    // Self-reference excluded, referenced types included
    expect(rootHoverable.has('WebhookDispatcher')).toBe(false)
    expect(rootHoverable.has('WebhookDeliveryResult')).toBe(true)
    expect(rootHoverable.has('EndpointRateLimiter')).toBe(true)

    // Step 2: drill into WebhookDeliveryResult (in src/types/webhook.ts)
    const level2 = await resolveNestedHoverSymbol(
      'WebhookDeliveryResult',
      root.declaration,
      dispatcherFile.path,
      MOCK_PR.files,
      index,
    )
    expect(level2).not.toBeNull()
    expect(level2!.declaration.path).toBe('src/types/webhook.ts')
    expect(level2!.isSameFile).toBe(false)

    // Step 3: drill into DeliveryStatus (also in src/types/webhook.ts)
    // isSameFile should still be false relative to the open diff file (webhookDispatcher.ts)
    const level3 = await resolveNestedHoverSymbol(
      'DeliveryStatus',
      level2!.declaration,
      dispatcherFile.path,
      MOCK_PR.files,
      index,
    )
    expect(level3).not.toBeNull()
    expect(level3!.declaration.name).toBe('DeliveryStatus')
    expect(level3!.declaration.path).toBe('src/types/webhook.ts')
    expect(level3!.isSameFile).toBe(false)

    // Stack operations: push, cycle collapse, navigate, pop
    let stack = [root]
    stack = pushHoverStack(stack, level2!)
    stack = pushHoverStack(stack, level3!)
    expect(stack.map((s) => s.declaration.name)).toEqual([
      'WebhookDispatcher',
      'WebhookDeliveryResult',
      'DeliveryStatus',
    ])

    // Revisiting an earlier symbol collapses the stack back to it (no cycle)
    const collapsed = pushHoverStack(stack, root)
    expect(collapsed.map((s) => s.declaration.name)).toEqual(['WebhookDispatcher'])

    // Pop steps back one level and never removes root
    expect(popHoverStack(stack).map((s) => s.declaration.name)).toEqual([
      'WebhookDispatcher',
      'WebhookDeliveryResult',
    ])
    expect(popHoverStack([root]).map((s) => s.declaration.name)).toEqual(['WebhookDispatcher'])

    // Navigate jumps directly to any breadcrumb index
    expect(navigateHoverStack(stack, 0).map((s) => s.declaration.name)).toEqual([
      'WebhookDispatcher',
    ])
    expect(navigateHoverStack(stack, 1).map((s) => s.declaration.name)).toEqual([
      'WebhookDispatcher',
      'WebhookDeliveryResult',
    ])
  })

  it('collects all PR usages without truncating and classifies +/- vs untouched lines', () => {
    const declFile: PRFile = {
      path: 'src/types/billing.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: [
        '@@ -1,3 +1,3 @@',
        '-export interface BillingPlan { id: string }',
        '+export interface BillingPlan { id: string; tier: string }',
        ' export type PlanId = BillingPlan["id"]',
      ].join('\n'),
      baseContent: [
        'export interface BillingPlan { id: string }',
        'export type PlanId = BillingPlan["id"]',
      ].join('\n'),
      headContent: [
        'export interface BillingPlan { id: string; tier: string }',
        'export type PlanId = BillingPlan["id"]',
      ].join('\n'),
      language: 'typescript',
    }

    const untouchedHeavyFile: PRFile = {
      path: 'src/services/legacyBilling.ts',
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: [
        '@@ -1,3 +1,4 @@',
        ' import type { BillingPlan } from "../types/billing"',
        '+// unrelated comment',
        ' export const a: BillingPlan = { id: "a", tier: "free" }',
      ].join('\n'),
      baseContent: null,
      headContent: [
        'import type { BillingPlan } from "../types/billing"',
        '// unrelated comment',
        ...Array.from({ length: 14 }, (_, idx) => `export const p${idx}: BillingPlan = { id: "${idx}", tier: "free" }`),
      ].join('\n'),
      language: 'typescript',
    }

    const mixedFile: PRFile = {
      path: 'src/services/checkout.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
      patch: [
        '@@ -1,4 +1,5 @@',
        ' import type { BillingPlan } from "../types/billing"',
        '-export function price(plan: BillingPlan) { return 0 }',
        '+export function price(plan: BillingPlan, tax: number) { return tax }',
        '+export function describe(plan: BillingPlan) { return plan.tier }',
        ' export function fallback(plan: BillingPlan) { return plan.id }',
      ].join('\n'),
      baseContent: null,
      headContent: [
        'import type { BillingPlan } from "../types/billing"',
        'export function price(plan: BillingPlan, tax: number) { return tax }',
        'export function describe(plan: BillingPlan) { return plan.tier }',
        'export function fallback(plan: BillingPlan) { return plan.id }',
      ].join('\n'),
      language: 'typescript',
    }

    const addedFile: PRFile = {
      path: 'src/services/upgrade.ts',
      status: 'added',
      additions: 2,
      deletions: 0,
      patch: '',
      baseContent: null,
      headContent: [
        'import type { BillingPlan } from "../types/billing"',
        'export function upgrade(plan: BillingPlan) { return plan }',
      ].join('\n'),
      language: 'typescript',
    }

    const deletedFile: PRFile = {
      path: 'src/services/oldPricing.ts',
      status: 'deleted',
      additions: 0,
      deletions: 1,
      patch: '',
      baseContent: 'export function legacyPrice(plan: BillingPlan) { return 1 }',
      headContent: null,
      language: 'typescript',
    }

    const files = [declFile, untouchedHeavyFile, mixedFile, addedFile, deletedFile]
    const index = buildPRSymbolIndex(files)
    const info = resolveHoverSymbol('BillingPlan', mixedFile, files, index)

    expect(info).not.toBeNull()
    // 1 context in declFile (old '-' declaration line excluded)
    // + 15 context in untouchedHeavyFile
    // + 5 in mixedFile (2 add, 1 del, 2 context)
    // + 2 add in addedFile
    // + 1 del in deletedFile
    // = 24 total PR locations
    expect(info!.usages).toHaveLength(24)

    const groups = groupUsagesByFile(info!.usages)
    // Files with changed (+/-) usages come first, ordered by changedCount desc:
    // 1. checkout.ts (3 changed: +2, -1; 2 untouched)
    // 2. upgrade.ts (2 changed: +2)
    // 3. oldPricing.ts (1 changed: -1)
    // 4. legacyBilling.ts (0 changed; 15 untouched)
    // 5. billing.ts (0 changed; 1 untouched)
    expect(groups.map((g) => g.path)).toEqual([
      'src/services/checkout.ts',
      'src/services/upgrade.ts',
      'src/services/oldPricing.ts',
      'src/services/legacyBilling.ts',
      'src/types/billing.ts',
    ])

    const checkoutGroup = groups[0]
    expect(checkoutGroup.addedCount).toBe(2)
    expect(checkoutGroup.deletedCount).toBe(1)
    expect(checkoutGroup.contextCount).toBe(2)
    expect(checkoutGroup.changedCount).toBe(3)
    // Within checkout.ts, changed (+/-) lines are prioritized ahead of untouched lines
    expect(checkoutGroup.usages.map((u) => `${u.change}:${u.line}`)).toEqual([
      'del:2',
      'add:2',
      'add:3',
      'context:1',
      'context:4',
    ])

    // Explicit limit parameter is still respected when callers request a cap
    const capped = findUsagesInPR('BillingPlan', declFile.path, 1, files, 5, 'head', 1)
    expect(capped.usages).toHaveLength(5)
    expect(capped.total).toBe(24)
    expect(capped.usages.every((u) => u.change === 'add' || u.change === 'del')).toBe(true)
  })
})
