import { useEffect, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import type { MessageKey } from '../i18n/locale'
import { useStore } from '../store/useStore'
import { DesignStatusBadge, Empty, EvidenceBadge } from '../components/ui'
import { IconCheck, IconDownload, IconFlag, IconOverview, IconRefresh } from '../components/Icons'
import type { AgentRole, RoadmapStageKind, StrainDesign } from '@shared/domain'
import { engineeringScopeId, inEngineeringScope } from '@shared/engineering'
import {
  compareRoadmaps,
  deriveStageStatus,
  hasUsableOverview,
  latestScopeCycle,
  previousCycleMetaReview,
  scopedMetaReviews,
  summarizeEvidenceStanding
} from '@shared/roadmap'
import { buildOverviewMarkdown, slugify } from '../overviewMarkdown'
import { useAiContext } from '../hooks/useAiContext'

/** Split dense legacy summaries into readable paragraphs without breaking existing blank-line formatting. */
function splitParagraphs(text: string): string[] {
  const raw = text.trim()
  if (!raw) return []
  const explicit = raw.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean)
  if (explicit.length > 1 || raw.length < 450) return explicit
  return raw
    .replace(/([.!?。！？])\s+(Phase\s+\d+\b)/g, '$1\n$2')
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean)
}

/** Render **bold** and `code` inline markdown spans safely as React nodes. */
function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index))
    const token = match[0]
    if (token.startsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>)
    } else {
      parts.push(<code key={key++} className="inline-code">{token.slice(1, -1)}</code>)
    }
    last = match.index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

