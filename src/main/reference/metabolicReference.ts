import {
  METABOLIC_REFERENCE_PATHWAYS,
  type LinkedPathwayRef,
  type MetabolicReference,
  type MetabolicSearchHit,
  type ReferenceReaction
} from '@shared/metabolicReference'

// Curated representative reactions for the two fast-path central-carbon reference networks.
const pathwayReactions: Record<string, Record<string, string[]>> = {
  map00010: {
    R01786: ['2.7.1.1', '2.7.1.2'],
    R13199: ['5.3.1.9'],
    R00756: ['2.7.1.11'],
    R01068: ['4.1.2.13'],
    R01015: ['5.3.1.1'],
    R01061: ['1.2.1.12', '1.2.1.59'],
    R01512: ['2.7.2.3'],
    R01518: ['5.4.2.11', '5.4.2.12'],
    R00658: ['4.2.1.11'],
    R00200: ['2.7.1.40']
  },
  map00020: {
    R00351: ['2.3.3.1', '2.3.3.3', '2.3.3.5', '2.3.3.16'],
    R01325: ['4.2.1.3'],
    R01900: ['4.2.1.3'],
    R00709: ['1.1.1.41', '1.1.1.286'],
    R08549: ['1.2.1.105'],
    R00405: ['6.2.1.5'],
    R02164: ['1.3.5.1'],
    R01082: ['4.2.1.2'],
    R00342: ['1.1.1.37', '1.1.1.299']
  }
}
const curatedReactionCatalog = new Map(Object.values(pathwayReactions).flatMap((reactions) => Object.entries(reactions)))
const curatedEnzymeCatalog = new Set([...curatedReactionCatalog.values()].flat())

const compoundNames: Record<string, string> = {
  C00001: 'Water', C00002: 'ATP', C00003: 'NAD⁺', C00004: 'NADH', C00005: 'NADPH',
  C00006: 'NADP⁺', C00007: 'O₂', C00008: 'ADP', C00009: 'Phosphate', C00010: 'CoA',
  C00011: 'CO₂', C00013: 'Diphosphate', C00014: 'NH₃', C00016: 'FAD', C00019: 'SAM',
  C00020: 'AMP', C00022: 'Pyruvate', C00024: 'Acetyl-CoA',
  C00026: '2-Oxoglutarate', C00031: 'D-Glucose', C00033: 'Acetate', C00036: 'Oxaloacetate',
  C00042: 'Succinate', C00074: 'Phosphoenolpyruvate', C00080: 'H⁺', C00083: 'Malonyl-CoA',
  C00085: 'D-Fructose 6-phosphate', C00091: 'Succinyl-CoA', C00111: 'Glycerone phosphate',
  C00116: 'Glycerol', C00118: 'D-Glyceraldehyde 3-phosphate', C00119: 'PRPP', C00122: 'Fumarate',
  C00129: 'Isopentenyl diphosphate', C00149: '(S)-Malate', C00158: 'Citrate', C00186: '(S)-Lactate',
  C00197: '3-Phospho-D-glycerate', C00199: 'D-Ribulose 5-phosphate',
  C00235: 'Dimethylallyl diphosphate', C00236: '3-Phospho-D-glyceroyl phosphate',
  C00251: 'Chorismate', C00267: 'α-D-Glucose', C00279: 'D-Erythrose 4-phosphate',
  C00311: 'Isocitrate', C00332: 'Acetoacetyl-CoA', C00348: 'all-trans-Undecaprenyl phosphate',
  C00354: 'D-Fructose 1,6-bisphosphate', C00356: '(S)-3-Hydroxy-3-methylglutaryl-CoA',
  C00417: 'cis-Aconitate', C00418: '(R)-Mevalonate', C00448: 'trans,trans-Farnesyl diphosphate',
  C00469: 'Ethanol', C00493: 'Shikimate',
  C00631: '2-Phospho-D-glycerate', C00668: 'α-D-Glucose 6-phosphate',
  C01172: 'β-D-Glucose 6-phosphate', C01352: 'FADH₂',
  C15602: 'Quinone', C15603: 'Hydroquinone'
}

const keggEntryUrl = (id: string) => `https://www.kegg.jp/entry/${id}`
let keggQueue: Promise<unknown> = Promise.resolve()
let lastKeggRequest = 0

const MAP_PATTERN = /^map\d{5}$/i
const MODULE_PATTERN = /^M\d{5}$/i
const REACTION_PATTERN = /^R\d{5}$/i
const COMPOUND_PATTERN = /^C\d{5}$/i
const EC_PATTERN = /^\d+\.\d+\.\d+\.\d+$/
const MAX_DYNAMIC_PATHWAY_REACTIONS = 30
const MAX_COMPOUND_REACTIONS = 20

