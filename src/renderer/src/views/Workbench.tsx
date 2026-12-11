import { cultureModeLabel, hostLabel, predictionText } from '../i18n/display'
import { useI18n } from '../i18n'
import { useState } from 'react'
import { currentBatch } from '@shared/resultNotebook'
import { literatureResearch, shouldReviewLiterature } from '@shared/literature'
import { LabReferenceEditor } from '../components/LabReferenceEditor'
import { useStore } from '../store/useStore'
import { compareDesigns } from '@shared/domain'
import { effectiveHost, engineeringScope, engineeringScopeId, hostKey, inEngineeringScope } from '@shared/engineering'
import { scopedMetaReviews } from '@shared/roadmap'
import { usesPathwayWorkflow } from '@shared/studyResearch'
import {
  designGapKeys,
  experimentBrief,
  exportName,
  labContextEntries
} from '@shared/workbench'
import { Empty, EvidenceBadge, CampaignStatusPill } from '../components/ui'
import { ExportButton } from '../components/ExportButton'
import { IconEdit } from '../components/Icons'
import { KnowledgeCoverage } from './KnowledgeCoverage'
import { useAiContext } from '../hooks/useAiContext'

export function Workbench(): JSX.Element {
  const { t, locale, number } = useI18n()
  const { snapshot, projects, selectedProjectId, settings, setView, openDesign, openExperiments, requestCreateStudy, requestEditStudy } = useStore()
  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null
  const [editingReference, setEditingReference] = useState(false)
  useAiContext(
    snapshot
      ? {
          summary: `${snapshot.campaign.title} (${snapshot.designs.length} designs, ${snapshot.results.length} results)`
        }
      : { summary: activeProject ? `Project ${activeProject.title} (no study selected)` : 'Workspace welcome' }
  )
  if (!snapshot)
    return (
      <div className="page workbench col gap-lg">
        <div className="welcome">
          <div className="eyebrow">
            {activeProject ? activeProject.title : t('workbench.yourStrainEngineeringWorkspace')}
          </div>
          <h1>
            {activeProject
              ? t('projects.noStudiesYetTitle')
              : <>{t('workbench.fromAProductionBottleneck')}<br />{t('workbench.toYourNextExperiment')}</>}
          </h1>
          <p>{activeProject ? t('projects.noStudiesYetHint') : t('workbench.chooseAHostAndPathwayIdentify')}</p>
          {activeProject ? (
            <div className="row gap-sm">
              <button className="btn btn-primary" onClick={() => requestCreateStudy(activeProject.id)}>
                {t('projects.createFirstStudy')}
              </button>
              <button className="btn" onClick={() => setView('hosts')}>
                {t('projects.planEngineering')}
              </button>
            </div>
          ) : (
            <button className="btn btn-primary" onClick={() => setView('campaigns')}>{t('workbench.defineAResearchProject')}</button>
          )}
        </div>
        <div className="workflow-grid">
          {[
            [t('common.chooseAHost'), t('workbench.compareChassisFitStrainBackgroundAnd')],
            [t('workbench.comparePathways'), t('workbench.weighValidationTimeYieldReactionCount')],
            [t('workbench.analyzeTargets'), t('workbench.identifyBottlenecksAndChooseMeasurementsThat')],
            [t('workbench.learnFromResults'), t('workbench.useMeasuredOutcomesAndControlsTo')]
          ].map(([title, description]) => (
            <div className="card" key={title}>
              <h3>{title}</h3>
              <p className="muted">{description}</p>
            </div>
          ))}
        </div>
      </div>
    )
  const { campaign } = snapshot
  const host = effectiveHost(campaign)
  const pathway = engineeringScope(campaign)?.pathway
  const literature = literatureResearch(campaign)
  const pathwayWorkflow = usesPathwayWorkflow(campaign.researchType)
  const currentDesigns = snapshot.designs.filter((design) => inEngineeringScope(campaign, design))
  const currentIds = new Set(currentDesigns.map((design) => design.id))
  const results = snapshot.results.filter((result) => currentIds.has(result.designId))
  const candidates = currentDesigns
    .filter((d) => d.status === 'active' || d.status === 'flagged')
    .sort(compareDesigns)
  const queue = currentBatch(snapshot)
  const shortlist = queue.map(({ design }) => design)
  const pendingCount = queue.filter(({ whole }) => !whole).length
  const recorded = results.filter((r) => r.status === 'recorded')
  const tested = new Set(recorded.map((r) => r.designId)).size
  const supported = candidates.filter(
    (d) => d.evidence === 'measured-confirmed' || d.evidence === 'measured-partial'
  ).length
  const targetFeedback = recorded.filter((r) => r.targetId).length
  const latest = scopedMetaReviews(snapshot.metaReviews, engineeringScopeId(campaign)).at(-1)
  const lab = campaign.labContext
  const studyReference = {
    title: t('workbench.reviewStudyReference'),
    text: t('workbench.studyReferenceNextStep'),
    action: t('workbench.edit'),
    view: 'reference' as const
  }
  const initialStep = () => {
    switch (literature.status) {
      case 'needs-host':
        return { title: t('workbench.chooseAHostForThisGoal'), text: t('workbench.compareCandidateChassisOrSpecifyThe'), action: t('workbench.reviewHosts'), view: 'hosts' as const }
      case 'needs-pathway':
        return { title: t('workbench.comparePathwaysInYourHost'), text: t('workbench.selectARouteToFocusThe'), action: t('workbench.reviewPathways'), view: 'pathways' as const }
      case 'pending':
        return { title: t('literature.step'), text: t('literature.researchHelp'), action: t('literature.openResearchStep'), view: 'literature-research' as const }
      default:
        return { title: t('workbench.yourEngineeringPlanIsReady'), text: t('literature.continueHelp'), action: t('planning.openCandidateDesigns'), view: 'designs' as const }
    }
  }
  const needsSelection = literature.status === 'needs-host' || (literature.status === 'needs-pathway' && campaign.status !== 'running')
  const processedLiterature = literature.status === 'completed' || literature.status === 'deferred'
  const readyForDesigns = processedLiterature && campaign.status !== 'running' && !pendingCount && !recorded.length
  const planningFirst = pathwayWorkflow && (shouldReviewLiterature(snapshot) ||
    (!candidates.length && (needsSelection || campaign.status === 'draft' || readyForDesigns)))
  const next = planningFirst
    ? initialStep()
    : pendingCount
      ? { title: t('workbench.shortlistedAwaitingResults', { count: pendingCount }), text: t('workbench.recordTheControlBatchConditionsAnd'), action: t('workbench.openExperiments'), view: 'experiments' as const }
      : recorded.length
        ? { title: t('workbench.useMeasuredResultsToRefineThe'), text: t('workbench.reviewSupportRefutationAndUnresolvedObservations'), action: t('workbench.reviewFeedback'), view: 'experiments' as const }
        : candidates.length
          ? { title: t('workbench.chooseTargetHypothesesToTest'), text: t('workbench.compareTheExpectedEffectReadoutAnd'), action: t('workbench.compareCandidateDesigns'), view: 'designs' as const }
          : !pathwayWorkflow && campaign.status !== 'running'
            ? studyReference
            : { title: campaign.status === 'running' ? t('workbench.targetAnalysisIsInProgress') : t('workbench.yourEngineeringPlanIsReady'), text: t('workbench.reviewTheExperimentalReferenceAndUse'), action: t(pathwayWorkflow ? 'workbench.reviewThePlan' : 'planning.openCandidateDesigns'), view: pathwayWorkflow ? 'pathways' as const : 'designs' as const }
  return (
    <div className="page workbench col gap-lg">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{t('workbench.projectScopePrefix')}{' '}{hostLabel(t, host)}
          </div>
          <h1>{campaign.title}</h1>
          <p className="muted">
            {t(`researchType.${campaign.researchType ?? 'strain'}`)} · {t(`objective.${campaign.objective}`)}
            {campaign.researchTarget && ` · ${campaign.researchTarget}`}
            {` · ${campaign.productTarget}`}
            {pathway && ` · ${pathway.title} · ${t(`pathwayEvidence.${pathway.evidence}`)}`}
          </p>
        </div>
        <div className="row gap-sm wrap">
          <CampaignStatusPill status={campaign.status} />
          <button
            type="button"
            className="btn btn-sm"
            disabled={campaign.status === 'running'}
            title={campaign.status === 'running' ? t('studies.pauseToEdit') : undefined}
            onClick={() => requestEditStudy(campaign.id)}
          >
            <IconEdit size={14} />{' '}{t('studies.editParameters')}
          </button>
        </div>
      </div>
      <div className="workflow-strip">
        {([
          ...(pathwayWorkflow ? [
          { label: t('common.hostSelection'), value: host.preset === 'agnostic' ? t('workbench.chooseAChassis') : hostLabel(t, host), view: 'hosts' },
          { label: t('common.synthesisPathways'), value: pathway?.title ?? t('workbench.compareCandidateRoutes'), view: 'pathways' },
          { label: t('literature.step'), value: t(`literature.progress.${literature.status}`), view: 'literature-research' },
          ] as const : []),
          { label: t('common.candidateDesigns'), value: t('workbench.targetsSummary', { designs: candidates.length, shortlisted: shortlist.length }), view: 'designs' },
          {
            label: t('workbench.targetFeedback'),
            value: t('workbench.feedbackSummary', {
              designs: t('workbench.designsWithResults', { count: tested }),
              records: t('workbench.targetRecordCount', { count: targetFeedback })
            }),
            view: 'experiments'
          }
        ] as const).map((step) => (
          <button key={step.view} className="workflow-step" onClick={() => step.view === 'experiments' ? openExperiments('notebook') : setView(step.view)}>
            <div><b>{step.label}</b><small>{step.value}</small></div>
          </button>
        ))}
      </div>
      {/* The host and pathway are the project's, chosen once; a study takes them over with its project. */}
      {pathwayWorkflow && <p className="hint">{t('planning.sharedByEveryStudy')}</p>}
      <div className="next-action">
        <div>
          <div className="eyebrow">{t('workbench.suggestedNextStep')}</div>
          <h2>{next.title}</h2>
          <p>{next.text}</p>
        </div>
        <button className="btn btn-primary" onClick={() => {
          if (next.view === 'reference') setEditingReference(true)
          else if (next.view === 'experiments') openExperiments(pendingCount ? 'queue' : 'notebook')
          else setView(next.view)
        }}>
          {next.action} →
        </button>
      </div>
      <div className="workbench-columns">
        <div className="col gap-lg">
          <section className="card pad-lg">
            <div className="card-head">
              <h2 className="card-title">{t('workbench.candidateTargetDesigns')}</h2>
              <button className="btn btn-sm btn-ghost" onClick={() => setView('designs')}>{t('workbench.viewAll')}</button>
            </div>
            <p className="hint">{t('workbench.labEvidenceFirstThenAiComparison')}</p>
            {candidates.length ? (
              <div className="col gap-md">
                {candidates.slice(0, 3).map((d) => {
                  const [gap] = designGapKeys(d, results.filter((r) => r.designId === d.id))
                  return <button className="candidate-card" key={d.id} onClick={() => openDesign(d.id)}>
                    <div className="row gap-sm">
                      <b>{d.title}</b>
                    </div>
                    <p>{d.summary}</p>
                    <div className="row wrap gap-sm">
                      <EvidenceBadge grade={d.evidence} showPredicted />
                      {!!d.metabolicTargets?.length && <span className="badge">{t('workbench.targetHypotheses', { count: d.metabolicTargets.length })}</span>}
                      <span className="badge">{t('workbench.proposedChanges', { count: d.interventions.length })}</span>
                      {d.status === 'flagged' && <span className="badge warn">{t('workbench.shortlisted')}</span>}
                    </div>
                    <div className="prediction-text">{predictionText(t, locale, number, d)}</div>
                    {gap && <small className="muted">{t('workbench.check')} {t(`gap.${gap}`)}</small>}
                  </button>
                })}
              </div>
            ) : (
              <Empty
                title={t('workbench.noCandidateStrategiesYet')}
                hint={t('workbench.startResearchToGenerateProposalsOr')}
              />
            )}
          </section>
          {latest && (
            <section className="card pad-lg">
              <div className="eyebrow">{t('workbench.latestResearchSynthesis')}</div>
              <h2 className="card-title">{t('workbench.whatToExploreNext')}</h2>
              <p className="prose">{latest.overview.summary}</p>
              <button className="btn btn-sm" onClick={() => setView('overview')}>{t('workbench.readTheEngineeringRoadmap')}</button>
            </section>
          )}
        </div>
        <div className="col gap-lg">
          <section className="card pad-lg">
            <div className="eyebrow">{t('workbench.successCriteria')}</div>
            <div className="card-head">
              <h2 className="card-title">{t('workbench.yourExperimentalReference')}</h2>
              <button className="btn btn-sm btn-ghost" onClick={() => setEditingReference(true)}>{t('workbench.edit')}</button>
            </div>
            <p className="prose">{campaign.goal}</p>
            {lab && hostKey(host) !== hostKey(campaign.host) && (
              <p className="hint">{t('workbench.theSelectedHostDiffersFromThe')}</p>
            )}
            {lab ? (
              <dl className="brief-facts">
                {labContextEntries(lab).map(([key, value]) => {
                  const display = key === 'metric' ? t(`metric.${value}`)
                    : key === 'cultureMode' && value ? cultureModeLabel(t, value)
                    : typeof value === 'number' ? [number(value), lab.unit].filter(Boolean).join(' ') : value
                  return <div key={key}><dt>{t(`reference.field.${key}`)}</dt><dd>{display}</dd></div>
                })}
              </dl>
            ) : (
              <p className="hint">{t('workbench.noStructuredReferenceConditionsWereSupplied')}</p>
            )}
          </section>
          <section className="card pad-lg">
            <h2 className="card-title">{t('workbench.evidenceFromYourLab')}</h2>
            <div className="evidence-total">
              {supported}
              <span>{' '}{t('workbench.supportedCandidates')}</span>
            </div>
            <p className="muted">{t('workbench.evidenceSummary', { records: recorded.length, designs: tested, targetRecords: targetFeedback })}</p>
            <button className="btn btn-sm" onClick={() => openExperiments('notebook')}>{t('workbench.openResultNotebook')}</button>
          </section>
          <KnowledgeCoverage key={campaign.id} snapshot={snapshot} />
          <section className="card pad-lg">
            <h2 className="card-title">{t('workbench.takeTheShortlistToYourLab')}</h2>
            <p className="muted">{t('workbench.exportProposedChangesDbtlPlansReferences')}</p>
            <ExportButton
              disabled={!shortlist.length}
              name={exportName(campaign, 'experiment-brief.md')}
              contents={() => experimentBrief(snapshot, shortlist)}
              label={t('workbench.exportExperimentBrief', { count: shortlist.length })}
            />
          </section>
          <button className="btn btn-ghost" onClick={() => setView('settings')}>{t('workbench.researchServices')}{' '}
            {settings?.mcp.deepResearch.enabled
              ? t('workbench.literatureEnabled')
              : t('workbench.configureEvidenceSources')}{' '}
            →
          </button>
        </div>
      </div>
      {editingReference && (
        <LabReferenceEditor campaign={campaign} onClose={() => setEditingReference(false)} />
      )}
    </div>
  )
}
