/**
 * Text helpers shared by the renderer's record index and the main process's
 * literature full-text index, so both tokenize and highlight the same way.
 */
export type KnowledgeExcerpt = { parts: { text: string; match: boolean }[] }

/** The words of a text after Unicode normalization: Han runs, or runs of other letters, digits and marks. */
export function wordsOf(text: string): string[] {
  return text.normalize('NFKC').match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}])+/gu) ?? []
}

export function tokenize(text: string): string[] {
  return wordsOf(text).flatMap((word) => {
    if (!/^\p{Script=Han}/u.test(word)) return [word]
    const characters = Array.from(word)
    // Keep single-character queries and use adjacent pairs for longer matches.
    const pairs = characters.slice(1).map((character, index) => characters[index] + character)
    return [...characters, ...pairs]
  })
}

/** A bigram index can match scattered pairs. Verify each Han run within one
 * field and highlight the complete phrase, without marking isolated characters. */
export function passageTermsFor(query: string) {
  const phrases = wordsOf(query).filter((word) => /^\p{Script=Han}/u.test(word))
  return (body: string, other: string[], match: Record<string, string[]>): string[] | undefined => {
    const terms = Object.keys(match).filter((term) => match[term].includes('text') && !/^\p{Script=Han}/u.test(term))
    if (!phrases.length) return terms
    const text = body.normalize('NFKC')
    const fields = other.map((field) => field.normalize('NFKC'))
    for (const phrase of phrases) {
      if (text.includes(phrase)) terms.push(phrase)
      else if (!fields.some((field) => field.includes(phrase))) return
    }
    return terms
  }
}

/** Complete the final query word as a prefix; CJK tokens are already minimal. */
export function prefixSearch(term: string, index: number, terms: string[]): boolean {
  return index === terms.length - 1 && term.length >= 2 && !/^\p{Script=Han}/u.test(term)
}

const EXCERPT_BEFORE = 60
const EXCERPT_AFTER = 120
const EXCERPT_TRIM = 20
const SNIPPET_MAX_CHARS = 320

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The passage of `text` around the densest cluster of matched terms, kept within
 * the line (record field) that contains it, with every matched term marked.
 */
export function excerptOf(text: string, terms: string[]): KnowledgeExcerpt | undefined {
  const body = text.normalize('NFKC')
  const pattern = [...new Set(terms)].filter(Boolean).sort((a, b) => b.length - a.length)
    .map((term) => /^\p{Script=Han}/u.test(term) ? escapeRegExp(term)
      : String.raw`(?<!(?!\p{Script=Han})[\p{L}\p{N}\p{M}])` + escapeRegExp(term))
    .join('|')
  if (!body || !pattern) return
  const matches = [...body.matchAll(new RegExp(pattern, 'giu'))]
    .map(({ 0: value, index }) => ({ value, index, term: value.toLowerCase() }))
  if (!matches.length) return

  const depth = (index: number) => {
    const { value, index: at } = matches[index]
    const from = at - EXCERPT_BEFORE
    const to = at + value.length + EXCERPT_AFTER
    const terms = new Set<string>()
    let first = index
    while (first > 0 && matches[first - 1].index >= from) first--
    for (let i = first; i < matches.length && matches[i].index < to; i++) {
      const match = matches[i]
      if (match.index + match.value.length <= to) terms.add(match.term)
    }
    return terms.size
  }
  let anchor = matches[0]
  let bestDepth = depth(0)
  for (let i = 1; i < matches.length; i++) {
    const match = matches[i]
    const candidateDepth = depth(i)
    if (candidateDepth > bestDepth || candidateDepth === bestDepth && match.value.length > anchor.value.length) {
      anchor = match
      bestDepth = candidateDepth
    }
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

/** `excerptOf` as one string that marks the matched words with `[...]`, bounded in length. */
export function markedExcerpt(excerpt: KnowledgeExcerpt): string {
  const parts: string[] = []
  let length = 0
  for (const part of excerpt.parts) {
    const piece = part.match ? `[${part.text}]` : part.text
    if (parts.length && length + piece.length > SNIPPET_MAX_CHARS) return `${parts.join('')}…`
    parts.push(piece)
    length += piece.length
  }
  return parts.join('')
}

/** The opening line of a record's text, for listing a record that no query word marks. */
export function leadOf(text: string, maxChars = 200): string {
  const line = (text.split('\n').find((part) => part.trim()) ?? '').replace(/\s+/g, ' ').trim()
  return line.length > maxChars ? `${line.slice(0, maxChars).trimEnd()}…` : line
}

/** Longest passage fed to an index: short enough to score like a record field. */
export const PASSAGE_MAX_CHARS = 1200

/*
 * Cross-project search runs on SQLite FTS5, whose tokenizer treats a run of Han
 * characters as a single word: a Chinese query would then only match from the
 * start of such a run. Index Han characters in their original order and query
 * them as a phrase. A separator keeps a phrase inside its original run.
 */

/** Indexed form of a text: its tokens separated by spaces. */
export function ftsDocumentText(text: string): string {
  return wordsOf(text).map((word) => /^\p{Script=Han}/u.test(word)
    ? `${Array.from(word).join(' ')} qzhanboundaryzq`
    : word).join(' ')
}

// Function words carry nothing to match. Negations are kept: "does not grow"
// must not retrieve a record saying the strain grows.
const QUERY_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'for', 'with', 'from', 'to', 'in', 'on', 'at', 'by',
  'that', 'this', 'these', 'those', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'has', 'have', 'had', 'do', 'does', 'did', 'will', 'would', 'should', 'could',
  'it', 'its', 'as', 'into', 'but', 'when', 'where', 'which', 'who', 'how'
])

/** Unique normalized words for matching and marking the original text. */
export function ftsQueryTokens(raw: string): string[] {
  const words = [...new Set(wordsOf(raw).map((word) => word.toLowerCase()))]
  const terms = words.filter((word) => !QUERY_STOPWORDS.has(word))
  // Keep a label typed on its own, such as an A or B batch.
  return (terms.length ? terms : words).slice(0, 40)
}

export function ftsPrefix(token: string): boolean {
  return token.length > 1 && !QUERY_STOPWORDS.has(token) && !/^\p{Script=Han}/u.test(token)
}

/**
 * An FTS5 phrase per query token, all of which a record must contain, with
 * Latin words completed as a prefix. Every token is quoted, so user text never
 * becomes FTS5 syntax. Empty when nothing in the query can be matched.
 */
export function buildFtsQuery(raw: string): string {
  return ftsQueryTokens(raw)
    .map((token) => /^\p{Script=Han}/u.test(token)
      ? `"${Array.from(token).join(' ')}"`
      : `"${token}"${ftsPrefix(token) ? '*' : ''}`)
    .join(' ')
}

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
