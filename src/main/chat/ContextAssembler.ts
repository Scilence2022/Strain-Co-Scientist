import {
  AGENT_LABELS,
  compareDesigns,
  CRITERIA_KEYS,
  type AgentRole,
  type Campaign,
  type CampaignSnapshot,
  type Project,
  type StrainDesign
} from '@shared/domain'
import { buildStudyTree, flattenStudyTree, projectIdOf, studiesOfProject } from '@shared/studyTree'
import { studyFocusLines } from '@shared/studyResearch'
import type { ProjectAssetSource } from '@shared/projectAssets'
import type { ChatViewContext } from '@shared/chat'
import {
  availablePathways,
  effectiveHost,
  engineeringScopeId,
  formatHost,
  inEngineeringScope,
  selectedHost,
  selectedPathway
} from '@shared/engineering'
import { literatureResearch, type LiteratureRecord } from '@shared/literature'
import type { KnowledgeEntry } from '@shared/knowledge'
import { currentBatch } from '@shared/resultNotebook'
import { scopedMetaReviews } from '@shared/roadmap'
import { formatResearchProgress, researchProgress } from '@shared/researchRounds'
import { getProvider } from '@shared/providers'
import type { Store } from '../memory/Store'
import type { LiteratureLibrary } from '../reference/LiteratureLibrary'
import type { KnowledgeEntries } from '../knowledge/KnowledgeEntries'
import type { KnowledgeProposals } from '../knowledge/KnowledgeProposals'
import type { ProjectAssets } from '../assets/ProjectAssets'

const MAX_CONTEXT_CHARS = 14_000

export interface ContextAssemblerDeps {
  store: Store
  literature: LiteratureLibrary
  knowledge: KnowledgeEntries
  knowledgeProposals: KnowledgeProposals
  /** Project strain and plasmid registries; omitted when nothing lists them. */
  assets?: Pick<ProjectAssets, 'listStrains' | 'listPlasmids'>
}

function clip(text: string | undefined, max = 500): string {
  if (!text) return ''
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`
}

function wrapUntrusted(tag: 'untrusted_literature', text: string): string {
  const safe = text.replace(/<\/untrusted_literature>/gi, '</untrusted_literature_escaped>')
  return `<${tag}>\n${safe}\n</${tag}>`
}

function formatDesignSummary(d: StrainDesign): string {
  const sim = d.simulation ? ` | sim:${d.simulation.verdict}(${d.simulation.backend})` : ''
  return `- [${d.id}] "${d.title}" | status=${d.status} | evidence=${d.evidence ?? 'predicted-only'} | Elo=${d.elo} (${d.wins}W/${d.losses}L)${sim}`
}

function formatFocusedDesign(snap: CampaignSnapshot, design: StrainDesign): string {
  const lines: string[] = [
    `## Focused Design: "${design.title}" (id: ${design.id})`,
    `- Status: ${design.status} | Origin: ${design.origin} | Evidence: ${design.evidence ?? 'predicted-only'} | Elo: ${design.elo} (${design.wins}W/${design.losses}L)`,
    `- Chassis: ${design.chassis}`,
    `- Summary: ${clip(design.summary, 700)}`,
    `- Mechanism: ${clip(design.mechanism, 700)}`,
    `- Predicted Effect: ${clip(design.predictedEffect, 400)}`
  ]

  if (design.quantPrediction) {
    const qp = design.quantPrediction
    lines.push(
      `- Quantitative Prediction: ${qp.direction} ${qp.metric}${qp.relativeChange !== undefined ? ` by ${Math.round(qp.relativeChange * 100)}%` : ''}${qp.confidence !== undefined ? ` (conf ${qp.confidence})` : ''}${qp.baselineNote ? ` vs ${qp.baselineNote}` : ''}`
    )
  }

  if (design.interventions.length) {
    lines.push('- Interventions:')
    for (const iv of design.interventions.slice(0, 10)) {
      lines.push(`  - ${iv.type} [${iv.targets.join(', ')}]: ${clip(iv.details, 220)}`)
    }
  }

  if (design.metabolicTargets?.length) {
    lines.push('- Metabolic Targets:')
    for (const mt of design.metabolicTargets.slice(0, 6)) {
      lines.push(`  - [${mt.id}] ${mt.name} (${mt.category}): ${clip(mt.hypothesis, 180)} | readout: ${clip(mt.readout, 120)}`)
    }
  }

  if (design.simulation) {
    const s = design.simulation
    const details: string[] = [`verdict=${s.verdict}`, `backend=${s.backend}`, `model=${s.modelId}`]
    if (s.growthRatio !== undefined) details.push(`growthRatio=${s.growthRatio.toFixed(3)}`)
    if (s.theoreticalYield) details.push(`maxYield=${s.theoreticalYield.maxYieldGPerG} g/g (${s.theoreticalYield.carbonSource})`)
    if (s.mdfKjMol !== undefined) details.push(`MDF=${s.mdfKjMol} kJ/mol`)
    if (s.essentialityAlerts.length) details.push(`alerts=[${s.essentialityAlerts.slice(0, 3).join(', ')}]`)
    const simNote = s.cofactorBalance?.summary || s.notes[0]
    lines.push(`- Simulation: ${details.join(', ')}${simNote ? ` — ${clip(simNote, 240)}` : ''}`)
  }

  if (design.risks.length) {
    lines.push(`- Risks: ${design.risks.slice(0, 5).map((r) => clip(r, 140)).join('; ')}`)
  }

  const reviews = snap.reviews.filter((r) => r.designId === design.id).slice(-3)
  if (reviews.length) {
    lines.push('- Recent Reviews:')
    for (const r of reviews) {
      lines.push(`  - [${r.type}/${r.verdict}] by ${r.author}: ${clip(r.narrative, 260)}`)
    }
  }

  const results = snap.results.filter((r) => r.designId === design.id)
  if (results.length) {
    lines.push('- Recorded Wet-Lab Results:')
    for (const res of results.slice(-4)) {
      const val = res.measuredValue !== undefined ? ` measured=${res.measuredValue}${res.unit ? ` ${res.unit}` : ''}` : ''
      lines.push(`  - [${res.status}/${res.outcome}]${val} (${res.author}): ${clip(res.observations, 220)}`)
    }
  }

  if (design.citations.length) {
    const citText = design.citations
      .slice(0, 6)
      .map((c) => `- ${c.title}${c.url ? ` (${c.url})` : ''}${c.verification ? ` [${c.verification.status}]` : ''}`)
      .join('\n')
    lines.push(`- Citations:\n${wrapUntrusted('untrusted_literature', citText)}`)
  }

  return lines.join('\n')
}

