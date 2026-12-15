import type { LiteratureFormat } from '@shared/literature'

/** Longest extracted text kept per attachment, matching the pasted-text limit. */
export const MAX_EXTRACTED_CHARS = 2_000_000

export async function extractAttachmentText(data: Buffer, format: LiteratureFormat): Promise<string> {
  if (format === 'txt' || format === 'md') return data.toString('utf8')
  if (format === 'xml') return xmlToText(data.toString('utf8'))
  return pdfToText(data)
}

async function pdfToText(data: Buffer): Promise<string> {
  const { extractText } = await import('unpdf')
  const { text } = await extractText(new Uint8Array(data), { mergePages: true })
  // Rejoin words broken across lines by a hyphen before line breaks collapse.
  return text.replace(/(\p{L})-\n(?=\p{L})/gu, '$1')
}

// Tags that format text inside a sentence; removing them must not split a word.
const INLINE_TAGS = /^(?:italic|bold|underline|roman|sc|sup|sub|monospace|named-content|styled-content|xref|ext-link|uri|email|inline-formula|chem-struct|abbrev|surname|given-names|suffix|deg|role|day|month|year|volume|issue|fpage|lpage|elocation-id|pub-id|string-date|season|break|link|target|private-char|tex-math|math|alt-title|trans-title|article-title)$/
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  mdash: '\u2014', ndash: '\u2013', hellip: '…', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
  copy: '©', reg: '®', times: '×', deg: '°', micro: 'µ'
}
const CDATA = /\u0000(\d+)\u0000/g

/** Plain text of a JATS/XML full text: one paragraph per block element, no markup. */
export function xmlToText(xml: string): string {
  const sections: string[] = []
  const text = xml
    .replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\]\s*)?>/gi, ' ')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_match, content: string) => `\u0000${sections.push(content) - 1}\u0000`)
    .replace(/<\/?([A-Za-z][\w.:-]*)(?:\s[^<>]*?)?\/?>/g, (_tag, name: string) => (INLINE_TAGS.test(name) ? '' : '\n\n'))
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity: string, code: string) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? entity
      const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity
    })
    .replace(CDATA, (_match, index: string) => sections[Number(index)])
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n')
}
