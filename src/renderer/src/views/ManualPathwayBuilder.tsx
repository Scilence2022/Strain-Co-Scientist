import { useI18n } from '../i18n'
import { useId, useMemo, useRef, useState } from 'react'
import {
  MAX_PATHWAY_REACTIONS,
  PATHWAY_EVIDENCE,
  YIELD_KINDS,
  type EngineeringDecision,
  type PathwayDraft,
  type PathwayOption,
  type PathwayReaction
} from '@shared/engineering'
import {
  analyzePathwayReactions,
  flipReactionDirection,
  referenceReactionToPathwayReaction
} from '@shared/pathwayAnalysis'
import type { MetabolicReference as MetabolicReferenceData, ReferenceReaction } from '@shared/metabolicReference'
import { pathwayDraftSchema, pathwayReactionsSchema } from '@shared/validation'
import { IconCheck, IconPlus, IconTrash } from '../components/Icons'
import { MetabolicNetwork } from '../components/MetabolicNetwork'

export interface CitationDraftRow {
  id: number
  title: string
  url: string
  note: string
}

export interface BuilderReactionRow {
  uid: number
  name: string
  reactantsText: string
  productsText: string
  reversible: boolean
  reactionId: string
  ecNumbersText: string
  notes: string
  equation?: string
  definition?: string
  sourcePathwayId?: string
  expanded?: boolean
}

export interface PathwayBuilderDraft {
  editingOptionId?: string
  title: string
  evidence: PathwayDraft['evidence']
  summary: string
  limitations: string
  stepsCount: string
  stepBasis: string
  yieldValue: string
  yieldUnit: string
  yieldKind: (typeof YIELD_KINDS)[number]
  yieldBasis: string
  timeDays: string
  timeBasis: string
  citations: CitationDraftRow[]
  reactions: BuilderReactionRow[]
}

let draftSeq = 1
const nextUid = () => draftSeq++

export function emptyPathwayDraft(): PathwayBuilderDraft {
  return {
    title: '',
    evidence: 'unknown',
    summary: '',
    limitations: '',
    stepsCount: '',
    stepBasis: '',
    yieldValue: '',
    yieldUnit: '',
    yieldKind: 'estimated',
    yieldBasis: '',
    timeDays: '',
    timeBasis: '',
    citations: [{ id: nextUid(), title: '', url: '', note: '' }],
    reactions: []
  }
}

export function pathwayReactionToBuilderRow(reaction: PathwayReaction, expanded = false): BuilderReactionRow {
  return {
    uid: nextUid(),
    name: reaction.name,
    reactantsText: reaction.reactants.join('\n'),
    productsText: reaction.products.join('\n'),
    reversible: reaction.reversible,
    reactionId: reaction.reactionId ?? '',
    ecNumbersText: (reaction.ecNumbers ?? []).join(', '),
    notes: reaction.notes ?? '',
    equation: reaction.equation,
    definition: reaction.definition,
    sourcePathwayId: reaction.sourcePathwayId,
    expanded
  }
}

export function builderRowToPathwayReaction(row: BuilderReactionRow): PathwayReaction {
  const splitLines = (value: string) => value.split('\n').map((s) => s.trim()).filter(Boolean)
  const ecNumbers = row.ecNumbersText.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)
  return {
    name: row.name.trim(),
    reactants: splitLines(row.reactantsText),
    products: splitLines(row.productsText),
    reversible: row.reversible,
    ...(row.reactionId.trim() ? { reactionId: row.reactionId.trim() } : {}),
    ...(ecNumbers.length ? { ecNumbers } : {}),
    ...(row.notes.trim() ? { notes: row.notes.trim() } : {}),
    ...(row.equation ? { equation: row.equation } : {}),
    ...(row.definition ? { definition: row.definition } : {}),
    ...(row.sourcePathwayId ? { sourcePathwayId: row.sourcePathwayId } : {})
  }
}

