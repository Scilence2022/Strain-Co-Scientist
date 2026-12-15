import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { splitPassages } from '@shared/knowledgeText'
import { Store } from '@main/memory/Store'
import { LiteratureFullText } from '@main/reference/LiteratureFullText'
import { LiteratureLibrary } from '@main/reference/LiteratureLibrary'
import { extractAttachmentText, xmlToText } from '@main/reference/literatureText'
import { campaign, deferred } from './fixtures'

vi.mock('electron', () => ({ app: {} }))

const jats = `<?xml version="1.0"?><?xml-stylesheet href="x.xsl"?>
<!DOCTYPE article PUBLIC "-//NLM//DTD JATS (Z39.96) Article DTD v1.1 20151215//EN" "JATS-article.dtd">
<article><front><article-meta><title-group><article-title>Promoter &lt;I&gt;P&lt;/I&gt; tuning in <italic>E. coli</italic></article-title></title-group>
<abstract><p>Induction with IPTG &#x2014; at 0.5 mM &#8212; raised output&nbsp;by 3-fold <![CDATA[<raw>]]> &amp; more.</p></abstract></article-meta></front>
<body><sec><title>Results</title><p>LacZ activity
  rose over time.</p><p>Glucose &gt; 2 g/L repressed it.</p></sec></body></article>`

