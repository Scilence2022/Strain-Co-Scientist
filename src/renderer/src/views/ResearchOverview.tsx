import { useI18n } from '../i18n'
import { useState } from 'react'
import { useStore } from '../store/useStore'
import { Empty } from '../components/ui'
import { IconDownload, IconOverview, IconRefresh } from '../components/Icons'
import { OBJECTIVE_LABELS, type CampaignSnapshot, type MetaReview } from '@shared/domain'
import { effectiveHost, engineeringScope, engineeringScopeId, formatHost } from '@shared/engineering'

/** A filesystem-safe slug for the export file name. */
function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'campaign'
}

/** Assemble the complete research overview as a self-contained Markdown document. */
function buildMarkdown(snapshot: CampaignSnapshot, meta: MetaReview): string {
  const c = snapshot.campaign
  const title = (id: string) => snapshot.designs.find((d) => d.id === id)?.title ?? id
  const L: string[] = []
  L.push(`# Research Overview — ${c.title}`)
  L.push('')
  L.push(`_Synthesised by the Meta-review agent · cycle ${meta.cycle} · generated ${new Date(meta.createdAt).toLocaleString()}_`)
  L.push('')
  L.push('## Campaign')
  L.push('')
  L.push(`- **Product / phenotype target:** ${c.productTarget}`)
  L.push(`- **Host:** ${formatHost(effectiveHost(c))}`)
  const pathway = engineeringScope(c)?.pathway
  if (pathway) L.push(`- **Pathway:** ${pathway.title}`)
  L.push(`- **Objective:** ${OBJECTIVE_LABELS[c.objective]}`)
  if (c.goal.trim()) {
    L.push('')
    L.push('**Goal**')
    L.push('')
    L.push(c.goal.trim())
  }
  L.push('')
  L.push('## Executive summary')
  L.push('')
  L.push(meta.overview.summary || '—')
  L.push('')
  L.push('## Engineering roadmap')
  meta.overview.areas.forEach((area, i) => {
    L.push('')
    L.push(`### ${i + 1}. ${area.title}`)
    L.push('')
    if (area.justification.trim()) L.push(area.justification.trim())
    if (area.exampleExperiments.length > 0) {
      L.push('')
      L.push('**Example experiments**')
      L.push('')
      area.exampleExperiments.forEach((e) => L.push(`- ${e}`))
    }
    if (area.relatedDesignIds.length > 0) {
      L.push('')
      L.push(`**Related designs:** ${area.relatedDesignIds.map(title).join('; ')}`)
    }
  })
  if (meta.critiquePatterns.length > 0) {
    L.push('')
    L.push('## Recurring critique patterns')
    L.push('')
    meta.critiquePatterns.forEach((p) => L.push(`- ${p}`))
  }
  if (meta.suggestedExperts.length > 0) {
    L.push('')
    L.push('## Suggested collaborators')
    meta.suggestedExperts.forEach((e) => {
      L.push('')
      L.push(`### ${e.name}`)
      L.push('')
      L.push(`_${e.expertise}_`)
      L.push('')
      L.push(e.rationale)
    })
  }
  L.push('')
  L.push('---')
  L.push('')
  L.push(`_Exported from Strain Co-Scientist on ${new Date().toLocaleString()}._`)
  L.push('')
  return L.join('\n')
}

