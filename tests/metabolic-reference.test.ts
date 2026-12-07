import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupMetabolicReference, searchMetabolicDatabase } from '../src/main/reference/metabolicReference'

afterEach(() => vi.unstubAllGlobals())

describe('metabolic reference lookup', () => {
  it('preserves database equations and uses compound identities for the graph', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response([
      'ENTRY       R01061                      Reaction',
      'NAME        D-glyceraldehyde-3-phosphate:NAD+ oxidoreductase',
      'EQUATION    C00118 + C00009 + C00003 <=> C00236 + C00004 + C00080',
      'ENZYME      1.2.1.12',
      '            1.2.1.59',
      '///'
    ].join('\n')))
    vi.stubGlobal('fetch', fetch)
    const result = await lookupMetabolicReference('r01061')
    expect(result).toMatchObject({ kind: 'reaction', reactions: [{
      equation: 'C00118 + C00009 + C00003 <=> C00236 + C00004 + C00080',
      ecNumbers: ['1.2.1.12', '1.2.1.59'],
      networkReaction: {
        name: 'R01061',
        reactants: ['D-Glyceraldehyde 3-phosphate', 'Phosphate', 'NAD⁺'],
        products: ['3-Phospho-D-glyceroyl phosphate', 'NADH', 'H⁺'],
        reversible: true
      }
    }] })
    expect(fetch).toHaveBeenCalledWith('https://rest.kegg.jp/get/R01061', expect.objectContaining({ redirect: 'error' }))
  })

  it('reads enzyme nomenclature and catalytic activity from ExPASy', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response([
      'ID   5.3.1.9',
      'DE   glucose-6-phosphate isomerase.',
      'CA   alpha-D-glucose 6-phosphate = beta-D-fructose 6-phosphate.',
      '//'
    ].join('\n')))
    vi.stubGlobal('fetch', fetch)
    await expect(lookupMetabolicReference(' EC:5.3.1.9 ')).resolves.toEqual({
      kind: 'enzyme', id: '5.3.1.9', name: 'glucose-6-phosphate isomerase',
      activity: 'alpha-D-glucose 6-phosphate = beta-D-fructose 6-phosphate.',
      url: 'https://enzyme.expasy.org/EC/5.3.1.9'
    })
    expect(fetch).toHaveBeenCalledWith('https://enzyme.expasy.org/EC/5.3.1.9.txt', expect.anything())
  })

  it('rejects identifiers outside the available reference pathways before sending a request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(lookupMetabolicReference('https://example.org/api')).rejects.toThrow('Choose a listed pathway')
    await expect(lookupMetabolicReference('eco00010')).rejects.toThrow('Choose a listed pathway')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reports an incomplete pathway response and allows a subsequent lookup', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('ENTRY       R01786                      Reaction\n///'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
    vi.stubGlobal('fetch', fetch)
    await expect(lookupMetabolicReference('map00010')).rejects.toThrow('complete record for R01786')
    await expect(lookupMetabolicReference('R01786')).rejects.toThrow('KEGG returned HTTP 503')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('supports KEGG module lookup with linked pathways and reactions missing NAME', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response([
        'ENTRY       M00095            Pathway   Module',
        'NAME        C5 isoprenoid biosynthesis, mevalonate pathway',
        'CLASS       Pathway modules; Metabolism of terpenoids and polyketides',
        'PATHWAY     map00900  Terpenoid backbone biosynthesis',
        'REACTION    R00238  2 C00024 -> C00332',
        '            R02061  C00356 -> C00418',
        '///'
      ].join('\n')))
      .mockResolvedValueOnce(new Response([
        'ENTRY       R00238                      Reaction',
        'DEFINITION  2 Acetyl-CoA <=> CoA + Acetoacetyl-CoA',
        'EQUATION    2 C00024 <=> C00010 + C00332',
        'ENZYME      2.3.1.9',
        '///',
        'ENTRY       R02061                      Reaction',
        'NAME        HMG-CoA reductase',
        'DEFINITION  (R)-Mevalonate + CoA + 2 NADP+ <=> (S)-3-Hydroxy-3-methylglutaryl-CoA + 2 NADPH + 2 H+',
        'EQUATION    C00418 + C00010 + 2 C00006 <=> C00356 + 2 C00005 + 2 C00080',
        'ENZYME      1.1.1.34',
        '///'
      ].join('\n')))
    vi.stubGlobal('fetch', fetch)

    const result = await lookupMetabolicReference('m00095')
    expect(result.kind).toBe('module')
    if (result.kind !== 'enzyme') {
      expect(result.id).toBe('M00095')
      expect(result.name).toBe('C5 isoprenoid biosynthesis, mevalonate pathway')
      expect(result.linkedPathways).toEqual([{ id: 'map00900', name: 'Terpenoid backbone biosynthesis', kind: 'pathway' }])
      expect(result.reactions).toHaveLength(2)
      expect(result.reactions[0].name).toBe('2 Acetyl-CoA <=> CoA + Acetoacetyl-CoA')
      expect(result.reactions[0].networkReaction.sourcePathwayId).toBe('M00095')
      expect(result.reactions[1].ecNumbers).toEqual(['1.1.1.34'])
    }
  })

  it('supports KEGG compound lookup with formula, linked pathways, and reactions', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response([
        'ENTRY       C00418                      Compound',
        'NAME        (R)-Mevalonate;',
        '            Mevalonic acid',
        'FORMULA     C6H12O4',
        'REACTION    R02061',
        'PATHWAY     map00900  Terpenoid backbone biosynthesis',
        'MODULE      M00095  C5 isoprenoid biosynthesis, mevalonate pathway',
        '///'
      ].join('\n')))
      .mockResolvedValueOnce(new Response([
        'ENTRY       R02061                      Reaction',
        'NAME        HMG-CoA reductase',
        'DEFINITION  (R)-Mevalonate + CoA + 2 NADP+ <=> (S)-3-Hydroxy-3-methylglutaryl-CoA + 2 NADPH + 2 H+',
        'EQUATION    C00418 + C00010 + 2 C00006 <=> C00356 + 2 C00005 + 2 C00080',
        'ENZYME      1.1.1.34',
        '///'
      ].join('\n')))
    vi.stubGlobal('fetch', fetch)

    const result = await lookupMetabolicReference('C00418')
    expect(result.kind).toBe('compound')
    if (result.kind !== 'enzyme') {
      expect(result.name).toBe('(R)-Mevalonate')
      expect(result.formula).toBe('C6H12O4')
      expect(result.linkedPathways).toEqual([
        { id: 'M00095', name: 'C5 isoprenoid biosynthesis, mevalonate pathway', kind: 'module' },
        { id: 'map00900', name: 'Terpenoid backbone biosynthesis', kind: 'pathway' }
      ])
      expect(result.reactions.map((r) => r.id)).toEqual(['R02061'])
    }
  })

  it('resolves KEGG reactions and pathways when searching by EC number', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('ec:1.1.1.34\trn:R02061\n'))
      .mockResolvedValueOnce(new Response('ec:1.1.1.34\tpath:map00900\n'))
      .mockResolvedValueOnce(new Response([
        'ENTRY       R02061                      Reaction',
        'NAME        HMG-CoA reductase',
        'DEFINITION  (R)-Mevalonate + CoA + 2 NADP+ <=> (S)-3-Hydroxy-3-methylglutaryl-CoA + 2 NADPH + 2 H+',
        'EQUATION    C00418 + C00010 + 2 C00006 <=> C00356 + 2 C00005 + 2 C00080',
        'ENZYME      1.1.1.34',
        '///'
      ].join('\n')))
    vi.stubGlobal('fetch', fetch)

    const hits = await searchMetabolicDatabase('1.1.1.34')
    expect(hits).toEqual([
      expect.objectContaining({ id: 'R02061', kind: 'reaction', name: 'HMG-CoA reductase' }),
      expect.objectContaining({ id: 'map00900', kind: 'pathway' }),
      expect.objectContaining({ id: '1.1.1.34', kind: 'enzyme' })
    ])
  })
})