export function pathwayOptionToBuilderDraft(option: PathwayOption): PathwayBuilderDraft {
  return {
    editingOptionId: option.id,
    title: option.title,
    evidence: option.evidence,
    summary: option.summary,
    limitations: option.limitations,
    stepsCount: option.steps ? String(option.steps.count) : '',
    stepBasis: option.steps?.basis ?? '',
    yieldValue: option.yield ? String(option.yield.value) : '',
    yieldUnit: option.yield?.unit ?? '',
    yieldKind: option.yield?.kind ?? 'estimated',
    yieldBasis: option.yield?.basis ?? '',
    timeDays: option.timeToValidation ? String(option.timeToValidation.days) : '',
    timeBasis: option.timeToValidation?.basis ?? '',
    citations: option.citations?.length
      ? option.citations.map((c) => ({ id: nextUid(), title: c.title, url: c.url ?? '', note: c.note ?? '' }))
      : [{ id: nextUid(), title: '', url: '', note: '' }],
    reactions: (option.reactions ?? []).map((r) => pathwayReactionToBuilderRow(r, false))
  }
}

export function createDraftFromReference(
  ref: Exclude<MetabolicReferenceData, { kind: 'enzyme' }>,
  selectedReactions: ReferenceReaction[],
  defaultLimitations: string
): PathwayBuilderDraft {
  const reactions = selectedReactions.map((r) => referenceReactionToPathwayReaction(r, ref.id))
  const topology = analyzePathwayReactions(reactions)
  const routeSpan = topology.suggestedBasis
  const summaryParts = [
    ref.description?.trim() || `${ref.name} (${ref.id})`,
    routeSpan ? `${routeSpan} (${reactions.length})` : ''
  ].filter(Boolean)

  return {
    title: `${ref.name} (${ref.id})`,
    evidence: 'reported-other-host',
    summary: summaryParts.join(' · '),
    limitations: defaultLimitations,
    stepsCount: reactions.length ? String(reactions.length) : '',
    stepBasis: routeSpan || `${ref.id} (${reactions.length})`,
    yieldValue: '',
    yieldUnit: '',
    yieldKind: 'estimated',
    yieldBasis: '',
    timeDays: '',
    timeBasis: '',
    citations: [{
      id: nextUid(),
      title: `KEGG ${ref.id}: ${ref.name}`,
      url: ref.url,
      note: ''
    }],
    reactions: reactions.map((r) => pathwayReactionToBuilderRow(r, false))
  }
}

