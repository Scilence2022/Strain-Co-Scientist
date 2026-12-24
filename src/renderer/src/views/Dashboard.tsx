import { useI18n } from '../i18n'
import { currentCalibration } from '@shared/calibration'
import { engineeringScopeId } from '@shared/engineering'
import { researchProgress } from '@shared/researchRounds'
import { useStore } from '../store/useStore'
import { EloChart, ChartLegend, StackBar, BiasTrend } from '../components/Charts'
import { Empty } from '../components/ui'
import { IconBeaker } from '../components/Icons'
import { AGENT_LABELS, budgetTokenTotal, type AgentRole, type SystemStatistics } from '@shared/domain'
import { useAiContext } from '../hooks/useAiContext'

export function Dashboard(): JSX.Element {
  const { t, time, number } = useI18n()
  const { snapshot, setView } = useStore()
  const runningCount = snapshot ? snapshot.tasks.filter((task) => task.state === 'running').length : 0
  const lastCycle = snapshot?.statistics.at(-1)?.cycle ?? 0
  useAiContext({
    summary: snapshot ? `Monitor (cycle ${lastCycle}, ${runningCount} running)` : 'Research monitor'
  })

  if (!snapshot) {
    return (
      <div className="page">
        <Empty
          icon={<IconBeaker size={36} />}
          title={t('common.noCampaignSelected')}
          hint={t('monitor.createAStrainEngineeringCampaignTo')}
          action={
            <button className="btn btn-primary" onClick={() => setView('campaigns')}>
              {t('monitor.goToCampaigns')}
            </button>
          }
        />
      </div>
    )
  }

  const { designs, reviews, matches, statistics, events, tasks } = snapshot
  const results = snapshot.results ?? []
  const calibration = snapshot.calibration ?? []
  const latestCal = currentCalibration(snapshot)
  const evidenceSegments = [
    { label: t('monitor.confirmed'), value: designs.filter((d) => d.evidence === 'measured-confirmed').length, color: 'var(--green)' },
    { label: t('monitor.partial'), value: designs.filter((d) => d.evidence === 'measured-partial').length, color: 'var(--blue)' },
    { label: t('monitor.refuted'), value: designs.filter((d) => d.evidence === 'measured-refuted').length, color: 'var(--red)' },
    { label: t('grade.measured-conflicted'), value: designs.filter((d) => d.evidence === 'measured-conflicted').length, color: 'var(--amber)' },
    { label: t('grade.measured-insufficient'), value: designs.filter((d) => d.evidence === 'measured-insufficient').length, color: 'var(--text-faint)' }
  ]
  const measuredCount = evidenceSegments.reduce((s, x) => s + x.value, 0)
  const active = designs.filter((d) => d.status === 'active' || d.status === 'flagged')
  const sortedElo = [...active].sort((a, b) => b.elo - a.elo)
  const bestElo = sortedElo[0]?.elo ?? 1200
  const top10 = sortedElo.slice(0, 10)
  const top10avg = top10.length ? Math.round(top10.reduce((s, d) => s + d.elo, 0) / top10.length) : 1200
  const scopeHistory = statistics.filter((stats) => stats.engineeringScopeId === engineeringScopeId(snapshot.campaign))
  const latest: SystemStatistics | undefined = scopeHistory.at(-1)
  const rProgress = researchProgress(snapshot)
  const cycleRatio = rProgress.maxCycles > 0 ? Math.min(1, rProgress.completedCycles / rProgress.maxCycles) : 0
  const progress = rProgress.activeRound
    ? cycleRatio
    : latest && rProgress.completedCycles >= rProgress.maxCycles
      ? latest.terminalProgress
      : Math.min(1, Math.max(cycleRatio, latest ? Math.min(latest.terminalProgress, cycleRatio) : 0))

  const statusSegments = [
    { label: t('monitor.inTournament'), value: designs.filter((d) => d.status === 'active').length, color: 'var(--accent)' },
    { label: t('monitor.flagged'), value: designs.filter((d) => d.status === 'flagged').length, color: 'var(--amber)' },
    { label: t('common.draft'), value: designs.filter((d) => d.status === 'draft').length, color: 'var(--text-faint)' },
    { label: t('monitor.rejected'), value: designs.filter((d) => d.status === 'rejected').length, color: 'var(--red)' }
  ]

  const runningTasks = tasks.filter((t) => t.state === 'running')
  const queued = tasks.filter((t) => t.state === 'queued').length
  const usage = snapshot.usage
  const totalTokens = usage ? budgetTokenTotal(usage) : 0
  const tokenCap = snapshot.campaign.computeBudget.maxTotalTokens

  // Agent utilization (task counts).
  const agentCounts = new Map<AgentRole, number>()
  for (const t of tasks) agentCounts.set(t.agent, (agentCounts.get(t.agent) ?? 0) + 1)
  const maxAgent = Math.max(1, ...agentCounts.values())

  return (
    <div className="page col gap-lg monitor">
      <div className="grid monitor-stats">
        <Stat label={t('monitor.designsActive')} value={active.length} sub={t('monitor.totalGenerated', { count: designs.length })} />
        <Stat label={t('monitor.bestElo')} value={bestElo} sub={t('monitor.topRanked')} />
        <Stat label={t('monitor.top10AvgElo')} value={top10avg} sub={t('monitor.frontier')} />
        <Stat label={t('monitor.tournamentMatches')} value={matches.length} sub={t('monitor.reviews', { count: reviews.length })} />
      </div>

      <div className="grid monitor-panels monitor-trend">
        <div className="card pad-lg">
          <div className="card-head">
            <div className="card-title">{t('monitor.eloOverComputeTestTimeScaling')}</div>
            <ChartLegend />
          </div>
          <EloChart stats={scopeHistory} />
        </div>

        <div className="col gap-md">
          <div className="card">
            <div className="section-title">{t('monitor.terminalProgress')}</div>
            <div className="progress" style={{ marginBottom: 6 }}>
              <span style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <div className="row">
              <span className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{t('monitor.cycle', { cycle: rProgress.completedCycles, maxCycles: rProgress.maxCycles })}</span>
              <span className="spacer" />
              <span className="mono">{Math.round(progress * 100)}%</span>
            </div>
            {rProgress.activeRound && (
              <div className="col" style={{ gap: 2, marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}>
                <div className="row gap-xs" style={{ fontSize: 'var(--fs-xs)' }}>
                  <span className="badge">{t('monitor.continuationRound', { done: rProgress.activeRound.cyclesDone, total: rProgress.activeRound.requestedCycles })}</span>
                </div>
                {rProgress.activeRound.focus && (
                  <span className="faint" style={{ fontSize: 'var(--fs-xs)' }} title={rProgress.activeRound.focus}>
                    {rProgress.activeRound.focus.length > 110 ? `${rProgress.activeRound.focus.slice(0, 109)}…` : rProgress.activeRound.focus}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="card">
            <div className="section-title">{t('monitor.strategyEffectiveness')}</div>
            <WinRate label={t('monitor.generationWinRate')} value={latest?.generationWinRate ?? 0} color="var(--accent)" />
            <div style={{ height: 8 }} />
            <WinRate label={t('monitor.evolutionWinRate')} value={latest?.evolutionWinRate ?? 0} color="var(--blue)" />
          </div>

          {usage && (usage.calls > 0 || tokenCap || totalTokens > 0) && (
            <div className="card">
              <div className="card-head">
                <div className="section-title" style={{ marginBottom: 0 }}>{t('monitor.tokenUsage')}</div>
                <span className="badge">{t('monitor.llmCalls', { count: usage.calls })}</span>
              </div>
              <div className="row wrap gap-md" style={{ marginTop: 8 }}>
                <CalMetric label={t('monitor.inputTokens')} value={number(usage.inputTokens)} />
                <CalMetric label={t('monitor.outputTokens')} value={number(usage.outputTokens)} />
                {usage.cacheReadTokens > 0 && (
                  <CalMetric label={t('monitor.cachedTokens')} value={number(usage.cacheReadTokens)} />
                )}
              </div>
              {tokenCap ? (
                <div style={{ marginTop: 8 }}>
                  <div className="progress" style={{ marginBottom: 4 }}>
                    <span style={{ width: `${Math.min(100, Math.round((totalTokens / tokenCap) * 100))}%` }} />
                  </div>
                  <span className="faint mono" style={{ fontSize: 'var(--fs-xs)' }}>
                    {t('monitor.tokenBudget', { used: number(totalTokens), limit: number(tokenCap) })}
                  </span>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <div className="grid monitor-panels">
        <div className="card">
          <div className="section-title">{t('monitor.designsByStatus')}</div>
          <StackBar segments={statusSegments} />
        </div>

        <div className="card">
          <div className="section-title">{t('monitor.agentUtilizationWorkerTasks')}</div>
          <div className="col" style={{ gap: 8 }}>
            {(Object.keys(AGENT_LABELS) as AgentRole[])
              .filter((a) => a !== 'supervisor')
              .map((a) => {
                const c = agentCounts.get(a) ?? 0
                return (
                  <div key={a} className="row gap-md">
                    <span className="muted" style={{ width: 100, fontSize: 'var(--fs-sm)' }}>
                      {t(`agent.${a}`)}
                    </span>
                    <div className="bar-mini" style={{ flex: 1 }}>
                      <span style={{ width: `${(c / maxAgent) * 100}%` }} />
                    </div>
                    <span className="mono" style={{ width: 28, textAlign: 'right' }}>
                      {c}
                    </span>
                  </div>
                )
              })}
          </div>
        </div>
      </div>

      {(results.length > 0 || measuredCount > 0) && (
        <div className="grid monitor-panels monitor-results">
          <div className="card">
            <div className="card-head">
              <div className="card-title">{t('monitor.predictionCalibration')}</div>
              {latestCal ? (
                <span className="badge">{t('monitor.measuredPairs', { count: latestCal.nPairs })}</span>
              ) : (
                <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t('monitor.awaitingMeasuredValues')}</span>
              )}
            </div>
            <BiasTrend profiles={calibration} />
            {latestCal && Object.keys(latestCal.excluded ?? {}).length > 0 && <p className="hint">{t('experiments.excludedRecords')}: {Object.entries(latestCal.excluded ?? {}).map(([reason, count]) => `${t(`calibration.excluded.${reason as import("@shared/domain").CalibrationExclusion}`)}: ${count}`).join(' · ')}</p>}
            {calibration.some((p) => !p.comparisonVersion) && <p className="hint">{t('experiments.legacyCalibration')}</p>}
            {latestCal && (
              <div className="row wrap gap-md" style={{ marginTop: 10 }}>
                <CalMetric label={t('monitor.signedBias')} value={latestCal.signedBias === null ? t('experiments.notEstimable') : t('monitor.pts', { points: signed(latestCal.signedBias) })} hint={t('monitor.positiveOverOptimistic')} />
                <CalMetric label={t('monitor.meanAbsErr')} value={latestCal.meanAbsError === null ? t('experiments.notEstimable') : t('monitor.pts', { points: Math.round(latestCal.meanAbsError * 100) })} />
                <CalMetric label="Spearman" value={latestCal.spearman?.toFixed(2) ?? t('experiments.notEstimable')} hint={t('monitor.predictedVsMeasuredRank')} />
                {typeof latestCal.brier === 'number' && <CalMetric label="Brier" value={latestCal.brier.toFixed(2)} />}
              </div>
            )}
          </div>
          <div className="card">
            <div className="section-title">{t('monitor.evidenceStandingMeasured', { count: measuredCount })}</div>
            {measuredCount === 0 ? (
              <span className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{t('monitor.inconclusiveRecords', { count: results.length })}</span>
            ) : (
              <StackBar segments={evidenceSegments} />
            )}
          </div>
        </div>
      )}

      <div className="grid monitor-panels">
        <div className="card">
          <div className="card-head">
            <div className="card-title">{t('monitor.workerQueue')}</div>
            <span className="badge">{t('monitor.queued', { count: queued })}</span>
          </div>
          {runningTasks.length === 0 ? (
            <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{t('monitor.noTasksRunning')}</div>
          ) : (
            <div className="col gap-sm">
              {runningTasks.map((task) => (
                <div key={task.id} className="row gap-sm">
                  <span className="status-dot run" />
                  <span className="badge accent">{t(`agent.${task.agent}`)}</span>
                  <span style={{ fontSize: 'var(--fs-sm)' }}>{task.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <div className="card-title">{t('monitor.liveActivity')}</div>
            <button className="btn btn-ghost btn-sm" onClick={() => setView('log')}>{t('monitor.viewAll')}</button>
          </div>
          <div className="scroll-y" style={{ maxHeight: 220 }}>
            {events.slice(-14).reverse().map((e) => (
              <div key={e.id} className="feed-line">
                <span className="feed-time">{time(e.at)}</span>
                <span className="feed-agent">{t(`agent.${e.agent}`)}</span>
                <span className={`feed-msg ${e.severity}`}>{e.message}</span>
              </div>
            ))}
            {events.length === 0 && <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{t('monitor.runTheCampaignToSeeActivity')}</div>}
          </div>
        </div>
      </div>
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: number | string; sub?: string }): JSX.Element {
  return (
    <div className="card stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  )
}

function signed(fraction: number): string {
  const pts = Math.round(fraction * 100)
  return `${pts >= 0 ? '+' : ''}${pts}`
}

function CalMetric({ label, value, hint }: { label: string; value: string; hint?: string }): JSX.Element {
  return (
    <div className="col" style={{ minWidth: 96 }}>
      <span className="faint" style={{ fontSize: 'var(--fs-xs)' }} title={hint}>
        {label}
      </span>
      <span className="mono" style={{ fontSize: 'var(--fs-md)' }}>
        {value}
      </span>
    </div>
  )
}

function WinRate({ label, value, color }: { label: string; value: number; color: string }): JSX.Element {
  return (
    <div>
      <div className="row" style={{ marginBottom: 5 }}>
        <span className="muted" style={{ fontSize: 'var(--fs-sm)' }}>{label}</span>
        <span className="spacer" />
        <span className="mono">{Math.round(value * 100)}%</span>
      </div>
      <div className="bar-mini">
        <span style={{ width: `${Math.round(value * 100)}%`, background: color }} />
      </div>
    </div>
  )
}
