import { describe, expect, it } from 'vitest'
import { MOCK_PR } from '@/data/mockPR'
import {
  buildFileLocalScope,
  buildPRSymbolIndex,
  createHoverableSymbols,
  resolveHoverSymbol,
} from '@/services/codeContext'
import { buildLineTokenParts } from '@/services/inlineDiff'
import { extractClassMethods } from '@/services/localSymbols'
import type { PRFile } from '@/types/pr'

function makeFile(
  path: string,
  language: string,
  headContent: string,
  baseContent: string | null = headContent,
): PRFile {
  return {
    path,
    status: baseContent === null ? 'added' : 'modified',
    additions: 5,
    deletions: 1,
    patch: '',
    baseContent,
    headContent,
    language,
  }
}

describe('class method extraction in PR files', () => {
  it('captures TypeScript class methods in MOCK_PR with modification diff and scope label', () => {
    const index = buildPRSymbolIndex(MOCK_PR.files)
    const dispatcherFile = MOCK_PR.files.find((f) => f.path.endsWith('webhookDispatcher.ts'))!
    const testFile = MOCK_PR.files.find((f) => f.path.endsWith('webhookDispatcher.test.ts'))!

    // Same-file method `dispatch` in WebhookDispatcher
    const dispatchHit = resolveHoverSymbol('dispatch', dispatcherFile, MOCK_PR.files, index)
    expect(dispatchHit).not.toBeNull()
    expect(dispatchHit?.isSameFile).toBe(true)
    expect(dispatchHit?.declaration).toMatchObject({
      name: 'dispatch',
      kind: 'method',
      scopeLabel: 'WebhookDispatcher',
      isModifiedInPR: true,
    })
    expect(dispatchHit?.declaration.headSnippet).toContain('Promise<WebhookDeliveryResult>')
    expect(dispatchHit?.declaration.baseSnippet).toContain('Promise<boolean>')

    // Cross-file public method `canConsume` in EndpointRateLimiter
    const canConsumeHit = resolveHoverSymbol('canConsume', testFile, MOCK_PR.files, index)
    expect(canConsumeHit).not.toBeNull()
    expect(canConsumeHit?.declaration).toMatchObject({
      name: 'canConsume',
      kind: 'method',
      path: 'src/services/rateLimiter.ts',
      scopeLabel: 'EndpointRateLimiter',
    })
  })

  it('keeps private TS and C# methods file-local while exposing public methods cross-file', () => {
    const serviceCs = makeFile(
      'src/Services/OrderService.cs',
      'csharp',
      `namespace App.Services;

public sealed class OrderService
{
    /// <summary>Creates an order.</summary>
    public async Task<OrderSummary> CreateOrderAsync(string id, CancellationToken ct = default)
    {
        var summary = new OrderSummary(id, 10m);
        return Validate(summary);
    }

    private OrderSummary Validate(OrderSummary input) => input;
}`,
    )
    const callerCs = makeFile(
      'src/Controllers/OrderController.cs',
      'csharp',
      `class OrderController { void Post() { _svc.CreateOrderAsync("1"); } }`,
    )

    const files = [serviceCs, callerCs]
    const index = buildPRSymbolIndex(files)

    // Public C# method resolves both same-file and cross-file
    const pubHit = resolveHoverSymbol('CreateOrderAsync', callerCs, files, index)
    expect(pubHit?.declaration).toMatchObject({
      name: 'CreateOrderAsync',
      kind: 'method',
      scopeLabel: 'OrderService',
    })
    expect(pubHit?.declaration.docComment).toContain('Creates an order.')

    // Private C# expression-bodied method resolves same-file only
    const privSame = resolveHoverSymbol('Validate', serviceCs, files, index)
    expect(privSame?.declaration).toMatchObject({
      name: 'Validate',
      kind: 'method',
      scopeLabel: 'OrderService',
      fileLocal: true,
    })
    expect(resolveHoverSymbol('Validate', callerCs, files, index)).toBeNull()
  })

  it('extracts Rust impl methods, Python class methods, and Go receiver methods', () => {
    const rustSrc = `struct Cache {}
impl Cache {
    pub fn get(&self, key: &str) -> Option<String> {
        None
    }
    fn evict(&mut self, max: usize) {
    }
}`
    const rustMethods = extractClassMethods(rustSrc, 'rust', 'src/cache.rs')
    expect(rustMethods.map((m) => [m.name, m.containerName, m.fileLocal])).toEqual([
      ['get', 'Cache', false],
      ['evict', 'Cache', true],
    ])

    const pySrc = `class Worker:
    def run(self, job: Job) -> bool:
        return True

    def _helper(self, count: int) -> None:
        pass
`
    const pyMethods = extractClassMethods(pySrc, 'python', 'worker.py')
    expect(pyMethods.map((m) => [m.name, m.containerName, m.fileLocal])).toEqual([
      ['run', 'Worker', false],
      ['_helper', 'Worker', true],
    ])

    const goSrc = `func (s *Server) Handle(ctx context.Context, id string) error {
    return nil
}
func (s *Server) reset() {
}`
    const goMethods = extractClassMethods(goSrc, 'go', 'server.go')
    expect(goMethods.map((m) => [m.name, m.containerName, m.fileLocal])).toEqual([
      ['Handle', 'Server', false],
      ['reset', 'Server', true],
    ])
  })
})