/** One line per study of a project tree, each sub-study indented under the one it builds on. */
function formatStudyTree(studies: Campaign[]): string[] {
  return flattenStudyTree(buildStudyTree(studies)).slice(0, 12).map(({ study, depth }) =>
    `${'  '.repeat(depth + 1)}- [${study.id}] "${study.title}" (${study.status})${study.parentStudyId ? ` ← sub-study of [${study.parentStudyId}]` : ''}`
  )
}

/** Compact provenance of a registered strain or plasmid. */
function formatAssetSource(source: ProjectAssetSource): string {
  return source.kind === 'study'
    ? `study ${source.studyId}${source.designId ? ` (design ${source.designId})` : ''}${source.strainId ? ` (strain record ${source.strainId})` : ''}`
    : `custom: ${clip(source.origin, 120)}`
}

function formatCampaignHeader(snap: CampaignSnapshot, store: Store): string {
  const c = snap.campaign
  const host = formatHost(effectiveHost(c))
  const pathway = selectedPathway(snap.campaign)
  const scopedDesigns = snap.designs.filter((d) => inEngineeringScope(c, d))
  const prog = researchProgress(snap)
  const project = c.projectId ? store.getProject(c.projectId) : undefined
  const siblings = c.projectId
    ? store.listCampaigns().filter((item) => projectIdOf(item) === c.projectId)
    : []
  const lines: string[] = [
    `## Active Research Study: "${c.title}" (id: ${c.id})`,
    ...(project
      ? [
          `- Owning Project: "${project.title}" (id: ${project.id}) | Studies in project (${siblings.length}), each sub-study under the study it builds on:`,
          ...formatStudyTree(siblings)
        ]
      : []),
    ...(c.parentStudyId ? [`- This study builds on study [${c.parentStudyId}].`] : []),
    `- Research Progress: ${formatResearchProgress(prog)}`,
    `- Target Product: ${c.productTarget} | ${studyFocusLines(c).join(' | ')}`,
    `- Effective Host: ${host}${pathway ? ` | Selected Pathway: "${pathway.title}" (id: ${pathway.id})` : ' | Selected Pathway: none'} (the project's plan: every study of the project shares it)`,
    `- Goal: ${clip(c.goal, 900)}`,
    `- Constraints: biosafety=${c.constraints.biosafety}, onlyNovel=${c.constraints.onlyNovel}${c.constraints.availableTools.length ? `, tools=[${c.constraints.availableTools.join(', ')}]` : ''}${c.constraints.forbiddenInterventions.length ? `, forbidden=[${c.constraints.forbiddenInterventions.join(', ')}]` : ''}`
  ]
  if (c.labContext) {
    const lc = c.labContext
    const parts = [
      `metric=${lc.metric}`,
      lc.baselineValue !== undefined ? `baseline=${lc.baselineValue}${lc.unit ? ` ${lc.unit}` : ''}` : undefined,
      lc.targetValue !== undefined ? `target=${lc.targetValue}${lc.unit ? ` ${lc.unit}` : ''}` : undefined,
      lc.baselineStrain ? `strain=${lc.baselineStrain}` : undefined,
      lc.referenceSample ? `reference=${lc.referenceSample}` : undefined,
      lc.carbonSource ? `carbon=${lc.carbonSource}` : undefined,
      lc.cultureMode ? `mode=${lc.cultureMode}` : undefined,
      lc.bottlenecks ? `bottlenecks=${clip(lc.bottlenecks, 160)}` : undefined
    ].filter(Boolean)
    lines.push(`- Lab Reference: ${parts.join(', ')}`)
  }
  lines.push(
    `- Counts: ${scopedDesigns.length} scoped designs (${snap.designs.length} total), ${snap.reviews.length} reviews, ${snap.matches.length} matches, ${snap.results.length} results, ${(snap.strains ?? []).length} strains`
  )
  return lines.join('\n')
}

