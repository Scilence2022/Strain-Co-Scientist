import {
  METABOLIC_REFERENCE_PATHWAYS,
  type MetabolicReference,
  type MetabolicSearchHit,
  type ReferenceReaction
} from '@shared/metabolicReference'

// Curated representative reactions for the two quick-access reference networks.
const pathwayReactions = {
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
  C00011: 'CO₂', C00014: 'NH₃', C00020: 'AMP', C00022: 'Pyruvate', C00024: 'Acetyl-CoA',
  C00026: '2-Oxoglutarate', C00031: 'D-Glucose', C00033: 'Acetate', C00036: 'Oxaloacetate',
  C00042: 'Succinate', C00074: 'Phosphoenolpyruvate', C00080: 'H⁺',
  C00085: 'D-Fructose 6-phosphate', C00091: 'Succinyl-CoA', C00111: 'Glycerone phosphate',
  C00116: 'Glycerol', C00118: 'D-Glyceraldehyde 3-phosphate', C00122: 'Fumarate',
  C00149: '(S)-Malate', C00158: 'Citrate', C00186: '(S)-Lactate', C00197: '3-Phospho-D-glycerate',
  C00236: '3-Phospho-D-glyceroyl phosphate', C00267: 'α-D-Glucose', C00311: 'Isocitrate',
  C00332: 'Acetoacetyl-CoA', C00354: 'D-Fructose 1,6-bisphosphate', C00356: '(S)-3-Hydroxy-3-methylglutaryl-CoA',
  C00417: 'cis-Aconitate', C00418: '(R)-Mevalonate', C00469: 'Ethanol',
  C00631: '2-Phospho-D-glycerate', C00668: 'α-D-Glucose 6-phosphate',
  C15602: 'Quinone', C15603: 'Hydroquinone'
}

const keggEntryUrl = (id: string) => `https://www.kegg.jp/entry/${id}`
let keggQueue: Promise<unknown> = Promise.resolve()
let lastKeggRequest = 0

const MAP_PATTERN = /^map\d{5}$/i
const REACTION_PATTERN = /^R\d{5}$/i
const EC_PATTERN = /^\d+\.\d+\.\d+\.\d+$/
const MAX_DYNAMIC_PATHWAY_REACTIONS = 25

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
      const code = /^(?:\d+\s+)?(C\d{5})$/.exec(eqTerms[i])?.[1]
      const name = defTerms[i].replace(/^\d+\s+/, '').trim()
      if (code && name) labels.set(code, name)
    }
  }
  return labels
}

function parseKeggReactions(text: string, ids: string[], restrictToCuratedEc = false): ReferenceReaction[] {
  const records = new Map<string, Map<string, string>>()
  for (const block of text.split(/^\/\/\/\s*$/m)) {
    const fields = new Map<string, string>()
    let field = ''
    for (const line of block.split(/\r?\n/)) {
      const key = line.slice(0, 12).trim()
      const value = line.slice(12).trim()
      if (key) field = key
      if (field && value) fields.set(field, [fields.get(field), value].filter(Boolean).join(' '))
    }
    const id = fields.get('ENTRY')?.split(/\s+/)[0]
    if (id) records.set(id, fields)
  }

  return ids.map((id) => {
    const fields = records.get(id)
    const equation = fields?.get('EQUATION')
    const name = fields?.get('NAME')?.split(';')[0].trim()
    if (!equation || !name) throw new Error(`KEGG did not return a complete record for ${id}.`)
    const [left, arrow, right] = equation.split(/\s+(<=>|=>|<=)\s+/)
    if (!left || !right) throw new Error(`KEGG returned an unsupported equation for ${id}.`)
    const definition = fields?.get('DEFINITION') ?? equation
    const dynamicLabels = resolveCompoundLabelsFromDefinition(equation, definition)

    const compounds = (side: string) => side.split(/\s+\+\s+/).map((term) => {
      const compound = /^(?:\d+\s+)?([CGD]\d{5})$/.exec(term)?.[1]
      if (!compound) throw new Error(`KEGG returned an unsupported compound in ${id}.`)
      return compoundNames[compound] ?? dynamicLabels.get(compound) ?? compound
    })
    const ecNumbers = (fields?.get('ENZYME') ?? '')
      .split(/\s+/)
      .filter((ec) => EC_PATTERN.test(ec) && (!restrictToCuratedEc || curatedEnzymeCatalog.has(ec)))
    return {
      id, name, definition, equation, ecNumbers,
      url: keggEntryUrl(id),
      networkReaction: {
        name: id,
        reactants: compounds(arrow === '<=' ? right : left),
        products: compounds(arrow === '<=' ? left : right),
        reversible: arrow === '<=>'
      }
    }
  })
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
  const titleMatch = infoText.match(/^NAME\s+(.+)$/m)
  const title = titleMatch?.[1]?.trim() || id
  const reactionIds = [...new Set(
    linksText
      .split(/\r?\n/)
      .map((line) => line.split('\t')[1]?.replace(/^rn:/i, '').trim())
      .filter((rid): rid is string => !!rid && REACTION_PATTERN.test(rid))
  )].slice(0, MAX_DYNAMIC_PATHWAY_REACTIONS)
  if (!reactionIds.length) throw new Error(`KEGG did not list reactions for ${id}.`)

  // KEGG /get accepts up to 10 entries per call; chunk in batches of 10.
  const reactions: ReferenceReaction[] = []
  for (let i = 0; i < reactionIds.length; i += 10) {
    const chunk = reactionIds.slice(i, i + 10)
    reactions.push(...parseKeggReactions(await retrieveKegg(chunk), chunk))
  }
  return { kind: 'pathway', id, name: title, url: keggEntryUrl(id), reactions }
}