async function retrieve(url: string, source: string): Promise<string> {
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(12_000), redirect: 'error' })
  } catch {
    throw new Error(`Could not reach ${source}. Try again in a moment.`)
  }
  if (!response.ok) throw new Error(`${source} returned HTTP ${response.status}. Try again in a moment.`)
  try {
    return await response.text()
  } catch {
    throw new Error(`Could not read the response from ${source}. Try again in a moment.`)
  }
}

function enqueueKegg<T>(fn: () => Promise<T>): Promise<T> {
  const request = keggQueue.then(async () => {
    // KEGG permits up to three requests per second across the application.
    const wait = lastKeggRequest + 350 - Date.now()
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait))
    lastKeggRequest = Date.now()
    return fn()
  })
  keggQueue = request.catch(() => undefined)
  return request
}

function retrieveKegg(ids: string[]): Promise<string> {
  return enqueueKegg(() => retrieve(`https://rest.kegg.jp/get/${ids.join('+')}`, 'KEGG'))
}

function parseKeggBlockLines(block: string): Map<string, string[]> {
  const fields = new Map<string, string[]>()
  let field = ''
  for (const line of block.split(/\r?\n/)) {
    const key = line.slice(0, 12).trim()
    const value = line.slice(12).trim()
    if (key) field = key
    if (field && value) {
      const existing = fields.get(field)
      if (existing) existing.push(value)
      else fields.set(field, [value])
    }
  }
  return fields
}

function joinField(fields: Map<string, string[]>, key: string): string | undefined {
  const lines = fields.get(key)
  return lines?.length ? lines.join(' ') : undefined
}

function extractLinkedRefs(fields: Map<string, string[]>): LinkedPathwayRef[] {
  const refs: LinkedPathwayRef[] = []
  const seen = new Set<string>()
  for (const line of fields.get('MODULE') ?? []) {
    const match = /^(M\d{5})\s+(.+)$/i.exec(line)
    if (match) {
      const id = match[1].toUpperCase()
      if (!seen.has(id)) {
        seen.add(id)
        refs.push({ id, name: match[2].trim(), kind: 'module' })
      }
    }
  }
  for (const line of fields.get('PATHWAY') ?? []) {
    const match = /^(map\d{5})\s+(.+)$/i.exec(line)
    if (match) {
      const id = match[1].toLowerCase()
      if (!seen.has(id)) {
        seen.add(id)
        refs.push({ id, name: match[2].trim(), kind: 'pathway' })
      }
    }
  }
  return refs
}

function resolveCompoundLabelsFromDefinition(equation: string, definition: string): Map<string, string> {
  const labels = new Map<string, string>()
  const eqSides = equation.split(/\s+(?:<=>|=>|<=)\s+/)
  const defSides = definition.split(/\s+(?:<=>|=>|<=)\s+/)
  if (eqSides.length !== 2 || defSides.length !== 2) return labels
  for (let side = 0; side < 2; side++) {
    const eqTerms = eqSides[side].split(/\s+\+\s+/)
    const defTerms = defSides[side].split(/\s+\+\s+/)
    if (eqTerms.length !== defTerms.length) continue
    for (let i = 0; i < eqTerms.length; i++) {
      const code = /^(?:(?:\d+|n|m|\(n[+-]\d+\)|2n)\s+)?([CGD]\d{5})(?:\([^)]*\))?$/i.exec(eqTerms[i].trim())?.[1]?.toUpperCase()
      const name = defTerms[i].trim().replace(/^(?:\d+|n|m|\(n[+-]\d+\)|2n)\s+/i, '').trim()
      if (code && name) labels.set(code, name)
    }
  }
  return labels
}

interface ParseReactionOptions {
  restrictToCuratedEc?: boolean
  strict?: boolean
  sourcePathwayId?: string
}

