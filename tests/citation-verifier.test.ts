import { describe, expect, it, vi } from 'vitest'
import { extractDoi, verifyCitation, verifyCitationsForDesign } from '../src/main/reference/citationVerifier'
import { ReflectionAgent } from '../src/main/engine/agents/ReflectionAgent'
import type { EngineContext } from '../src/main/engine/context'
import { experimentBrief } from '../src/shared/workbench'
import { campaign, design, snapshot } from './fixtures'

describe('automated citation verification (P1.1)', () => {
  it('extracts DOIs cleanly from URLs, titles, and notes', () => {
    expect(extractDoi({ title: 'Study', url: 'https://doi.org/10.1038/s41586-024-00001-x.' })).toBe('10.1038/s41586-024-00001-x')
    expect(extractDoi({ title: 'Mevalonate study (10.1016/j.ymben.2023.01.005)' })).toBe('10.1016/j.ymben.2023.01.005')
    expect(extractDoi({ title: 'No identifier here' })).toBeUndefined()
  })

  it('verifies against the saved project library offline before hitting external APIs', async () => {
    const lookupByDoi = vi.fn()
    const res = await verifyCitation(
      { title: 'Engineering mevalonate production in E. coli', url: 'https://doi.org/10.1016/j.ymben.2020.01.001' },
      {
        lookupByDoi,
        libraryRecords: [{
          id: 'lit1',
          title: 'Engineering mevalonate production in E. coli',
          doi: '10.1016/j.ymben.2020.01.001',
          year: 2020,
          addedAt: 1,
          attachments: []
        }]
      }
    )
    expect(res).toMatchObject({ status: 'verified', source: 'library', resolvedDoi: '10.1016/j.ymben.2020.01.001', year: 2020 })
    expect(lookupByDoi).not.toHaveBeenCalled()
  })

  it('flags metadata mismatches when a DOI resolves to a different Crossref title', async () => {
    const res = await verifyCitation(
      { title: 'Completely unrelated fabricated enzyme title', url: 'https://doi.org/10.1038/test-123' },
      {
        lookupByDoi: async () => ({
          doi: '10.1038/test-123',
          title: 'Actual published paper on yeast fermentation',
          years: [2024],
          venue: 'Nature'
        })
      }
    )
    expect(res).toMatchObject({
      status: 'metadata-mismatch',
      source: 'crossref',
      resolvedDoi: '10.1038/test-123',
      canonicalTitle: 'Actual published paper on yeast fermentation'
    })
  })

  it('falls back to Europe PMC title search when Crossref returns no candidates', async () => {
    const res = await verifyCitation(
      { title: 'Dynamic regulation of acetyl-CoA flux in industrial E. coli' },
      {
        searchCrossref: async () => [],
        searchEuropePmc: async () => [{
          doi: '10.1093/nar/gkz123',
          title: 'Dynamic regulation of acetyl-CoA flux in industrial E. coli',
          venue: 'Nucleic Acids Research',
          year: 2023,
          source: 'europepmc'
        }]
      }
    )
    expect(res).toMatchObject({
      status: 'verified',
      source: 'europepmc',
      resolvedDoi: '10.1093/nar/gkz123',
      year: 2023
    })
  })

  it('runs inside ReflectionAgent full reviews and surfaces verification badges in experimentBrief', async () => {
    const d = design('cited')
    d.citations = [
      { title: 'Verified acetyl-CoA study', url: 'https://doi.org/10.1000/ok' },
      { title: 'Hallucinated paper', url: 'https://doi.org/10.1000/fake' }
    ]
    const complete = vi.fn(async () => ({
      text: JSON.stringify({ verdict: 'pass', scores: { safety: 9 }, narrative: 'Reviewed with citations.' }),
      model: 'test',
      usage: { inputTokens: 10, outputTokens: 10 }
    }))
    const ctx = {
      llm: { complete },
      store: { getResultsForDesign: () => [], getDesigns: () => [d], getResults: () => [] },
      deepResearch: { available: false },
      codexomics: { available: false },
      settings: { safety: { enforceBiosafety: true } },
      upsertDesign: vi.fn(),
      addReview: vi.fn(),
      log: vi.fn(),
      newId: () => 'rev1',
      knowledgeContext: vi.fn().mockResolvedValue(undefined),
      verifyCitations: (_cid: string, target: typeof d) => verifyCitationsForDesign(target, {
        lookupByDoi: async (doi) => doi === '10.1000/ok'
          ? { doi, title: 'Verified acetyl-CoA study', years: [2024] }
          : 'not-found'
      })
    } as unknown as EngineContext

    await new ReflectionAgent(ctx).review(campaign(), d, 'full')

    expect(d.citations[0].verification?.status).toBe('verified')
    expect(d.citations[1].verification?.status).toBe('unverified')
    const prompt = (complete.mock.calls[0] as unknown as [{ prompt: string }])[0].prompt
    expect(prompt).toContain('AUTOMATED CITATION VERIFICATION')
    expect(prompt).toContain('[verified] "Verified acetyl-CoA study"')
    expect(prompt).toContain('[unverified] "Hallucinated paper"')

    const snap = snapshot()
    snap.designs = [d]
    const brief = experimentBrief(snap, [d])
    expect(brief).toContain('[verified]')
    expect(brief).toContain('[unverified]')
  })
})