export async function lookupMetabolicReference(query: string): Promise<MetabolicReference> {
  const input = query.trim().replace(/^ec[:\s]+/i, '')
  const pathway = METABOLIC_REFERENCE_PATHWAYS.find(({ id }) => id === input.toLowerCase())
  if (pathway) {
    const ids = Object.keys(pathwayReactions[pathway.id])
    const reactions = parseKeggReactions(await retrieveKegg(ids), ids, true)
    return { kind: 'pathway', id: pathway.id, name: pathway.title, url: keggEntryUrl(pathway.id), reactions }
  }
  const reactionId = input.toUpperCase()
  if (curatedReactionCatalog.has(reactionId)) {
    const [reaction] = parseKeggReactions(await retrieveKegg([reactionId]), [reactionId], true)
    return { kind: 'reaction', id: reactionId, name: reaction.name, url: reaction.url, reactions: [reaction] }
  }
  if (curatedEnzymeCatalog.has(input)) return retrieveEnzyme(input)

  // Dynamic lookup for general KEGG reference pathways (mapXXXXX), reactions (RXXXXX), and EC numbers.
  if (MAP_PATTERN.test(input)) return retrieveDynamicPathway(input)
  if (REACTION_PATTERN.test(reactionId)) {
    const [reaction] = parseKeggReactions(await retrieveKegg([reactionId]), [reactionId])
    return { kind: 'reaction', id: reactionId, name: reaction.name, url: reaction.url, reactions: [reaction] }
  }
  if (EC_PATTERN.test(input)) return retrieveEnzyme(input)

  throw new Error('Choose a listed pathway, or enter a reaction ID or EC number from its network.')
}

/**
 * Search KEGG pathways, reactions, and enzymes by free-text product/enzyme name.
 */
export async function searchMetabolicDatabase(query: string): Promise<MetabolicSearchHit[]> {
  const clean = query.trim().replace(/[^\p{L}\p{N}\s._+-]/gu, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) throw new Error('Enter a pathway, reaction, or enzyme keyword.')
  const encoded = encodeURIComponent(clean)

  const [pathwaysRaw, reactionsRaw, enzymesRaw] = await Promise.all([
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/pathway/${encoded}`, 'KEGG').catch(() => '')),
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/reaction/${encoded}`, 'KEGG').catch(() => '')),
    enqueueKegg(() => retrieve(`https://rest.kegg.jp/find/enzyme/${encoded}`, 'KEGG').catch(() => ''))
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
  parseLines(pathwaysRaw, 'pathway', /^(?:path:)?/i, 6)
  parseLines(reactionsRaw, 'reaction', /^rn:/i, 8)
  parseLines(enzymesRaw, 'enzyme', /^ec:/i, 6)
  return hits
}
