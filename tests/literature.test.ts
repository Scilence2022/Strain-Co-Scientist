import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Store } from '@main/memory/Store'
import { LiteratureLibrary } from '@main/reference/LiteratureLibrary'
import { identifyLiteraturePdf } from '@main/reference/literaturePdf'
import { readOpenFullText } from '@main/reference/literatureSearch'
import { campaign } from './fixtures'

vi.mock('electron', () => ({ app: {} }))

const doi = '10.5555/12345678'
const article = { title: 'How readers interpret graphs', doi, firstAuthor: 'Chen', year: 2020 }
const pdf = '%PDF-1.4\nSample'
const jats = '<?xml version="1.0"?><article><body><p>Full text</p></body></article>'
const pmcid = 'PMC1234'

function pdfWithTitle(title: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>',
    `<< /Title (${title}) /Author (Casey Chen) >>`
  ]
  let text = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = text.length
    text += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = text.length
  text += 'xref\n0 5\n0000000000 65535 f \n'
  text += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  text += `trailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(text)
}

function mockLiteratureSources({ pdfAvailable = true, fileFails = false, isOpenAccess = true } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('esearch.fcgi')) return Response.json({ esearchresult: { idlist: ['1234'] } })
    if (url.pathname.endsWith('esummary.fcgi')) return Response.json({
      result: { 1234: { title: article.title, pubdate: '2020 Jan', authors: [{ name: article.firstAuthor }],
        articleids: [{ idtype: 'doi', value: doi }] } }
    })
    if (url.hostname === 'api.crossref.org') return Response.json({
      message: { items: [{ DOI: doi.toUpperCase(), title: [article.title] }] }
    })
    if (url.searchParams.has('list-type')) return new Response(`<ListBucketResult><CommonPrefixes><Prefix>${pmcid}.1/</Prefix></CommonPrefixes></ListBucketResult>`)
    if (url.pathname.endsWith('.json')) return Response.json({
      pmcid, doi, is_pmc_openaccess: isOpenAccess,
      pdf_url: pdfAvailable ? 'available' : null, xml_url: 'available'
    })
    if (fileFails) return new Response(null, { status: 503 })
    return new Response(url.pathname.endsWith('.pdf') ? pdf : jats)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('project literature', () => {
  let root: string
  let store: Store
  let library: LiteratureLibrary

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'strain-literature-'))
    store = new Store(root)
    for (const project of ['one', 'two']) store.upsertCampaign(campaign(project))
    await store.flush()
    library = new LiteratureLibrary(store)
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await store.flush()
    await rm(root, { recursive: true, force: true })
  })

  it('deduplicates concurrent collection and stores the PDF only in the selected project', async () => {
    mockLiteratureSources()
    const [hits] = await Promise.all([library.search('one', 'graph interpretation'), library.collect('one', 'graph interpretation')])
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ doi, fullTextId: pmcid })
    await Promise.all([library.addCandidates('one', hits), library.addCandidates('one', hits)])

    const restarted = new LiteratureLibrary(new Store(root))
    const [record] = await restarted.list('one')
    expect(await restarted.list('two')).toEqual([])
    expect(record).toMatchObject({ ...article, attachments: [{ format: 'pdf', name: `${pmcid}.1.pdf` }] })
    expect(await restarted.list('one')).toHaveLength(1)
    const path = await restarted.filePath('one', record.id, record.attachments[0].id)
    expect(await readFile(path, 'utf8')).toBe(pdf)
    await expect(restarted.filePath('two', record.id, record.attachments[0].id)).rejects.toThrow('attachment not found')

    await store.deleteCampaign('one')
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(library.save('one', article)).rejects.toThrow('project not found')
  })

  it('stores the citation if full text is temporarily unavailable and saves XML on retry', async () => {
    mockLiteratureSources({ fileFails: true })
    const failed = await library.collect('one', 'graph interpretation')
    expect(failed).toMatchObject({ saved: 1, downloadFailed: 1, records: [{ ...article, attachments: [] }] })

    mockLiteratureSources({ pdfAvailable: false })
    const recovered = await library.collect('one', 'graph interpretation')
    expect(recovered).toMatchObject({ saved: 1, downloadFailed: 0 })
    const [record] = recovered.records
    expect(record.id).toBe(failed.records[0].id)
    expect(await library.preview('one', record.id, record.attachments[0].id)).toEqual({ text: jats, format: 'xml', truncated: false })
  })

  it('checks open-access eligibility before downloading an archive file', async () => {
    const fetchMock = mockLiteratureSources({ isOpenAccess: false })
    await expect(readOpenFullText(pmcid, doi)).rejects.toThrow('No downloadable open-access copy')
    expect(fetchMock.mock.calls.every(([url]) => !String(url).match(/\.(pdf|xml)$/))).toBe(true)
  })

  it('recognizes embedded PDF metadata, attaches files and pasted text, and removes their local copies', async () => {
    const content = pdfWithTitle(article.title)
    const path = join(root, 'unhelpful-filename.pdf')
    await writeFile(path, content)
    expect(await identifyLiteraturePdf(content, 'unhelpful-filename.pdf')).toMatchObject({
      recognized: true, metadata: { title: article.title, firstAuthor: 'Casey Chen' }
    })

    const { added, records: [imported] } = await library.import('one', [path, path])
    expect(added).toBe(1)
    expect(imported.attachments).toHaveLength(1)
    const [edited] = await library.save('one', { ...article, fullText: 'Pasted full text' }, imported.id)
    expect(edited.attachments).toHaveLength(2)
    const file = await library.filePath('one', edited.id, edited.attachments[1].id)
    expect(await readFile(file, 'utf8')).toBe('Pasted full text')
    expect(await library.remove('one', edited.id)).toEqual([])
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
