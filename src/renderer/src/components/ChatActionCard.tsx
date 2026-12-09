import type { ChatActionProposal } from '@shared/chat'
import { useI18n, type MessageKey } from '../i18n'
import { IconCheck, IconClose } from './Icons'

function formatPayloadPreview(payload: Record<string, unknown>): [string, string][] {
  const rows: [string, string][] = []
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'campaignId' || k === 'sourceCampaignId' || k === 'projectId' || v === undefined || v === null) continue
    if (typeof v === 'object') {
      const json = JSON.stringify(v)
      rows.push([k, json.length > 140 ? `${json.slice(0, 137)}…` : json])
    } else {
      const str = String(v)
      rows.push([k, str.length > 140 ? `${str.slice(0, 137)}…` : str])
    }
    if (rows.length >= 5) break
  }
  return rows
}

export function ChatActionCard({
  proposal,
  busy,
  onConfirm,
  onDismiss
}: {
  proposal: ChatActionProposal
  busy: boolean
  onConfirm: () => void
  onDismiss: () => void
}): JSX.Element {
  const { t } = useI18n()
  const kindKey = `chat.action.kind.${proposal.kind}` as MessageKey
  const statusKey = `chat.action.status.${proposal.status}` as MessageKey
  const badgeClass =
    proposal.status === 'applied'
      ? 'badge ok'
      : proposal.status === 'failed'
        ? 'badge err'
        : proposal.status === 'dismissed'
          ? 'badge'
          : 'badge warn'

  const previewRows = formatPayloadPreview(proposal.payload)
  const canAct = proposal.status === 'pending' || proposal.status === 'failed'

  return (
    <div className={`chat-action-card status-${proposal.status}`}>
      <div className="row wrap gap-xs chat-action-head">
        <span className="chat-action-kind">{t(kindKey)}</span>
        <span className="spacer" />
        <span className={badgeClass}>{t(statusKey)}</span>
      </div>
      <div className="chat-action-summary">{proposal.summary}</div>
      {previewRows.length > 0 && (
        <dl className="chat-action-preview">
          {previewRows.map(([key, value]) => (
            <div key={key} className="chat-action-row">
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {proposal.resultSummary && <div className="chat-action-result">{proposal.resultSummary}</div>}
      {proposal.error && <div className="chat-action-error">{proposal.error}</div>}
      {canAct && (
        <div className="row gap-sm chat-action-buttons">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={onConfirm}
          >
            <IconCheck size={13} /> {busy ? t('chat.action.applying') : t('chat.action.confirm')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={onDismiss}
          >
            <IconClose size={13} /> {t('chat.action.dismiss')}
          </button>
        </div>
      )}
    </div>
  )
}
