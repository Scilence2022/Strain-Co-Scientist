import type { Campaign, Project } from '@shared/domain'
import {
  availablePathways,
  effectiveHost,
  formatHost,
  hostKey,
  type EngineeringDecision,
  type EngineeringPlan,
  type PlanningStage,
  type PlanSource
} from '@shared/engineering'
import { OBJECTIVE_LABELS } from '@shared/domain'
import { HOST_PRESET_LIST } from '@shared/hosts'
import { hostOptionSchema, pathwayDraftSchema } from '@shared/validation'
import { parseJsonLoose } from '../llm'
import type { EngineContext } from './context'
import { SYSTEM_PREAMBLE } from './prompts'

export function decideEngineeringPlan(
  source: PlanSource,
  decision: EngineeringDecision,
  newId: () => string
): EngineeringPlan {
  const plan = { ...(source.engineering ?? { hosts: [], pathways: [] }) }
  switch (decision.action) {
    case 'set-host': {
      const current = plan.hosts.find((option) =>
        option.source === 'scientist' && hostKey(option.host) === hostKey(decision.host) &&
        (option.host.notes ?? '') === (decision.host.notes ?? '')
      )
      const option = current ?? {
        id: newId(), source: 'scientist' as const, host: decision.host,
        rationale: decision.host.notes ?? '', limitations: ''
      }
      if (!current) plan.hosts = [...plan.hosts, option]
      if (hostKey(effectiveHost(source)) !== hostKey(option.host)) plan.selectedPathwayId = undefined
      plan.selectedHostId = option.id
      break
    }
    case 'select-host': {
      const option = plan.hosts.find((h) => h.id === decision.optionId)
      if (!option) throw new Error('Host option not found')
      if (hostKey(effectiveHost(source)) !== hostKey(option.host)) plan.selectedPathwayId = undefined
      plan.selectedHostId = option.id
      break
    }
    case 'add-host-option': {
      const incomingKey = hostKey(decision.option.host)
      const existing = plan.hosts.find((option) => hostKey(option.host) === incomingKey)
      let targetId: string
      if (existing) {
        targetId = existing.id
        plan.hosts = plan.hosts.map((option) =>
          option.id === existing.id
            ? {
                ...option,
                rationale: option.rationale.trim() ? option.rationale : decision.option.rationale,
                limitations: option.limitations.trim() ? option.limitations : decision.option.limitations,
                citations: option.citations?.length ? option.citations : decision.option.citations
              }
            : option
        )
      } else {
        const created = { ...decision.option, id: newId() }
        plan.hosts = [...plan.hosts, created]
        targetId = created.id
      }
      if (decision.select !== false) {
        if (hostKey(effectiveHost(source)) !== incomingKey) plan.selectedPathwayId = undefined
        plan.selectedHostId = targetId
      }
      break
    }
    case 'add-pathway': {
      const host = effectiveHost(source)
      if (host.preset === 'agnostic') throw new Error('Choose a host before adding a pathway')
      const key = hostKey(host)
      const reactions = decision.reactions?.length ? decision.reactions : undefined
      const existing = availablePathways(source).find(({ id, hostKey: storedHostKey, source, reactions: storedReactions, ...draft }) =>
        source === 'scientist' &&
        JSON.stringify(draft) === JSON.stringify(decision.pathway) &&
        JSON.stringify(storedReactions ?? []) === JSON.stringify(reactions ?? [])
      )
      const created = existing ?? {
        ...decision.pathway,
        id: newId(),
        hostKey: key,
        source: 'scientist' as const,
        ...(reactions ? { reactions } : {})
      }
      if (!existing) {
        plan.pathways = [...plan.pathways, created]
      }
      if (decision.select) {
        plan.selectedPathwayId = created.id
      }
      break
    }
    case 'update-pathway': {
      const option = availablePathways(source).find((p) => p.id === decision.optionId)
      if (!option) throw new Error('Pathway option does not belong to the current host')
      const nextReactions = decision.reactions !== undefined
        ? (decision.reactions.length ? decision.reactions : undefined)
        : option.reactions
      plan.pathways = plan.pathways.map((p) => p.id === option.id
        ? {
            ...decision.pathway,
            id: p.id,
            hostKey: p.hostKey,
            source: p.source,
            ...(nextReactions ? { reactions: nextReactions } : {})
          }
        : p)
      if (decision.select) {
        plan.selectedPathwayId = option.id
      }
      break
    }
    case 'add-pathway-option': {
      const host = effectiveHost(source)
      if (host.preset === 'agnostic') throw new Error('Choose a host before adding a pathway')
      const key = hostKey(host)
      const normalizedTitle = decision.pathway.title.trim().toLowerCase()
      const existing = availablePathways(source).find((p) => p.title.trim().toLowerCase() === normalizedTitle)
      let targetId: string
      if (existing) {
        targetId = existing.id
        if (decision.reactions?.length && !existing.reactions?.length) {
          plan.pathways = plan.pathways.map((p) =>
            p.id === existing.id ? { ...p, reactions: decision.reactions } : p
          )
        }
      } else {
        const created = {
          ...decision.pathway,
          id: newId(),
          hostKey: key,
          source: decision.source ?? ('model' as const),
          ...(decision.reactions?.length ? { reactions: decision.reactions } : {})
        }
        plan.pathways = [...plan.pathways, created]
        targetId = created.id
      }
      if (decision.select !== false) {
        plan.selectedPathwayId = targetId
      }
      break
    }
    case 'set-pathway-reactions': {
      const option = availablePathways(source).find((p) => p.id === decision.optionId)
      if (!option) throw new Error('Pathway option does not belong to the current host')
      plan.pathways = plan.pathways.map((p) => p.id === option.id
        ? { ...p, reactions: decision.reactions.length ? decision.reactions : undefined }
        : p)
      break
    }
    case 'select-pathway':
      if (!availablePathways(source).some((p) => p.id === decision.optionId)) {
        throw new Error('Pathway option does not belong to the current host')
      }
      plan.selectedPathwayId = decision.optionId
      break
    case 'clear-pathway':
      plan.selectedPathwayId = undefined
      break
  }
  return plan
}

