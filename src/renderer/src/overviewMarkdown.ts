import type {
  AgentRole,
  CampaignSnapshot,
  EngineeringObjective,
  MetaReview
} from '@shared/domain'
import { AGENT_LABELS, EVIDENCE_GRADE_LABELS } from '@shared/domain'
import { effectiveHost, engineeringScope, inEngineeringScope } from '@shared/engineering'
import { deriveStageStatus, summarizeEvidenceStanding } from '@shared/roadmap'
import type { MessageKey, Translate } from './i18n/locale'
import { hostLabel } from './i18n/display'

const OBJECTIVE_KEYS: Record<EngineeringObjective, MessageKey> = {
  'increase-titer': 'projects.increaseTiter',
  'increase-rate': 'projects.increaseProductionRate',
  'increase-yield': 'projects.increaseYield',
  'broaden-substrate': 'projects.broadenSubstrateRange',
  'improve-tolerance': 'projects.improveToleranceRobustness',
  'reduce-byproduct': 'projects.reduceByproduct',
  'improve-stability': 'projects.improveStability',
  other: 'projects.other'
}

/** A filesystem-safe slug for the export file name. */
export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'campaign'
}

/** Assemble the complete research summary & engineering roadmap as localized Markdown. */
export function buildOverviewMarkdown(
  snapshot: CampaignSnapshot,
  meta: MetaReview,
  t: Translate,
  dateTime: (value: number | Date) => string
): string {
  const c = snapshot.campaign
  const scopedDesigns = snapshot.designs.filter((d) => inEngineeringScope(c, d))
  const scopedIds = new Set(scopedDesigns.map((d) => d.id))
  const scopedResults = (snapshot.results ?? []).filter((r) => scopedIds.has(r.designId))
  const standing = summarizeEvidenceStanding(scopedDesigns, scopedResults)
  const designById = new Map(snapshot.designs.map((d) => [d.id, d]))
  const L: string[] = []

  L.push(`# ${t('common.engineeringRoadmap')} — ${c.title}`)
  L.push('')
  L.push(`_${t('overview.synthesisedByTheMetaReviewAgent', { cycle: meta.cycle })} · ${dateTime(meta.createdAt)}_`)
  L.push('')
  L.push(`## ${t('overview.mdCampaign')}`)
  L.push('')
  L.push(`- **${t('overview.mdProductTarget')}:** ${c.productTarget}`)
  L.push(`- **${t('overview.mdHost')}:** ${hostLabel(t, effectiveHost(c))}`)
  const pathway = engineeringScope(c)?.pathway
  if (pathway) L.push(`- **${t('overview.mdPathway')}:** ${pathway.title}`)
  L.push(`- **${t('overview.mdObjective')}:** ${t(OBJECTIVE_KEYS[c.objective])}`)
  if (c.goal.trim()) {
    L.push('')
    L.push(`**${t('overview.mdGoal')}**`)
    L.push('')
    L.push(c.goal.trim())
  }

  L.push('')
  L.push(`## ${t('overview.mdEvidenceStanding')}`)
  L.push('')
  if (standing.isModelOnly) {
    L.push(`- ${t('overview.evidenceModelOnlyTitle')}`)
    L.push(`- ${t('overview.evidenceModelOnlyDetail', { active: standing.activeDesigns, shortlisted: standing.shortlistedDesigns })}`)
  } else {
    L.push(`- ${t('overview.evidenceMeasuredTitle', { count: standing.recordedResults })}`)
    L.push(`- ${t('overview.evidenceMeasuredDetail', {
      confirmed: standing.confirmedDesigns,
      partial: standing.partialDesigns,
      refuted: standing.refutedDesigns,
      shortlisted: standing.shortlistedDesigns
    })}`)
  }

  L.push('')
  L.push(`## ${t('overview.executiveSummary')}`)
  L.push('')
  L.push(meta.overview.summary || '—')
  L.push('')
  L.push(`## ${t('overview.priorityEngineeringDirections')}`)

  meta.overview.areas.forEach((area, i) => {
    const phase = area.phaseLabel?.trim() || t('overview.stageFallback', { index: i + 1 })
    const kind = area.stageKind ? ` [${t(`overview.stageKind.${area.stageKind}`)}]` : ''
    const status = deriveStageStatus(area, scopedDesigns)
    L.push('')
    L.push(`### ${phase}: ${area.title}${kind} (${t(`overview.stageStatus.${status}`)})`)
    L.push('')
    if (area.dependsOn?.length) {
      L.push(`**${t('overview.dependsOn')}:** ${area.dependsOn.join('; ')}`)
      L.push('')
    }
    if (area.justification.trim()) {
      L.push(area.justification.trim())
      L.push('')
    }
    if (area.decisionRule?.trim()) {
      L.push(`**${t('overview.decisionRule')}:** ${area.decisionRule.trim()}`)
      L.push('')
    }
    if (area.readouts?.length) {
      L.push(`**${t('overview.readouts')}:** ${area.readouts.join('; ')}`)
      L.push('')
    }
    if (area.exampleExperiments.length > 0) {
      L.push(`**${t('overview.exampleExperiments')}**`)
      L.push('')
      area.exampleExperiments.forEach((e) => L.push(`- ${e}`))
      L.push('')
    }
    if (area.relatedDesignIds.length > 0) {
      const linked = area.relatedDesignIds.map((id) => {
        const d = designById.get(id)
        if (!d) return id
        const grade = d.evidence && d.evidence !== 'predicted-only' ? EVIDENCE_GRADE_LABELS[d.evidence] : t('designs.predictedOnly')
        return `${d.title} (Elo ${d.elo}, ${grade})`
      })
      L.push(`**${t('overview.relatedDesigns')}:** ${linked.join('; ')}`)
    }
  })

  if (meta.overview.openGaps?.length) {
    L.push('')
    L.push(`## ${t('overview.openGaps')}`)
    L.push('')
    meta.overview.openGaps.forEach((gap) => L.push(`- ${gap}`))
  }

  if (meta.critiquePatterns.length > 0) {
    L.push('')
    L.push(`## ${t('overview.recurringCritiquePatterns')}`)
    L.push('')
    meta.critiquePatterns.forEach((p) => L.push(`- ${p}`))
  }

  const feedbackEntries = (Object.entries(meta.agentFeedback) as [AgentRole, string | undefined][])
    .filter(([, text]) => Boolean(text?.trim()))
  if (feedbackEntries.length > 0) {
    L.push('')
    L.push(`## ${t('overview.agentFeedback')}`)
    L.push('')
    feedbackEntries.forEach(([role, text]) => {
      const label = t(`agent.${role}` as MessageKey) || AGENT_LABELS[role]
      L.push(`- **${label}:** ${text!.trim()}`)
    })
  }

  if (meta.suggestedExperts.length > 0) {
    L.push('')
    L.push(`## ${t('overview.suggestedCollaborators')}`)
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
  L.push(`_${t('overview.mdExportFooter', { date: dateTime(Date.now()) })}_`)
  L.push('')
  return L.join('\n')
}
