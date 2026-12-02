import { describe, expect, it } from 'vitest'
import { buildRelatedFiles, sliceRelatedFiles } from '@/services/relatedFiles'
import type { TourStep } from '@/types/pr'

function makeStep(
  path: string,
  stepIndex: number,
  opts: Partial<Pick<TourStep, 'dependencies' | 'dependents' | 'pairedWith'>> = {},
): TourStep {
  return {
    stepIndex,
    file: {
      path,
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: '',
      baseContent: '',
      headContent: '',
      language: 'typescript',
    },
    layer: 'core',
    reason: '',
    dependencies: opts.dependencies ?? [],
    dependents: opts.dependents ?? [],
    pairedWith: opts.pairedWith,
    referencedContexts: [],
  }
}

describe('buildRelatedFiles', () => {
  it('groups paired test, downstream dependents, and upstream dependencies without duplicates', () => {
    const typesStep = makeStep('src/types/webhook.ts', 0, {
      dependents: ['src/services/dispatcher.ts'],
    })
    const dispatcherStep = makeStep('src/services/dispatcher.ts', 1, {
      dependencies: ['src/types/webhook.ts'],
      dependents: ['src/components/Card.vue', 'src/tests/dispatcher.test.ts'],
    })
    const testStep = makeStep('src/tests/dispatcher.test.ts', 2, {
      dependencies: ['src/services/dispatcher.ts'],
      pairedWith: 'src/services/dispatcher.ts',
    })
    const cardStep = makeStep('src/components/Card.vue', 3, {
      dependencies: ['src/services/dispatcher.ts'],
    })

    const tour = [typesStep, dispatcherStep, testStep, cardStep]
    const reviewed = new Set(['src/types/webhook.ts'])

    const result = buildRelatedFiles(dispatcherStep, tour, (p) => reviewed.has(p))

    // Paired test appears in `paired` and is deduplicated out of `dependents`
    expect(result.paired).toEqual([
      {
        path: 'src/tests/dispatcher.test.ts',
        label: 'dispatcher.test.ts',
        relation: 'test',
        stepNumber: 3,
        isReviewed: false,
      },
    ])
    expect(result.dependents).toEqual([
      {
        path: 'src/components/Card.vue',
        label: 'Card.vue',
        relation: 'dependent',
        stepNumber: 4,
        isReviewed: false,
      },
    ])
    expect(result.dependencies).toEqual([
      {
        path: 'src/types/webhook.ts',
        label: 'webhook.ts',
        relation: 'dependency',
        stepNumber: 1,
        isReviewed: true,
      },
    ])
    expect(result.totalCount).toBe(3)
  })

  it('shows paired implementation when viewing a test file and deduplicates it from dependencies', () => {
    const implStep = makeStep('src/services/dispatcher.ts', 0)
    const testStep = makeStep('src/tests/dispatcher.test.ts', 1, {
      dependencies: ['src/services/dispatcher.ts', 'src/types/webhook.ts'],
      pairedWith: 'src/services/dispatcher.ts',
    })
    const typesStep = makeStep('src/types/webhook.ts', 2)

    const result = buildRelatedFiles(testStep, [implStep, testStep, typesStep], () => false)

    expect(result.paired.map((i) => [i.path, i.relation])).toEqual([
      ['src/services/dispatcher.ts', 'impl'],
    ])
    expect(result.dependencies.map((i) => i.path)).toEqual(['src/types/webhook.ts'])
  })

  it('disambiguates duplicate basenames with parent directory', () => {
    const step = makeStep('src/app.ts', 0, {
      dependencies: ['src/orders/index.ts', 'src/users/index.ts', 'src/utils/format.ts'],
    })
    const tour = [
      step,
      makeStep('src/orders/index.ts', 1),
      makeStep('src/users/index.ts', 2),
      makeStep('src/utils/format.ts', 3),
    ]

    const result = buildRelatedFiles(step, tour, () => false)

    expect(result.dependencies.map((i) => i.label)).toEqual([
      'orders/index.ts',
      'users/index.ts',
      'format.ts',
    ])
  })

  it('omits files that are not present in the active tourSteps (e.g. filtered out by commit)', () => {
    const step = makeStep('src/a.ts', 0, {
      dependencies: ['src/b.ts', 'src/filtered-out.ts'],
      dependents: ['src/also-filtered.ts'],
    })
    const tour = [step, makeStep('src/b.ts', 1)]

    const result = buildRelatedFiles(step, tour, () => false)

    expect(result.totalCount).toBe(1)
    expect(result.dependencies.map((i) => i.path)).toEqual(['src/b.ts'])
    expect(result.dependents).toEqual([])
  })
})

describe('sliceRelatedFiles', () => {
  it('caps visible pills prioritizing paired -> dependents -> dependencies and reports hiddenCount', () => {
    const step = makeStep('src/core.ts', 0, {
      dependents: ['src/u1.ts', 'src/u2.ts', 'src/u3.ts'],
      dependencies: ['src/d1.ts', 'src/d2.ts', 'src/d3.ts'],
    })
    const testStep = makeStep('src/core.test.ts', 1, { pairedWith: 'src/core.ts' })
    const tour = [
      step,
      testStep,
      makeStep('src/u1.ts', 2),
      makeStep('src/u2.ts', 3),
      makeStep('src/u3.ts', 4),
      makeStep('src/d1.ts', 5),
      makeStep('src/d2.ts', 6),
      makeStep('src/d3.ts', 7),
    ]

    const groups = buildRelatedFiles(step, tour, () => false)
    const collapsed = sliceRelatedFiles(groups, 5, false)

    expect(collapsed.paired).toHaveLength(1)
    expect(collapsed.dependents).toHaveLength(3)
    expect(collapsed.dependencies).toHaveLength(1)
    expect(collapsed.hiddenCount).toBe(2)

    const expanded = sliceRelatedFiles(groups, 5, true)
    expect(expanded.paired).toHaveLength(1)
    expect(expanded.dependents).toHaveLength(3)
    expect(expanded.dependencies).toHaveLength(3)
    expect(expanded.hiddenCount).toBe(0)
  })
})
