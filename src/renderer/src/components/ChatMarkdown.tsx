import { Fragment, type ReactNode } from 'react'
import { useI18n } from '../i18n'

const COMPLETE_ACTION_FENCE = /```action-proposal[\s\S]*?```/gi
const OPEN_ACTION_FENCE = /```action-proposal[\s\S]*$/i

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\[[^\]]+\]\(https?:\/\/[^\s)]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]
    if (token.startsWith('[')) {
      const split = token.indexOf('](')
      const label = token.slice(1, split)
      const url = token.slice(split + 2, -1)
      if (isSafeHttpUrl(url)) {
        nodes.push(
          <a key={key++} href={url} target="_blank" rel="noreferrer">
            {label}
          </a>
        )
      } else {
        nodes.push(token)
      }
    } else if (token.startsWith('`')) {
      nodes.push(
        <code key={key++} className="inline-code">
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>)
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key++}>{token.slice(1, -1)}</em>)
    }
    last = match.index + token.length
  }

  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

function renderProseSegment(segment: string, keyPrefix: string): ReactNode[] {
  const lines = segment.split(/\r?\n/)
  const elements: ReactNode[] = []
  let i = 0
  let blockKey = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      i++
      continue
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      const level = heading[1].length
      const content = renderInline(heading[2])
      const key = `${keyPrefix}-h-${blockKey++}`
      if (level === 1) elements.push(<h3 key={key}>{content}</h3>)
      else if (level === 2) elements.push(<h4 key={key}>{content}</h4>)
      else elements.push(<h5 key={key}>{content}</h5>)
      i++
      continue
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''))
        i++
      }
      elements.push(
        <ul key={`${keyPrefix}-ul-${blockKey++}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>
      )
      continue
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      elements.push(
        <ol key={`${keyPrefix}-ol-${blockKey++}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>
      )
      continue
    }

    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    elements.push(
      <p key={`${keyPrefix}-p-${blockKey++}`}>
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl)}
          </Fragment>
        ))}
      </p>
    )
  }

  return elements
}

export function ChatMarkdown({
  content,
  streaming = false
}: {
  content: string
  streaming?: boolean
}): JSX.Element {
  const { t } = useI18n()
  let cleaned = content.replace(COMPLETE_ACTION_FENCE, '')
  let preparingAction = false
  if (streaming && OPEN_ACTION_FENCE.test(cleaned)) {
    cleaned = cleaned.replace(OPEN_ACTION_FENCE, '')
    preparingAction = true
  }
  cleaned = cleaned.trim()

  const parts: ReactNode[] = []
  const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g
  let last = 0
  let match: RegExpExecArray | null
  let segIdx = 0

  while ((match = fenceRe.exec(cleaned)) !== null) {
    if (match.index > last) {
      parts.push(...renderProseSegment(cleaned.slice(last, match.index), `s${segIdx++}`))
    }
    parts.push(
      <pre key={`code-${segIdx++}`} className="chat-code-block">
        <code>{match[2].replace(/\n$/, '')}</code>
      </pre>
    )
    last = match.index + match[0].length
  }

  if (last < cleaned.length) {
    parts.push(...renderProseSegment(cleaned.slice(last), `s${segIdx++}`))
  }

  return (
    <div className="chat-markdown">
      {parts}
      {preparingAction && <div className="chat-preparing-action">{t('chat.preparingAction')}</div>}
    </div>
  )
}
