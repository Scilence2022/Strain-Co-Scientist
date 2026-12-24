import { predictionText } from '../i18n/display'
import { useI18n } from '../i18n'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { engineeringScope, inEngineeringScope, METABOLIC_TARGET_CATEGORIES, METABOLIC_TARGET_LABELS } from '@shared/engineering'
import { useStore } from '../store/useStore'
import {
  DesignStatusBadge,
  Empty,
  EvidenceBadge,
  OriginBadge,
  VerdictBadge
} from '../components/ui'
import { RecordResultForm, ResultsList } from '../components/Results'
import { Drawer } from '../components/Drawer'
import { ExportButton } from '../components/ExportButton'
import {
  compareDesigns,
  evidenceGradeFor,
  INTERVENTION_LABELS,
  type CriterionKey,
  type StrainDesign
} from '@shared/domain'
import {
  designHostBuildPlan,
  exportBuildPackFasta,
  exportBuildPackGenBank,
  exportBuildPackSbol3,
  exportPrimerOrderCsv
} from '@shared/buildPack'
import {
  canShortlist,
  designGapKeys,
  experimentBrief,
  exportName,
  hasConflictingResults
} from '@shared/workbench'
import { recommendLabBatch, type LabBatchRecommendation } from '@shared/pareto'
import { useAiContext } from '../hooks/useAiContext'

const RelatedEvidence = lazy(() => import('../components/RelatedEvidence'))

type Filter = 'active' | 'all' | 'flagged' | 'rejected'