/** A project in view before any of its studies is selected. */
function formatProjectHeader(project: Project, store: Store): string {
  const siblings = studiesOfProject(store.listCampaigns(), project.id)
  const pathway = selectedPathway(project)
  return [
    `## Active Research Project: "${project.title}" (id: ${project.id})`,
    `- Studies in project (${siblings.length}), each sub-study under the study it builds on:`,
    ...formatStudyTree(siblings),
    `- Target Product: ${project.productTarget}`,
    `- Engineering plan (every study of the project shares it): Host: ${formatHost(effectiveHost(project))}${pathway ? ` | Selected Pathway: "${pathway.title}" (id: ${pathway.id})` : ' | Selected Pathway: none'}`
  ].join('\n')
}

function formatLiteratureRecords(records: LiteratureRecord[], selectedId?: string | null): string {
  if (!records.length) return 'No saved literature records in this project.'
  const selected = selectedId ? records.find((r) => r.id === selectedId) : undefined
  const ordered = selected ? [selected, ...records.filter((r) => r.id !== selected.id)] : records
  const body = ordered
    .slice(0, 10)
    .map((r) => {
      const meta = [r.firstAuthor, r.year, r.doi ? `DOI:${r.doi}` : undefined].filter(Boolean).join(', ')
      const files = r.attachments.length ? ` [attachments: ${r.attachments.map((a) => a.name).join(', ')}]` : ''
      const mark = r.id === selectedId ? ' [SELECTED]' : ''
      return `- [${r.id}]${mark} ${r.title}${meta ? ` (${meta})` : ''}${files}`
    })
    .join('\n')
  return wrapUntrusted('untrusted_literature', body)
}

export async function assembleChatContext(
  context: ChatViewContext,
  deps: ContextAssemblerDeps
): Promise<string> {
  const sections: string[] = []
  const snap = context.campaignId ? deps.store.getSnapshot(context.campaignId) : null
  // The host and pathway are the project's plan, shared by its studies, so the
  // project can be in view without any study being selected.
  const project = snap
    ? deps.store.getProject(projectIdOf(snap.campaign))
    : context.projectId
      ? deps.store.getProject(context.projectId)
      : undefined

  sections.push(
    `## Current UI Location\n- View: ${context.view}${context.subView ? ` (${context.subView})` : ''}${context.summary ? `\n- View Summary: ${context.summary}` : ''}${context.activeFilters && Object.keys(context.activeFilters).length ? `\n- Active Filters: ${JSON.stringify(context.activeFilters)}` : ''}`
  )

  if (snap) {
    sections.push(formatCampaignHeader(snap, deps.store))
  } else if (project) {
    sections.push(formatProjectHeader(project, deps.store))
  } else {
    sections.push('## Active Research Project\nNo project is currently selected (workspace-level context).')
  }

  if (snap && context.selectedDesignId) {
    const focused = snap.designs.find((d) => d.id === context.selectedDesignId)
    if (focused) sections.push(formatFocusedDesign(snap, focused))
  }

  const moduleSection = await buildModuleSection(context, snap, project, deps)
  if (moduleSection) sections.push(moduleSection)

  // Budgeted assembly: keep high-priority sections first and clip trailing text cleanly.
  let assembled = ''
  for (const sec of sections) {
    if (!sec.trim()) continue
    const next = assembled ? `${assembled}\n\n${sec}` : sec
    if (next.length <= MAX_CONTEXT_CHARS) {
      assembled = next
    } else {
      const remaining = MAX_CONTEXT_CHARS - assembled.length - 24
      if (remaining > 200) {
        assembled = `${assembled}\n\n${sec.slice(0, remaining)}\n…[context truncated]`
      }
      break
    }
  }
  return assembled
}