export function ResearchOverview(): JSX.Element {
  const { t, dateTime } = useI18n()
  const { snapshot, openDesign, setView, workspaceTasks, runWorkspaceTask, sourceRecordId } = useStore()
  const [exportError, setExportError] = useState<string | null>(null)
  const [exported, setExported] = useState(false)

  if (!snapshot) return <div className="page"><Empty icon={<IconOverview size={36} />} title={t('common.noCampaignSelected')} /></div>

  const campaignId = snapshot.campaign.id
  const taskKey = `overview:${campaignId}`
  const task = workspaceTasks.get(taskKey)
  const busy = task?.status === 'running'
  const error = exportError ?? (task?.status === 'failed' ? task.message : null)
  const latest = snapshot.metaReviews.filter((meta) => meta.engineeringScopeId === engineeringScopeId(snapshot.campaign)).at(-1)
  const source = sourceRecordId ? snapshot.metaReviews.find(({ id }) => id === sourceRecordId) : latest
  const historical = !!sourceRecordId && sourceRecordId !== latest?.id
  // A meta-review record can exist with an empty overview (e.g. an LLM parse
  // failure at end-of-run). Treat that as "not generated" so the scientist can
  // retry, rather than showing a blank card.
  const meta = source && (source.overview.summary.trim() || source.overview.areas.length > 0) ? source : undefined
  const designTitle = (id: string) => snapshot.designs.find((d) => d.id === id)?.title

  const generate = () => {
    setExportError(null)
    setExported(false)
    void runWorkspaceTask(taskKey, { view: 'overview', campaignId, labelKey: 'overview.generatingTheResearchOverview' }, async () => {
      const result = await window.api.regenerateOverview(campaignId)
      if (!result.ok) throw new Error(result.message)
    })
  }

  const exportOverview = async () => {
    if (!snapshot || !meta) return
    setExportError(null)
    setExported(false)
    const res = await window.api.exportFile({
      defaultName: `research-overview-${slugify(snapshot.campaign.title)}.md`,
      contents: buildMarkdown(snapshot, meta),
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] }
      ]
    })
    if (res.ok) setExported(true)
    else if (!res.cancelled) setExportError(res.message ?? t('common.exportFailed'))
  }

  if (!meta) {
    if (sourceRecordId) return <div className="page">
      <Empty title={t('knowledge.sourceUnavailable')} action={
        <button className="btn" onClick={() => setView('overview')}>{t('knowledge.currentRoadmap')}</button>
      } />
    </div>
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

  return (
    <div className="page page-narrow col gap-lg">
      <div className="row">
        <div>
          <h2 style={{ fontSize: 'var(--fs-xl)', marginBottom: 6 }}>{t('common.engineeringRoadmap')}</h2>
          <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>
            {t('overview.synthesisedByTheMetaReviewAgent', { cycle: meta.cycle })}
            {historical && ` · ${dateTime(meta.createdAt)}`}
          </div>
        </div>
        <span className="spacer" />
        {historical ? <button className="btn btn-sm" onClick={() => setView('overview')}>{t('knowledge.currentRoadmap')}</button> : <div className="row gap-sm">
          <button className="btn btn-sm" onClick={exportOverview} title={t('overview.exportTheCompleteResearchOverviewAs')}>
            <IconDownload size={13} /> {exported ? t('overview.exported') : t('overview.export')}
          </button>
          <button className="btn btn-sm" onClick={generate} disabled={busy} title={t('overview.reSynthesiseFromTheCurrentCampaign')}>
            <IconRefresh size={13} /> {busy ? t('overview.regenerating') : t('overview.regenerate')}
          </button>
        </div>}
      </div>
      {error && <div className="badge err" style={{ alignSelf: 'flex-start' }}>{error}</div>}

      <div className="card pad-lg">
        <div className="section-title">{t('overview.executiveSummary')}</div>
        <p style={{ lineHeight: 1.6, margin: 0 }}>{meta.overview.summary}</p>
      </div>

      <div className="col gap-md">
        <div className="section-title">{t('overview.priorityEngineeringDirections')}</div>
        {meta.overview.areas.map((area, i) => (
          <div key={i} className="card">
            <div className="card-title" style={{ marginBottom: 8 }}>{area.title}</div>
            <p className="muted" style={{ marginTop: 0, lineHeight: 1.55 }}>{area.justification}</p>
            {area.exampleExperiments.length > 0 && (
              <>
                <div className="section-title" style={{ marginTop: 12 }}>{t('overview.exampleExperiments')}</div>
                <ul className="list-tight" style={{ margin: 0, paddingLeft: 18 }}>
                  {area.exampleExperiments.map((e, k) => (
                    <li key={k}>{e}</li>
                  ))}
                </ul>
              </>
            )}
            {area.relatedDesignIds.length > 0 && (
              <div className="row wrap gap-sm" style={{ marginTop: 12 }}>
                {area.relatedDesignIds.map((id) => (
                  <button
                    key={id}
                    className="badge accent"
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      openDesign(id)
                      setView('designs')
                    }}
                  >
                    {designTitle(id) ?? 'design'}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {meta.critiquePatterns.length > 0 && (
        <div className="card">
          <div className="section-title">{t('overview.recurringCritiquePatterns')}</div>
          <ul className="list-tight muted" style={{ margin: 0, paddingLeft: 18 }}>
            {meta.critiquePatterns.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}

      {meta.suggestedExperts.length > 0 && (
        <div className="card">
          <div className="section-title">{t('overview.suggestedCollaborators')}</div>
          <div className="col gap-md">
            {meta.suggestedExperts.map((e, i) => (
              <div key={i}>
                <div style={{ fontWeight: 600 }}>{e.name}</div>
                <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{e.expertise}</div>
                <div className="muted" style={{ marginTop: 3 }}>{e.rationale}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
