import { useI18n } from '../i18n'
import { useState } from 'react'
import { useStore } from '../store/useStore'
import { Empty } from '../components/ui'
import { IconTournament, IconChevron } from '../components/Icons'
import { TournamentConfigEditor } from '../components/TournamentConfigEditor'
import { DEFAULT_TOURNAMENT_CONFIG, type TournamentConfig } from '@shared/domain'
import { useAiContext } from '../hooks/useAiContext'

export function TournamentView(): JSX.Element {
  const { t } = useI18n()
  const { snapshot, refreshSnapshot } = useStore()
  const [open, setOpen] = useState<string | null>(null)
  const [cfgOpen, setCfgOpen] = useState(false)
  const [draft, setDraft] = useState<TournamentConfig | null>(null)
  const [applying, setApplying] = useState(false)
  useAiContext({
    ...(open ? { selectedMatchId: open } : {}),
    subView: cfgOpen ? 'config' : 'matches',
    summary: `${snapshot?.matches.length ?? 0} match(es)${open ? ` · match ${open} expanded` : ''}`
  })

  if (!snapshot) return <div className="page"><Empty icon={<IconTournament size={36} />} title={t('common.noCampaignSelected')} /></div>

  const campaign = snapshot.campaign
  const liveCfg = campaign.tournamentConfig ?? DEFAULT_TOURNAMENT_CONFIG
  const matches = [...snapshot.matches].reverse()
  const designTitle = (id: string): string => snapshot.designs.find((d) => d.id === id)?.title ?? '(removed)'
  const debates = matches.filter((m) => m.mode === 'debate').length

  const openConfig = (): void => {
    setDraft(draft ?? structuredClone(liveCfg))
    setCfgOpen((v) => !v)
  }

  const apply = async (): Promise<void> => {
    if (!draft) return
    setApplying(true)
    try {
      await window.api.updateTournamentConfig(campaign.id, draft)
      await refreshSnapshot()
      setCfgOpen(false)
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 16 }}>
        <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('navigation.designTournament')}</h2>
        <span className="spacer" />
        <span className="badge">{t('tournament.matchCount', { count: matches.length })}</span>
        <span className="badge accent">{t('tournament.debateCount', { count: debates })}</span>
        <button className="btn btn-sm" style={{ marginLeft: 8 }} onClick={openConfig}>{t('tournament.scoringConfig')}</button>
      </div>

      {cfgOpen && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="faint" style={{ fontSize: 'var(--fs-sm)', marginBottom: 12 }}>{t('tournament.reWeightingReplaysTheEloLadder')}</div>
          <TournamentConfigEditor value={draft ?? liveCfg} onChange={setDraft} />
          <div className="row" style={{ marginTop: 12 }}>
            <span className="spacer" />
            <button className="btn" disabled={applying} onClick={() => { setDraft(structuredClone(liveCfg)); setCfgOpen(false) }}>{t('common.cancel')}</button>
            <button className="btn btn-primary" disabled={applying} onClick={apply}>
              {applying ? t('tournament.reRanking') : t('tournament.applyReRank')}
            </button>
          </div>
        </div>
      )}

      {matches.length === 0 ? (
        <Empty title={t('tournament.noMatchesYet')} hint={t('tournament.theRankingAgentRunsEloTournament')} />
      ) : (
        <div className="col gap-sm">
          {matches.map((m) => {
            const expanded = open === m.id
            const winnerIsA = m.winnerId === m.designAId
            const draw = m.winnerId === null
            const hasTotals = typeof m.weightedTotalA === 'number' && typeof m.weightedTotalB === 'number'
            return (
              <div key={m.id} className="card" style={{ padding: 0 }}>
                <div
                  className="row"
                  style={{ padding: '12px 16px', cursor: 'pointer' }}
                  onClick={() => setOpen(expanded ? null : m.id)}
                >
                  <IconChevron size={14} className="" />
                  <span className={`badge ${m.mode === 'debate' ? 'accent' : ''}`}>{t(`mode.${m.mode}`)}</span>
                  <div style={{ marginLeft: 8 }}>
                    <span style={{ fontWeight: winnerIsA ? 700 : 400, color: winnerIsA ? 'var(--text)' : 'var(--text-muted)' }}>
                      {designTitle(m.designAId)}
                    </span>
                    {hasTotals && <span className="faint" style={{ fontSize: 'var(--fs-xs)', margin: '0 4px' }}>({m.weightedTotalA})</span>}
                    <span className="faint" style={{ margin: '0 8px' }}>{t('tournament.vs')}</span>
                    <span style={{ fontWeight: !winnerIsA && !draw ? 700 : 400, color: !winnerIsA && !draw ? 'var(--text)' : 'var(--text-muted)' }}>
                      {designTitle(m.designBId)}
                    </span>
                    {hasTotals && <span className="faint" style={{ fontSize: 'var(--fs-xs)', marginLeft: 4 }}>({m.weightedTotalB})</span>}
                  </div>
                  <span className="spacer" />
                  {draw && <span className="badge">{t('tournament.draw')}</span>}
                  <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t('tournament.cycle', { cycle: m.cycle })}</span>
                  <span className="badge ok" style={{ marginLeft: 8 }}>Δ{m.eloDelta}</span>
                </div>
                {expanded && (
                  <div style={{ padding: '0 16px 14px 16px', borderTop: '1px solid var(--border-subtle)' }}>
                    <div className="detail-block" style={{ marginTop: 12 }}>
                      <h4>{t('tournament.debateComparison')}</h4>
                      <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{m.transcript}</p>
                    </div>
                    <div className="detail-block" style={{ marginBottom: 0 }}>
                      <h4>{t('tournament.decisionRationale')}</h4>
                      <p>{m.rationale}</p>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
