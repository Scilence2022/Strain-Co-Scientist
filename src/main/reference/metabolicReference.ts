import {
  METABOLIC_REFERENCE_PATHWAYS, type MetabolicReference, type ReferenceReaction
} from '@shared/metabolicReference'

// Representative reactions for the two reference networks. EC numbers also
// define the enzyme entries available for independent nomenclature lookup.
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
const reactionCatalog = new Map(Object.values(pathwayReactions).flatMap((reactions) => Object.entries(reactions)))
const enzymeCatalog = new Set([...reactionCatalog.values()].flat())

const compoundNames: Record<string, string> = {
  C00001: 'Water', C00002: 'ATP', C00003: 'NAD⁺', C00004: 'NADH', C00008: 'ADP',
  C00009: 'Phosphate', C00010: 'CoA', C00011: 'CO₂', C00022: 'Pyruvate', C00024: 'Acetyl-CoA',
  C00026: '2-Oxoglutarate', C00036: 'Oxaloacetate', C00042: 'Succinate', C00074: 'Phosphoenolpyruvate',
  C00080: 'H⁺', C00085: 'D-Fructose 6-phosphate', C00091: 'Succinyl-CoA',
  C00111: 'Glycerone phosphate', C00118: 'D-Glyceraldehyde 3-phosphate', C00122: 'Fumarate',
  C00149: '(S)-Malate', C00158: 'Citrate', C00197: '3-Phospho-D-glycerate',
  C00236: '3-Phospho-D-glyceroyl phosphate', C00267: 'α-D-Glucose', C00311: 'Isocitrate',
  C00354: 'D-Fructose 1,6-bisphosphate', C00417: 'cis-Aconitate', C00631: '2-Phospho-D-glycerate',
  C00668: 'α-D-Glucose 6-phosphate', C15602: 'Quinone', C15603: 'Hydroquinone'
}

const keggEntryUrl = (id: string) => `https://www.kegg.jp/entry/${id}`
let keggQueue: Promise<unknown> = Promise.resolve()
let lastKeggRequest = 0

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

function retrieveKegg(ids: string[]): Promise<string> {
  const request = keggQueue.then(async () => {
    // KEGG permits up to three requests per second across the application.
    const wait = lastKeggRequest + 350 - Date.now()
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait))
    lastKeggRequest = Date.now()
    return retrieve(`https://rest.kegg.jp/get/${ids.join('+')}`, 'KEGG')
  })
  keggQueue = request.catch(() => undefined)
  return request
}

function parseKeggReactions(text: string, ids: string[]): ReferenceReaction[] {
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
    const compounds = (side: string) => side.split(/\s+\+\s+/).map((term) => {
      const compound = /^(?:\d+\s+)?(C\d{5})$/.exec(term)?.[1]
      if (!compound) throw new Error(`KEGG returned an unsupported compound in ${id}.`)
      return compoundNames[compound] ?? compound
    })
    const ecNumbers = (fields?.get('ENZYME') ?? '').split(/\s+/).filter((ec) => enzymeCatalog.has(ec))
    return {
      id, name, definition: fields?.get('DEFINITION') ?? equation, equation, ecNumbers,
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

export async function lookupMetabolicReference(query: string): Promise<MetabolicReference> {
  const input = query.trim().replace(/^ec[:\s]+/i, '')
  const pathway = METABOLIC_REFERENCE_PATHWAYS.find(({ id }) => id === input.toLowerCase())
  if (pathway) {
    const ids = Object.keys(pathwayReactions[pathway.id])
    const reactions = parseKeggReactions(await retrieveKegg(ids), ids)
    return { kind: 'pathway', id: pathway.id, name: pathway.title, url: keggEntryUrl(pathway.id), reactions }
  }
  const reactionId = input.toUpperCase()
  if (reactionCatalog.has(reactionId)) {
    const [reaction] = parseKeggReactions(await retrieveKegg([reactionId]), [reactionId])
    return { kind: 'reaction', id: reactionId, name: reaction.name, url: reaction.url, reactions: [reaction] }
  }
  if (enzymeCatalog.has(input)) return retrieveEnzyme(input)
  throw new Error('Choose a listed pathway, or enter a reaction ID or EC number from its network.')
}