export function ResearchOverview(): JSX.Element {
  const { t, dateTime, time } = useI18n()
  const {
    snapshot,
    openDesign,
    openExperiments,
    setView,
    workspaceTasks,
    runWorkspaceTask,
    applyEvent,
    refreshSnapshot,
    sourceRecordId
  } = useStore()
  const [exportError, setExportError] = useState<string | null>(null)
  const [exported, setExported] = useState(false)
  const [copied, setCopied] = useState(false)
  const [selectedMetaId, setSelectedMetaId] = useState<string | null>(null)
  const [highlightedStage, setHighlightedStage] = useState<number | null>(null)
  const [flaggingIds, setFlaggingIds] = useState<ReadonlySet<string>>(new Set())

  const campaignId = snapshot?.campaign.id ?? null
  const scopeId = snapshot ? engineeringScopeId(snapshot.campaign) : undefined

  useEffect(() => {
    setSelectedMetaId(null)
    setHighlightedStage(null)
    setExportError(null)
    setExported(false)
    setCopied(false)
  }, [campaignId, scopeId])

  useEffect(() => {
    if (highlightedStage === null) return
    const timer = window.setTimeout(() => setHighlightedStage(null), 1600)
    return () => window.clearTimeout(timer)
  }, [highlightedStage])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  useAiContext({
    ...(selectedMetaId ? { selectedMetaReviewId: selectedMetaId } : {}),
    ...(highlightedStage !== null ? { subView: `stage-${highlightedStage}` } : {}),
    summary: snapshot ? `${snapshot.metaReviews.length} roadmap cycle(s)` : 'Engineering roadmap'
  })

  if (!snapshot) {
    return (
      <div className="page">
        <Empty icon={<IconOverview size={36} />} title={t('common.noCampaignSelected')} />
      </div>
    )
  }

  const taskKey = `overview:${snapshot.campaign.id}`
  const task = workspaceTasks.get(taskKey)
  const busy = task?.status === 'running'
  const error = exportError ?? (task?.status === 'failed' ? task.message : null)

  // Filter to non-empty meta-reviews in chronological order so blank LLM parse
  // failures are treated as "not generated" and latest is always highest cycle.
  const scopedMetas = scopedMetaReviews(snapshot.metaReviews, scopeId)
  const latest = scopedMetas.at(-1)
  const latestResearchCycle = latestScopeCycle(snapshot, scopeId)
  const isStale = Boolean(latest && latestResearchCycle > latest.cycle && snapshot.campaign.status !== 'running')
  const source = sourceRecordId
    ? snapshot.metaReviews.find(({ id }) => id === sourceRecordId)
    : (selectedMetaId ? scopedMetas.find(({ id }) => id === selectedMetaId) : undefined) ?? latest
  const meta = source && hasUsableOverview(source) ? source : undefined
  const historical = !!meta && !!latest && meta.id !== latest.id

  const scopedDesigns = snapshot.designs.filter((d) => inEngineeringScope(snapshot.campaign, d))
  const scopedDesignIds = new Set(scopedDesigns.map((d) => d.id))
  const scopedResults = (snapshot.results ?? []).filter((r) => scopedDesignIds.has(r.designId))
  const standing = summarizeEvidenceStanding(scopedDesigns, scopedResults)

  const designById = new Map(snapshot.designs.map((d) => [d.id, d]))
  const previousMeta = meta ? previousCycleMetaReview(scopedMetas, meta) : undefined
  const diff = meta && previousMeta ? compareRoadmaps(meta, previousMeta) : undefined
  const cycleCounts = new Map<number, number>()
  for (const m of scopedMetas) cycleCounts.set(m.cycle, (cycleCounts.get(m.cycle) ?? 0) + 1)

  const generate = () => {
    const activeCampaignId = snapshot.campaign.id
    setExportError(null)
    setExported(false)
    setSelectedMetaId(null)
    if (sourceRecordId) setView('overview')
    void runWorkspaceTask(
      taskKey,
      { view: 'overview', campaignId: activeCampaignId, labelKey: 'overview.generatingTheResearchOverview' },
      async () => {
        const result = await window.api.regenerateOverview(activeCampaignId)
        if (!result.ok) throw new Error(result.message)
        if (result.metaReview) {
          applyEvent({ kind: 'meta-review', campaignId: activeCampaignId, metaReview: result.metaReview })
        } else {
          await refreshSnapshot()
        }
      }
    )
  }

  const exportOverview = async () => {
    if (!meta) return
    setExportError(null)
    setExported(false)
    const res = await window.api.exportFile({
      defaultName: `research-summary-roadmap-${slugify(snapshot.campaign.title)}.md`,
      contents: buildOverviewMarkdown(snapshot, meta, t, dateTime),
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] }
      ]
    })
    if (res.ok) setExported(true)
    else if (!res.cancelled) setExportError(res.message ?? t('common.exportFailed'))
  }

  const copyMarkdown = async () => {
    if (!meta) return
    setExportError(null)
    try {
      await navigator.clipboard.writeText(buildOverviewMarkdown(snapshot, meta, t, dateTime))
      setCopied(true)
    } catch {
      setExportError(t('overview.copyFailed'))
    }
  }

  const toggleShortlist = async (design: StrainDesign, flagged: boolean) => {
    setExportError(null)
    setFlaggingIds((prev) => new Set(prev).add(design.id))
    try {
      await window.api.flagDesign(design.campaignId, design.id, flagged)
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err))
    } finally {
      setFlaggingIds((prev) => {
        const next = new Set(prev)
        next.delete(design.id)
        return next
      })
    }
  }

  const shortlistStage = async (designs: StrainDesign[]) => {
    if (!designs.length) return
    setExportError(null)
    setFlaggingIds((prev) => {
      const next = new Set(prev)
      designs.forEach((d) => next.add(d.id))
      return next
    })
    try {
      await Promise.all(designs.map((d) => window.api.flagDesign(d.campaignId, d.id, true)))
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err))
    } finally {
      setFlaggingIds((prev) => {
        const next = new Set(prev)
        designs.forEach((d) => next.delete(d.id))
        return next
      })
    }
  }

  const jumpToStage = (index: number) => {
    setHighlightedStage(index)
    document.getElementById(`roadmap-stage-${index}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  if (!meta) {
    if (sourceRecordId) {
      return (
        <div className="page">
          <Empty
            title={t('knowledge.sourceUnavailable')}
            action={<button className="btn" onClick={() => setView('overview')}>{t('knowledge.currentRoadmap')}</button>}
          />
        </div>
      )
    }
    return (
      <div className="page">
        <Empty
          icon={<IconOverview size={36} />}
          title={t('overview.noResearchOverviewYet')}
          hint={t('overview.theMetaReviewAgentSynthesisesA')}
          action={
            <div className="col gap-sm" style={{ alignItems: 'center' }}>
              <button className="btn btn-primary" onClick={generate} disabled={busy}>
                <IconRefresh size={14} /> {busy ? t('overview.generating') : t('overview.generateResearchOverview')}
              </button>
              {error && <div className="badge err">{error}</div>}
            </div>
          }
        />
      </div>
    )
  }

  const summaryParagraphs = splitParagraphs(meta.overview.summary)
  const feedbackEntries = (Object.entries(meta.agentFeedback) as [AgentRole, string | undefined][])
    .filter(([, text]) => Boolean(text?.trim()))

  return (
    <div className="page overview-page col gap-lg">
      <div className="row wrap gap-md">
        <div>
          <h2 style={{ fontSize: 'var(--fs-xl)', marginBottom: 6 }}>{t('common.engineeringRoadmap')}</h2>
          <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>
            {t('overview.synthesisedByTheMetaReviewAgent', { cycle: meta.cycle })}
            {` · ${dateTime(meta.createdAt)}`}
          </div>
        </div>
        <span className="spacer" />
        <div className="row wrap gap-sm">
          {scopedMetas.length > 1 && (
            <select
              aria-label={t('overview.cycleSelector')}
              className="overview-cycle-select"
              value={meta.id}
              onChange={(e) => {
                const nextId = e.target.value
                if (sourceRecordId) setView('overview')
                setSelectedMetaId(nextId === latest?.id ? null : nextId)
              }}
            >
              {[...scopedMetas].reverse().map((m) => {
                const baseLabel = m.id === latest?.id
                  ? (isStale
                      ? t('overview.cycleLatestStaleOption', { cycle: m.cycle, researchCycle: latestResearchCycle })
                      : t('overview.cycleLatestOption', { cycle: m.cycle }))
                  : t('overview.cycleOption', { cycle: m.cycle })
                const label = (cycleCounts.get(m.cycle) ?? 0) > 1
                  ? `${baseLabel} · ${time(m.createdAt)}`
                  : baseLabel
                return (
                  <option key={m.id} value={m.id}>
                    {label}
                  </option>
                )
              })}
            </select>
          )}
          {historical ? (
            <button
              className="btn btn-sm"
              onClick={() => {
                setSelectedMetaId(null)
                if (sourceRecordId) setView('overview')
              }}
            >
              {t('knowledge.currentRoadmap')}
            </button>
          ) : (
            <>
              <button className="btn btn-sm" onClick={() => void copyMarkdown()}>
                {copied ? <IconCheck size={13} /> : null}
                {copied ? t('overview.copied') : t('overview.copy')}
              </button>
              <button
                className="btn btn-sm"
                onClick={() => void exportOverview()}
                title={t('overview.exportTheCompleteResearchOverviewAs')}
              >
                <IconDownload size={13} /> {exported ? t('overview.exported') : t('overview.export')}
              </button>
              <button
                className="btn btn-sm"
                onClick={generate}
                disabled={busy}
                title={t('overview.reSynthesiseFromTheCurrentCampaign')}
              >
                <IconRefresh size={13} />{' '}
                {busy
                  ? t('overview.regenerating')
                  : (isStale ? t('overview.regenerateForCycle', { cycle: latestResearchCycle }) : t('overview.regenerate'))}
              </button>
            </>
          )}
        </div>
      </div>

      {error && <div className="badge err" style={{ alignSelf: 'flex-start' }}>{error}</div>}

      {historical && (
        <div className="evidence-banner is-model-only row wrap gap-sm">
          <span style={{ flex: 1 }}>
            {t('overview.historicalBanner', { cycle: meta.cycle, date: dateTime(meta.createdAt) })}
          </span>
          <button
            className="btn btn-sm"
            onClick={() => {
              setSelectedMetaId(null)
              if (sourceRecordId) setView('overview')
            }}
          >
            {t('knowledge.currentRoadmap')}
          </button>
        </div>
      )}

      {!historical && isStale && latest && (
        <div className="evidence-banner is-model-only row wrap gap-sm">
          <span style={{ flex: 1 }}>
            {t('overview.staleCycleBanner', { summaryCycle: latest.cycle, researchCycle: latestResearchCycle })}
          </span>
          <button className="btn btn-sm btn-primary" onClick={generate} disabled={busy}>
            <IconRefresh size={13} />{' '}
            {busy
              ? t('overview.regenerating')
              : t('overview.generateCycleSummary', { cycle: latestResearchCycle })}
          </button>
        </div>
      )}

      <div className={`evidence-banner ${standing.isModelOnly ? 'is-model-only' : 'is-measured'}`}>
        <div className="row wrap gap-sm" style={{ alignItems: 'flex-start' }}>
          <div className="col" style={{ gap: 4, flex: '1 1 320px' }}>
            <strong style={{ fontSize: 'var(--fs-md)' }}>
              {standing.isModelOnly
                ? t('overview.evidenceModelOnlyTitle')
                : t('overview.evidenceMeasuredTitle', { count: standing.recordedResults })}
            </strong>
            <span className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
              {standing.isModelOnly
                ? t('overview.evidenceModelOnlyDetail', {
                    active: standing.activeDesigns,
                    shortlisted: standing.shortlistedDesigns
                  })
                : t('overview.evidenceMeasuredDetail', {
                    confirmed: standing.confirmedDesigns,
                    partial: standing.partialDesigns,
                    refuted: standing.refutedDesigns,
                    conflicted: standing.conflictedDesigns,
                    insufficient: standing.insufficientDesigns,
                    shortlisted: standing.shortlistedDesigns
                  })}
            </span>
          </div>
          <button className="btn btn-sm" onClick={() => openExperiments('record')}>
            {t('overview.recordWetLabResult')} →
          </button>
        </div>
      </div>

      <div className="card pad-lg col gap-md">
        <div className="section-title" style={{ marginBottom: 0 }}>{t('overview.executiveSummary')}</div>
        <div className="col gap-sm">
          {summaryParagraphs.length > 0 ? (
            summaryParagraphs.map((paragraph, i) => (
              <p key={i} className="overview-prose">{renderInline(paragraph)}</p>
            ))
          ) : (
            <p className="overview-prose">—</p>
          )}
        </div>
        {diff && (
          <details className="overview-details">
            <summary>{t('overview.diffTitle', { cycle: diff.previousCycle })}</summary>
            <div className="col gap-sm" style={{ marginTop: 10 }}>
              {!diff.addedStages.length && !diff.removedStages.length && !diff.newCritiques.length ? (
                <div className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
                  {t('overview.diffNoMajorChanges', { cycle: diff.previousCycle })}
                </div>
              ) : (
                <>
                  {diff.addedStages.length > 0 && (
                    <div className="row wrap gap-sm">
                      <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t('overview.diffAddedStages')}:</span>
                      {diff.addedStages.map((s, idx) => <span key={idx} className="badge ok">+ {s}</span>)}
                    </div>
                  )}
                  {diff.removedStages.length > 0 && (
                    <div className="row wrap gap-sm">
                      <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t('overview.diffRemovedStages')}:</span>
                      {diff.removedStages.map((s, idx) => <span key={idx} className="badge err">− {s}</span>)}
                    </div>
                  )}
                  {diff.newCritiques.length > 0 && (
                    <div>
                      <div className="faint" style={{ fontSize: 'var(--fs-xs)', marginBottom: 4 }}>{t('overview.diffNewCritiques')}</div>
                      <ul className="list-tight muted" style={{ margin: 0, paddingLeft: 18 }}>
                        {diff.newCritiques.map((c, idx) => <li key={idx}>{c}</li>)}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          </details>
        )}
      </div>

      {meta.overview.areas.length > 0 && (
        <div className="col gap-sm">
          <div className="section-title" style={{ marginBottom: 0 }}>{t('overview.roadmapFlow')}</div>
          <div className="roadmap-flow" role="list">
            {meta.overview.areas.map((area, i) => {
              const status = deriveStageStatus(area, scopedDesigns)
              const phase = area.phaseLabel?.trim() || t('overview.stageFallback', { index: i + 1 })
              const kind = area.stageKind ?? 'sequential'
              return (
                <button
                  key={i}
                  role="listitem"
                  className={`roadmap-node kind-${kind} status-${status}`}
                  onClick={() => jumpToStage(i)}
                >
                  <div className="row gap-sm" style={{ justifyContent: 'space-between', width: '100%' }}>
                    <span className="badge accent">{phase}</span>
                    <span className={`badge ${statusBadgeClass(status)}`}>
                      {t(`overview.stageStatus.${status}` as MessageKey)}
                    </span>
                  </div>
                  <div className="roadmap-node-title">{area.title}</div>
                  <div className="row wrap gap-sm faint" style={{ fontSize: 'var(--fs-xs)', marginTop: 'auto' }}>
                    {area.stageKind && <span>{t(`overview.stageKind.${area.stageKind}` as MessageKey)}</span>}
                    {area.relatedDesignIds.length > 0 && (
                      <span>{t('overview.linkedDesignsCount', { count: area.relatedDesignIds.length })}</span>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="col gap-md">
        <div className="section-title" style={{ marginBottom: 0 }}>{t('overview.priorityEngineeringDirections')}</div>
        {meta.overview.areas.map((area, i) => {
          const status = deriveStageStatus(area, scopedDesigns)
          const phase = area.phaseLabel?.trim() || t('overview.stageFallback', { index: i + 1 })
          const linkedDesigns = area.relatedDesignIds
            .map((id) => ({ id, design: designById.get(id) }))
          const unflaggedActive = linkedDesigns
            .map((x) => x.design)
            .filter((d): d is StrainDesign => !!d && d.status === 'active')

          return (
            <div
              key={i}
              id={`roadmap-stage-${i}`}
              className={`card roadmap-stage-card ${highlightedStage === i ? 'is-highlighted' : ''}`}
            >
              <div className="row wrap gap-sm" style={{ marginBottom: 10 }}>
                <span className="badge accent">{phase}</span>
                {area.stageKind && (
                  <span className={`badge ${kindBadgeClass(area.stageKind)}`}>
                    {t(`overview.stageKind.${area.stageKind}` as MessageKey)}
                  </span>
                )}
                <span className={`badge ${statusBadgeClass(status)}`}>
                  {t(`overview.stageStatus.${status}` as MessageKey)}
                </span>
              </div>

              <div className="card-title" style={{ marginBottom: 8 }}>{area.title}</div>

              {area.dependsOn && area.dependsOn.length > 0 && (
                <div className="row wrap gap-sm" style={{ marginBottom: 10 }}>
                  <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t('overview.dependsOn')}:</span>
                  {area.dependsOn.map((dep, idx) => (
                    <span key={idx} className="badge">{dep}</span>
                  ))}
                </div>
              )}

              {area.justification.trim() && (
                <p className="muted" style={{ marginTop: 0, marginBottom: 12, lineHeight: 1.6 }}>
                  {renderInline(area.justification)}
                </p>
              )}

              {(area.decisionRule?.trim() || (area.readouts && area.readouts.length > 0)) && (
                <div className="roadmap-gate col gap-sm">
                  {area.decisionRule?.trim() && (
                    <div>
                      <div className="section-title" style={{ marginBottom: 4 }}>{t('overview.decisionRule')}</div>
                      <div style={{ lineHeight: 1.5 }}>{renderInline(area.decisionRule)}</div>
                    </div>
                  )}
                  {area.readouts && area.readouts.length > 0 && (
                    <div>
                      <div className="section-title" style={{ marginBottom: 6 }}>{t('overview.readouts')}</div>
                      <div className="row wrap gap-sm">
                        {area.readouts.map((r, idx) => (
                          <span key={idx} className="badge blue">{r}</span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {area.exampleExperiments.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <div className="section-title" style={{ marginBottom: 6 }}>{t('overview.exampleExperiments')}</div>
                  <ul className="list-tight" style={{ margin: 0, paddingLeft: 18 }}>
                    {area.exampleExperiments.map((e, k) => (
                      <li key={k}>{renderInline(e)}</li>
                    ))}
                  </ul>
                </div>
              )}

              {linkedDesigns.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <div className="row wrap gap-sm" style={{ marginBottom: 8 }}>
                    <div className="section-title" style={{ marginBottom: 0 }}>{t('overview.relatedDesigns')}</div>
                    <span className="spacer" />
                    {unflaggedActive.length >= 2 && (
                      <button
                        className="btn btn-sm"
                        disabled={unflaggedActive.some((d) => flaggingIds.has(d.id))}
                        onClick={() => void shortlistStage(unflaggedActive)}
                      >
                        <IconFlag size={12} />
                        {t('overview.shortlistStageAll', { count: unflaggedActive.length })}
                      </button>
                    )}
                  </div>
                  <div className="roadmap-design-list col gap-sm">
                    {linkedDesigns.map(({ id, design }) => {
                      if (!design) {
                        return (
                          <div key={id} className="roadmap-design-row muted">
                            <span>{id}</span>
                          </div>
                        )
                      }
                      const canToggle = design.status === 'active' || design.status === 'flagged'
                      const isFlagged = design.status === 'flagged'
                      const isFlagging = flaggingIds.has(design.id)
                      return (
                        <div key={id} className="roadmap-design-row row wrap gap-sm">
                          <button
                            className="roadmap-design-link"
                            onClick={() => {
                              openDesign(design.id)
                              setView('designs')
                            }}
                          >
                            {design.title}
                          </button>
                          <div className="row wrap gap-sm">
                            <EvidenceBadge grade={design.evidence} showPredicted />
                            <span className="badge mono">Elo {design.elo}</span>
                            {canToggle ? (
                              <button
                                className={`btn btn-sm ${isFlagged ? 'btn-primary' : ''}`}
                                disabled={isFlagging}
                                onClick={() => void toggleShortlist(design, !isFlagged)}
                              >
                                <IconFlag size={12} />
                                {isFlagged ? t('workbench.shortlisted') : t('designs.shortlistForLab')}
                              </button>
                            ) : (
                              <DesignStatusBadge status={design.status} />
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {meta.overview.openGaps && meta.overview.openGaps.length > 0 && (
        <div className="card roadmap-gaps-card">
          <div className="section-title">{t('overview.openGaps')}</div>
          <ul className="list-tight" style={{ margin: 0, paddingLeft: 18 }}>
            {meta.overview.openGaps.map((gap, i) => (
              <li key={i}>{renderInline(gap)}</li>
            ))}
          </ul>
        </div>
      )}

      {meta.critiquePatterns.length > 0 && (
        <div className="card">
          <div className="section-title">{t('overview.recurringCritiquePatterns')}</div>
          <ul className="list-tight muted" style={{ margin: 0, paddingLeft: 18 }}>
            {meta.critiquePatterns.map((c, i) => (
              <li key={i}>{renderInline(c)}</li>
            ))}
          </ul>
        </div>
      )}

      {feedbackEntries.length > 0 && (
        <div className="card">
          <details className="overview-details">
            <summary>
              <span>{t('overview.agentFeedback')}</span>
              <span className="badge">{feedbackEntries.length}</span>
            </summary>
            <div className="hint" style={{ marginTop: 8, marginBottom: 10 }}>{t('overview.agentFeedbackHint')}</div>
            <div className="col gap-sm">
              {feedbackEntries.map(([role, text]) => (
                <div key={role} className="roadmap-feedback-item">
                  <div className="badge accent" style={{ marginBottom: 4 }}>{t(`agent.${role}` as MessageKey)}</div>
                  <div className="muted" style={{ lineHeight: 1.55 }}>{renderInline(text!)}</div>
                </div>
              ))}
            </div>
          </details>
        </div>
      )}

      {meta.suggestedExperts.length > 0 && (
        <div className="card">
          <details className="overview-details">
            <summary>
              <span>{t('overview.suggestedCollaborators')}</span>
              <span className="badge">{meta.suggestedExperts.length}</span>
            </summary>
            <div className="col gap-md" style={{ marginTop: 12 }}>
              {meta.suggestedExperts.map((e, i) => (
                <div key={i}>
                  <div style={{ fontWeight: 600 }}>{e.name}</div>
                  <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{e.expertise}</div>
                  <div className="muted" style={{ marginTop: 3 }}>{e.rationale}</div>
                </div>
              ))}
            </div>
          </details>
        </div>
      )}
    </div>
  )
}

function statusBadgeClass(status: ReturnType<typeof deriveStageStatus>): string {
  switch (status) {
    case 'validated': return 'ok'
    case 'partial': return 'blue'
    case 'refuted': return 'err'
    case 'conflicted': return 'warn'
    case 'insufficient': return ''
    case 'shortlisted': return 'warn'
    case 'planned': return ''
  }
}

function kindBadgeClass(kind: RoadmapStageKind): string {
  switch (kind) {
    case 'baseline': return ''
    case 'sequential': return 'blue'
    case 'parallel': return 'ok'
    case 'contingency': return 'warn'
  }
}
