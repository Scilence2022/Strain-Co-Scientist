import { useEffect, useId, useState } from 'react'
import {
  MAX_WORKER_CONCURRENCY,
  RESEARCH_STEPS,
  modelTierForAgent,
  type AppSettings,
  type ModelRef,
  type ResearchStep,
  type StepWorkerConfig
} from '@shared/domain'
import { PROVIDERS_ORDERED } from '@shared/providers'
import { IconPlus } from '../components/Icons'
import { ModelRefField } from '../components/ModelRefField'
import { useI18n } from '../i18n'
import {
  REVIEW_STEPS,
  buildAddedWorkers,
  clearLegacyWorkerDrafts,
  describeBatchWorkerSync,
  effectiveGlobalConcurrency,
  effectiveStepConcurrency,
  findStepsExceedingGlobalLimit,
  migrateLegacyWorkerDrafts,
  syncWorkersToConcurrency,
  validateStepConcurrency
} from './workerSettings'

export {
  RESEARCH_STEPS,
  buildAddedWorkers,
  clearLegacyWorkerDrafts,
  describeBatchWorkerSync,
  effectiveGlobalConcurrency,
  effectiveStepConcurrency,
  findStepsExceedingGlobalLimit,
  migrateLegacyWorkerDrafts,
  syncWorkersToConcurrency,
  validateStepConcurrency,
  type ResearchStep
}

