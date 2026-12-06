/**
 * Text helpers shared by the renderer's record index and the main process's
 * literature full-text index, so both tokenize and highlight the same way.
 */
export type KnowledgeExcerpt = { parts: { text: string; match: boolean }[] }

export function tokenize(text: string): string[] {
  const words = text.normalize('NFKC').match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}])+/gu) ?? []
  return words.flatMap((word) => {
    if (!/^\p{Script=Han}/u.test(word)) return [word]
    const characters = Array.from(word)
    // Keep single-character queries and use adjacent pairs for longer matches.
    const pairs = characters.slice(1).map((character, index) => characters[index] + character)
    return [...characters, ...pairs]
  })
}

/** Complete the final query word as a prefix; CJK tokens are already minimal. */
export function prefixSearch(term: string, index: number, terms: string[]): boolean {
  return index === terms.length - 1 && term.length >= 2 && !/^\p{Script=Han}/u.test(term)
}

const EXCERPT_BEFORE = 60
const EXCERPT_AFTER = 120
const EXCERPT_TRIM = 20

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The passage of `text` around the densest cluster of matched terms, kept within
 * the line (record field) that contains it, with every matched term marked.
 */
export function excerptOf(text: string, terms: string[]): KnowledgeExcerpt | undefined {
  const body = text.normalize('NFKC')
  const pattern = [...new Set(terms)].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')
  if (!body || !pattern) return
  const matches = [...body.matchAll(new RegExp(pattern, 'giu'))]
    .map(({ 0: value, index }) => ({ value, index, term: value.toLowerCase() }))
  if (!matches.length) return

  const window = (match: typeof matches[number]) => [match.index - EXCERPT_BEFORE, match.index + match.value.length + EXCERPT_AFTER] as const
  const depth = (match: typeof matches[number]) =>
    new Set(matches.filter((other) => {
      const [from, to] = window(match)
      return other.index >= from && other.index + other.value.length <= to
    }).map(({ term }) => term)).size
  let anchor = matches[0]
  for (const match of matches) {
    const ranking = depth(match) - depth(anchor) || match.value.length - anchor.value.length
    if (ranking > 0) anchor = match
  }

  const lineStart = body.lastIndexOf('\n', anchor.index - 1) + 1
  const lineEnd = body.indexOf('\n', anchor.index)
  const lineLimit = lineEnd === -1 ? body.length : lineEnd
  let start = Math.max(lineStart, anchor.index - EXCERPT_BEFORE)
  let end = Math.min(lineLimit, anchor.index + anchor.value.length + EXCERPT_AFTER)
  if (start > lineStart) {
    const space = body.indexOf(' ', start)
    if (space !== -1 && space - start <= EXCERPT_TRIM) start = space + 1
  }
  if (end < lineLimit) {
    const space = body.lastIndexOf(' ', end)
    if (space >= anchor.index + anchor.value.length && end - space <= EXCERPT_TRIM) end = space
  }

  const parts: KnowledgeExcerpt['parts'] = []
  if (start > lineStart) parts.push({ text: '…', match: false })
  let cursor = start
  for (const match of matches) {
    if (match.index < start || match.index + match.value.length > end) continue
    if (match.index > cursor) parts.push({ text: body.slice(cursor, match.index), match: false })
    parts.push({ text: match.value, match: true })
    cursor = match.index + match.value.length
  }
  if (cursor < end) parts.push({ text: body.slice(cursor, end), match: false })
  if (end < lineLimit) parts.push({ text: '…', match: false })
  return {
    parts: parts.map((part) => part.match ? part : { ...part, text: part.text.replace(/\s+/g, ' ') })
      .filter((part) => part.text)
  }
}

/** Longest passage fed to an index: short enough to score like a record field. */
export const PASSAGE_MAX_CHARS = 1200

// A sentence ends after ".", "?", "!" or "…" (plus closing quotes) when the next
// word starts a sentence, and always after a CJK full stop.
const sentenceBoundary = /(?:(?<=[.!?…]["')\]]*)(?:\s+)(?=[A-Z0-9"'“‘(\[]|[^\x00-\x7F])|(?<=[。！？]))/g

/**
 * Split a document into indexable passages: each paragraph stays whole when it
 * fits, longer paragraphs are packed sentence by sentence up to `maxChars`.
 */
export function splitPassages(text: string, maxChars = PASSAGE_MAX_CHARS): string[] {
  const passages: string[] = []
  for (const paragraph of text.split(/\n\s*\n/)) {
    const block = paragraph.replace(/\s+/g, ' ').trim()
    if (!block) continue
    if (block.length <= maxChars) {
      passages.push(block)
      continue
    }
    let current = ''
    for (const sentence of block.split(sentenceBoundary)) {
      if (!sentence) continue
      if (sentence.length > maxChars) {
        if (current) passages.push(current)
        current = ''
        passages.push(...hardSplit(sentence, maxChars))
      } else if (current && current.length + 1 + sentence.length > maxChars) {
        passages.push(current)
        current = sentence
      } else {
        current = current ? `${current} ${sentence}` : sentence
      }
    }
    if (current) passages.push(current)
  }
  return passages
}

function hardSplit(sentence: string, maxChars: number): string[] {
  const pieces: string[] = []
  let current = ''
  for (const word of sentence.split(' ')) {
    if (word.length > maxChars) {
      if (current) pieces.push(current)
      current = ''
      for (let at = 0; at < word.length; at += maxChars) pieces.push(word.slice(at, at + maxChars))
    } else if (current && current.length + 1 + word.length > maxChars) {
      pieces.push(current)
      current = word
    } else {
      current = current ? `${current} ${word}` : word
    }
  }
  if (current) pieces.push(current)
  return pieces
}
