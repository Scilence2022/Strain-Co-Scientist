import { basename, extname } from 'node:path'
import { doiSchema } from '@shared/citationReview'
import type { LiteratureMetadata } from '@shared/literature'
import { lookupCitation } from './citationReview'
import { doiUrl } from './literatureSearch'

function findDoi(value: string): string | undefined {
  const match = value.match(/(?:https?:\/\/(?:dx\.)?doi\.org\/|\bdoi\s*:\s*)?(10\.\d{4,9}\/[-._;()/:a-z0-9]+)/i)
  const doi = doiSchema.safeParse(match?.[1]?.replace(/[.,;]+$/, ''))
  return doi.success ? doi.data.toLowerCase() : undefined
}

function embeddedTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const title = value.trim()
  if (title.length < 5 || /^(untitled|microsoft word|adobe|article|document|proof)\b|\.(docx?|pdf|indd)$/i.test(title)) return undefined
  return title.slice(0, 1000)
}

export async function identifyLiteraturePdf(data: Buffer, name: string): Promise<{
  metadata: LiteratureMetadata
  recognized: boolean
}> {
  const fallback = basename(name, extname(name)).replaceAll('_', ' ').trim().slice(0, 1000) || name
  let title: string | undefined
  let author: string | undefined
  let doi: string | undefined
  try {
    const { getDocumentProxy, getMeta } = await import('unpdf')
    const pdf = await getDocumentProxy(new Uint8Array(data))
    try {
      const header = await getMeta(pdf).catch(() => undefined)
      title = embeddedTitle(header?.info.Title) ?? embeddedTitle(header?.metadata?.get('dc:title'))
      const rawAuthor = header?.info.Author
      if (typeof rawAuthor === 'string') author = rawAuthor.split(';')[0].trim().slice(0, 300) || undefined
      doi = findDoi(header?.metadata?.getRaw() ?? '') ?? findDoi(header?.info.Keywords ?? '') ?? findDoi(name)
      if (!doi && pdf.numPages) {
        const firstPage = await pdf.getPage(1)
        const content = await firstPage.getTextContent()
        // Only inspect the header area before the references or body can contribute a different DOI.
        const front = content.items.flatMap((item) => 'str' in item ? [item.str] : []).join(' ')
        doi = findDoi(front.split(/\b(?:abstract|introduction|references)\b/i, 1)[0].slice(0, 2400))
      }
    } finally {
      await pdf.loadingTask.destroy()
    }
  } catch {
    // The original PDF is still useful when it has no readable metadata.
  }
  if (doi) {
    const source = await lookupCitation(doi)
    if (typeof source !== 'string' && source.title) {
      return {
        recognized: true,
        metadata: { title: source.title, doi, firstAuthor: source.firstAuthor ?? author, year: source.years.at(-1), url: doiUrl(doi) }
      }
    }
  }
  return {
    recognized: !!title,
    metadata: { title: title ?? fallback, firstAuthor: author, ...(doi && { doi, url: doiUrl(doi) }) }
  }
}