describe('literature full-text index', () => {
  let root: string
  let store: Store
  let library: LiteratureLibrary
  let fullText: LiteratureFullText
  let extract: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'strain-fulltext-'))
    store = new Store(root)
    store.upsertCampaign(campaign('one'))
    await store.flush()
    fullText = new LiteratureFullText(store, extract = vi.fn(extractAttachmentText))
    library = new LiteratureLibrary(store, (id) => { void fullText.index(id) })
  })

  afterEach(async () => {
    await store.flush()
    await rm(root, { recursive: true, force: true })
  })

  const cacheDir = () => join(root, 'campaigns', 'one', 'literature', 'fulltext')

  it('refreshes a running index before returning a search after another save', async () => {
    const entered = deferred<void>()
    const release = deferred<void>()
    extract.mockImplementationOnce(async () => {
      entered.resolve()
      await release.promise
      return 'First reference text'
    })
    await library.save('one', { title: 'First', fullText: 'First reference text' })
    await entered.promise
    let search
    try {
      const records = await library.save('one', { title: 'Second', fullText: 'Searchable keyword' })
      const second = records.find(({ title }) => title === 'Second')!
      search = fullText.search('one', 'keyword')
      release.resolve()
      expect(await search).toMatchObject({
        status: { total: 2, indexed: 2 },
        matches: [{ recordId: second.id }]
      })
    } finally {
      release.resolve()
      await fullText.index('one')
    }
  })

  it('requires an actual passage match and checks the complete Chinese phrase', async () => {
    const [record] = await library.save('one', {
      title: 'Archive summary', fullText: '质量校准与准验记录。\n\n第二份校准验收记录。'
    })
    expect((await fullText.search('one', 'archive')).matches).toEqual([])
    expect((await fullText.search('one', 'archive 校准验')).matches).toEqual([{
      recordId: record.id,
      hits: [expect.objectContaining({ passage: '第二份校准验收记录。', terms: ['校准验'] })]
    }])
  })

  it('extracts each attachment once and returns the best passages of a record', async () => {
    const [record] = await library.save('one', {
      title: 'Lactate dehydrogenase regulation', doi: '10.1/ldha',
      fullText: 'The ldhA knockout abolished lactate formation.\n\nByproducts shifted to acetate.\n\nA later study found ldhA expression unchanged.'
    })
    const found = await fullText.search('one', 'ldhA')
    expect(found).toMatchObject({ status: { total: 1, indexed: 1, unreadable: 0 }, matches: [{ recordId: record.id }] })
    expect(found.matches[0].hits.map(({ passage }) => passage).sort()).toEqual([
      'A later study found ldhA expression unchanged.',
      'The ldhA knockout abolished lactate formation.'
    ])
    expect(found.matches[0].hits[0]).toMatchObject({ fileId: record.attachments[0].id, name: 'full-text.txt', terms: ['ldha'] })
    expect(extract).toHaveBeenCalledOnce()

    const fresh = vi.fn(extractAttachmentText)
    const restarted = new LiteratureFullText(new Store(root), fresh)
    expect(await restarted.search('one', 'lactate')).toMatchObject({ matches: [{ recordId: record.id }] })
    expect(fresh).not.toHaveBeenCalled()
    expect(await restarted.search('one', 'unrelated term')).toMatchObject({ matches: [], status: { total: 1, indexed: 1 } })
    expect(await restarted.search('one', '   ')).toMatchObject({ matches: [] })
    expect(await readdir(cacheDir())).toEqual([`${record.attachments[0].id}.json`])
  })

  it('indexes imported XML and PDF files by content and boosts the passages of a matching title', async () => {
    const xmlPath = join(root, 'pmc.xml')
    await writeFile(xmlPath, jats)
    const pdfPath = join(root, 'scan.pdf')
    await writeFile(pdfPath, '%PDF-1.4\n%Scan')
    extract.mockImplementation(async (data: Buffer, format: string) => {
      if (format === 'pdf') return 'Optical density measured at 600 nm.\n\nNo text layer elsewhere.'
      return extractAttachmentText(data, format as 'txt')
    })
    const { records } = await library.import('one', [xmlPath, pdfPath])
    await fullText.index('one')
    const [xml, pdf] = ['pmc', 'scan'].map((title) => records.find((record) => record.title === title)!)
    expect(extract.mock.calls.map(([, format]) => format).sort()).toEqual(['pdf', 'xml'])

    expect(await fullText.search('one', 'repressed')).toMatchObject({
      status: { total: 2, indexed: 2, unreadable: 0 },
      matches: [{ recordId: xml.id, hits: [{ name: 'pmc.xml', passage: 'Glucose > 2 g/L repressed it.' }] }]
    })
    expect(await fullText.search('one', '600')).toMatchObject({ matches: [{ recordId: pdf.id, hits: [{ name: 'scan.pdf' }] }] })

    // A title edit alone changes what the passages are boosted by.
    await library.save('one', { title: 'LacZ tuning' }, xml.id)
    const titled = await fullText.search('one', 'lacZ tuning')
    expect(titled.matches).toHaveLength(1)
    expect(titled.matches[0].hits[0].passage).toBe('LacZ activity rose over time.')
    expect(titled.matches[0].hits.map(({ passage }) => passage)).toContain('Promoter <I>P</I> tuning in E. coli')
  })

  it('imports Markdown into the knowledge index and skips the same file on retry', async () => {
    const path = join(root, 'fermentation-notes.markdown')
    await writeFile(path, '# Fermentation notes\n\nPyruvate accumulation increased after the promoter change.')

    const first = await library.import('one', [path])
    expect(first).toMatchObject({ added: 1, updated: 0, duplicates: 0, failed: 0 })
    expect(first.records[0].attachments[0]).toMatchObject({ name: 'fermentation-notes.markdown', format: 'md' })
    await fullText.index('one')
    expect(await fullText.search('one', 'pyruvate')).toMatchObject({
      status: { total: 1, indexed: 1, unreadable: 0 },
      matches: [{ recordId: first.records[0].id, hits: [{ name: 'fermentation-notes.markdown' }] }]
    })

    const retry = await library.import('one', [path])
    expect(retry).toMatchObject({ added: 0, updated: 0, duplicates: 1, failed: 0 })
    expect(retry.records).toEqual(first.records)
  })

  it('rebuilds when attachments change, forgets removed records and prunes their cached text', async () => {
    const [first] = await library.save('one', { title: 'First', fullText: 'Alpha pathway carries flux.' })
    await fullText.index('one')
    expect(await fullText.search('one', 'alpha')).toMatchObject({ matches: [{ recordId: first.id }] })

    const [second] = await library.save('one', { title: 'Flux partitioning', fullText: 'Beta pathway carries flux.' })
    await fullText.index('one')
    expect((await fullText.search('one', 'flux')).matches.map(({ recordId }) => recordId))
      .toEqual([second.id, first.id])

    await library.remove('one', second.id)
    await fullText.index('one')
    expect(await fullText.search('one', 'flux')).toMatchObject({
      matches: [{ recordId: first.id }], status: { total: 1, indexed: 1, unreadable: 0 }
    })
    expect(await readdir(cacheDir())).toEqual([`${first.attachments[0].id}.json`])
  })

  it('remembers unreadable attachments instead of retrying them on every search', async () => {
    extract.mockImplementation(async (data: Buffer, format: string) => {
      const text = await extractAttachmentText(data, format as 'txt')
      if (text.includes('Scanned')) return ''
      if (format === 'pdf') throw new Error('Invalid PDF structure')
      return text
    })
    const [scanned] = await library.save('one', { title: 'Scanned thesis', fullText: 'Scanned images only' })
    const pdfPath = join(root, 'broken.pdf')
    await writeFile(pdfPath, '%PDF-1.4\nbroken')
    await library.import('one', [pdfPath])
    expect(await fullText.search('one', 'scanned')).toMatchObject({
      matches: [], status: { total: 2, indexed: 0, unreadable: 2 }
    })
    const calls = extract.mock.calls.length
    await fullText.search('one', 'anything')
    expect(extract).toHaveBeenCalledTimes(calls)
    expect(scanned.attachments[0].id).toHaveLength(64)
  })

  it('stops indexing a project that is being deleted', async () => {
    const pending = deferred<string>()
    extract.mockReturnValue(pending.promise)
    const [record] = await library.save('one', { title: 'Pending', fullText: 'Indexed slowly' })
    const indexing = fullText.index('one')
    fullText.forget('one')
    pending.resolve('Indexed slowly')
    await indexing
    expect(existsSync(cacheDir()) ? await readdir(cacheDir()) : []).toEqual([])

    await store.deleteCampaign('one')
    expect(await fullText.search('one', 'slowly')).toEqual({ matches: [], status: { total: 0, indexed: 0, unreadable: 0 } })
    expect(existsSync(join(root, 'campaigns', 'one'))).toBe(false)
    expect(record.attachments).toHaveLength(1)
  })

  it('returns an empty result for a project that does not exist', async () => {
    expect(await fullText.search('missing', 'ldhA')).toEqual({ matches: [], status: { total: 0, indexed: 0, unreadable: 0 } })
    expect(extract).not.toHaveBeenCalled()
  })
})