/**
 * The brief planning suggestions for a project are written against: what the
 * project is about, and what each of its studies works on. A study's goal can
 * run long with digests of prior findings, so only its opening is quoted.
 */
export function projectBrief(project: Project, studies: readonly Campaign[]): string {
  const ordered = [...studies].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  return [
    'RESEARCH PROJECT',
    `Title: ${project.title}`,
    `Product target: ${project.productTarget}`,
    `Background: ${project.description?.trim() || 'Not described.'}`,
    ...(ordered.length
      ? [
          `The project's ${ordered.length} study(ies), which all share the host and pathway chosen here:`,
          ...ordered.map((study) =>
            `- "${study.title}" (${OBJECTIVE_LABELS[study.objective] ?? study.objective}): ${study.goal.trim().slice(0, 600)}`
          )
        ]
      : [])
  ].join('\n')
}

export async function suggestEngineeringOptions(
  ctx: Pick<EngineContext, 'llm' | 'newId'>,
  source: PlanSource,
  stage: PlanningStage,
  brief: string
): Promise<EngineeringPlan> {
  const host = effectiveHost(source)
  if (stage === 'pathways' && host.preset === 'agnostic') throw new Error('Choose a host before comparing pathways')
  const plan = source.engineering ?? { hosts: [], pathways: [] }
  const citationShape = '"citations": [{"title": "source title or DOI", "url": "optional HTTP(S) URL", "note": "what the source supports"}]'
  const task = stage === 'hosts'
    ? `Compare up to four host options for this brief. Treat the current host, if any, as the baseline for comparison. Discuss pathway compatibility, cultivation and tool access, known advantages, and uncertainty at strain level.
Allowed preset IDs: ${HOST_PRESET_LIST.filter((h) => h.id !== 'agnostic').map((h) => `${h.id} (${h.name})`).join(', ')}.
Already listed: ${plan.hosts.map((h) => formatHost(h.host)).join(', ') || 'none'}.
Return a JSON array with objects shaped like:
{"host": {"preset": "allowed ID", "customName": "required only for custom", "strainBackground": "omit if unknown", "notes": "optional"}, "rationale": "fit to the brief", "limitations": "tradeoffs and evidence gaps", ${citationShape}}`
    : `Compare up to six distinct pathway options for ${formatHost(host)}. Consider fewer reaction steps within the same start and end boundaries and new unvalidated alternatives where scientifically plausible. Explain tradeoffs and host compatibility. Use the same explicit basis strings where step counts share assumptions. Omit unsupported step counts; in limitations describe why they are unknown. Describe pathways at the planning level. A reported pathway needs a specific source. Treat an unvalidated route as a hypothesis.
Already listed for this host: ${availablePathways(source).map((p) => p.title).join(', ') || 'none'}.
Return a JSON array with objects shaped like:
{"title": "route name", "summary": "route concept and starting material", "limitations": "tradeoffs and evidence gaps", "evidence": "unknown|hypothetical|reported-other-host|reported-in-host",
"steps": {"count": 3, "basis": "starting metabolite to product, including or excluding transport explicitly"}, ${citationShape}}
The example step count is a placeholder. Omit optional fields when unknown. Use only citations you can identify.`
  const response = await ctx.llm.complete({
    agent: 'supervisor',
    system: SYSTEM_PREAMBLE,
    prompt: `${brief}\n\n${task}`,
    effort: 'medium',
    maxTokens: 6000
  })
  const items = parseJsonLoose<unknown>(response.text)
  if (!Array.isArray(items)) throw new Error('The model did not return a planning options array. Retry or add an option manually.')

  if (stage === 'hosts') {
    const existing = new Set(plan.hosts.map((h) => hostKey(h.host)))
    const hosts = [...plan.hosts]
    for (const item of items.slice(0, 8)) {
      const parsed = hostOptionSchema.safeParse(item)
      if (!parsed.success) continue
      const key = hostKey(parsed.data.host)
      if (existing.has(key)) continue
      existing.add(key)
      hosts.push({ ...parsed.data, id: ctx.newId(), source: 'model' })
    }
    if (hosts.length > plan.hosts.length) return { ...plan, hosts }
  } else {
    const key = hostKey(host)
    const existing = new Set(availablePathways(source).map((p) => p.title.trim().toLowerCase()))
    const pathways = [...plan.pathways]
    for (const item of items.slice(0, 8)) {
      const parsed = pathwayDraftSchema.safeParse(item)
      if (!parsed.success) continue
      const title = parsed.data.title.toLowerCase()
      if (existing.has(title)) continue
      existing.add(title)
      pathways.push({ ...parsed.data, id: ctx.newId(), hostKey: key, source: 'model' })
    }
    if (pathways.length > plan.pathways.length) return { ...plan, pathways }
  }
  throw new Error('The model returned no new usable options. Retry or add an option manually.')
}