export function ResearchWorkerDraft({
  step,
  workers: configuredWorkers,
  stepConcurrency,
  globalConcurrency,
  activeModel,
  accounts,
  onWorkersChange,
  onStepConcurrencyChange
}: {
  step: ResearchStep
  workers: StepWorkerConfig[]
  stepConcurrency: number | undefined
  globalConcurrency: number
  activeModel: ModelRef
  accounts: AppSettings['llm']['providers']
  onWorkersChange: (workers: StepWorkerConfig[]) => void
  onStepConcurrencyChange: (value: number) => void
}): JSX.Element {
  const { t } = useI18n()
  const concurrencyId = useId()
  const concurrencyHintId = `${concurrencyId}-hint`
  const weighted = REVIEW_STEPS.has(step)
  const [defaultWorkerId] = useState(() => crypto.randomUUID())
  const workers = syncWorkersToConcurrency(configuredWorkers, 1, activeModel, weighted, () => defaultWorkerId)
  const globalLimit = effectiveGlobalConcurrency(globalConcurrency)
  const [concurrencyInput, setConcurrencyInput] = useState(() => String(stepConcurrency ?? globalLimit))
  const [concurrencyFocused, setConcurrencyFocused] = useState(false)
  const [weightInputs, setWeightInputs] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!concurrencyFocused) {
      setConcurrencyInput(String(stepConcurrency ?? globalLimit))
    }
  }, [stepConcurrency, globalLimit, concurrencyFocused])

  const trimmedConcurrency = concurrencyInput.trim()
  const parsedStepConcurrency = trimmedConcurrency === '' ? NaN : Number(trimmedConcurrency)
  const stepValidation = validateStepConcurrency(parsedStepConcurrency, globalConcurrency)
  const stepConcurrencyValid = stepValidation === 'valid'
  const batchSync = describeBatchWorkerSync(workers.length, parsedStepConcurrency, globalConcurrency)

  const addWorker = () =>
    onWorkersChange(buildAddedWorkers(workers, 1, activeModel, weighted))

  const updateWorker = (id: string, change: Partial<Omit<StepWorkerConfig, 'id'>>) => {
    onWorkersChange(workers.map((worker) => (worker.id === id ? { ...worker, ...change } : worker)))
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
      <div className="research-step-concurrency-bar col gap-sm">
        <div className="field research-step-concurrency-field">
          <label htmlFor={concurrencyId}>{t('settings.workerDraft.stepConcurrency')}</label>
          <div className="research-step-concurrency-controls row wrap gap-sm">
            <input
              id={concurrencyId}
              type="number"
              inputMode="numeric"
              min={1}
              max={globalLimit}
              step={1}
              value={concurrencyInput}
              aria-invalid={!stepConcurrencyValid}
              aria-describedby={concurrencyHintId}
              onFocus={() => setConcurrencyFocused(true)}
              onBlur={() => setConcurrencyFocused(false)}
              onChange={(event) => {
                const raw = event.target.value
                setConcurrencyInput(raw)
                const trimmed = raw.trim()
                const next = trimmed === '' ? NaN : Number(trimmed)
                onStepConcurrencyChange(
                  Number.isInteger(next) && next >= 1 && next <= MAX_WORKER_CONCURRENCY ? next : 0
                )
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={batchSync.status === 'invalid' || batchSync.toAdd <= 0}
              onClick={() =>
                onWorkersChange(syncWorkersToConcurrency(workers, batchSync.target, activeModel, weighted))
              }
            >
              <IconPlus size={14} />{' '}
              {batchSync.status === 'invalid'
                ? t('settings.workerDraft.fixConcurrencyFirst')
                : batchSync.status === 'empty-add'
                  ? t('settings.workerDraft.addBatch', { count: batchSync.toAdd })
                  : batchSync.status === 'fill'
                    ? t('settings.workerDraft.fillToConcurrency', {
                      target: batchSync.target,
                      add: batchSync.toAdd
                    })
                    : batchSync.status === 'synced'
                      ? t('settings.workerDraft.syncedCount', { count: batchSync.target })
                      : t('settings.workerDraft.aboveConcurrencyCount', {
                        current: batchSync.current,
                        target: batchSync.target
                      })}
            </button>
            {stepValidation === 'exceeds-global' && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setConcurrencyInput(String(globalLimit))
                  onStepConcurrencyChange(globalLimit)
                }}
              >
                {t('settings.workerDraft.clampToLimit', { limit: globalLimit })}
              </button>
            )}
          </div>
          <span
            id={concurrencyHintId}
            className={stepConcurrencyValid ? 'hint' : 'form-error'}
            role={stepConcurrencyValid ? undefined : 'alert'}
          >
            {stepValidation === 'out-of-range'
              ? t('settings.concurrencyRangeError', { max: MAX_WORKER_CONCURRENCY })
              : stepValidation === 'exceeds-global'
                ? t('settings.workerDraft.exceedsGlobalLimit', { value: parsedStepConcurrency, limit: globalLimit })
                : t('settings.workerDraft.stepConcurrencyHint', { limit: globalLimit })}
          </span>
        </div>
      </div>
      {workers.map((worker, index) => {
        const weightId = `research-worker-weight-${worker.id}`
        const weightText = weightInputs[worker.id] ?? (worker.weight !== undefined ? String(worker.weight) : '1')
        const numericWeight = weightText.trim() === '' ? NaN : Number(weightText)
        const validWeight = Number.isFinite(numericWeight) && numericWeight > 0 && numericWeight <= 1000
        const hasModel = Boolean(worker.model.model.trim())
        return (
          <fieldset key={worker.id} className="model-tier">
            <legend>{t('settings.workerDraft.worker', { count: index + 1 })}</legend>
            <div className="research-worker-draft-fields">
              <ModelRefField
                value={worker.model}
                accounts={accounts}
                selectable={PROVIDERS_ORDERED}
                tier={modelTierForAgent(step)}
                showLimits={false}
                onChange={(model) => updateWorker(worker.id, { model })}
              />
              {weighted && (
                <div className="field research-worker-draft-weight">
                  <label htmlFor={weightId}>{t('settings.workerDraft.weight')}</label>
                  <input
                    id={weightId}
                    type="number"
                    step="any"
                    value={weightText}
                    aria-invalid={!validWeight}
                    aria-describedby={validWeight ? undefined : `${weightId}-hint`}
                    onChange={(event) => {
                      const raw = event.target.value
                      setWeightInputs((current) => ({ ...current, [worker.id]: raw }))
                      const numeric = raw.trim() === '' ? NaN : Number(raw)
                      updateWorker(worker.id, {
                        weight: Number.isFinite(numeric) && numeric > 0 && numeric <= 1000 ? numeric : 0
                      })
                    }}
                  />
                  {!validWeight && (
                    <span id={`${weightId}-hint`} className="hint">{t('settings.workerDraft.positiveWeight')}</span>
                  )}
                </div>
              )}
              {workers.length > 1 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost research-worker-draft-remove"
                  aria-label={t('settings.workerDraft.remove', { count: index + 1 })}
                  onClick={() => onWorkersChange(workers.filter(({ id }) => id !== worker.id))}
                >
                  {t('settings.removeModelOption')}
                </button>
              )}
            </div>
            {!hasModel && <span className="hint">{t('settings.workerDraft.modelRequired')}</span>}
          </fieldset>
        )
      })}
    </section>
  )
}
