import { z } from 'zod'
import type { AppSettings, ModelRef } from '@shared/domain'
import { PROVIDER_IDS, PROVIDERS_ORDERED } from '@shared/providers'
import { IconPlus } from '../components/Icons'
import { ModelRefField } from '../components/ModelRefField'
import { useI18n } from '../i18n'

export const RESEARCH_STEPS = ['generation', 'reflection', 'ranking', 'proximity', 'evolution', 'meta-review'] as const
export type ResearchStep = typeof RESEARCH_STEPS[number]
const REVIEW_STEPS = new Set<ResearchStep>(['reflection', 'ranking', 'meta-review'])
const STORAGE_KEY = 'research-step-worker-drafts'

const workerDraftSchema = z.object({
  id: z.string().uuid(),
  model: z.object({
    provider: z.enum(PROVIDER_IDS as [(typeof PROVIDER_IDS)[number], ...(typeof PROVIDER_IDS)[number][]]),
    profileId: z.string().uuid().optional(),
    model: z.string()
  }),
  weight: z.string().optional()
})
const workerDraftsSchema = z.record(z.enum(RESEARCH_STEPS), z.array(workerDraftSchema))
type WorkerDraft = z.infer<typeof workerDraftSchema>

export function readWorkerDrafts(): z.infer<typeof workerDraftsSchema> {
  try {
    const result = workerDraftsSchema.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
    return result.success ? result.data : {}
  } catch {
    return {}
  }
}

export function writeWorkerDrafts(value: z.infer<typeof workerDraftsSchema>): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
}

export function ResearchWorkerDraft({ step, workers, activeModel, accounts, onChange, saveFailed }: {
  step: ResearchStep
  workers: WorkerDraft[]
  activeModel: ModelRef
  accounts: AppSettings['llm']['providers']
  onChange: (workers: WorkerDraft[]) => void
  saveFailed: boolean
}): JSX.Element {
  const { t } = useI18n()
  const weighted = REVIEW_STEPS.has(step)

  const addWorker = () => onChange([
    ...workers,
    { id: crypto.randomUUID(), model: activeModel, ...(weighted ? { weight: '1' } : {}) }
  ])

  const updateWorker = (id: string, change: Partial<Omit<WorkerDraft, 'id'>>) => {
    onChange(workers.map((worker) => worker.id === id ? { ...worker, ...change } : worker))
  }

  return (
    <section className="card research-step-detail col gap-md" aria-labelledby="research-worker-draft-title">
      <header className="row wrap gap-sm">
        <h3 id="research-worker-draft-title">{t(`agent.${step}`)}</h3>
        <span className="spacer" />
        <button type="button" className="btn btn-sm" onClick={addWorker}>
          <IconPlus size={14} /> {t('settings.workerDraft.add')}
        </button>
      </header>
      {!workers.length && <p className="hint">{t('settings.workerDraft.empty')}</p>}
      {workers.map((worker, index) => {
        const weightId = `research-worker-weight-${worker.id}`
        const weight = worker.weight ?? '1'
        const numericWeight = Number(weight)
        const validWeight = Number.isFinite(numericWeight) && numericWeight > 0
        return (
          <fieldset key={worker.id} className="model-tier">
            <legend>{t('settings.workerDraft.worker', { count: index + 1 })}</legend>
            <div className="research-worker-draft-fields">
              <ModelRefField value={worker.model} accounts={accounts} selectable={PROVIDERS_ORDERED} showLimits={false}
                onChange={(model) => updateWorker(worker.id, { model })} />
              {weighted && (
                <div className="field research-worker-draft-weight">
                  <label htmlFor={weightId}>{t('settings.workerDraft.weight')}</label>
                  <input id={weightId} type="number" step="any" value={weight} aria-invalid={!validWeight}
                    aria-describedby={validWeight ? undefined : `${weightId}-hint`}
                    onChange={(event) => updateWorker(worker.id, { weight: event.target.value })} />
                  {!validWeight && <span id={`${weightId}-hint`} className="hint">{t('settings.workerDraft.positiveWeight')}</span>}
                </div>
              )}
              <button type="button" className="btn btn-sm btn-ghost research-worker-draft-remove"
                aria-label={t('settings.workerDraft.remove', { count: index + 1 })}
                onClick={() => onChange(workers.filter(({ id }) => id !== worker.id))}>
                {t('settings.removeModelOption')}
              </button>
            </div>
          </fieldset>
        )
      })}
      {saveFailed && <p className="form-error" role="alert">{t('settings.workerDraft.saveFailed')}</p>}
    </section>
  )
}
