import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupMetabolicReference } from '../src/main/reference/metabolicReference'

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
})