async function buildModuleSection(
  ctx: ChatViewContext,
  snap: CampaignSnapshot | null,
  /** The project whose plan is in view; absent only when no project is selected. */
  project: Project | undefined,
  deps: ContextAssemblerDeps
): Promise<string> {
  // The engineering plan is the project's; a study carries a copy of it.
  const plan = project ?? snap?.campaign
  const projectId = project?.id ?? (snap ? projectIdOf(snap.campaign) : undefined)
  switch (ctx.view) {
    case 'campaigns':
    case 'studies': {
      const campaigns = deps.store.listCampaigns().filter((study) =>
        ctx.view === 'campaigns' || projectIdOf(study) === project?.id
      )
      if (!campaigns.length) return '## Module: Research Projects\nNo campaigns created yet.'
      const lines = ['## Module: Research Projects']
      for (const c of campaigns.slice(0, 10)) {
        lines.push(
          `- [${c.id}] "${c.title}" (${c.status}) — target: ${c.productTarget}, host: ${formatHost(effectiveHost(c))}${c.parentStudyId ? `, sub-study of ${c.parentStudyId}` : ''}`
        )
      }
      return lines.join('\n')
    }

    case 'strains-plasmids': {
      if (!projectId) return '## Module: Strains & Plasmids\nNo active project.'
      if (!deps.assets) return '## Module: Strains & Plasmids\nProject registry is unavailable.'
      const [strains, plasmids] = await Promise.all([
        deps.assets.listStrains(projectId).catch(() => null),
        deps.assets.listPlasmids(projectId).catch(() => null)
      ])
      const plasmidName = (id: string) => plasmids?.find(({ id: pid }) => pid === id)?.name ?? id
      const carriers = (plasmidId: string) => (strains ?? []).filter(({ plasmidIds }) => plasmidIds.includes(plasmidId)).map(({ name }) => name)
      const lines = [
        `## Module: Strains & Plasmids (tab: ${ctx.subView ?? 'strains'})`,
        `Project: ${project ? `"${project.title}"` : projectId} | ` +
          [strains ? `${strains.length} strain(s)` : 'strain list unreadable',
            plasmids ? `${plasmids.length} plasmid(s)` : 'plasmid list unreadable'].join(', ')
      ]
      for (const s of (strains ?? []).slice(0, 12)) {
        lines.push(
          `- Strain [${s.id}] ${s.name}${s.host ? ` | host: ${clip(s.host, 100)}` : ''}${s.genotype ? ` | genotype: ${clip(s.genotype, 160)}` : ''}${s.plasmidIds.length ? ` | plasmids: ${s.plasmidIds.map(plasmidName).join(', ')}` : ''} | source: ${formatAssetSource(s.source)}`
        )
      }
      for (const p of (plasmids ?? []).slice(0, 12)) {
        const hosts = carriers(p.id)
        lines.push(
          `- Plasmid [${p.id}] ${p.name}${p.backbone ? ` | backbone: ${clip(p.backbone, 100)}` : ''}${p.selectionMarker ? ` | marker: ${clip(p.selectionMarker, 60)}` : ''}${p.originOfReplication ? ` | ori: ${clip(p.originOfReplication, 60)}` : ''}${p.insert ? ` | insert: ${clip(p.insert, 160)}` : ''}${hosts.length ? ` | carried by: ${hosts.join(', ')}` : ''} | source: ${formatAssetSource(p.source)}`
        )
      }
      return lines.join('\n')
    }

    case 'dashboard': {
      if (!snap) return '## Module: Research Workbench\nWelcome view (no active campaign).'
      const c = snap.campaign
      const candidates = snap.designs
        .filter((d) => inEngineeringScope(c, d) && (d.status === 'active' || d.status === 'flagged'))
        .sort(compareDesigns)
      const queue = currentBatch(snap)
      const latestMeta = scopedMetaReviews(snap.metaReviews, engineeringScopeId(c)).at(-1)
      const lines = ['## Module: Research Workbench']
      if (candidates.length) {
        lines.push('Top Candidates:')
        lines.push(...candidates.slice(0, 6).map(formatDesignSummary))
      }
      if (queue.length) {
        lines.push(`Lab Batch Queue (${queue.length} shortlisted, ${queue.filter((r) => !r.whole).length} awaiting whole-design measurement)`)
      }
      if (latestMeta) {
        lines.push(`Latest Roadmap (Cycle ${latestMeta.cycle}): ${clip(latestMeta.overview.summary, 400)}`)
      }
      return lines.join('\n')
    }

    case 'hosts': {
      if (!plan) return '## Module: Host Selection\nNo active project.'
      const opts = plan.engineering?.hosts ?? []
      const current = selectedHost(plan)
      const lines = [
        '## Module: Host Selection',
        'The project chooses its host once, and every study in it shares it.',
        `Selected Host Option: ${current ? `[${current.id}] ${formatHost(current.host)}` : formatHost(effectiveHost(plan))}`
      ]
      for (const opt of opts.slice(0, 8)) {
        const mark = opt.id === ctx.selectedHostOptionId ? ' [INSPECTED]' : opt.id === current?.id ? ' [SELECTED]' : ''
        lines.push(`- [${opt.id}]${mark} ${formatHost(opt.host)} (${opt.source}): rationale=${clip(opt.rationale, 200)} | limitations=${clip(opt.limitations, 160)}`)
      }
      return lines.join('\n')
    }

    case 'pathways': {
      if (!plan) return '## Module: Synthesis Pathways\nNo active project.'
      const pathways = availablePathways(plan)
      const sel = selectedPathway(plan)
      const lines = [
        '## Module: Synthesis Pathways',
        'The project chooses its pathway once, and every study in it shares it.',
        `Selected Pathway: ${sel ? `[${sel.id}] "${sel.title}"` : 'none'}`
      ]
      for (const p of pathways.slice(0, 8)) {
        const mark = p.id === ctx.selectedPathwayId ? ' [INSPECTED]' : p.id === sel?.id ? ' [SELECTED]' : ''
        const rxnInfo = p.reactions?.length ? ` (${p.reactions.length} reactions)` : ''
        lines.push(`- [${p.id}]${mark} "${p.title}" [${p.evidence}]${rxnInfo}: ${clip(p.summary, 220)}`)
        if ((p.id === ctx.selectedPathwayId || p.id === sel?.id) && p.reactions?.length) {
          lines.push(`  Reactions: ${p.reactions.slice(0, 12).map((r) => `${r.name}: ${r.reactants.join('+')} ${r.reversible ? '⇄' : '→'} ${r.products.join('+')}`).join('; ')}`)
        }
      }
      return lines.join('\n')
    }

    case 'literature-research': {
      // Literature research is done once per pathway for the whole project.
      const libraryId = project?.id ?? snap?.campaign.id
      if (!plan || !libraryId) return '## Module: Literature Research\nNo active project.'
      const scope = literatureResearch(plan)
      const records = await deps.literature.list(libraryId).catch(() => [] as LiteratureRecord[])
      const lines = ['## Module: Literature Research Step']
      if ('pathway' in scope) {
        lines.push(`Pathway: "${scope.pathway.title}" | Status: ${scope.status} | Suggested Query: ${scope.query}`)
      } else {
        lines.push(`Status: ${scope.status}`)
      }
      lines.push(`Saved Literature (${records.length}):`)
      lines.push(formatLiteratureRecords(records, ctx.selectedLiteratureId))
      return lines.join('\n')
    }

    case 'literature': {
      if (!projectId) return '## Module: Literature Workspace\nNo active project.'
      const records = await deps.literature.list(projectId).catch(() => null)
      const lines = [
        `## Module: Literature Workspace${ctx.subView ? ` (${ctx.subView})` : ''}`,
        ...(records
          ? [`Total saved records: ${records.length}`, formatLiteratureRecords(records, ctx.selectedLiteratureId)]
          : ['The project literature library could not be read.'])
      ]
      return lines.join('\n')
    }

    case 'knowledge': {
      // Knowledge belongs to the project: its studies share it and it outlives
      // them, so it is described even when no study is selected.
      const [projectEntries, sharedEntries, proposals] = await Promise.all([
        projectId ? deps.knowledge.list(projectId).catch(() => [] as KnowledgeEntry[]) : [],
        deps.knowledge.listShared().catch(() => [] as KnowledgeEntry[]),
        projectId ? deps.knowledgeProposals.list(projectId).catch(() => []) : []
      ])
      const all = [...projectEntries, ...sharedEntries]
      // Active conclusions first: a refuted or retired entry is history, not a prior.
      const ordered = [...all].sort((a, b) => Number(a.status !== 'active') - Number(b.status !== 'active'))
      const activeCount = (entries: KnowledgeEntry[]) => entries.filter((entry) => entry.status === 'active').length
      const lines = [
        `## Module: Knowledge Base (${ctx.subView ?? 'search'})`,
        `Counts: ${projectEntries.length} project entries (${activeCount(projectEntries)} active), ` +
          `${sharedEntries.length} shared chassis/lab entries (${activeCount(sharedEntries)} active), ` +
          `${proposals.length} pending calibration proposals`
      ]
      if (ctx.selectedKnowledgeEntryId) {
        const hit = all.find((e) => e.id === ctx.selectedKnowledgeEntryId)
        if (hit) {
          lines.push(`Selected Entry [${hit.id}]: (${hit.tier ?? 'project'}/${hit.kind}/${hit.status}) ${hit.statement}${hit.notes ? ` — Notes: ${clip(hit.notes, 240)}` : ''}`)
        }
      }
      for (const e of ordered.slice(0, 10)) {
        lines.push(`- [${e.id}] (${e.tier ?? 'project'}/${e.kind}/${e.status}) ${clip(e.statement, 160)}`)
      }
      return lines.join('\n')
    }

    case 'designs': {
      if (!snap) return '## Module: Candidate Designs\nNo active campaign.'
      const scoped = snap.designs.filter((d) => inEngineeringScope(snap.campaign, d)).sort(compareDesigns)
      const lines = [`## Module: Candidate Designs (${scoped.length} in scope)`]
      for (const d of scoped.slice(0, 12)) {
        lines.push(formatDesignSummary(d))
      }
      return lines.join('\n')
    }

    case 'tournament': {
      if (!snap) return '## Module: Design Tournament\nNo active campaign.'
      const cfg = snap.campaign.tournamentConfig
      const byId = new Map(snap.designs.map((d) => [d.id, d.title]))
      const matches = [...snap.matches].reverse()
      const lines = [
        '## Module: Design Tournament',
        `Total Matches: ${matches.length} (${matches.filter((m) => m.mode === 'debate').length} debates) | Weights: ${CRITERIA_KEYS.map((k) => `${k}=${cfg.weights[k]}`).join(', ')}`
      ]
      if (ctx.selectedMatchId) {
        const m = snap.matches.find((item) => item.id === ctx.selectedMatchId)
        if (m) {
          lines.push(`### Expanded Match [${m.id}] (Cycle ${m.cycle}, ${m.mode})`)
          lines.push(`- Design A: "${byId.get(m.designAId) ?? m.designAId}"${m.weightedTotalA !== undefined ? ` (weighted=${m.weightedTotalA})` : ''}`)
          lines.push(`- Design B: "${byId.get(m.designBId) ?? m.designBId}"${m.weightedTotalB !== undefined ? ` (weighted=${m.weightedTotalB})` : ''}`)
          lines.push(`- Winner: ${m.winnerId ? `"${byId.get(m.winnerId) ?? m.winnerId}"` : 'Draw'} (ΔElo ${m.eloDelta})`)
          lines.push(`- Rationale: ${clip(m.rationale, 500)}`)
          if (m.transcript) lines.push(`- Transcript: ${clip(m.transcript, 1400)}`)
        }
      }
      for (const m of matches.slice(0, 8)) {
        lines.push(`- [${m.id}] Cycle ${m.cycle} (${m.mode}): "${byId.get(m.designAId) ?? m.designAId}" vs "${byId.get(m.designBId) ?? m.designBId}" → ${m.winnerId ? (byId.get(m.winnerId) ?? m.winnerId) : 'Draw'} (Δ${m.eloDelta})`)
      }
      return lines.join('\n')
    }

    case 'proximity': {
      if (!snap) return '## Module: Design Similarity Map\nNo active campaign.'
      const active = snap.designs.filter((d) => d.status === 'active' || d.status === 'flagged').sort(compareDesigns)
      const byCluster = new Map<number, StrainDesign[]>()
      for (const d of active) {
        const cid = d.clusterId ?? 0
        const arr = byCluster.get(cid) ?? []
        arr.push(d)
        byCluster.set(cid, arr)
      }
      const lines = [`## Module: Design Similarity Map (${active.length} active designs in ${byCluster.size} clusters)`]
      for (const [cid, list] of [...byCluster.entries()].sort((a, b) => a[0] - b[0])) {
        lines.push(`- Cluster ${cid} (${list.length}): ${list.slice(0, 5).map((d) => `"${d.title}" (Elo ${d.elo})`).join('; ')}`)
      }
      return lines.join('\n')
    }

    case 'overview': {
      if (!snap) return '## Module: Engineering Roadmap\nNo active campaign.'
      const meta = (ctx.selectedMetaReviewId
        ? snap.metaReviews.find((m) => m.id === ctx.selectedMetaReviewId)
        : undefined) ?? scopedMetaReviews(snap.metaReviews, engineeringScopeId(snap.campaign)).at(-1) ?? snap.metaReviews.at(-1)
      if (!meta) return '## Module: Engineering Roadmap\nNo roadmap meta-review generated yet.'
      const lines = [
        `## Module: Engineering Roadmap (Cycle ${meta.cycle}, id: ${meta.id})`,
        `Summary: ${clip(meta.overview.summary, 800)}`
      ]
      for (const area of meta.overview.areas.slice(0, 8)) {
        lines.push(`- ${area.phaseLabel ? `${area.phaseLabel}: ` : ''}${area.title}${area.stageKind ? ` [${area.stageKind}]` : ''} — ${clip(area.justification, 200)}${area.decisionRule ? ` | Gate: ${clip(area.decisionRule, 140)}` : ''}`)
      }
      if (meta.overview.openGaps?.length) {
        lines.push(`Open Gaps: ${meta.overview.openGaps.slice(0, 6).join('; ')}`)
      }
      if (meta.critiquePatterns.length) {
        lines.push(`Recurring Critique Patterns: ${meta.critiquePatterns.slice(0, 6).join('; ')}`)
      }
      return lines.join('\n')
    }

    case 'experiments': {
      if (!snap) return '## Module: Experiments & Results\nNo active campaign.'
      const queue = currentBatch(snap)
      const latestCal = snap.calibration.at(-1)
      const strains = snap.strains ?? []
      const lines = [
        `## Module: Experiments & Results (tab: ${ctx.subView ?? 'queue'})`,
        `Shortlist Queue: ${queue.length} designs (${queue.filter((r) => !r.whole).length} awaiting whole-design measurement)`,
        `Results: ${snap.results.length} total (${snap.results.filter((r) => r.status === 'recorded').length} recorded)`
      ]
      for (const res of snap.results.slice(-8).reverse()) {
        const dTitle = snap.designs.find((d) => d.id === res.designId)?.title ?? res.designId
        const val = res.measuredValue !== undefined ? ` ${res.measuredValue}${res.unit ? ` ${res.unit}` : ''}` : ''
        lines.push(`- [${res.id}] "${dTitle}" → ${res.outcome}${val} (${res.status}): ${clip(res.observations, 160)}`)
      }
      if (strains.length) {
        lines.push(`Strain Lineage (${strains.length}): ${strains.slice(0, 8).map((s) => `${s.label} (${clip(s.genotypeSummary, 80)})`).join('; ')}`)
      }
      if (latestCal) {
        lines.push(`Latest Calibration (Cycle ${latestCal.cycle}): nPairs=${latestCal.nPairs}, signedBias=${latestCal.signedBias.toFixed(3)}, MAE=${latestCal.meanAbsError.toFixed(3)}, Spearman=${latestCal.spearman.toFixed(3)}`)
      }
      return lines.join('\n')
    }

    case 'expert': {
      if (!snap) return '## Module: Research Guidance\nNo active campaign.'
      const flagged = snap.designs.filter((d) => d.status === 'flagged')
      return [
        '## Module: Research Guidance (Expert-in-the-loop)',
        `Shortlisted for Wet-Lab: ${flagged.length} (${flagged.slice(0, 6).map((d) => `"${d.title}"`).join(', ') || 'none'})`,
        `Available guidance actions: refine goal, contribute design, submit review, record experimental result.`
      ].join('\n')
    }

    case 'monitor': {
      if (!snap) return '## Module: Research Monitor\nNo active campaign.'
      const latestStats = snap.statistics.at(-1)
      const runningTasks = snap.tasks.filter((t) => t.state === 'running' || t.state === 'queued')
      const prog = researchProgress(snap)
      const lines = [
        '## Module: Research Monitor',
        `Progress: ${formatResearchProgress(prog)}`
      ]
      if (latestStats) {
        lines.push(
          `Latest Stats (Cycle ${latestStats.cycle}): designs=${latestStats.designsTotal}, reviews=${latestStats.reviewsTotal}, matches=${latestStats.matchesTotal}, topEloAvg10=${latestStats.topEloAvg10.toFixed(1)}, bestElo=${latestStats.bestElo.toFixed(1)}, queueDepth=${latestStats.queueDepth}`
        )
      }
      if (runningTasks.length) {
        lines.push(`Active/Queued Tasks (${runningTasks.length}): ${runningTasks.slice(0, 8).map((t) => `${AGENT_LABELS[t.agent]}: ${t.label} (${t.state})`).join('; ')}`)
      }
      if (snap.usage) {
        lines.push(`Campaign Token Usage: in=${snap.usage.inputTokens}, out=${snap.usage.outputTokens}, calls=${snap.usage.calls}`)
      }
      if (snap.events.length) {
        lines.push(
          `Recent Monitor Activity: ${snap.events
            .slice(-5)
            .reverse()
            .map((e) => `[${e.severity}/${e.agent}] ${clip(e.message, 120)}`)
            .join(' | ')}`
        )
      }
      return lines.join('\n')
    }

    case 'log': {
      if (!snap) return '## Module: Activity Log\nNo active campaign.'
      const agentFilter = ctx.activeFilters?.agent
      const sevFilter = ctx.activeFilters?.severity
      const events = snap.events
        .filter((e) => (!agentFilter || agentFilter === 'all' || e.agent === agentFilter))
        .filter((e) => (!sevFilter || sevFilter === 'all' || e.severity === sevFilter))
        .slice(-20)
        .reverse()
      const lines = [`## Module: Activity Log (${events.length} shown)`]
      for (const e of events) {
        const label = e.agent in AGENT_LABELS ? AGENT_LABELS[e.agent as AgentRole] : e.agent
        lines.push(`- [${e.severity}/${label}] ${clip(e.message, 180)}`)
      }
      return lines.join('\n')
    }

    case 'settings': {
      const s = deps.store.getSettings()
      const enabledProviders = Object.entries(s.llm.providers)
        .filter(([, acct]) => acct?.enabled)
        .map(([id]) => getProvider(id as keyof typeof s.llm.providers)?.label ?? id)
      const registryServers = (s.mcp.servers ?? []).filter((srv) => srv.enabled).map((srv) => `${srv.name} (${srv.transport})`)
      const assistantModel = s.assistant?.model ?? s.llm.chatModel
      return [
        `## Module: Settings (tab: ${ctx.subView ?? 'engine'})`,
        `- Enabled Providers: ${enabledProviders.join(', ') || 'none'}`,
        `- High Tier: ${s.llm.tiers.highTier.provider}/${s.llm.tiers.highTier.model}`,
        `- Fast Tier: ${s.llm.tiers.fastTier.provider}/${s.llm.tiers.fastTier.model}`,
        `- Assistant Model: ${assistantModel ? `${assistantModel.provider}/${assistantModel.model}` : 'High Tier default'} (planner=${s.assistant?.toolPlannerMode ?? 'fast-tier'}, effort=${s.assistant?.effort ?? 'medium'}, tools=${s.assistant?.enableTools ?? true})`,
        `- Concurrency: ${s.run.concurrency} | Biosafety Gate: ${s.safety.enforceBiosafety}`,
        `- Simulation Sidecar: ${s.simulation?.enabled ? 'enabled' : 'disabled'}`,
        `- Enabled MCP Servers: deepResearch=${s.mcp.deepResearch.enabled}, codexomics=${s.mcp.codexomics.enabled}${registryServers.length ? `, registry=[${registryServers.join(', ')}]` : ''}`
      ].join('\n')
    }
  }
}