function parseKeggReactions(text: string, ids: string[], options: ParseReactionOptions = {}): ReferenceReaction[] {
  const { restrictToCuratedEc = false, strict = true, sourcePathwayId } = options
  const records = new Map<string, Map<string, string[]>>()
  for (const block of text.split(/^\/\/\/\s*$/m)) {
    const fields = parseKeggBlockLines(block)
    const id = joinField(fields, 'ENTRY')?.split(/\s+/)[0]
    if (id) records.set(id, fields)
  }

  const parsed: ReferenceReaction[] = []
  for (const id of ids) {
    const fields = records.get(id)
    const equation = fields ? joinField(fields, 'EQUATION') : undefined
    const definition = (fields ? joinField(fields, 'DEFINITION') : undefined) ?? equation
    const rawName = fields ? joinField(fields, 'NAME')?.split(';')[0].trim() : undefined
    const name = rawName || (strict ? '' : (definition?.trim() || id))
    if (!equation || !name) {
      if (strict) throw new Error(`KEGG did not return a complete record for ${id}.`)
      continue
    }
    const [left, arrow, right] = equation.split(/\s+(<=>|=>|<=)\s+/)
    if (!left || !right) {
      if (strict) throw new Error(`KEGG returned an unsupported equation for ${id}.`)
      continue
    }
    const safeDefinition = definition ?? equation
    const dynamicLabels = resolveCompoundLabelsFromDefinition(equation, safeDefinition)

    const parseSide = (side: string): string[] | null => {
      const labels: string[] = []
      for (const rawTerm of side.split(/\s+\+\s+/)) {
        const term = rawTerm.trim()
        const compound = /^(?:(?:\d+|n|m|\(n[+-]\d+\)|2n)\s+)?([CGD]\d{5})(?:\([^)]*\))?$/i.exec(term)?.[1]?.toUpperCase()
        if (!compound) {
          if (strict) throw new Error(`KEGG returned an unsupported compound in ${id}.`)
          return null
        }
        labels.push(compoundNames[compound] ?? dynamicLabels.get(compound) ?? compound)
      }
      return labels
    }

    const reactants = parseSide(arrow === '<=' ? right : left)
    const products = parseSide(arrow === '<=' ? left : right)
    if (!reactants || !products) continue

    const ecNumbers = (fields ? joinField(fields, 'ENZYME') ?? '' : '')
      .split(/\s+/)
      .filter((ec) => EC_PATTERN.test(ec) && (!restrictToCuratedEc || curatedEnzymeCatalog.has(ec)))

    parsed.push({
      id,
      name,
      definition: safeDefinition,
      equation,
      ecNumbers,
      url: keggEntryUrl(id),
      networkReaction: {
        name: id,
        reactants,
        products,
        reversible: arrow === '<=>',
        reactionId: id,
        ...(ecNumbers.length ? { ecNumbers } : {}),
        equation,
        definition: safeDefinition,
        ...(sourcePathwayId ? { sourcePathwayId } : {})
      }
    })
  }
  return parsed
}

async function fetchReactionBatch(
  reactionIds: string[],
  sourcePathwayId?: string,
  strict = false
): Promise<ReferenceReaction[]> {
  const reactions: ReferenceReaction[] = []
  for (let i = 0; i < reactionIds.length; i += 10) {
    const chunk = reactionIds.slice(i, i + 10)
    reactions.push(...parseKeggReactions(await retrieveKegg(chunk), chunk, { strict, sourcePathwayId }))
  }
  return reactions
}

async function retrieveEnzyme(id: string): Promise<MetabolicReference> {
  const url = `https://enzyme.expasy.org/EC/${id}`
  const text = await retrieve(`${url}.txt`, 'ExPASy ENZYME')
  const fields = (key: string) => text.split(/\r?\n/)
    .filter((line) => line.startsWith(`${key}   `)).map((line) => line.slice(5).trim())
  const name = fields('DE').join(' ').replace(/\.$/, '')
  if (fields('ID')[0] !== id || !name) throw new Error(`ExPASy ENZYME did not return a complete record for EC ${id}.`)
  return { kind: 'enzyme', id, name, activity: fields('CA').join(' '), url }
}

