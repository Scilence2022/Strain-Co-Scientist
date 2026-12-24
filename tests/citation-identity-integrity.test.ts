import { describe, expect, it, vi } from 'vitest'
import { verifyCitation } from '../src/main/reference/citationVerifier'
import type { LiteratureRecord } from '../src/shared/literature'
import { experimentBrief } from '../src/shared/workbench'
import { design, snapshot } from './fixtures'

const title = 'A synthetic archive catalogue'
const doi = '10.1000/example-a'
const otherDoi = '10.1000/example-b'
const submitted = { title, url: `https://doi.org/${doi}` }
const record = (id: string, recordDoi?: string, recordTitle = title): LiteratureRecord =>
  ({ id, doi: recordDoi, title: recordTitle, addedAt: 1, attachments: [] })

describe('bibliographic identity integrity', () => {
  it('never silently substitutes a different DOI from an earlier equal-title library record', async () => {
    const lookupByDoi = vi.fn(async () => 'not-found' as const)
    const resolved = await verifyCitation(submitted, {
      libraryRecords: [record('a', otherDoi)],
      lookupByDoi
    })
    expect(resolved).toMatchObject({ status: 'unverified', resolvedDoi: doi, source: 'crossref' })
    expect(lookupByDoi).toHaveBeenCalledWith(doi)
    expect(await verifyCitation(submitted, {
      libraryRecords: [record('a', otherDoi), record('b', doi)],
      lookupByDoi
    })).toMatchObject({ status: 'verified', resolvedDoi: doi, source: 'library' })
  })

  it('rejects a response that supplies another DOI despite an identical title', async () => {
    expect(await verifyCitation(submitted, {
      lookupByDoi: async () => ({ doi: otherDoi, title, years: [2024] })
    })).toMatchObject({ status: 'unverified', resolvedDoi: doi })
  })

  it('does not accept DOI responses without titles or hide mismatched titles that include the DOI', async () => {
    expect(await verifyCitation(submitted, {
      lookupByDoi: async () => ({ doi, years: [] })
    })).toMatchObject({ status: 'unverified', resolvedDoi: doi })
    expect(await verifyCitation({ title: `An unrelated record (${doi})`, url: submitted.url }, {
      lookupByDoi: async () => ({ doi, title, years: [2024] })
    })).toMatchObject({ status: 'metadata-mismatch', resolvedDoi: doi })
    expect(await verifyCitation({ title: doi, url: submitted.url }, {
      lookupByDoi: async () => ({ doi, title, years: [2024] })
    })).toMatchObject({ status: 'verified', resolvedDoi: doi })
  })

  it('does not choose between conflicting explicit identifiers', async () => {
    const lookupByDoi = vi.fn()
    expect(await verifyCitation({ ...submitted, note: otherDoi }, { lookupByDoi }))
      .toMatchObject({ status: 'unverified' })
    expect(lookupByDoi).not.toHaveBeenCalled()
  })

  it('fails closed on tied distinct title identities and records lacking a DOI', async () => {
    const searchCrossref = vi.fn(async () => [
      { doi, title, source: 'crossref' as const },
      { doi: otherDoi, title, source: 'crossref' as const }
    ])
    expect(await verifyCitation({ title }, { searchCrossref })).toMatchObject({ status: 'unverified' })
    expect(await verifyCitation({ title }, {
      libraryRecords: [record('a', doi), record('b', otherDoi)], searchCrossref
    })).toMatchObject({ status: 'unverified', source: 'library' })
    expect(await verifyCitation({ title }, {
      searchCrossref: async () => [{ title, source: 'crossref' }]
    })).toMatchObject({ status: 'unverified', source: 'crossref' })
    expect(await verifyCitation({ title }, {
      libraryRecords: [record('a', doi), record('b', doi)],
      searchCrossref
    })).toMatchObject({ status: 'verified', resolvedDoi: doi, source: 'library' })
  })

  it('returns unverified when a lookup rejects and exports the exact scope and provenance', async () => {
    expect(await verifyCitation(submitted, {
      lookupByDoi: async () => { throw new Error('mock unavailable') }
    })).toMatchObject({ status: 'unverified', resolvedDoi: doi })
    const d = design()
    d.citations = [{ ...submitted, verification: {
      status: 'verified', source: 'library', checkedAt: 1700000000000,
      resolvedDoi: doi, canonicalTitle: title
    } }]
    const snap = snapshot()
    snap.designs = [d]
    const brief = experimentBrief(snap, [d])
    expect(brief).toContain('Bibliographic match only; claim support not assessed')
    expect(brief).toContain('Human review')
    expect(brief).toContain(`[DOI: ${doi}]`)
    expect(brief).toContain('[Source: library; checked: 2023-11-14T22:13:20.000Z]')
  })
})