describe('local parameter, variable, and field hover', () => {
  it('resolves parameters, typed locals, and constructor fields in MOCK_PR webhookDispatcher.ts', () => {
    const dispatcherFile = MOCK_PR.files.find((f) => f.path.endsWith('webhookDispatcher.ts'))!
    const index = buildPRSymbolIndex(MOCK_PR.files)
    const scope = buildFileLocalScope(
      dispatcherFile.headContent,
      dispatcherFile.language,
      dispatcherFile.path,
    )
    const lines = dispatcherFile.headContent!.split('\n')

    // Line with `if (!endpoint.enabled)` inside WebhookDispatcher.dispatch
    const endpointUseLine = lines.findIndex((l) => l.includes('!endpoint.enabled')) + 1
    const endpointHit = resolveHoverSymbol('endpoint', dispatcherFile, MOCK_PR.files, index, 'head', {
      lineNumber: endpointUseLine,
      side: 'head',
      localScope: scope,
    })
    expect(endpointHit?.declaration).toMatchObject({
      name: 'endpoint',
      kind: 'parameter',
      typeAnnotation: 'WebhookEndpoint',
      scopeLabel: 'WebhookDispatcher.dispatch',
    })
    expect(endpointHit?.declaration.headSnippet).toContain('async dispatch(')
    expect(endpointHit?.usages.length).toBeGreaterThanOrEqual(2)
    expect(endpointHit?.usages.every((u) => u.path === dispatcherFile.path)).toBe(true)

    // Line with `if (res.ok)` -> local variable `let res: Response`
    const resUseLine = lines.findIndex((l) => l.includes('if (res.ok)')) + 1
    const resHit = resolveHoverSymbol('res', dispatcherFile, MOCK_PR.files, index, 'head', {
      lineNumber: resUseLine,
      side: 'head',
      localScope: scope,
    })
    expect(resHit?.declaration).toMatchObject({
      name: 'res',
      kind: 'variable',
      typeAnnotation: 'Response',
      scopeLabel: 'WebhookDispatcher.dispatch',
    })

    // Line with `this.rateLimiter.canConsume(endpoint)` -> constructor parameter property
    const limiterLine = lines.findIndex((l) => l.includes('this.rateLimiter.canConsume')) + 1
    const fieldHit = resolveHoverSymbol('this.rateLimiter', dispatcherFile, MOCK_PR.files, index, 'head', {
      lineNumber: limiterLine,
      side: 'head',
      localScope: scope,
    })
    expect(fieldHit?.declaration).toMatchObject({
      name: 'rateLimiter',
      kind: 'field',
      typeAnnotation: 'EndpointRateLimiter',
      scopeLabel: 'WebhookDispatcher',
    })

    // `attempt` in computeBackoffMs vs `attempt` in dispatch resolve to different scopes
    const backoffLine = lines.findIndex((l) => l.includes('Math.pow(2')) + 1
    const backoffAttempt = resolveHoverSymbol('attempt', dispatcherFile, MOCK_PR.files, index, 'head', {
      lineNumber: backoffLine,
      side: 'head',
      localScope: scope,
    })
    expect(backoffAttempt?.declaration).toMatchObject({
      name: 'attempt',
      kind: 'parameter',
      typeAnnotation: 'number',
      scopeLabel: 'computeBackoffMs',
    })

    const dispatchAttemptLine = lines.findIndex((l) => l.includes('const delayMs = computeBackoffMs')) + 1
    const dispatchAttempt = resolveHoverSymbol('attempt', dispatcherFile, MOCK_PR.files, index, 'head', {
      lineNumber: dispatchAttemptLine,
      side: 'head',
      localScope: scope,
    })
    expect(dispatchAttempt?.declaration).toMatchObject({
      name: 'attempt',
      kind: 'parameter',
      typeAnnotation: null,
      scopeLabel: 'WebhookDispatcher.dispatch',
    })
  })

  it('does not match local parameters on non-self member accesses (e.g. endpoint.id)', () => {
    const src = `function lookup(id: string, endpoint: Endpoint) {
  const same = endpoint.id === id
  return same
}`
    const scope = buildFileLocalScope(src, 'typescript', 'src/a.ts')
    const index = createHoverableSymbols({ index: new Map(), currentPath: 'src/a.ts' })
    const lineNum = 2
    const lookup = {
      has: (name: string, ctx?: { isMemberAccess?: boolean; qualifier?: string | null }) =>
        scope.hasAtLine(name, lineNum, ctx) || index.has(name, ctx),
    }

    const parts = buildLineTokenParts(
      [{ text: '  const same = endpoint.id === id', className: '' }],
      lookup,
    )
    const idents = parts.filter((p) => p.ident).map((p) => [p.text, p.ident])
    // `endpoint` and bare `id` are hoverable, NOT `.id` on `endpoint.id`
    expect(idents).toEqual([
      ['endpoint', 'endpoint'],
      ['id', 'id'],
    ])
  })

  it('extracts C#, Rust, and Python parameters and typed local variables', () => {
    const csSrc = `public class OrderService
{
    private readonly ILogger<OrderService> _logger;

    public async Task<OrderSummary> CreateAsync(string orderId, CancellationToken ct = default)
    {
        var summary = new OrderSummary(orderId, 10m);
        int retryCount = 3;
        _logger.LogInformation(orderId);
        return summary;
    }
}`
    const csScope = buildFileLocalScope(csSrc, 'csharp', 'OrderService.cs')
    expect(csScope.resolveAtLine('orderId', 9)).toMatchObject({
      kind: 'parameter',
      typeAnnotation: 'string',
      scopeLabel: 'OrderService.CreateAsync',
    })
    expect(csScope.resolveAtLine('ct', 9)).toMatchObject({
      kind: 'parameter',
      typeAnnotation: 'CancellationToken',
    })
    expect(csScope.resolveAtLine('summary', 10)).toMatchObject({
      kind: 'variable',
      typeAnnotation: 'OrderSummary',
    })
    expect(csScope.resolveAtLine('retryCount', 9)).toMatchObject({
      kind: 'variable',
      typeAnnotation: 'int',
    })
    expect(csScope.resolveAtLine('_logger', 9)).toMatchObject({
      kind: 'field',
      typeAnnotation: 'ILogger<OrderService>',
    })

    const rsSrc = `impl Handler {
    pub fn handle(&self, req: &Request, limit: usize) {
        let mut count: u32 = 0;
        println!("{:?} {} {}", req, limit, count);
    }
}`
    const rsScope = buildFileLocalScope(rsSrc, 'rust', 'handler.rs')
    expect(rsScope.resolveAtLine('req', 4)).toMatchObject({
      kind: 'parameter',
      typeAnnotation: '&Request',
      scopeLabel: 'Handler::handle',
    })
    expect(rsScope.resolveAtLine('count', 4)).toMatchObject({
      kind: 'variable',
      typeAnnotation: 'u32',
    })

    const pySrc = `class Runner:
    def execute(self, payload: dict[str, Any], retries: int = 3) -> bool:
        result: bool = True
        return result
`
    const pyScope = buildFileLocalScope(pySrc, 'python', 'runner.py')
    expect(pyScope.resolveAtLine('payload', 4)).toMatchObject({
      kind: 'parameter',
      typeAnnotation: 'dict[str, Any]',
      scopeLabel: 'Runner.execute',
    })
    expect(pyScope.resolveAtLine('result', 4)).toMatchObject({
      kind: 'variable',
      typeAnnotation: 'bool',
    })
  })
})
