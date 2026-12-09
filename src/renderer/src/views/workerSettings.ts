import { z } from 'zod'
import {
  MAX_WORKER_CONCURRENCY,
  RESEARCH_STEPS,
  modelTierForAgent,
  type AppSettings,
  type ModelRef,
  type ResearchStep,
  type StepWorkerConfig
} from '@shared/domain'
import { PROVIDER_IDS } from '@shared/providers'

export const REVIEW_STEPS = new Set<ResearchStep>(['reflection', 'ranking', 'meta-review'])
export const WORKER_DRAFT_STORAGE_KEY = 'research-step-worker-drafts'

const legacyWorkerDraftSchema = z.object({
  id: z.string().uuid(),
  model: z.object({
    provider: z.enum(PROVIDER_IDS as [(typeof PROVIDER_IDS)[number], ...(typeof PROVIDER_IDS)[number][]]),
    profileId: z.string().uuid().optional(),
    model: z.string()
  }),
  weight: z.string().optional()
})
const legacyWorkerDraftsSchema = z.partialRecord(z.enum(RESEARCH_STEPS), z.array(legacyWorkerDraftSchema))

export function effectiveGlobalConcurrency(concurrency: number): number {
  return Number.isFinite(concurrency)
    ? Math.max(1, Math.min(MAX_WORKER_CONCURRENCY, Math.floor(concurrency)))
    : 1
}

export function effectiveStepConcurrency(run: AppSettings['run'], step: ResearchStep): number {
  const globalLimit = effectiveGlobalConcurrency(run.concurrency)
  const configured = run.stepConcurrency?.[step]
  if (typeof configured === 'number' && Number.isFinite(configured)) {
    return Math.min(globalLimit, Math.max(1, Math.min(MAX_WORKER_CONCURRENCY, Math.floor(configured))))
  }
  return globalLimit
}

export type StepConcurrencyValidation = 'valid' | 'out-of-range' | 'exceeds-global'

export function validateStepConcurrency(
  value: number | undefined,
  globalConcurrency: number
): StepConcurrencyValidation {
  const globalLimit = effectiveGlobalConcurrency(globalConcurrency)
  if (value === undefined) return 'valid'
  if (!Number.isInteger(value) || value < 1 || value > MAX_WORKER_CONCURRENCY) {
    return 'out-of-range'
  }
  if (value > globalLimit) return 'exceeds-global'
  return 'valid'
}

export function findStepsExceedingGlobalLimit(run: AppSettings['run']): ResearchStep[] {
  return RESEARCH_STEPS.filter(
    (step) => validateStepConcurrency(run.stepConcurrency?.[step], run.concurrency) === 'exceeds-global'
  )
}

export interface BatchWorkerSyncState {
  status: 'invalid' | 'empty-add' | 'fill' | 'synced' | 'above-target'
  target: number
  toAdd: number
  current: number
}

export function describeBatchWorkerSync(
  currentCount: number,
  stepConcurrency: number | undefined,
  globalConcurrency: number
): BatchWorkerSyncState {
  const current = Math.max(0, Math.floor(currentCount))
  const globalLimit = effectiveGlobalConcurrency(globalConcurrency)
  const validation = validateStepConcurrency(stepConcurrency, globalConcurrency)
  if (validation !== 'valid') {
    return { status: 'invalid', target: globalLimit, toAdd: 0, current }
  }
  const target = stepConcurrency ?? globalLimit
  if (current === 0) {
    return { status: 'empty-add', target, toAdd: target, current }
  }
  if (current < target) {
    return { status: 'fill', target, toAdd: target - current, current }
  }
  if (current === target) {
    return { status: 'synced', target, toAdd: 0, current }
  }
  return { status: 'above-target', target, toAdd: 0, current }
}

export function buildAddedWorkers(
  existing: StepWorkerConfig[],
  countToAdd: number,
  fallbackModel: ModelRef,
  weighted: boolean,
  createId: () => string = () => crypto.randomUUID()
): StepWorkerConfig[] {
  const toAdd = Math.floor(countToAdd)
  if (!Number.isFinite(toAdd) || toAdd <= 0) return existing
  const lastModel = existing.at(-1)?.model
  const template = lastModel && lastModel.model.trim() ? lastModel : fallbackModel
  const added = Array.from({ length: toAdd }, () => ({
    id: createId(),
    model: { ...template },
    ...(weighted ? { weight: 1 } : {})
  }))
  return [...existing, ...added]
}

export function syncWorkersToConcurrency(
  existing: StepWorkerConfig[],
  targetConcurrency: number,
  fallbackModel: ModelRef,
  weighted: boolean,
  createId?: () => string
): StepWorkerConfig[] {
  const needed = Math.max(0, Math.floor(targetConcurrency) - existing.length)
  if (needed <= 0) return existing
  return buildAddedWorkers(existing, needed, fallbackModel, weighted, createId)
}

export function migrateLegacyWorkerDrafts(
  settings: AppSettings,
  storage?: Pick<Storage, 'getItem'>
): AppSettings {
  if (settings.run.stepWorkers !== undefined) return settings
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!store) return settings
  try {
    const raw = store.getItem(WORKER_DRAFT_STORAGE_KEY)
    if (!raw) return settings
    const parsed = legacyWorkerDraftsSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return settings

    const migrated: Partial<Record<ResearchStep, StepWorkerConfig[]>> = {}
    for (const step of RESEARCH_STEPS) {
      const entries = parsed.data[step]
      if (!entries?.length) continue
      const activeModel = settings.llm.overrides[step] ?? settings.llm.tiers[modelTierForAgent(step)]
      const weighted = REVIEW_STEPS.has(step)
      migrated[step] = entries.map((entry) => {
        const model = entry.model.model.trim() ? entry.model : { ...activeModel }
        if (!weighted) return { id: entry.id, model }
        const parsedWeight = Number(entry.weight ?? '1')
        const weight = Number.isFinite(parsedWeight) && parsedWeight > 0 && parsedWeight <= 1000 ? parsedWeight : 1
        return { id: entry.id, model, weight }
      })
    }
    if (Object.keys(migrated).length === 0) return settings
    return { ...settings, run: { ...settings.run, stepWorkers: migrated } }
  } catch {
    return settings
  }
}

export function clearLegacyWorkerDrafts(storage?: Pick<Storage, 'removeItem'>): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!store) return
  try {
    store.removeItem(WORKER_DRAFT_STORAGE_KEY)
  } catch {
    // Ignore storage cleanup errors on restricted devices.
  }
}
