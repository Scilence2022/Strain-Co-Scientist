import type { Campaign, HostContext, Project } from './domain'
import { hostKey, type EngineeringPlan } from './engineering'
import type { LiteratureResearchStatus } from './literature'

/**
 * The engineering plan a project owns and every study in it shares.
 *
 * A project chooses its host and synthesis pathway once. Studies used to keep
 * a plan of their own; the plan now lives on the project (`Project.engineering`)
 * and the Store copies it into each study, so a study file stays
 * self-contained while every study follows the project. These helpers are pure
 * and shared by the engine and the renderer.
 */

/** The project-level plan: the brief host, the engineering plan, and the literature research done per pathway. */
export type ProjectPlan = Pick<Project, 'host' | 'engineering' | 'literatureResearchByPathway'>

const NO_HOST: HostContext = { preset: 'agnostic' }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const byRecency = (a: Campaign, b: Campaign): number =>
  b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)

/** Whether anything of a plan has been decided: a brief host or an engineering plan. */
export function hasPlan(source: ProjectPlan): boolean {
  return Boolean(source.host || source.engineering)
}

/** Copy the plan fields set on `source`; the others stay absent. */
export function planFields(source: ProjectPlan): ProjectPlan {
  return {
    ...(source.host ? { host: source.host } : {}),
    ...(source.engineering ? { engineering: source.engineering } : {}),
    ...(source.literatureResearchByPathway ? { literatureResearchByPathway: source.literatureResearchByPathway } : {})
  }
}

/**
 * The plan fields of a project read from disk or an older client. A malformed
 * value is dropped rather than trusted, as everywhere else in the store.
 */
export function readPlan(raw: Partial<Project> | undefined): ProjectPlan {
  if (!isRecord(raw)) return {}
  const { host, engineering, literatureResearchByPathway } = raw
  return {
    ...(isRecord(host) && typeof host.preset === 'string' ? { host: host as unknown as HostContext } : {}),
    ...(isRecord(engineering) && Array.isArray(engineering.hosts) && Array.isArray(engineering.pathways)
      ? { engineering: engineering as unknown as EngineeringPlan }
      : {}),
    ...(isRecord(literatureResearchByPathway) &&
      Object.values(literatureResearchByPathway).every((status) => status === 'completed' || status === 'deferred')
      ? { literatureResearchByPathway: literatureResearchByPathway as Record<string, LiteratureResearchStatus> }
      : {})
  }
}

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value).sort().map((key) => [key, canonical(value[key])])
        )
      : value

/** Whether `a` and `b` carry the same plan, compared by content. No brief host counts as host-agnostic. */
export function samePlan(a: ProjectPlan, b: ProjectPlan): boolean {
  const text = (plan: ProjectPlan): string =>
    JSON.stringify(canonical([plan.host ?? NO_HOST, plan.engineering ?? null, plan.literatureResearchByPathway ?? null]))
  return text(a) === text(b)
}

/**
 * The plan a project takes over from the studies it already holds, for projects
 * saved before the plan moved up to the project.
 *
 * The study that decided most recently comes first: the host and pathway it
 * selected become the project's selection. Everything the other studies listed
 * is kept as candidates, the deciding study's first, so nothing a scientist
 * wrote by hand is lost and the selection can be changed afterwards. A project
 * that already has an engineering plan takes over nothing; one that only lacks
 * a brief host takes the most recent host given in a study's brief.
 */
export function adoptPlan(studies: readonly Campaign[], current: ProjectPlan = {}): ProjectPlan | undefined {
  const inProject = [...studies].sort(byRecency)
  const planned = inProject.filter((study) => study.engineering)
  if (!planned.length) {
    if (current.host) return undefined
    const briefed = inProject.find((study) => study.host.preset !== 'agnostic')
    return briefed ? { host: structuredClone(briefed.host) } : undefined
  }
  if (current.engineering) return undefined

  const winner = planned.find((study) => study.engineering?.selectedHostId) ?? planned[0]
  const selected = winner.engineering!
  // What the deciding study selected comes through the merge with its id: a
  // design is scoped to that id, and dropping it as a duplicate would take the
  // study's designs out of the view of the plan.
  const chosenHost = selected.hosts.find((option) => option.id === selected.selectedHostId)
  const chosenPathway = selected.pathways.find((pathway) => pathway.id === selected.selectedPathwayId)
  const listed = [winner, ...planned.filter((study) => study !== winner)]
  // One option per organism: later lists only add what the earlier ones lack.
  const seenHosts = new Set<string>()
  const hosts: EngineeringPlan['hosts'] = []
  for (const option of listed.flatMap((study) => study.engineering!.hosts)) {
    const key = hostKey(option.host)
    if (option !== chosenHost && seenHosts.has(key)) continue
    seenHosts.add(key)
    hosts.push(structuredClone(option))
  }
  // The same route listed twice (same host and title) is one candidate; ids are kept for the first listing.
  const seenPathwayIds = new Set<string>()
  const seenRoutes = new Set<string>()
  const pathways: EngineeringPlan['pathways'] = []
  for (const pathway of listed.flatMap((study) => study.engineering!.pathways)) {
    const route = `${pathway.hostKey}|${pathway.title.trim().toLowerCase()}`
    if (pathway !== chosenPathway && (seenPathwayIds.has(pathway.id) || seenRoutes.has(route))) continue
    seenPathwayIds.add(pathway.id)
    seenRoutes.add(route)
    pathways.push(structuredClone(pathway))
  }
  // Progress recorded in several studies for one pathway: the most recent study
  // wins. A route listed twice keeps one of its ids, and the progress with it.
  const kept = new Set(pathways.map((pathway) => pathway.id))
  const literatureResearchByPathway: Record<string, LiteratureResearchStatus> = {}
  for (const study of [...inProject].reverse()) {
    for (const [id, status] of Object.entries(study.literatureResearchByPathway ?? {})) {
      if (kept.has(id)) literatureResearchByPathway[id] = status
    }
  }

  return {
    ...((current.host ?? winner.host) ? { host: structuredClone(current.host ?? winner.host) } : {}),
    engineering: {
      hosts,
      pathways,
      ...(selected.selectedHostId ? { selectedHostId: selected.selectedHostId } : {}),
      ...(selected.selectedPathwayId ? { selectedPathwayId: selected.selectedPathwayId } : {})
    },
    ...(Object.keys(literatureResearchByPathway).length ? { literatureResearchByPathway } : {})
  }
}

/**
 * Make `study` carry `plan`, the way the Store writes a study into a project:
 * the project's plan replaces whatever the study held. A project that has
 * planned nothing leaves its studies alone. Returns whether anything changed.
 */
export function mirrorPlan(study: Campaign, plan: ProjectPlan): boolean {
  if (!hasPlan(plan) || samePlan(study, plan)) return false
  study.host = structuredClone(plan.host ?? NO_HOST)
  if (plan.engineering) study.engineering = structuredClone(plan.engineering)
  else delete study.engineering
  if (plan.literatureResearchByPathway) {
    study.literatureResearchByPathway = structuredClone(plan.literatureResearchByPathway)
  } else {
    delete study.literatureResearchByPathway
  }
  return true
}
