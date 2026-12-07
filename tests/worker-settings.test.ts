import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type StepWorkerConfig } from '../src/shared/domain'
import {
  buildAddedWorkers,
  describeBatchWorkerSync,
  effectiveGlobalConcurrency,
  effectiveStepConcurrency,
  findStepsExceedingGlobalLimit,
  migrateLegacyWorkerDrafts,
  syncWorkersToConcurrency,
  validateStepConcurrency
} from '../src/renderer/src/views/workerSettings'

describe('worker concurrency and batch builder helpers', () => {
  it('computes effective global and per-step concurrency with global upper bound', () => {
    expect(effectiveGlobalConcurrency(3)).toBe(3)
    expect(effectiveGlobalConcurrency(0)).toBe(1)
    expect(effectiveGlobalConcurrency(99)).toBe(32)

    expect(effectiveStepConcurrency({ concurrency: 4 }, 'generation')).toBe(4)
    expect(effectiveStepConcurrency({ concurrency: 4, stepConcurrency: { generation: 2 } }, 'generation')).toBe(2)
    expect(effectiveStepConcurrency({ concurrency: 4, stepConcurrency: { generation: 8 } }, 'generation')).toBe(4)
    expect(effectiveStepConcurrency({ concurrency: 4, stepConcurrency: { generation: 0 } }, 'generation')).toBe(1)
  })

  it('validates step concurrency against the global max concurrency limit and adapts batch worker sync', () => {
    expect(validateStepConcurrency(undefined, 4)).toBe('valid')
    expect(validateStepConcurrency(4, 4)).toBe('valid')
    expect(validateStepConcurrency(2, 4)).toBe('valid')
    expect(validateStepConcurrency(5, 4)).toBe('exceeds-global')
    expect(validateStepConcurrency(0, 4)).toBe('out-of-range')
    expect(validateStepConcurrency(33, 32)).toBe('out-of-range')
    expect(validateStepConcurrency(1.5, 4)).toBe('out-of-range')

    expect(
      findStepsExceedingGlobalLimit({
        concurrency: 3,
        stepConcurrency: { generation: 5, reflection: 3, ranking: 4 }
      })
    ).toEqual(['generation', 'ranking'])

    // Empty worker list adds exact configured step count.
    expect(describeBatchWorkerSync(0, 4, 6)).toEqual({
      status: 'empty-add',
      target: 4,
      toAdd: 4,
      current: 0
    })
    // Partial worker list fills up to exact configured step count.
    expect(describeBatchWorkerSync(2, 5, 6)).toEqual({
      status: 'fill',
      target: 5,
      toAdd: 3,
      current: 2
    })
    // Exact match reports synced.
    expect(describeBatchWorkerSync(4, 4, 6)).toEqual({
      status: 'synced',
      target: 4,
      toAdd: 0,
      current: 4
    })
    // Existing workers above configured step count are flagged accurately rather than falsely synced.
    expect(describeBatchWorkerSync(5, 3, 6)).toEqual({
      status: 'above-target',
      target: 3,
      toAdd: 0,
      current: 5
    })
    // Step concurrency exceeding global limit disables one-click sync.
    expect(describeBatchWorkerSync(0, 5, 3)).toEqual({
      status: 'invalid',
      target: 3,
      toAdd: 0,
      current: 0
    })
  })

  it('adds workers using the last worker model or fallback and assigns review weights only to review steps', () => {
    let seq = 0
    const nextId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
    const fallback = { provider: 'anthropic' as const, model: 'claude-opus-4-8' }

    const initial = buildAddedWorkers([], 2, fallback, false, nextId)
    expect(initial).toHaveLength(2)
    expect(initial[0]).toEqual({ id: '00000000-0000-4000-8000-000000000001', model: fallback })
    expect(initial[1].weight).toBeUndefined()

    const customExisting: StepWorkerConfig[] = [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', model: { provider: 'deepseek', model: 'deepseek-chat' }, weight: 2 }
    ]
    const synced = syncWorkersToConcurrency(customExisting, 3, fallback, true, nextId)
    expect(synced).toHaveLength(3)
    expect(synced[1]).toEqual({
      id: '00000000-0000-4000-8000-000000000003',
      model: { provider: 'deepseek', model: 'deepseek-chat' },
      weight: 1
    })
    expect(synced[2]).toEqual({
      id: '00000000-0000-4000-8000-000000000004',
      model: { provider: 'deepseek', model: 'deepseek-chat' },
      weight: 1
    })
    // Should not shrink or modify when already at or above target concurrency.
    expect(syncWorkersToConcurrency(synced, 2, fallback, true, nextId)).toBe(synced)
  })

  it('migrates legacy localStorage worker drafts when settings.run.stepWorkers is absent', () => {
    const legacyPayload = JSON.stringify({
      generation: [
        { id: '11111111-1111-4111-8111-111111111111', model: { provider: 'zhongkeyu', model: 'deepseek-v4.1-flash' } }
      ],
      reflection: [
        { id: '22222222-2222-4222-8222-222222222222', model: { provider: 'openai', model: '' }, weight: '2.5' },
        { id: '33333333-3333-4333-8333-333333333333', model: { provider: 'anthropic', model: 'claude-opus-4-8' }, weight: '-1' }
      ]
    })

    const migrated = migrateLegacyWorkerDrafts(structuredClone(DEFAULT_SETTINGS), {
      getItem: (key: string) => (key === 'research-step-worker-drafts' ? legacyPayload : null)
    })

    expect(migrated.run.stepWorkers).toEqual({
      generation: [
        { id: '11111111-1111-4111-8111-111111111111', model: { provider: 'zhongkeyu', model: 'deepseek-v4.1-flash' } }
      ],
      reflection: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          model: DEFAULT_SETTINGS.llm.tiers.highTier,
          weight: 2.5
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          model: { provider: 'anthropic', model: 'claude-opus-4-8' },
          weight: 1
        }
      ]
    })
  })
})