async function retrieveDynamicPathway(mapId: string): Promise<MetabolicReference> {
  const id = mapId.toLowerCase()
  const [infoText, linksText] = await Promise.all([
    retrieveKegg([id]),
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/link/rn/${id}`, 'KEGG'))
  ])
  const fields = parseKeggBlockLines(infoText)
  const title = joinField(fields, 'NAME') || id
  const description = joinField(fields, 'DESCRIPTION')
  const linkedPathways = extractLinkedRefs(fields)
  const allReactionIds = [...new Set(
    linksText
      .split(/\r?\n/)
      .map((line) => line.split('\t')[1]?.replace(/^rn:/i, '').trim())
      .filter((rid): rid is string => !!rid && REACTION_PATTERN.test(rid))
  )]
  const reactionIds = allReactionIds.slice(0, MAX_DYNAMIC_PATHWAY_REACTIONS)
  if (!reactionIds.length) throw new Error(`KEGG did not list reactions for ${id}.`)

  const reactions = await fetchReactionBatch(reactionIds, id, false)
  if (!reactions.length) throw new Error(`KEGG did not return parseable reactions for ${id}.`)

  return {
    kind: 'pathway',
    id,
    name: title,
    ...(description ? { description } : {}),
    ...(linkedPathways.length ? { linkedPathways } : {}),
    totalReactions: allReactionIds.length,
    url: keggEntryUrl(id),
    reactions
  }
}

async function retrieveDynamicModule(moduleId: string): Promise<MetabolicReference> {
  const id = moduleId.toUpperCase()
  const infoText = await retrieveKegg([id])
  const fields = parseKeggBlockLines(infoText)
  const title = joinField(fields, 'NAME')
  if (!title) throw new Error(`KEGG did not return a complete record for ${id}.`)
  const description = joinField(fields, 'CLASS') ?? joinField(fields, 'DEFINITION')
  const linkedPathways = extractLinkedRefs(fields)

  const reactionText = (fields.get('REACTION') ?? []).join(' ')
  let allReactionIds = [...new Set(reactionText.match(/R\d{5}/g) ?? [])]
  if (!allReactionIds.length) {
    const linksText = await enqueueKegg(() => retrieve(`https://rest.kegg.jp/link/rn/${id}`, 'KEGG').catch(() => ''))
    allReactionIds = [...new Set(
      linksText
        .split(/\r?\n/)
        .map((line) => line.split('\t')[1]?.replace(/^rn:/i, '').trim())
        .filter((rid): rid is string => !!rid && REACTION_PATTERN.test(rid))
    )]
  }
  const reactionIds = allReactionIds.slice(0, MAX_DYNAMIC_PATHWAY_REACTIONS)
  if (!reactionIds.length) throw new Error(`KEGG did not list reactions for module ${id}.`)

  const reactions = await fetchReactionBatch(reactionIds, id, false)
  if (!reactions.length) throw new Error(`KEGG did not return parseable reactions for module ${id}.`)

  return {
    kind: 'module',
    id,
    name: title,
    ...(description ? { description } : {}),
    ...(linkedPathways.length ? { linkedPathways } : {}),
    totalReactions: allReactionIds.length,
    url: keggEntryUrl(id),
    reactions
  }
}

async function retrieveDynamicCompound(compoundId: string): Promise<MetabolicReference> {
  const id = compoundId.toUpperCase()
  const infoText = await retrieveKegg([id])
  const fields = parseKeggBlockLines(infoText)
  const rawNames = fields.get('NAME') ?? []
  const name = rawNames[0]?.replace(/;$/, '').trim()
  if (!name) throw new Error(`KEGG did not return a complete record for ${id}.`)
  const formula = joinField(fields, 'FORMULA')
  const linkedPathways = extractLinkedRefs(fields)
  const allReactionIds = [...new Set((fields.get('REACTION') ?? []).join(' ').match(/R\d{5}/g) ?? [])]
  const reactionIds = allReactionIds.slice(0, MAX_COMPOUND_REACTIONS)
  const reactions = reactionIds.length ? await fetchReactionBatch(reactionIds, id, false) : []

  return {
    kind: 'compound',
    id,
    name,
    ...(formula ? { formula } : {}),
    ...(linkedPathways.length ? { linkedPathways } : {}),
    totalReactions: allReactionIds.length,
    url: keggEntryUrl(id),
    reactions
  }
}

export async function lookupMetabolicReference(query: string): Promise<MetabolicReference> {
  const input = query.trim().replace(/^ec[:\s]+/i, '')
  const pathway = METABOLIC_REFERENCE_PATHWAYS.find(({ id }) => id === input.toLowerCase())
  if (pathway && pathway.id in pathwayReactions) {
    const ids = Object.keys(pathwayReactions[pathway.id])
    const reactions = parseKeggReactions(await retrieveKegg(ids), ids, {
      restrictToCuratedEc: true,
      strict: true,
      sourcePathwayId: pathway.id
    })
    return { kind: 'pathway', id: pathway.id, name: pathway.title, url: keggEntryUrl(pathway.id), reactions }
  }
  const upperId = input.toUpperCase()
  if (curatedReactionCatalog.has(upperId)) {
    const [reaction] = parseKeggReactions(await retrieveKegg([upperId]), [upperId], {
      restrictToCuratedEc: true,
      strict: true
    })
    return { kind: 'reaction', id: upperId, name: reaction.name, url: reaction.url, reactions: [reaction] }
  }
  if (curatedEnzymeCatalog.has(input)) return retrieveEnzyme(input)

  // Dynamic lookup for general KEGG pathways (mapXXXXX), modules (MXXXXX), reactions (RXXXXX), compounds (CXXXXX), and EC numbers.
  if (MAP_PATTERN.test(input)) return retrieveDynamicPathway(input)
  if (MODULE_PATTERN.test(upperId)) return retrieveDynamicModule(upperId)
  if (REACTION_PATTERN.test(upperId)) {
    const [reaction] = parseKeggReactions(await retrieveKegg([upperId]), [upperId], { strict: true })
    return { kind: 'reaction', id: upperId, name: reaction.name, url: reaction.url, reactions: [reaction] }
  }
  if (COMPOUND_PATTERN.test(upperId)) return retrieveDynamicCompound(upperId)
  if (EC_PATTERN.test(input)) return retrieveEnzyme(input)

  throw new Error('Choose a listed pathway, or enter a KEGG pathway (map), module (M), reaction (R), compound (C), or EC number.')
}

/**
 * Search KEGG pathways, modules, reactions, compounds, and enzymes by free-text keyword or EC number.
 */
export async function searchMetabolicDatabase(query: string): Promise<MetabolicSearchHit[]> {
  const clean = query.trim().replace(/^ec[:\s]+/i, '').replace(/[^\p{L}\p{N}\s._+-]/gu, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) throw new Error('Enter a pathway, reaction, compound, or enzyme keyword.')

  // Special fast-path: searching by EC number resolves the exact linked KEGG reactions and pathways.
  if (EC_PATTERN.test(clean)) {
    const [rnLinksRaw, pathLinksRaw] = await Promise.all([
      enqueueKegg(() => retrieve(`https://rest.kegg.jp/link/rn/ec:${clean}`, 'KEGG').catch(() => '')),
      enqueueKegg(() => retrieve(`https://rest.kegg.jp/link/pathway/ec:${clean}`, 'KEGG').catch(() => ''))
    ])
    const reactionIds = [...new Set(
      rnLinksRaw.split(/\r?\n/)
        .map((line) => line.split('\t')[1]?.replace(/^rn:/i, '').trim())
        .filter((rid): rid is string => !!rid && REACTION_PATTERN.test(rid))
    )].slice(0, 10)
    const pathwayIds = [...new Set(
      pathLinksRaw.split(/\r?\n/)
        .map((line) => line.split('\t')[1]?.replace(/^path:/i, '').trim())
        .filter((pid): pid is string => !!pid && MAP_PATTERN.test(pid))
    )].slice(0, 6)

    const hits: MetabolicSearchHit[] = []
    if (reactionIds.length) {
      const reactions = await fetchReactionBatch(reactionIds, undefined, false).catch(() => [])
      for (const r of reactions) {
        hits.push({ id: r.id, kind: 'reaction', name: r.name, subtitle: r.definition })
      }
    }
    for (const pid of pathwayIds) {
      hits.push({ id: pid, kind: 'pathway', name: `KEGG Pathway ${pid}` })
    }
    hits.push({ id: clean, kind: 'enzyme', name: `EC ${clean}` })
    return hits
  }

  const encoded = encodeURIComponent(clean)

  // Keep pathway, reaction, enzyme as the first three requests for deterministic ordering.
  const [pathwaysRaw, reactionsRaw, enzymesRaw, modulesRaw, compoundsRaw] = await Promise.all([
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/pathway/${encoded}`, 'KEGG').catch(() => '')),
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/reaction/${encoded}`, 'KEGG').catch(() => '')),
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/enzyme/${encoded}`, 'KEGG').catch(() => '')),
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/module/${encoded}`, 'KEGG').catch(() => '')),
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/compound/${encoded}`, 'KEGG').catch(() => ''))
  ])

  const hits: MetabolicSearchHit[] = []
  const parseLines = (text: string, kind: MetabolicSearchHit['kind'], stripPrefix: RegExp, limit: number) => {
    let added = 0
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || added >= limit) continue
      const [rawId, ...rest] = line.split('\t')
      const id = rawId?.replace(stripPrefix, '').trim()
      const name = rest.join('\t').trim()
      if (id && name) {
        hits.push({ id, kind, name })
        added++
      }
    }
  }
  parseLines(pathwaysRaw, 'pathway', /^(?:path:)?/i, 8)
  parseLines(modulesRaw, 'module', /^(?:md:)?/i, 8)
  parseLines(reactionsRaw, 'reaction', /^rn:/i, 10)
  parseLines(compoundsRaw, 'compound', /^cpd:/i, 6)
  parseLines(enzymesRaw, 'enzyme', /^ec:/i, 6)
  return hits
}
