/**
 * Metabolic engineering synonym & alias normalization shared by hybrid
 * knowledge retrieval and the RDF evidence graph.
 *
 * Each group lists equivalent gene symbols, enzyme names, EC prefixes, pathway
 * acronyms, and cofactor terms so queries using one naming convention retrieve
 * records written in another (e.g. `pfkA` <-> `phosphofructokinase`, `MVA` <->
 * `mevalonate`, `ldhA` <-> `lactate dehydrogenase`).
 */

const SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['pfka', 'pfkb', 'pfk', 'phosphofructokinase', '6-phosphofructokinase'],
  ['ldha', 'ldh', 'lactate dehydrogenase', 'd-lactate dehydrogenase'],
  ['pflb', 'pfl', 'pyruvate formate-lyase', 'pyruvate formate lyase'],
  ['acka', 'pta', 'acetate kinase', 'phosphotransacetylase', 'acetate overflow', 'acetate'],
  ['adhe', 'adh', 'alcohol dehydrogenase', 'ethanol'],
  ['zwf', 'g6pd', 'g6pdh', 'glucose-6-phosphate dehydrogenase', 'pentose phosphate'],
  ['gnd', '6-phosphogluconate dehydrogenase', 'pentose phosphate'],
  ['pgi', 'phosphoglucose isomerase', 'glucose-6-phosphate isomerase'],
  ['pntab', 'pnta', 'pntb', 'udha', 'stha', 'transhydrogenase', 'nadph regeneration'],
  ['nadph', 'nadp', 'redox balance', 'cofactor regeneration'],
  ['nadh', 'nad', 'redox balance', 'cofactor regeneration'],
  ['glta', 'citrate synthase', 'tca cycle', 'citrate cycle'],
  ['icd', 'isocitrate dehydrogenase', 'tca cycle'],
  ['ppc', 'pepc', 'phosphoenolpyruvate carboxylase', 'anaplerosis'],
  ['pyc', 'pyruvate carboxylase', 'anaplerosis'],
  ['pcka', 'pck', 'phosphoenolpyruvate carboxykinase'],
  ['acee', 'acef', 'pdh', 'pyruvate dehydrogenase', 'acetyl-coa'],
  ['acs', 'acetyl-coa synthetase', 'acetyl-coa'],
  ['mva', 'mevalonate', 'mvae', 'mvas', 'hmgr', 'hmg-coa reductase'],
  ['mep', 'dxp', 'dxs', 'dxr', 'idi', 'isoprenoid', 'terpenoid'],
  ['arog', 'arof', 'aroh', 'dahp synthase', 'shikimate'],
  ['pykf', 'pyka', 'pyk', 'pyruvate kinase'],
  ['gapdh', 'gapa', 'glyceraldehyde-3-phosphate dehydrogenase'],
  ['tkt', 'tkta', 'tktb', 'transketolase'],
  ['tal', 'talb', 'transaldolase'],
  ['tca', 'citrate cycle', 'tricarboxylic acid cycle', 'krebs cycle'],
  ['emp', 'glycolysis', 'embden-meyerhof-parnas'],
  ['ed', 'entner-doudoroff', 'edd', 'eda'],
  ['atp', 'energy charge', 'oxidative phosphorylation'],
  ['efflux', 'transporter', 'secretion', 'export']
]

const normalizeKey = (raw: string): string =>
  raw.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\p{Script=Han}]+/gu, ' ').trim()

const ALIAS_TO_CANONICAL = new Map<string, string>()
const ALIAS_TO_GROUP = new Map<string, readonly string[]>()

for (const group of SYNONYM_GROUPS) {
  const canonical = normalizeKey(group[0])
  const normalizedGroup = [...new Set(group.map(normalizeKey).filter(Boolean))]
  for (const term of normalizedGroup) {
    if (!ALIAS_TO_CANONICAL.has(term)) ALIAS_TO_CANONICAL.set(term, canonical)
    if (!ALIAS_TO_GROUP.has(term)) ALIAS_TO_GROUP.set(term, normalizedGroup)
  }
}

/**
 * Map a biological entity label to a canonical key for graph linking and
 * deduplication. Unknown labels normalize cleanly (NFKC + lowercase + collapsed
 * punctuation) so distinct genes stay distinct while case/punctuation variants
 * and curated aliases converge.
 */
export function canonicalBioTerm(raw: string): string {
  const key = normalizeKey(raw)
  if (!key) return ''
  const exact = ALIAS_TO_CANONICAL.get(key)
  if (exact) return exact
  // Also check compact alphanumeric form (e.g., "ldh-A" -> "ldha").
  const compact = key.replace(/\s+/g, '')
  return ALIAS_TO_CANONICAL.get(compact) ?? key
}

/** Return curated aliases (including the term itself) for query expansion. */
export function bioSynonymsFor(raw: string): string[] {
  const key = normalizeKey(raw)
  if (!key) return []
  const group = ALIAS_TO_GROUP.get(key) ?? ALIAS_TO_GROUP.get(key.replace(/\s+/g, ''))
  return group ? [...group] : [key]
}

/**
 * Expand a free-text query with biological synonyms for any matched tokens or
 * multi-word phrases, capped so queries stay focused and fast.
 */
export function expandBioQueryTerms(query: string, maxExtra = 12): string[] {
  const norm = normalizeKey(query)
  if (!norm) return []
  const extras = new Set<string>()
  // Whole-query alias match first (handles multi-word phrases like "lactate dehydrogenase").
  for (const syn of bioSynonymsFor(norm)) {
    if (syn !== norm) extras.add(syn)
  }
  // Token-level alias matches.
  for (const token of norm.split(/\s+/)) {
    if (token.length < 2) continue
    for (const syn of bioSynonymsFor(token)) {
      if (syn !== token) extras.add(syn)
      if (extras.size >= maxExtra) return [...extras]
    }
  }
  return [...extras].slice(0, maxExtra)
}
