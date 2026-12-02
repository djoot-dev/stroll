import { describe, expect, it } from 'vitest'
import { parseDocComment } from '../docComment'

describe('parseDocComment', () => {
  it('returns null for empty, nullish, or delimiter-only comments', () => {
    expect(parseDocComment(null)).toBeNull()
    expect(parseDocComment(undefined)).toBeNull()
    expect(parseDocComment('')).toBeNull()
    expect(parseDocComment('/** */')).toBeNull()
    expect(parseDocComment('/**\n * \n */')).toBeNull()
    expect(parseDocComment('///\n///')).toBeNull()
    expect(parseDocComment('#   ')).toBeNull()
    expect(parseDocComment('<!--   -->')).toBeNull()
  })

  it('strips JSDoc /** and * prefixes and reflows wrapped prose', () => {
    const raw = `/**
 * Simple in-memory token bucket rate limiter
 * keyed by webhook endpoint ID.
 *
 * Refills continuously per millisecond.
 */`
    expect(parseDocComment(raw)).toEqual({
      summary:
        'Simple in-memory token bucket rate limiter keyed by webhook endpoint ID.\n\nRefills continuously per millisecond.',
      tags: [],
    })
  })

  it('handles single-line /** ... */ and /* ... */ block comments', () => {
    expect(parseDocComment('/** Compute exponential backoff. */')).toEqual({
      summary: 'Compute exponential backoff.',
      tags: [],
    })
    expect(parseDocComment('/* Internal helper */')).toEqual({
      summary: 'Internal helper',
      tags: [],
    })
  })

  it('parses JSDoc @param, @returns, @throws, and @deprecated tags', () => {
    const raw = `/**
 * Dispatches a webhook payload with retries.
 *
 * @param endpoint - Target webhook endpoint configuration
 * @param {number} [attempts=3] Retry budget before failing
 * @returns {Promise<boolean>} True when the delivery succeeded
 * @throws {RateLimitError} If the endpoint exceeds its quota
 * @deprecated Use dispatchWithPolicy instead
 */`
    expect(parseDocComment(raw)).toEqual({
      summary: 'Dispatches a webhook payload with retries.',
      tags: [
        {
          kind: 'param',
          name: 'endpoint',
          type: undefined,
          description: 'Target webhook endpoint configuration',
        },
        {
          kind: 'param',
          name: '[attempts=3]',
          type: 'number',
          description: 'Retry budget before failing',
        },
        {
          kind: 'returns',
          type: 'Promise<boolean>',
          description: 'True when the delivery succeeded',
        },
        {
          kind: 'throws',
          type: 'RateLimitError',
          description: 'If the endpoint exceeds its quota',
        },
        {
          kind: 'deprecated',
          description: 'Use dispatchWithPolicy instead',
        },
      ],
    })
  })

  it('normalizes @return and @arg aliases and supports multi-line tag descriptions', () => {
    const raw = `/**
 * @arg payload The serialized JSON body
 *   to send over HTTPS.
 * @return Status code from the remote server.
 */`
    expect(parseDocComment(raw)).toEqual({
      summary: '',
      tags: [
        {
          kind: 'param',
          name: 'payload',
          type: undefined,
          description: 'The serialized JSON body to send over HTTPS.',
        },
        {
          kind: 'returns',
          type: undefined,
          description: 'Status code from the remote server.',
        },
      ],
    })
  })

  it('strips C# /// and parses XML doc <summary>, <param>, <returns>, <exception>, and inline tags', () => {
    const raw = `/// <summary>
/// Calculates the total tax for an <see cref="T:Billing.Order" />.
/// </summary>
/// <param name="order">The <paramref name="order" /> to calculate tax for.</param>
/// <param name="rate">Optional override rate; pass <see langword="null" /> for default.</param>
/// <returns>The computed tax amount in <c>cents</c>.</returns>
/// <exception cref="ArgumentNullException">Thrown when order is null.</exception>
/// <seealso cref="TaxPolicy" />`

    expect(parseDocComment(raw)).toEqual({
      summary: 'Calculates the total tax for an Billing.Order.',
      tags: [
        {
          kind: 'param',
          name: 'order',
          description: 'The order to calculate tax for.',
        },
        {
          kind: 'param',
          name: 'rate',
          description: 'Optional override rate; pass null for default.',
        },
        {
          kind: 'returns',
          description: 'The computed tax amount in cents.',
        },
        {
          kind: 'exception',
          name: 'ArgumentNullException',
          description: 'Thrown when order is null.',
        },
        {
          kind: 'see',
          name: 'TaxPolicy',
          description: '',
        },
      ],
    })
  })

  it('handles single-line C# XML summary', () => {
    expect(parseDocComment('/// <summary>Immutable order summary DTO.</summary>')).toEqual({
      summary: 'Immutable order summary DTO.',
      tags: [],
    })
  })

  it('strips Rust /// and //! and plain // line comments', () => {
    const rust = `/// Resolves a symbol declaration in the local repo.
///
/// - Falls back to regex when tree-sitter has no grammar
/// - Caps snippets at 16 lines`
    expect(parseDocComment(rust)).toEqual({
      summary:
        'Resolves a symbol declaration in the local repo.\n\n- Falls back to regex when tree-sitter has no grammar\n- Caps snippets at 16 lines',
      tags: [],
    })

    expect(parseDocComment('// Quick helper\n// Second line')).toEqual({
      summary: 'Quick helper Second line',
      tags: [],
    })
  })

  it('strips Python/Shell # prefixes and SQL -- prefixes', () => {
    expect(parseDocComment('# Compute exponential backoff\n# with jitter')).toEqual({
      summary: 'Compute exponential backoff with jitter',
      tags: [],
    })
    expect(parseDocComment('-- Migration: add webhook_deliveries table')).toEqual({
      summary: 'Migration: add webhook_deliveries table',
      tags: [],
    })
  })

  it('strips Vue/HTML <!-- ... --> comments', () => {
    const raw = `<!--
  Renders the webhook endpoint settings card.
-->`
    expect(parseDocComment(raw)).toEqual({
      summary: 'Renders the webhook endpoint settings card.',
      tags: [],
    })
  })
})