describe('full-text extraction', () => {
  it('turns JATS into plain lines, keeping inline formatting out of the words', () => {
    expect(xmlToText(jats).split('\n\n')).toEqual([
      'Promoter <I>P</I> tuning in E. coli',
      'Induction with IPTG — at 0.5 mM — raised output by 3-fold <raw> & more.',
      'Results',
      'LacZ activity rose over time.',
      'Glucose > 2 g/L repressed it.'
    ])
  })

  it('splits long text into passages at paragraph and sentence boundaries', () => {
    expect(splitPassages('Short paragraph.\n\n\nAnother one.  ', 300)).toEqual(['Short paragraph.', 'Another one.'])
    const sentences = ['Alpha pathway carries flux.', 'Beta side product accumulates.', 'Gamma regulation is unclear.', 'Delta transporters limit uptake.']
    const packed = splitPassages(sentences.join(' '), 65)
    expect(packed).toEqual(['Alpha pathway carries flux. Beta side product accumulates.', 'Gamma regulation is unclear. Delta transporters limit uptake.'])
    expect(packed.every((passage) => passage.length <= 65)).toBe(true)

    expect(splitPassages('E. coli grows on glucose. It reaches OD 2. A second sentence follows.', 45))
      .toEqual(['E. coli grows on glucose. It reaches OD 2.', 'A second sentence follows.'])
    expect(splitPassages('乳糖酶表达提高。副产物减少。后续需要验证发酵罐条件。', 20))
      .toEqual(['乳糖酶表达提高。 副产物减少。', '后续需要验证发酵罐条件。'])
    expect(splitPassages('甲乙丙丁戊己庚辛壬癸'.repeat(5), 20)).toEqual(['甲乙丙丁戊己庚辛壬癸甲乙丙丁戊己庚辛壬癸', '甲乙丙丁戊己庚辛壬癸甲乙丙丁戊己庚辛壬癸', '甲乙丙丁戊己庚辛壬癸'])
    expect(splitPassages('   \n\n  ')).toEqual([])
  })
})