export function ManualPathwayBuilder({
  draft,
  selectedPathwayId,
  disabled,
  statusNote,
  onChange,
  onReset,
  onSave
}: {
  draft: PathwayBuilderDraft
  selectedPathwayId?: string
  disabled: boolean
  statusNote?: string
  onChange: (updater: (current: PathwayBuilderDraft) => PathwayBuilderDraft) => void
  onReset: () => void
  onSave: (decision: EngineeringDecision) => Promise<boolean>
}): JSX.Element {
  const { t } = useI18n()
  const formId = useId()
  const [error, setError] = useState('')
  const [savingMode, setSavingMode] = useState<'save' | 'select' | null>(null)
  const submitIntent = useRef<'save' | 'select'>('select')

  const parsedReactionsForPreview = useMemo(
    () => draft.reactions.map(builderRowToPathwayReaction),
    [draft.reactions]
  )
  const validPreviewReactions = useMemo(
    () => parsedReactionsForPreview.filter((r) => r.name && r.reactants.length > 0 && r.products.length > 0),
    [parsedReactionsForPreview]
  )
  const topology = useMemo(() => analyzePathwayReactions(validPreviewReactions), [validPreviewReactions])

  const requiresCitation = draft.evidence.startsWith('reported-')
  const isEditing = !!draft.editingOptionId
  const editingIsSelected = isEditing && draft.editingOptionId === selectedPathwayId

  const updateField = <K extends keyof PathwayBuilderDraft>(key: K, value: PathwayBuilderDraft[K]) => {
    onChange((current) => ({ ...current, [key]: value }))
  }

  const updateReaction = (uid: number, patch: Partial<BuilderReactionRow>) => {
    onChange((current) => ({
      ...current,
      reactions: current.reactions.map((row) => row.uid === uid ? { ...row, ...patch } : row)
    }))
  }

  const moveReaction = (index: number, delta: -1 | 1) => {
    onChange((current) => {
      const target = index + delta
      if (target < 0 || target >= current.reactions.length) return current
      const next = [...current.reactions]
      ;[next[index], next[target]] = [next[target], next[index]]
      return { ...current, reactions: next }
    })
  }

  const flipReaction = (uid: number) => {
    onChange((current) => ({
      ...current,
      reactions: current.reactions.map((row) => {
        if (row.uid !== uid) return row
        const flipped = flipReactionDirection(builderRowToPathwayReaction(row))
        return {
          ...row,
          reactantsText: flipped.reactants.join('\n'),
          productsText: flipped.products.join('\n')
        }
      })
    }))
  }

  const syncStepsFromReactions = () => {
    if (!validPreviewReactions.length) return
    onChange((current) => ({
      ...current,
      stepsCount: String(validPreviewReactions.length),
      stepBasis: topology.suggestedBasis || current.stepBasis || t('builder.defaultStepBasis', { count: validPreviewReactions.length })
    }))
  }

  const draftSummaryFromReactions = () => {
    if (!validPreviewReactions.length) return
    const parts = [
      topology.suggestedBasis
        ? t('builder.autoSummaryRoute', { route: topology.suggestedBasis, count: validPreviewReactions.length })
        : t('builder.autoSummarySteps', { count: validPreviewReactions.length }),
      topology.cofactors.length ? t('builder.autoSummaryCofactors', { cofactors: topology.cofactors.slice(0, 6).join(', ') }) : ''
    ].filter(Boolean)
    updateField('summary', parts.join(' '))
  }

  const handleSubmit = async (selectAfterSave: boolean) => {
    if (disabled || savingMode) return
    setError('')

    const citations = draft.citations
      .map((row) => ({
        title: row.title.trim() || row.url.trim(),
        url: row.url.trim() || undefined,
        note: row.note.trim() || undefined
      }))
      .filter((row) => row.title)

    const stepsCountTrim = draft.stepsCount.trim()
    const stepBasisTrim = draft.stepBasis.trim()
    const yieldValTrim = draft.yieldValue.trim()
    const timeDaysTrim = draft.timeDays.trim()

    const rawDraft: Record<string, unknown> = {
      title: draft.title.trim(),
      summary: draft.summary.trim(),
      evidence: draft.evidence,
      limitations: draft.limitations.trim(),
      ...(citations.length ? { citations } : {}),
      ...(stepsCountTrim
        ? {
            steps: {
              count: Number(stepsCountTrim),
              basis: stepBasisTrim || topology.suggestedBasis || t('builder.defaultStepBasis', { count: Number(stepsCountTrim) || 1 })
            }
          }
        : {}),
      ...(yieldValTrim
        ? {
            yield: {
              value: Number(yieldValTrim),
              unit: draft.yieldUnit.trim(),
              kind: draft.yieldKind,
              basis: draft.yieldBasis.trim()
            }
          }
        : {}),
      ...(timeDaysTrim
        ? {
            timeToValidation: {
              days: Number(timeDaysTrim),
              basis: draft.timeBasis.trim()
            }
          }
        : {})
    }

    const parsedDraft = pathwayDraftSchema.safeParse(rawDraft)
    if (!parsedDraft.success) {
      setError(parsedDraft.error.issues.map((issue) => `${issue.path.join(' · ') || t('builder.fieldFallback')} — ${issue.message}`).join('. '))
      return
    }

    let validatedReactions: PathwayReaction[] = []
    if (draft.reactions.length > 0) {
      const parsedReactions = pathwayReactionsSchema.safeParse(parsedReactionsForPreview)
      if (!parsedReactions.success) {
        setError(parsedReactions.error.issues.map(({ path, message }) =>
          t('reactions.validationIssue', { reaction: Number(path[0]) + 1, reactants: String(path[1] ?? ''), products: message })
        ).join('. '))
        return
      }
      validatedReactions = parsedReactions.data
    }

    setSavingMode(selectAfterSave ? 'select' : 'save')
    try {
      const decision: EngineeringDecision = draft.editingOptionId
        ? {
            action: 'update-pathway',
            optionId: draft.editingOptionId,
            pathway: parsedDraft.data,
            reactions: validatedReactions,
            ...(selectAfterSave ? { select: true } : {})
          }
        : {
            action: 'add-pathway',
            pathway: parsedDraft.data,
            ...(validatedReactions.length ? { reactions: validatedReactions } : {}),
            select: selectAfterSave
          }

      const ok = await onSave(decision)
      if (ok) {
        setError('')
        onReset()
      }
    } finally {
      setSavingMode(null)
    }
  }

  return (
    <form
      id={formId}
      className="pathway-builder col gap-md"
      onSubmit={(event) => {
        event.preventDefault()
        void handleSubmit(submitIntent.current === 'select')
      }}
    >
      <div className="row wrap gap-sm" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="col gap-xs">
          <h3 className="card-subtitle">
            {isEditing ? t('builder.editingPathwayTitle') : t('builder.stepConfigurePathway')}
          </h3>
          <p className="hint">
            {isEditing ? t('builder.editingPathwayHint') : t('builder.configurePathwayHint')}
          </p>
        </div>
        {isEditing && (
          <button type="button" className="btn btn-sm" disabled={disabled || !!savingMode} onClick={onReset}>
            {t('builder.cancelEditMode')}
          </button>
        )}
      </div>

      {statusNote && (
        <div className="pathway-builder-banner row wrap gap-sm" role="status">
          <IconCheck size={15} />
          <span>{statusNote}</span>
        </div>
      )}

      {/* 1. Core metadata */}
      <div className="grid grid-2">
        <div className="field">
          <label htmlFor={`${formId}-title`}>{t('planning.pathwayName')}</label>
          <input
            id={`${formId}-title`}
            required
            disabled={disabled || !!savingMode}
            value={draft.title}
            placeholder={t('builder.titlePlaceholder')}
            onChange={(event) => updateField('title', event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${formId}-evidence`}>{t('planning.evidenceStatus')}</label>
          <select
            id={`${formId}-evidence`}
            disabled={disabled || !!savingMode}
            value={draft.evidence}
            onChange={(event) => updateField('evidence', event.target.value as PathwayDraft['evidence'])}
          >
            {PATHWAY_EVIDENCE.map((status) => (
              <option value={status} key={status}>{t(`pathwayEvidence.${status}`)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <div className="row wrap gap-xs" style={{ justifyContent: 'space-between' }}>
            <label htmlFor={`${formId}-summary`}>{t('planning.routeConceptAndStartingMaterial')}</label>
            {validPreviewReactions.length > 0 && (
              <button
                type="button"
                className="text-button hint"
                disabled={disabled || !!savingMode}
                onClick={draftSummaryFromReactions}
              >
                {t('builder.autoFillSummaryFromReactions')}
              </button>
            )}
          </div>
          <textarea
            id={`${formId}-summary`}
            rows={2}
            required
            disabled={disabled || !!savingMode}
            value={draft.summary}
            placeholder={t('builder.summaryPlaceholder')}
            onChange={(event) => updateField('summary', event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${formId}-limitations`}>{t('planning.tradeoffsAndEvidenceGaps')}</label>
          <textarea
            id={`${formId}-limitations`}
            rows={2}
            required
            disabled={disabled || !!savingMode}
            value={draft.limitations}
            placeholder={t('builder.limitationsPlaceholder')}
            onChange={(event) => updateField('limitations', event.target.value)}
          />
        </div>
      </div>

      {/* 2. Detailed reaction chain assembly */}
      <fieldset className="card col gap-md pathway-assembly-section" disabled={disabled || !!savingMode}>
        <legend>{t('builder.reactionAssemblyLegend', { count: draft.reactions.length, max: MAX_PATHWAY_REACTIONS })}</legend>

        <div className="row wrap gap-sm" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <p className="hint">{t('builder.reactionAssemblyHint')}</p>
          <div className="row wrap gap-xs">
            <button
              type="button"
              className="btn btn-sm"
              disabled={draft.reactions.length >= MAX_PATHWAY_REACTIONS}
              onClick={() => onChange((current) => ({
                ...current,
                reactions: [
                  ...current.reactions,
                  {
                    uid: nextUid(),
                    name: '',
                    reactantsText: '',
                    productsText: '',
                    reversible: false,
                    reactionId: '',
                    ecNumbersText: '',
                    notes: '',
                    expanded: true
                  }
                ]
              }))}
            >
              <IconPlus size={14} />{' '}{t('builder.addCustomReaction')}
            </button>
            {validPreviewReactions.length > 0 && (
              <button type="button" className="btn btn-sm" onClick={syncStepsFromReactions}>
                {t('builder.syncStepsAndBasis')}
              </button>
            )}
            {draft.reactions.length > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => updateField('reactions', [])}
              >
                {t('builder.clearReactions')}
              </button>
            )}
          </div>
        </div>

        {validPreviewReactions.length > 0 && (
          <div className="pathway-topology-summary col gap-xs">
            <div className="row wrap gap-sm">
              <span className="badge accent">{t('builder.totalStepsBadge', { count: topology.stepCount })}</span>
              {topology.entryMetabolites.length > 0 && (
                <span className="hint">
                  {t('builder.precursors')}: <strong>{topology.entryMetabolites.slice(0, 4).join(', ')}</strong>
                </span>
              )}
              {topology.terminalMetabolites.length > 0 && (
                <span className="hint">
                  {t('builder.endProducts')}: <strong>{topology.terminalMetabolites.slice(0, 4).join(', ')}</strong>
                </span>
              )}
              {topology.intermediates.length > 0 && (
                <span className="hint">
                  {t('builder.intermediates')}: {topology.intermediates.slice(0, 4).join(', ')}
                  {topology.intermediates.length > 4 ? ` +${topology.intermediates.length - 4}` : ''}
                </span>
              )}
              {topology.cofactors.length > 0 && (
                <span className="hint">
                  {t('builder.cofactors')}: {topology.cofactors.slice(0, 6).join(', ')}
                </span>
              )}
            </div>
            {topology.disconnected && (
              <p className="pathway-topology-warn">
                {t('builder.disconnectedWarning', { count: topology.componentCount })}
              </p>
            )}
          </div>
        )}

        {draft.reactions.length === 0 ? (
          <div className="pathway-assembly-empty">
            <p className="hint">{t('builder.noReactionsAssembledYet')}</p>
          </div>
        ) : (
          <div className="pathway-reaction-list col gap-sm">
            {draft.reactions.map((row, index) => {
              const preview = parsedReactionsForPreview[index]
              const fieldPrefix = `${formId}-rxn-${row.uid}`
              return (
                <div className="pathway-reaction-card col gap-sm" key={row.uid}>
                  <div className="pathway-reaction-card-head row wrap gap-sm">
                    <div className="col gap-xs" style={{ flex: 1, minWidth: 200 }}>
                      <div className="row wrap gap-xs">
                        <span className="badge mono">#{index + 1}</span>
                        <strong>{row.name.trim() || t('builder.unnamedReaction')}</strong>
                        {row.reactionId.trim() && <span className="badge mono">{row.reactionId.trim()}</span>}
                        {preview.ecNumbers?.map((ec) => (
                          <span key={ec} className="badge mono">EC {ec}</span>
                        ))}
                        <span className="hint">
                          {row.reversible ? t('builder.reversibleTag') : t('builder.irreversibleTag')}
                        </span>
                      </div>
                      {(preview.reactants.length > 0 || preview.products.length > 0) && (
                        <div className="hint">
                          {preview.reactants.join(' + ') || '…'} {row.reversible ? '↔' : '→'} {preview.products.join(' + ') || '…'}
                        </div>
                      )}
                      {row.notes.trim() && <div className="hint">{row.notes.trim()}</div>}
                    </div>
                    <div className="row wrap gap-xs">
                      <button type="button" className="btn btn-sm btn-ghost" disabled={index === 0} onClick={() => moveReaction(index, -1)}>
                        {t('reactions.moveUp')}
                      </button>
                      <button type="button" className="btn btn-sm btn-ghost" disabled={index === draft.reactions.length - 1} onClick={() => moveReaction(index, 1)}>
                        {t('reactions.moveDown')}
                      </button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => flipReaction(row.uid)}>
                        {t('reactions.flipDirection')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => updateReaction(row.uid, { expanded: !row.expanded })}
                      >
                        {row.expanded ? t('builder.collapseReaction') : t('builder.editReaction')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        aria-label={t('reactions.removeReaction', { reaction: index + 1 })}
                        onClick={() => onChange((current) => ({
                          ...current,
                          reactions: current.reactions.filter((item) => item.uid !== row.uid)
                        }))}
                      >
                        <IconTrash size={14} />
                      </button>
                    </div>
                  </div>

                  {row.expanded && (
                    <div className="pathway-reaction-card-edit col gap-sm">
                      <div className="grid grid-2">
                        <div className="field">
                          <label htmlFor={`${fieldPrefix}-name`}>{t('reactions.reactionName')}</label>
                          <input
                            id={`${fieldPrefix}-name`}
                            value={row.name}
                            maxLength={160}
                            required
                            onChange={(event) => updateReaction(row.uid, { name: event.target.value })}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`${fieldPrefix}-rid`}>{t('reactions.keggReactionIdOptional')}</label>
                          <input
                            id={`${fieldPrefix}-rid`}
                            value={row.reactionId}
                            maxLength={40}
                            placeholder="R02061"
                            onChange={(event) => updateReaction(row.uid, { reactionId: event.target.value })}
                          />
                        </div>
                      </div>
                      <div className="grid grid-2">
                        <div className="field">
                          <label htmlFor={`${fieldPrefix}-reactants`}>{t('reactions.reactants')}</label>
                          <textarea
                            id={`${fieldPrefix}-reactants`}
                            rows={2}
                            required
                            placeholder={t('builder.oneMetabolitePerLineShort')}
                            value={row.reactantsText}
                            onChange={(event) => updateReaction(row.uid, { reactantsText: event.target.value })}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`${fieldPrefix}-products`}>{t('reactions.products')}</label>
                          <textarea
                            id={`${fieldPrefix}-products`}
                            rows={2}
                            required
                            placeholder={t('builder.oneMetabolitePerLineShort')}
                            value={row.productsText}
                            onChange={(event) => updateReaction(row.uid, { productsText: event.target.value })}
                          />
                        </div>
                      </div>
                      <div className="grid grid-2">
                        <div className="field">
                          <label htmlFor={`${fieldPrefix}-ec`}>{t('reactions.ecNumbersOptional')}</label>
                          <input
                            id={`${fieldPrefix}-ec`}
                            value={row.ecNumbersText}
                            placeholder="1.1.1.34, 2.3.1.9"
                            onChange={(event) => updateReaction(row.uid, { ecNumbersText: event.target.value })}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`${fieldPrefix}-notes`}>{t('reactions.enzymeOrGeneNotes')}</label>
                          <input
                            id={`${fieldPrefix}-notes`}
                            value={row.notes}
                            maxLength={500}
                            placeholder={t('reactions.enzymeOrGeneNotesPlaceholder')}
                            onChange={(event) => updateReaction(row.uid, { notes: event.target.value })}
                          />
                        </div>
                      </div>
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={row.reversible}
                          onChange={(event) => updateReaction(row.uid, { reversible: event.target.checked })}
                        />
                        {t('reactions.reversibleReaction')}
                      </label>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {validPreviewReactions.length > 0 && (
          <div className="col gap-xs">
            <span className="hint">{t('builder.liveNetworkPreview')}</span>
            <MetabolicNetwork
              key={validPreviewReactions.map((r) => `${r.name}:${r.reactants.join(',')}:${r.products.join(',')}:${r.reversible}`).join('|')}
              reactions={validPreviewReactions}
            />
          </div>
        )}
      </fieldset>

      {/* 3. Steps & optional quantitative estimates */}
      <fieldset className="card grid grid-2" disabled={disabled || !!savingMode}>
        <legend>{t('planning.reactionSteps')}</legend>
        <div className="field">
          <label htmlFor={`${formId}-steps`}>{t('planning.numberOfSteps')}</label>
          <input
            id={`${formId}-steps`}
            type="number"
            min={1}
            max={1000}
            value={draft.stepsCount}
            onChange={(event) => updateField('stepsCount', event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${formId}-stepBasis`}>{t('planning.startEndAndCountingConvention')}</label>
          <input
            id={`${formId}-stepBasis`}
            value={draft.stepBasis}
            placeholder={topology.suggestedBasis || t('builder.stepBasisPlaceholder')}
            onChange={(event) => updateField('stepBasis', event.target.value)}
          />
        </div>
      </fieldset>

      <details className="card advanced">
        <summary>{t('builder.optionalQuantitativeEstimates')}</summary>
        <div className="col gap-md">
          <div className="grid grid-2">
            <div className="field">
              <label htmlFor={`${formId}-yieldVal`}>{t('planning.yieldEstimate')}</label>
              <input
                id={`${formId}-yieldVal`}
                type="number"
                step="any"
                min={0}
                disabled={disabled || !!savingMode}
                value={draft.yieldValue}
                onChange={(event) => updateField('yieldValue', event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${formId}-yieldUnit`}>{t('builder.yieldUnit')}</label>
              <input
                id={`${formId}-yieldUnit`}
                disabled={disabled || !!savingMode}
                value={draft.yieldUnit}
                placeholder="g/L, mol/mol, %"
                onChange={(event) => updateField('yieldUnit', event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${formId}-yieldKind`}>{t('builder.yieldKind')}</label>
              <select
                id={`${formId}-yieldKind`}
                disabled={disabled || !!savingMode}
                value={draft.yieldKind}
                onChange={(event) => updateField('yieldKind', event.target.value as (typeof YIELD_KINDS)[number])}
              >
                {YIELD_KINDS.map((kind) => (
                  <option key={kind} value={kind}>{t(`builder.yieldKind.${kind}`)}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${formId}-yieldBasis`}>{t('builder.yieldBasis')}</label>
              <input
                id={`${formId}-yieldBasis`}
                disabled={disabled || !!savingMode}
                value={draft.yieldBasis}
                placeholder={t('builder.yieldBasisPlaceholder')}
                onChange={(event) => updateField('yieldBasis', event.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-2">
            <div className="field">
              <label htmlFor={`${formId}-timeDays`}>{t('builder.validationDays')}</label>
              <input
                id={`${formId}-timeDays`}
                type="number"
                step="any"
                min={0.1}
                disabled={disabled || !!savingMode}
                value={draft.timeDays}
                onChange={(event) => updateField('timeDays', event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${formId}-timeBasis`}>{t('builder.validationBasis')}</label>
              <input
                id={`${formId}-timeBasis`}
                disabled={disabled || !!savingMode}
                value={draft.timeBasis}
                placeholder={t('builder.validationBasisPlaceholder')}
                onChange={(event) => updateField('timeBasis', event.target.value)}
              />
            </div>
          </div>
        </div>
      </details>

      {/* 4. References / Citations */}
      <fieldset className="card col gap-sm" disabled={disabled || !!savingMode}>
        <legend>
          {t('builder.referencesLegend')}
          {requiresCitation ? ` (${t('builder.requiredForReported')})` : ''}
        </legend>
        {draft.citations.map((citation, index) => (
          <div className="pathway-citation-row grid grid-2" key={citation.id}>
            <div className="field">
              <label htmlFor={`${formId}-cit-title-${citation.id}`}>{t('planning.referenceTitleOrDoi')}</label>
              <input
                id={`${formId}-cit-title-${citation.id}`}
                required={requiresCitation && index === 0}
                value={citation.title}
                onChange={(event) => onChange((current) => ({
                  ...current,
                  citations: current.citations.map((item) => item.id === citation.id ? { ...item, title: event.target.value } : item)
                }))}
              />
            </div>
            <div className="field">
              <label htmlFor={`${formId}-cit-url-${citation.id}`}>{t('planning.referenceUrl')}</label>
              <div className="row gap-xs">
                <input
                  id={`${formId}-cit-url-${citation.id}`}
                  type="url"
                  style={{ flex: 1 }}
                  value={citation.url}
                  onChange={(event) => onChange((current) => ({
                    ...current,
                    citations: current.citations.map((item) => item.id === citation.id ? { ...item, url: event.target.value } : item)
                  }))}
                />
                {draft.citations.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label={t('builder.removeReference')}
                    onClick={() => onChange((current) => ({
                      ...current,
                      citations: current.citations.filter((item) => item.id !== citation.id)
                    }))}
                  >
                    <IconTrash size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
        <div>
          <button
            type="button"
            className="btn btn-sm"
            disabled={draft.citations.length >= 12}
            onClick={() => onChange((current) => ({
              ...current,
              citations: [...current.citations, { id: nextUid(), title: '', url: '', note: '' }]
            }))}
          >
            <IconPlus size={14} />{' '}{t('builder.addReference')}
          </button>
        </div>
      </fieldset>

      {error && <div className="form-error" role="alert">{error}</div>}

      <div className="row wrap gap-sm">
        {isEditing ? (
          <>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={disabled || !!savingMode}
              onClick={() => { submitIntent.current = 'save' }}
            >
              {savingMode === 'save' ? t('common.saving') : t('builder.savePathwayChanges')}
            </button>
            {!editingIsSelected && (
              <button
                className="btn"
                type="submit"
                disabled={disabled || !!savingMode}
                onClick={() => { submitIntent.current = 'select' }}
              >
                {savingMode === 'select' ? t('common.saving') : t('builder.saveAndSelectPathway')}
              </button>
            )}
            <button className="btn btn-ghost" type="button" disabled={!!savingMode} onClick={onReset}>
              {t('common.cancel')}
            </button>
          </>
        ) : (
          <>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={disabled || !!savingMode}
              onClick={() => { submitIntent.current = 'select' }}
            >
              {savingMode === 'select' ? t('common.saving') : t('builder.saveAndSelectPathway')}
            </button>
            <button
              className="btn"
              type="submit"
              disabled={disabled || !!savingMode}
              onClick={() => { submitIntent.current = 'save' }}
            >
              {savingMode === 'save' ? t('common.saving') : t('planning.addToComparison')}
            </button>
            <button
              className="btn btn-ghost"
              type="button"
              disabled={!!savingMode}
              onClick={() => {
                setError('')
                onReset()
              }}
            >
              {t('builder.resetDraft')}
            </button>
          </>
        )}
      </div>
    </form>
  )
}
