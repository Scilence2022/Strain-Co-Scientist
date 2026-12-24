import { useI18n } from '../i18n'
import type {
  CampaignStatus,
  Citation,
  DesignStatus,
  EvidenceGrade,
  ResultOutcome,
  Review
} from '@shared/domain'

export function DesignStatusBadge({ status }: { status: DesignStatus }): JSX.Element {
  const { t } = useI18n()
  const map: Record<DesignStatus, { cls: string; label: string; hint: string }> = {
    draft: { cls: '', label: t('common.draft'), hint: t('status.generatedAwaitingItsInitialReview') },
    reviewing: { cls: 'blue', label: t('status.reviewing'), hint: t('status.underReview') },
    active: {
      cls: 'accent',
      label: t('status.candidate'),
      hint: t('status.availableForComparisonAfterProposalReview')
    },
    rejected: {
      cls: 'err',
      label: t('monitor.rejected'),
      hint: t('status.failedTheInitialSafetyFeasibilityReview')
    },
    flagged: { cls: 'warn', label: t('workbench.shortlisted'), hint: t('status.selectedByAScientistForExperimental') }
  }
  const m = map[status]
  return (
    <span className={`badge ${m.cls}`} title={m.hint}>
      {m.label}
    </span>
  )
}

export function VerdictBadge({ verdict }: { verdict: Review['verdict'] }): JSX.Element {
  const { t } = useI18n()
  const cls = verdict === 'pass' ? 'ok' : verdict === 'reject' ? 'err' : 'warn'
  return <span className={`badge ${cls}`}>{t(verdict === 'pass' ? 'scientist.pass' : verdict === 'revise' ? 'scientist.revise' : 'scientist.reject')}</span>
}

export function CampaignStatusPill({ status }: { status: CampaignStatus }): JSX.Element {
  const { t } = useI18n()
  const map: Record<CampaignStatus, { dot: string; label: string }> = {
    draft: { dot: '', label: t('common.draft') },
    running: { dot: 'run', label: t('status.running') },
    paused: { dot: '', label: t('status.paused') },
    completed: { dot: 'ok', label: t('status.completed') },
    stopped: { dot: '', label: t('status.stopped') },
    error: { dot: 'err', label: t('common.error') }
  }
  const m = map[status]
  return (
    <span className="status-pill">
      <span className={`status-dot ${m.dot}`} />
      {m.label}
    </span>
  )
}

/**
 * Authoritative empirical standing of a design. Renders nothing for the
 * predicted-only default unless `showPredicted` is set, so the badge only draws
 * attention to designs that actually carry wet-lab evidence.
 */
export function EvidenceBadge({
  grade,
  showPredicted
}: {
  grade?: EvidenceGrade
  showPredicted?: boolean
}): JSX.Element | null {
  const { t } = useI18n()
  const g: EvidenceGrade = grade ?? 'predicted-only'
  if (g === 'predicted-only' && !showPredicted) return null
  const cls: Record<EvidenceGrade, string> = {
    'measured-confirmed': 'ok',
    'measured-partial': 'blue',
    'predicted-only': '',
    'measured-refuted': 'err',
    'measured-conflicted': 'warn',
    'measured-insufficient': ''
  }
  return (
    <span className={`badge ${cls[g]}`} title={t('status.evidenceGradeMeasuredOutranksPredicted')}>
      {t(`grade.${g}`)}
    </span>
  )
}

export function OutcomeBadge({ outcome }: { outcome: ResultOutcome }): JSX.Element {
  const { t } = useI18n()
  const cls: Record<ResultOutcome, string> = {
    confirmed: 'ok',
    partial: 'blue',
    refuted: 'err',
    inconclusive: 'warn',
    'build-failed': 'err'
  }
  return <span className={`badge ${cls[outcome]}`}>{t(`outcome.${outcome}`)}</span>
}

export function OriginBadge({ origin }: { origin: string }): JSX.Element {
  const { t } = useI18n()
  const map: Record<string, string> = { generated: '', evolved: 'blue', expert: 'warn' }
  const label = origin === 'generated' ? t('status.generated') : origin === 'evolved' ? t('status.evolved') : t('status.expert')
  return <span className={`badge ${map[origin] ?? ''}`}>{label}</span>
}

export function Empty({
  title,
  hint,
  icon,
  action
}: {
  title: string
  hint?: string
  icon?: JSX.Element
  action?: JSX.Element
}): JSX.Element {
  return (
    <div className="empty empty-state">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title">{title}</div>
      {hint && <div className="empty-hint">{hint}</div>}
      {action && <div style={{ marginTop: 4 }}>{action}</div>}
    </div>
  )
}

export function References({ citations }: { citations?: Citation[] }): JSX.Element | null {
  const { t } = useI18n()
  if (!citations?.length) return null
  return (
    <details>
      <summary>{t('status.suppliedReferences', { count: citations.length })}</summary>
      <ul className="list-tight">
        {citations.map((citation, index) => (
          <li key={index}>
            {citation.url ? <a href={citation.url} target="_blank" rel="noreferrer">{citation.title}</a> : citation.title}
            {citation.note && <div className="hint">{citation.note}</div>}
          </li>
        ))}
      </ul>
    </details>
  )
}