export function ShortlistButton({ design }: { design: StrainDesign }): JSX.Element {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { refreshSnapshot } = useStore()
  return (
    <div className="col gap-sm">
      <button
        className={`btn btn-sm ${design.status === 'flagged' ? '' : 'btn-primary'}`}
        disabled={busy || !canShortlist(design)}
        title={
          !canShortlist(design)
            ? t('designs.thisDesignNeedsReviewBeforeIt')
            : t('designs.chooseCandidatesForYourLabThis')
        }
        onClick={async () => {
          setBusy(true)
          setError('')
          try {
            await window.api.flagDesign(design.campaignId, design.id, design.status !== 'flagged')
            await refreshSnapshot()
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy
          ? t('common.saving')
          : design.status === 'flagged'
            ? t('designs.removeFromShortlist')
            : t('designs.shortlistForLab')}
      </button>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

export function DesignsExplorer(): JSX.Element {
  const { t, locale, number } = useI18n()
  const { snapshot, selectedDesignId, openDesign, refreshSnapshot } = useStore()
  const [filter, setFilter] = useState<Filter>('active')
  const [search, setSearch] = useState('')
  const [evidence, setEvidence] = useState('all')
  const [category, setCategory] = useState('all')
  const [scope, setScope] = useState('current')
  const [compareIds, setCompareIds] = useState<string[]>([])
  const [comparing, setComparing] = useState(false)
  const [batchRec, setBatchRec] = useState<LabBatchRecommendation | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const designs = useMemo(() => {
    let list = snapshot?.designs ?? []
    if (scope === 'current' && snapshot) list = list.filter((d) => inEngineeringScope(snapshot.campaign, d))
    if (category !== 'all') list = list.filter((d) => d.metabolicTargets?.some((target) => target.category === category))
    if (filter === 'active') list = list.filter(canShortlist)
    else if (filter !== 'all') list = list.filter((d) => d.status === filter)
    if (evidence === 'measured')
      list = list.filter((d) => d.evidence && d.evidence !== 'predicted-only')
    if (evidence === 'unmeasured')
      list = list.filter((d) => !d.evidence || d.evidence === 'predicted-only')
    const query = search.trim().toLowerCase()
    if (query)
      list = list.filter((d) =>
        [
          d.title,
          d.summary,
          d.mechanism,
          d.engineeringScope?.pathway?.title ?? '',
          ...(d.metabolicTargets ?? []).flatMap((target) =>
            [target.name, METABOLIC_TARGET_LABELS[target.category], t(`target.${target.category}`), target.hypothesis, ...target.cofactors ?? []]
          ),
          ...d.interventions.flatMap((iv) => [
            ...iv.targets,
            iv.details,
            INTERVENTION_LABELS[iv.type], t(`intervention.${iv.type}`)
          ])
        ]
          .join(' ')
          .toLowerCase()
          .includes(query)
      )
    return [...list].sort(compareDesigns)
  }, [snapshot?.designs, snapshot?.campaign, filter, evidence, search, category, scope, t])
  useAiContext({
    activeFilters: {
      filter,
      evidence,
      category,
      scope,
      ...(search.trim() ? { search: search.trim().slice(0, 120) } : {})
    },
    summary: `${designs.length} visible design(s) (filter: ${filter})`
  })
  if (!snapshot)
    return (
      <div className="page">
        <Empty title={t('designs.selectAResearchProjectToExplore')} />
      </div>
    )
  const activePathway = engineeringScope(snapshot.campaign)?.pathway
  const hasHistoricalDesigns = snapshot.designs.some((d) => !inEngineeringScope(snapshot.campaign, d))
  const compared = snapshot.designs.filter((d) => compareIds.includes(d.id))
  return (
    <div className="page col gap-lg">
      <div className="page-heading">
        <div>
          <h1>{t('common.candidateDesigns')}</h1>
          <p className="muted">
            {activePathway && `${activePathway.title} · `}{t('designs.compareProposedInterventionsTargetHypothesesAnd')}</p>
        </div>
      </div>
      <div className="strategy-toolbar">
        {hasHistoricalDesigns && <select aria-label={t('designs.designScope')} value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="current">{t('designs.currentHostAndPathway')}</option>
          <option value="all">{t('designs.allProjectDesigns')}</option>
        </select>}
        <select aria-label={t('designs.targetCategory')} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">{t('designs.allTargetCategories')}</option>
          {METABOLIC_TARGET_CATEGORIES.map((entry) => <option key={entry} value={entry}>{t(`target.${entry}`)}</option>)}
        </select>
        <input
          aria-label={t('designs.searchDesignsGenesOrMechanisms')}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('designs.searchGenesPathwaysMechanisms')}
        />
        <select
          aria-label={t('designs.evidenceFilter')}
          value={evidence}
          onChange={(e) => setEvidence(e.target.value)}
        >
          <option value="all">{t('designs.allEvidenceLevels')}</option>
          <option value="measured">{t('designs.withLabSupportOrRefutation')}</option>
          <option value="unmeasured">{t('designs.predictedOnly')}</option>
        </select>
      </div>
      <div className="row wrap gap-sm">
        {(
          [
            ['active', t('designs.candidateStrategies')],
            ['flagged', t('designs.labShortlist')],
            ['all', t('designs.allProposals')],
            ['rejected', t('designs.rejectedInReview')]
          ] as [Filter, string][]
        ).map(([key, label]) => (
          <button
            aria-pressed={filter === key}
            className={`btn btn-sm ${filter === key ? 'btn-primary' : 'btn-ghost'}`}
            key={key}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
        <span className="spacer" />
        <button
          className="btn btn-sm"
          onClick={() => {
            const scoped = snapshot.designs.filter((d) => inEngineeringScope(snapshot.campaign, d))
            setBatchRec(recommendLabBatch(scoped, snapshot.reviews, snapshot.matches, 4))
          }}
        >
          {t('designs.paretoBatchButton')}
        </button>
        <span className="hint">{t('designs.designCount', { count: designs.length })}</span>
      </div>
      {batchRec && batchRec.designIds.length > 0 && (
        <div className="card col gap-sm" role="region" aria-label={t('designs.paretoBatchHeading')}>
          <div className="row wrap gap-sm">
            <strong>{t('designs.paretoBatchHeading')}</strong>
            <span className="hint">{batchRec.coverageSummary}</span>
            <span className="spacer" />
            <button
              className="btn btn-sm btn-primary"
              disabled={batchBusy}
              onClick={async () => {
                setBatchBusy(true)
                try {
                  for (const id of batchRec.designIds) {
                    const target = snapshot.designs.find((d) => d.id === id)
                    if (target && target.status === 'active') await window.api.flagDesign(target.campaignId, id, true)
                  }
                  await refreshSnapshot()
                } finally {
                  setBatchBusy(false)
                }
              }}
            >
              {t('designs.paretoShortlistAll', { count: batchRec.designIds.length })}
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setBatchRec(null)}>{t('designs.clear')}</button>
          </div>
          <div className="col" style={{ gap: 4 }}>
            {batchRec.designIds.map((id) => {
              const item = snapshot.designs.find((d) => d.id === id)
              if (!item) return null
              return (
                <div className="row wrap gap-sm" key={id}>
                  <button className="text-button" onClick={() => openDesign(id)}>{item.title}</button>
                  <span className="hint">{batchRec.rationaleById[id]}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
      <div className="hint">{t('designs.orderedByLabEvidenceThenAi')}</div>
      {compared.length > 0 && (
        <div className="compare-bar" role="status">
          <b>{t('designs.of3Selected', { count: compared.length })}</b>
          <span className="muted">{t('designs.compareChangesPredictedEffectsRisksAnd')}</span>
          <span className="spacer" />
          <button className="btn btn-sm btn-ghost" onClick={() => setCompareIds([])}>{t('designs.clear')}</button>
          <button
            className="btn btn-sm btn-primary"
            disabled={compared.length < 2}
            onClick={() => setComparing(true)}
          >{t('designs.compareSelected')}</button>
        </div>
      )}
      {!designs.length ? (
        <Empty
          title={snapshot.designs.length ? t('designs.noStrategiesMatchTheseFilters') : t('designs.noProposalsYet')}
          hint={
            snapshot.designs.length
              ? t('designs.tryAnotherGeneClearTheSearch')
              : t('designs.startResearchFromTheTopBar')
          }
          action={
            snapshot.designs.length ? (
              <button
                className="btn"
                onClick={() => {
                  setSearch('')
                  setFilter('all')
                  setEvidence('all')
                  setCategory('all')
                  setScope('all')
                }}
              >{t('designs.resetFilters')}</button>
            ) : undefined
          }
        />
      ) : (
        <div className="card table-scroll" style={{ padding: 0 }}>
          <table className="table strategy-table">
            <thead>
              <tr>
                <th>{t('common.compare')}</th>
                <th>{t('designs.strategyProposedChanges')}</th>
                <th>{t('designs.expectedEffect')}</th>
                <th>{t('designs.labEvidence')}</th>
                <th>{t('designs.nextAction')}</th>
              </tr>
            </thead>
            <tbody>
              {designs.map((d) => {
                const activeResults = snapshot.results.filter((r) => r.designId === d.id && r.status === 'recorded')
                const targetCount = activeResults.filter((r) => r.targetId).length
                const designCount = activeResults.length - targetCount
                return (
                  <tr key={d.id} className={selectedDesignId === d.id ? 'selected' : ''}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t('designs.compareDesignAria', { design: d.title })}
                        checked={compareIds.includes(d.id)}
                        disabled={!compareIds.includes(d.id) && compared.length >= 3}
                        onChange={(e) =>
                          setCompareIds((ids) =>
                            e.target.checked ? [...ids, d.id] : ids.filter((id) => id !== d.id)
                          )
                        }
                      />
                    </td>
                    <td>
                      <button className="text-button design-title" onClick={() => openDesign(d.id)}>
                        {d.title}
                      </button>
                      <div className="strategy-summary">{d.summary}</div>
                      <div className="row wrap gap-sm">
                        {(d.metabolicTargets ?? []).map((target) =>
                          <span className="badge accent" key={target.id}>{t(`target.${target.category}`)} · {target.name}</span>
                        )}
                      </div>
                      <div className="row wrap gap-sm">
                        {d.interventions.map((iv, i) => (
                          <span className="intervention-tag" key={i}>
                            {t(`intervention.${iv.type}`)}
                            {iv.targets.length ? ` · ${iv.targets.join(', ')}` : ''}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="prediction-text">{predictionText(t, locale, number, d)}</div>
                      <small className="muted">{t('designs.changes', { count: d.interventions.length, host: d.chassis || t('designs.hostNotSpecified') })}{d.engineeringScope?.pathway && ` · ${d.engineeringScope.pathway.title}`}
                      </small>
                    </td>
                    <td>
                      <EvidenceBadge grade={d.evidence} showPredicted />
                      <div className="hint">{t('designs.wholeDesignTargetResults', { wholeDesign: designCount, targetResults: targetCount })}</div>
                      <div className="hint">{t('designs.suppliedReferences', { count: d.citations.length })}</div>
                      {hasConflictingResults(
                        snapshot.results.filter((r) => r.designId === d.id)
                      ) && <span className="badge warn">{t('common.conflictingResults')}</span>}
                    </td>
                    <td>
                      <div className="col gap-sm">
                        <DesignStatusBadge status={d.status} />
                        <ShortlistButton design={d} />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {comparing && <CompareDrawer designs={compared} onClose={() => setComparing(false)} />}
    </div>
  )
}

function CompareDrawer({
  designs,
  onClose
}: {
  designs: StrainDesign[]
  onClose: () => void
}): JSX.Element {
  const { t, locale, number } = useI18n()
  const { snapshot } = useStore()
  if (!snapshot) return <></>
  const rows: { label: string; render: (d: StrainDesign) => React.ReactNode }[] = [
    {
      label: t('designs.proposedChanges'),
      render: (d) => (
        <div className="col gap-sm">
          {d.interventions.map((iv, i) => (
            <div key={i}>
              <b>{iv.targets.join(', ') || t('designs.targetUnspecified')}</b>
              <div>
                {t(`intervention.${iv.type}`)} · {iv.details}
              </div>
            </div>
          ))}
        </div>
      )
    },
    { label: t('designs.mechanism'), render: (d) => d.mechanism || t('common.notSpecified') },
    {
      label: t('designs.expectedEffect'),
      render: (d) => (
        <>
          {predictionText(t, locale, number, d)}
          <p>{d.predictedEffect}</p>
          <small>{t('designs.reference', { reference: d.quantPrediction?.baselineNote || t('common.notSpecified') })}</small>
        </>
      )
    },
    {
      label: t('designs.labEvidence'),
      render: (d) => (
        <>
          <EvidenceBadge grade={d.evidence} showPredicted />
          <p>
            {t('designs.activeResultRecords', { count: snapshot.results.filter((r) => r.designId === d.id && r.status === 'recorded').length })}</p>
        </>
      )
    },
    { label: t('designs.risksStatedInProposal'), render: (d) => d.risks.join('; ') || t('common.notSpecified') },
    {
      label: t('designs.evidenceGaps'),
      render: (d) =>
        designGapKeys(
          d,
          snapshot.results.filter((r) => r.designId === d.id)
        ).map((key) => t(`gap.${key}`)).join('; ') || t('designs.reviewTheEvidenceAndAssayContext')
    },
    {
      label: t('designs.firstProposedTest'),
      render: (d) =>
        d.experimentalPlan.find((s) => s.phase === 'test')?.description || t('common.notSpecified')
    },
    { label: t('designs.decision'), render: (d) => <ShortlistButton design={d} /> }
  ]
  return (
    <Drawer
      wide
      title={t('designs.compareDesignStrategies')}
      subtitle={t('designs.compareSubtitle')}
      onClose={onClose}
    >
      <div className="drawer-body">
        <ExportButton
          name={exportName(snapshot.campaign, 'strategy-comparison.md')}
          contents={() => experimentBrief(snapshot, designs)}
          label={t('designs.exportComparisonBrief')}
        />
        <div className="table-scroll">
          <table className="table comparison-table">
            <thead>
              <tr>
                <th>{t('designs.decisionFactor')}</th>
                {designs.map((d) => (
                  <th key={d.id}>{d.title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th>{row.label}</th>
                  {designs.map((d) => (
                    <td key={d.id}>
                      {row.render(snapshot.designs.find((item) => item.id === d.id) ?? d)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Drawer>
  )
}

export function DesignDrawer({
  design,
  onClose
}: {
  design: StrainDesign
  onClose: () => void
}): JSX.Element {
  const { t, locale, number } = useI18n()
  const { snapshot, refreshSnapshot } = useStore()
  const [tab, setTab] = useState<'proposal' | 'evidence' | 'experiment'>('proposal')
  const [recordTargetId, setRecordTargetId] = useState<string>()
  const [simBusy, setSimBusy] = useState(false)
  const [simError, setSimError] = useState('')
  const [fastaText, setFastaText] = useState('')
  const resultFormRef = useRef<HTMLDivElement>(null)
  const buildPlan = useMemo(
    () => (snapshot ? designHostBuildPlan(snapshot.campaign, design, fastaText) : null),
    [snapshot, design, fastaText]
  )
  useEffect(() => {
    if (tab !== 'experiment' || !recordTargetId) return
    resultFormRef.current?.scrollIntoView({ block: 'start' })
    resultFormRef.current?.querySelector('select')?.focus({ preventScroll: true })
  }, [tab, recordTargetId])
  if (!snapshot) return <></>
  const reviews = snapshot.reviews.filter((r) => r.designId === design.id)
  const results = snapshot.results.filter((r) => r.designId === design.id)
  const pathway = design.engineeringScope?.pathway
  const gaps = designGapKeys(design, results)
  return (
    <Drawer
      title={design.title}
      subtitle={
        <div className="row wrap gap-sm">
          <EvidenceBadge grade={design.evidence} showPredicted />
          <DesignStatusBadge status={design.status} />
          <OriginBadge origin={design.origin} />
        </div>
      }
      onClose={onClose}
    >
      <div className="detail-tabs" role="tablist" aria-label={t('designs.designDetails')}>
        {(
          [
            ['proposal', t('designs.strategyMechanism')],
            ['evidence', t('designs.evidenceReviews', { count: reviews.length })],
            ['experiment', t('designs.planRecordResults')]
          ] as const
        ).map(([key, label]) => (
          <button
            id={`tab-${key}`}
            role="tab"
            aria-controls="design-panel"
            aria-selected={tab === key}
            key={key}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <div id="design-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="drawer-body">
        {tab === 'proposal' && (
          <>
            <div className="detail-block">
              <h3>{t('designs.theStrategy')}</h3>
              <p className="prose">{design.summary}</p>
              <p className="hint">{t('designs.hostSummary', { host: design.chassis || t('common.notSpecified') })}</p>
              {pathway && <p className="hint">{t('designs.pathwaySummary', { pathway: pathway.title, evidence: t(`pathwayEvidence.${pathway.evidence}`) })}</p>}
            </div>
            <div className="detail-block">
              <h3>{t('designs.whatChangesInTheStrain')}</h3>
              <div className="col gap-sm">
                {design.interventions.map((iv, i) => (
                  <div className="lineage-node" key={i}>
                    <div className="row wrap gap-sm">
                      <span className="badge accent">{t(`intervention.${iv.type}`)}</span>
                      <b className="mono">{iv.targets.join(', ')}</b>
                    </div>
                    <p className="prose">{iv.details}</p>
                  </div>
                ))}
              </div>
            </div>
            <div className="detail-block">
              <h3>{t('designs.metabolicTargetHypotheses')}</h3>
              {design.metabolicTargets?.length ? (
                <div className="col gap-sm">
                  {design.metabolicTargets.map((target) => {
                    const feedback = results.filter((result) => result.targetId === target.id)
                    const recorded = feedback.filter((result) => result.status === 'recorded')
                    return <article className="lineage-node" key={target.id}>
                      <div className="row wrap gap-sm">
                        <b>{target.name}</b>
                        <span className="badge accent">{t(`target.${target.category}`)}</span>
                        {target.cofactors?.length ? <span className="badge">{target.cofactors.join(', ')}</span> : null}
                      </div>
                      <p className="prose">{target.hypothesis}</p>
                      <p className="hint">{t('designs.readout', { readout: target.readout })}</p>
                      <p className="hint">{t('designs.uncertainty', { uncertainty: target.limitation })}</p>
                      <div className="row wrap gap-sm">
                        <EvidenceBadge grade={evidenceGradeFor(feedback, target.id)} showPredicted />
                        <span className="hint">{t('designs.activeResults', { count: recorded.length })}</span>
                        {hasConflictingResults(feedback) && <span className="badge warn">{t('common.conflictingResults')}</span>}
                        <span className="spacer" />
                        <button className="btn btn-sm" onClick={() => {
                          setRecordTargetId(target.id)
                          setTab('experiment')
                        }}>{t('designs.recordTargetFeedback')}</button>
                      </div>
                    </article>
                  })}
                </div>
              ) : <p className="hint">{t('designs.noStructuredTargetHypothesesWereSupplied')}</p>}
            </div>
            <div className="detail-block">
              <h3>{t('designs.whyItMayWork')}</h3>
              <p className="prose">{design.mechanism || t('designs.noMechanisticRationaleSupplied')}</p>
            </div>
            <div className="prediction-callout">
              <span className="eyebrow">{t('designs.modelPrediction')}</span>
              <h3>{predictionText(t, locale, number, design)}</h3>
              <p className="prose">{design.predictedEffect || t('designs.noEffectDescribed')}</p>
              <p className="hint">{t('designs.comparedWith')}{' '}
                {design.quantPrediction?.baselineNote ||
                  t('designs.unspecifiedReferenceClarifyBeforeComparingResults')}
              </p>
            </div>
            <div className="detail-block">
              <div className="row wrap gap-sm" style={{ marginBottom: 6 }}>
                <h3 style={{ margin: 0 }}>{t('designs.simulationHeading')}</h3>
                <span className="spacer" />
                <button
                  className="btn btn-sm"
                  disabled={simBusy}
                  onClick={async () => {
                    setSimBusy(true)
                    setSimError('')
                    try {
                      await window.api.runDesignSimulation(snapshot.campaign.id, design.id)
                      await refreshSnapshot()
                    } catch (err) {
                      setSimError(err instanceof Error ? err.message : String(err))
                    } finally {
                      setSimBusy(false)
                    }
                  }}
                >
                  {simBusy ? t('designs.runningSimulation') : t('designs.runSimulation')}
                </button>
              </div>
              {simError && <p className="form-error" role="alert">{simError}</p>}
              {design.simulation && (
                <div className="lineage-node col gap-sm">
                  <div className="row wrap gap-sm">
                    <span className={`badge ${design.simulation.verdict === 'feasible' ? 'ok' : design.simulation.verdict === 'infeasible' ? 'err' : 'warn'}`}>
                      {t(`designs.simulationVerdict.${design.simulation.verdict}`)}
                    </span>
                    <span className="badge mono">{design.simulation.backend} · {design.simulation.modelId}</span>
                    {typeof design.simulation.growthRatio === 'number' && (
                      <span className="hint mono">FBA μ/μ₀ = {(design.simulation.growthRatio * 100).toFixed(1)}%</span>
                    )}
                    {typeof design.simulation.mdfKjMol === 'number' && (
                      <span className="hint mono">MDF = {design.simulation.mdfKjMol.toFixed(2)} kJ/mol</span>
                    )}
                  </div>
                  {design.simulation.cofactorBalance && (
                    <div className="hint mono">{design.simulation.cofactorBalance.summary}</div>
                  )}
                  {design.simulation.essentialityAlerts.map((alert, idx) => (
                    <div className="form-error" key={idx}>{alert}</div>
                  ))}
                  {design.simulation.notes.map((note, idx) => (
                    <div className="hint" key={idx}>{note}</div>
                  ))}
                </div>
              )}
            </div>
            <div className="detail-block">
              <h3>{t('designs.tradeoffsFailureModes')}</h3>
              {design.risks.length ? (
                <ul className="list-tight prose">
                  {design.risks.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              ) : (
                <p className="hint">{t('designs.noRisksDocumentedInThisProposal')}</p>
              )}
            </div>
            {gaps.length > 0 && (
              <div className="evidence-gaps">
                <h3>{t('designs.checkBeforeChoosingThisDesign')}</h3>
                <ul className="list-tight">
                  {gaps.map((gap) => (
                    <li key={gap}>{t(`gap.${gap}`)}</li>
                  ))}
                </ul>
              </div>
            )}
            <details className="advanced">
              <summary>{t('designs.aiComparisonMetricsDesignLineage')}</summary>
              <p>{t('designs.aiComparisonScoreEloWins', { elo: design.elo, wins: design.wins, losses: design.losses })}{' '}{t('designs.lossesNoveltyAssessment10TheseAre', { novelty: design.novelty })}</p>
              {design.lineage.strategy && (
                <p>{t('designs.refinement', { strategy: t(`evolution.${design.lineage.strategy}`) })}</p>
              )}
              {design.lineage.parentIds.map((id) => (
                <p key={id}>{t('designs.parent', { parent: snapshot.designs.find((d) => d.id === id)?.title || id })}</p>
              ))}
            </details>
          </>
        )}
        {tab === 'evidence' && (
          <>
            <div className="detail-block">
              <h3>{t('designs.experimentalEvidence')}</h3>
              {hasConflictingResults(results) && (
                <p className="evidence-gaps">{t('designs.recordedResultsDisagreeCompareBatchConditions')}</p>
              )}
              <ResultsList results={results} design={design} onChanged={refreshSnapshot} />
            </div>
            <Suspense fallback={<p className="hint">{t('designs.loadingRelatedEvidence')}</p>}>
              <RelatedEvidence snapshot={snapshot} designId={design.id} />
            </Suspense>
            <div className="detail-block">
              <h3>{t('designs.referencesSuppliedWithTheProposal', { count: design.citations.length })}</h3>
              <p className="hint">{t('designs.aListedReferenceIsASource')}</p>
              <p className="hint">{t('citation.scope')}</p>
              {design.citations.length ? (
                design.citations.map((c, i) => (
                  <div className="reference-item" key={i}>
                    <div className="row wrap gap-sm">
                      {c.url ? (
                        <a href={c.url} target="_blank" rel="noreferrer">
                          {c.title} ↗
                        </a>
                      ) : (
                        <b>{c.title}</b>
                      )}
                      {c.verification && (
                        <span
                          className={`badge ${
                            c.verification.status === 'verified'
                              ? 'ok'
                              : c.verification.status === 'contradicted'
                                ? 'err'
                                : c.verification.status === 'metadata-mismatch'
                                  ? 'warn'
                                  : ''
                          }`}
                          title={c.verification.note}
                        >
                          {t(`designs.citationStatus.${c.verification.status}`)}
                        </span>
                      )}
                    </div>
                    {c.verification && (
                      <div className="hint" style={{ fontSize: 'var(--fs-xs)' }}>
                        {c.verification.resolvedDoi ? `DOI: ${c.verification.resolvedDoi} · ` : ''}
                        {t(`citation.source.${c.verification.source}`)} · {new Date(c.verification.checkedAt).toLocaleString(locale)}
                        {c.verification.canonicalTitle && c.verification.canonicalTitle !== c.title ? ` · ${c.verification.canonicalTitle}` : ''}
                        {c.verification.note ? ` · ${c.verification.note}` : ''}
                      </div>
                    )}
                    {c.note && <p className="prose">{c.note}</p>}
                  </div>
                ))
              ) : (
                <p className="muted">{t('common.noReferencesSupplied')}</p>
              )}
            </div>
            <div className="detail-block">
              <h3>{t('designs.reviews', { count: reviews.length })}</h3>
              <div className="col gap-md">
                {reviews.map((r) => (
                  <div className="lineage-node" key={r.id}>
                    <div className="row wrap gap-sm">
                      <span className="badge">{t(`review.${r.type}`)}</span>
                      <VerdictBadge verdict={r.verdict} />
                      <span className="muted">{r.author}</span>
                    </div>
                    <p className="prose">{r.narrative}</p>
                    {r.evidence.length > 0 && (
                      <ul className="list-tight prose">
                        {r.evidence.map((e, i) => (
                          <li key={i}>{e}</li>
                        ))}
                      </ul>
                    )}
                    <details>
                      <summary>{t('designs.reviewScores')}</summary>
                      {(Object.entries(r.scores) as [CriterionKey, number][]).map(
                        ([key, value]) => (
                          <p key={key}>
                            {t(`criterion.${key}`)}: {value}/10
                          </p>
                        )
                      )}
                    </details>
                  </div>
                ))}
                {!reviews.length && <p className="muted">{t('designs.noReviewsRecordedYet')}</p>}
              </div>
            </div>
          </>
        )}
        {tab === 'experiment' && (
          <>
            <div className="detail-block">
              <h3>{t('designs.proposedDesignBuildTestLearnPlan')}</h3>
              <p className="hint">{t('designs.useThisAsAPlanningBrief')}</p>
              <div className="col gap-sm">
                {design.experimentalPlan.map((s, i) => (
                  <div className="lineage-node" key={i}>
                    <span className="badge blue">{t(`phase.${s.phase}`)}</span>
                    <p className="prose">{s.description}</p>
                  </div>
                ))}
                {!design.experimentalPlan.length && <p>{t('designs.noExperimentPlanSupplied')}</p>}
              </div>
            </div>
            {design.constructSuggestions.length > 0 && (
              <details className="advanced">
                <summary>{t('designs.constructSequenceSuggestions', { count: design.constructSuggestions.length })}</summary>
                {design.constructSuggestions.map((c, i) => (
                  <div className="lineage-node" key={i}>
                    <b>{c.label}</b>
                    <span className="badge">
                      {c.source === 'model' ? t('common.modelSuggestion') : t('designs.codexomicsOutput')}
                    </span>
                    <p>{c.detail}</p>
                    {c.sequence && <code style={{ overflowWrap: 'anywhere' }}>{c.sequence}</code>}
                  </div>
                ))}
              </details>
            )}
            {buildPlan && (
              <div className="detail-block col gap-sm">
                <div className="row wrap gap-sm">
                  <h3 style={{ margin: 0 }}>{t('designs.buildPackHeading')}</h3>
                  <span className="badge">{buildPlan.hostRule.organism}</span>
                  <span className="badge mono">{buildPlan.hostRule.homologyArmBp} bp arms · {buildPlan.hostRule.pam}</span>
                </div>
                <p className="hint">{buildPlan.hostRule.editingSystem} — {buildPlan.hostRule.assemblyNotes}</p>
                <textarea
                  className="input mono"
                  rows={3}
                  placeholder={t('designs.buildPackFastaPlaceholder')}
                  value={fastaText}
                  onChange={(e) => setFastaText(e.target.value)}
                />
                <div className="col gap-sm">
                  {buildPlan.targets.map((targetSpec, idx) => (
                    <div key={`${targetSpec.target}-${idx}`} className="lineage-node">
                      <div className="row wrap gap-sm">
                        <b className="mono">{targetSpec.target}</b>
                        <span className="badge accent">{t(`intervention.${targetSpec.interventionType}`)}</span>
                        {targetSpec.sequenceRequired ? (
                          <span className="badge warn">{t('designs.sequenceRequiredBadge')}</span>
                        ) : (
                          <span className="badge mono">
                            {targetSpec.guides.length} sgRNA · {targetSpec.primers.length} primers
                          </span>
                        )}
                      </div>
                      <ul className="list-tight hint" style={{ marginTop: 4 }}>
                        {targetSpec.notes.map((n, ni) => (
                          <li key={ni}>{n}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
                <div className="row wrap gap-sm">
                  <ExportButton
                    name={exportName(snapshot.campaign, `${design.id}-build.gb`)}
                    contents={() => exportBuildPackGenBank(buildPlan)}
                    label={t('designs.exportGenBank')}
                    filters={[{ name: 'GenBank', extensions: ['gb', 'gbk'] }]}
                  />
                  <ExportButton
                    name={exportName(snapshot.campaign, `${design.id}-build.sbol.json`)}
                    contents={() => exportBuildPackSbol3(buildPlan)}
                    label={t('designs.exportSbol3')}
                    filters={[{ name: 'SBOL3 JSON-LD', extensions: ['json'] }]}
                  />
                  <ExportButton
                    name={exportName(snapshot.campaign, `${design.id}-build.fasta`)}
                    contents={() => exportBuildPackFasta(buildPlan)}
                    label={t('designs.exportFasta')}
                    filters={[{ name: 'FASTA', extensions: ['fasta', 'fa'] }]}
                  />
                  <ExportButton
                    name={exportName(snapshot.campaign, `${design.id}-primers.csv`)}
                    contents={() => exportPrimerOrderCsv(buildPlan)}
                    label={t('designs.exportPrimersCsv')}
                    csv
                  />
                </div>
              </div>
            )}
            <div className="detail-block" ref={resultFormRef}>
              <h3>{t('designs.recordAMeasuredOutcome')}</h3>
              <RecordResultForm
                key={JSON.stringify([design.id, recordTargetId])}
                campaignId={design.campaignId}
                designId={design.id}
                initialTargetId={recordTargetId}
                onDone={refreshSnapshot}
              />
            </div>
            <div className="detail-block">
              <h3>{t('designs.resultHistory')}</h3>
              <ResultsList results={results} design={design} onChanged={refreshSnapshot} />
            </div>
          </>
        )}
      </div>
      <div className="drawer-footer">
        <ShortlistButton design={design} />
        <span className="spacer" />
        <ExportButton
          name={exportName(snapshot.campaign, `${design.id}-brief.md`)}
          contents={() => experimentBrief(snapshot, [design])}
          label={t('designs.exportDesignBrief')}
        />
      </div>
    </Drawer>
  )
}
