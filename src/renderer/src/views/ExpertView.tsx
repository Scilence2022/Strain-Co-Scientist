import { useI18n } from '../i18n'
import { useId, useState } from 'react'
import {
  COFACTORS, effectiveHost, engineeringScope, formatHost, METABOLIC_TARGET_CATEGORIES,
  type MetabolicTargetDraft
} from '@shared/engineering'
import { useStore } from '../store/useStore'
import { DesignStatusBadge, Empty, EvidenceBadge } from '../components/ui'
import { RecordResultForm } from '../components/Results'
import { IconExpert, IconPlus, IconClose, IconFlag } from '../components/Icons'
import {
  compareDesigns,
  CRITERIA_KEYS,
  INTERVENTION_LABELS,
  type CriterionKey,
  type Intervention,
  type InterventionType
} from '@shared/domain'
import { useAiContext } from '../hooks/useAiContext'

export function ExpertView(): JSX.Element {
  const { t } = useI18n()
  const { snapshot, refreshSnapshot } = useStore()
  const flaggedCount = snapshot ? snapshot.designs.filter((d) => d.status === 'flagged').length : 0
  useAiContext({
    summary: `Research guidance (${flaggedCount} shortlisted)`
  })
  if (!snapshot) return <div className="page"><Empty icon={<IconExpert size={36} />} title={t('common.noCampaignSelected')} /></div>
  const campaign = snapshot.campaign
  const scope = engineeringScope(campaign)
  const chassisDefault = formatHost(effectiveHost(campaign))
  const active = snapshot.designs.filter((d) => d.status === 'active' || d.status === 'flagged')
  const flagged = snapshot.designs.filter((d) => d.status === 'flagged')
  const terminal =
    campaign.status === 'completed' || campaign.status === 'stopped' || campaign.status === 'error'

  return (
    <div className="page page-narrow col gap-lg">
      <div>
        <h2 style={{ fontSize: 'var(--fs-xl)', marginBottom: 6 }}>{t('common.researchGuidance')}</h2>
        <div className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{t('scientist.steerTheSystemRefineTheGoal')}</div>
      </div>

      <RefineGoal campaignId={campaign.id} current={campaign.goal} onDone={refreshSnapshot} />
      <ContributeDesign key={scope?.id ?? 'project'} campaignId={campaign.id}
        chassisDefault={chassisDefault} fixedHost={!!scope} onDone={refreshSnapshot} />
      <ProvideReview onDone={refreshSnapshot} />
      <RecordResult campaignId={campaign.id} onDone={refreshSnapshot} terminal={terminal} />

      <div className="card">
        <div className="card-head">
          <div className="card-title">{t('scientist.labShortlist', { count: flagged.length })}</div>
        </div>
        {flagged.length === 0 ? (
          <span className="faint">{t('scientist.noCandidatesShortlistedCompareDesignsIn')}</span>
        ) : (
          <div className="col gap-sm">
            {flagged.map((d) => (
              <div key={d.id} className="lineage-node row">
                <span style={{ fontWeight: 600 }}>{d.title}</span>
                <EvidenceBadge grade={d.evidence} />
                <span className="badge accent" style={{ marginLeft: 8 }}>Elo {d.elo}</span>
                <span className="spacer" />
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={async () => {
                    await window.api.flagDesign(d.campaignId, d.id, false)
                    refreshSnapshot()
                  }}
                >
                  <IconFlag size={13} />{' '}{t('designs.removeFromShortlist')}</button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="section-title">{t('scientist.addACandidateToYourLab')}</div>
        {active.length === 0 ? (
          <span className="faint">{t('scientist.noDesignsYet')}</span>
        ) : (
          <div className="col gap-sm" style={{ maxHeight: 240, overflowY: 'auto' }}>
            {[...active].sort((a, b) => b.elo - a.elo).slice(0, 12).map((d) => (
              <div key={d.id} className="row gap-sm">
                <span style={{ flex: 1 }}>{d.title}</span>
                <DesignStatusBadge status={d.status} />
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={async () => {
                    await window.api.flagDesign(d.campaignId, d.id, d.status !== 'flagged')
                    refreshSnapshot()
                  }}
                >
                  {d.status === 'flagged' ? t('designs.removeFromShortlist') : t('scientist.shortlist')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function RefineGoal({ campaignId, current, onDone }: { campaignId: string; current: string; onDone: () => void }): JSX.Element {
  const { t } = useI18n()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="card">
      <div className="section-title">{t('scientist.refineTheResearchGoal')}</div>
      <p className="faint" style={{ fontSize: 'var(--fs-sm)', marginTop: 0 }}>{t('scientist.addGuidanceInLightOfThe')}</p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder={t('scientist.goalRefinementExample')}
      />
      <div className="row" style={{ marginTop: 10 }}>
        <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t('scientist.charsInCurrentGoal', { count: current.length })}</span>
        <span className="spacer" />
        <button
          className="btn btn-primary btn-sm"
          disabled={!text.trim() || busy}
          onClick={async () => {
            setBusy(true)
            await window.api.refineGoal(campaignId, text.trim())
            setText('')
            setBusy(false)
            onDone()
          }}
        >{t('scientist.addRefinement')}</button>
      </div>
    </div>
  )
}

function RecordResult({
  campaignId,
  onDone,
  terminal
}: {
  campaignId: string
  onDone: () => void
  terminal: boolean
}): JSX.Element {
  const { t } = useI18n()
  const { snapshot } = useStore()
  const active = snapshot?.designs.filter((d) => d.status === 'active' || d.status === 'flagged') ?? []
  // Flagged designs (queued for the wet lab) float to the top of the picker.
  const ordered = [...active].sort((a, b) => {
    const fa = a.status === 'flagged' ? 0 : 1
    const fb = b.status === 'flagged' ? 0 : 1
    return fa - fb || compareDesigns(a, b)
  })
  const [designId, setDesignId] = useState('')
  const [busy, setBusy] = useState(false)
  const selected = ordered.find((d) => d.id === designId) ?? null

  return (
    <div className="card">
      <div className="section-title">{t('scientist.recordAnExperimentalResult')}</div>
      <p className="faint" style={{ fontSize: 'var(--fs-sm)', marginTop: 0 }}>{t('scientist.feedWetLabOutcomesBackIn')}</p>
      {terminal && (
        <div className="row gap-sm" style={{ marginBottom: 10 }}>
          <span className="faint" style={{ fontSize: 'var(--fs-sm)' }}>{t('scientist.thisCampaignHasEndedReOpen')}</span>
          <span className="spacer" />
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              await window.api.reopenCampaign(campaignId)
              setBusy(false)
              onDone()
            }}
          >{t('scientist.reOpenCampaign')}</button>
        </div>
      )}
      <div className="field">
        <label>{t('common.design')}</label>
        <select value={designId} onChange={(e) => setDesignId(e.target.value)}>
          <option value="">{t('scientist.selectADesign')}</option>
          {ordered.map((d) => (
            <option key={d.id} value={d.id}>
              {d.status === 'flagged' ? '★ ' : ''}
              {d.title}
            </option>
          ))}
        </select>
      </div>
      {selected ? (
        <RecordResultForm key={selected.id} campaignId={campaignId} designId={selected.id} onDone={onDone} />
      ) : (
        <span className="faint">{t('scientist.pickADesignToRecordA')}</span>
      )}
    </div>
  )
}

const IV_TYPES = Object.keys(INTERVENTION_LABELS) as InterventionType[]

function ContributeDesign({
  campaignId,
  chassisDefault,
  fixedHost,
  onDone
}: {
  campaignId: string
  chassisDefault: string
  fixedHost: boolean
  onDone: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [chassis, setChassis] = useState(chassisDefault)
  const [mechanism, setMechanism] = useState('')
  const [predictedEffect, setPredictedEffect] = useState('')
  const [interventions, setInterventions] = useState<Intervention[]>([
    { type: 'knockout', targets: [], details: '' }
  ])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [target, setTarget] = useState<MetabolicTargetDraft>()
  const targetValid = !target || [target.name, target.hypothesis, target.readout, target.limitation].every((s) => s.trim())
  const valid = title.trim() && summary.trim() && targetValid

  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await window.api.submitExpertDesign({
        campaignId,
        title: title.trim(),
        summary: summary.trim(),
        chassis: chassis.trim(),
        mechanism: mechanism.trim(),
        predictedEffect: predictedEffect.trim(),
        interventions: interventions.filter((iv) => iv.details.trim() || iv.targets.length),
        metabolicTargets: target ? [target] : undefined
      })
      setTitle('')
      setSummary('')
      setMechanism('')
      setPredictedEffect('')
      setInterventions([{ type: 'knockout', targets: [], details: '' }])
      setTarget(undefined)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <div className="section-title">{t('scientist.contributeYourOwnDesign')}</div>
      <p className="faint" style={{ fontSize: 'var(--fs-sm)', marginTop: 0 }}>{t('scientist.yourDesignEntersTheTournamentAlongside')}</p>
      <div className="field">
        <label>{t('scientist.title')}</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label>{t('scientist.summary')}</label>
        <textarea rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} />
      </div>
      <div className="grid grid-2">
        <div className="field">
          <label>{t('scientist.chassis')}</label>
          <input value={chassis} readOnly={fixedHost} onChange={(e) => setChassis(e.target.value)} />
        </div>
      </div>

      <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>{t('scientist.interventions')}</label>
      <div className="col gap-sm" style={{ margin: '6px 0 12px' }}>
        {interventions.map((iv, i) => (
          <div key={i} className="row gap-sm">
            <select
              value={iv.type}
              style={{ width: 150 }}
              onChange={(e) => updateIv(setInterventions, i, { type: e.target.value as InterventionType })}
            >
              {IV_TYPES.map((type) => (
                <option key={type} value={type}>{t(`intervention.${type}`)}</option>
              ))}
            </select>
            <input
              placeholder={t('scientist.targetsCommaSep')}
              value={iv.targets.join(', ')}
              onChange={(e) => updateIv(setInterventions, i, { targets: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })}
              style={{ width: 150 }}
            />
            <input
              placeholder={t('scientist.details')}
              value={iv.details}
              onChange={(e) => updateIv(setInterventions, i, { details: e.target.value })}
            />
            {interventions.length > 1 && (
              <button className="btn btn-icon btn-ghost" onClick={() => setInterventions(interventions.filter((_, k) => k !== i))}>
                <IconClose size={14} />
              </button>
            )}
          </div>
        ))}
        <button
          className="btn btn-sm btn-ghost"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setInterventions([...interventions, { type: 'overexpression', targets: [], details: '' }])}
        >
          <IconPlus size={13} />{' '}{t('scientist.addIntervention')}</button>
      </div>

      <div className="field">
        <label>{t('designs.mechanism')}</label>
        <textarea rows={2} value={mechanism} onChange={(e) => setMechanism(e.target.value)} />
      </div>
      <div className="field">
        <label>{t('scientist.predictedEffect')}</label>
        <textarea rows={2} value={predictedEffect} onChange={(e) => setPredictedEffect(e.target.value)} />
      </div>
      {target ? (
        <TargetEditor target={target} onChange={setTarget} onRemove={() => setTarget(undefined)} />
      ) : (
        <button className="btn btn-sm" onClick={() =>
          setTarget({ name: '', category: 'rate-limiting-step', hypothesis: '', readout: '', limitation: '' })
        }>{t('scientist.addTargetHypothesis')}</button>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row">
        <span className="spacer" />
        <button className="btn btn-primary btn-sm" disabled={!valid || busy} onClick={submit}>{t('scientist.saveDesign')}</button>
      </div>
    </div>
  )
}

function TargetEditor({ target, onChange, onRemove }: {
  target: MetabolicTargetDraft; onChange: (target: MetabolicTargetDraft) => void; onRemove: () => void
}): JSX.Element {
  const { t } = useI18n()
  const id = useId()
  return (
    <fieldset className="card col gap-sm">
      <legend>{t('scientist.targetHypothesis')}</legend>
      <div className="field">
        <label htmlFor={`${id}-category`}>{t('designs.targetCategory')}</label>
        <select id={`${id}-category`} value={target.category} onChange={(e) =>
          onChange({ ...target, category: e.target.value as MetabolicTargetDraft['category'] })
        }>
          {METABOLIC_TARGET_CATEGORIES.map((category) =>
            <option key={category} value={category}>{t(`target.${category}`)}</option>
          )}
        </select>
      </div>
      {([
        ['name', t('scientist.targetName')],
        ['hypothesis', t('scientist.expectedCausalEffect')],
        ['readout', t('scientist.measurementAndControl')],
        ['limitation', t('scientist.principalUncertainty')]
      ] as const).map(([field, label]) => (
        <div className="field" key={field}>
          <label htmlFor={`${id}-${field}`}>{label}</label>
          <input id={`${id}-${field}`} value={target[field]} onChange={(e) => onChange({ ...target, [field]: e.target.value })} />
        </div>
      ))}
      <div className="row wrap gap-sm" aria-label={t('scientist.relevantCofactors')}>
        {COFACTORS.map((cofactor) => (
          <label className="checkbox-row" key={cofactor}>
            <input type="checkbox" checked={target.cofactors?.includes(cofactor) ?? false} onChange={(e) => {
              const current = target.cofactors ?? []
              onChange({ ...target, cofactors: e.target.checked ? [...current, cofactor] : current.filter((c) => c !== cofactor) })
            }} />
            {cofactor}
          </label>
        ))}
      </div>
      <div><button className="btn btn-sm btn-ghost" onClick={onRemove}>{t('scientist.removeHypothesis')}</button></div>
    </fieldset>
  )
}

function updateIv(
  setter: React.Dispatch<React.SetStateAction<Intervention[]>>,
  index: number,
  patch: Partial<Intervention>
): void {
  setter((prev) => prev.map((iv, i) => (i === index ? { ...iv, ...patch } : iv)))
}

function ProvideReview({ onDone }: { onDone: () => void }): JSX.Element {
  const { t } = useI18n()
  const { snapshot } = useStore()
  const active = snapshot?.designs.filter((d) => d.status === 'active' || d.status === 'flagged') ?? []
  const [designId, setDesignId] = useState('')
  const [verdict, setVerdict] = useState<'pass' | 'revise' | 'reject'>('pass')
  const [narrative, setNarrative] = useState('')
  const [scores, setScores] = useState<Partial<Record<CriterionKey, number>>>({})
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!designId || !narrative.trim()) return
    setBusy(true)
    await window.api.submitExpertReview({
      campaignId: snapshot!.campaign.id,
      designId,
      verdict,
      narrative: narrative.trim(),
      scores,
      author: 'Scientist'
    })
    setNarrative('')
    setScores({})
    setBusy(false)
    onDone()
  }

  return (
    <div className="card">
      <div className="section-title">{t('scientist.provideAReview')}</div>
      <div className="grid grid-2">
        <div className="field">
          <label>{t('common.design')}</label>
          <select value={designId} onChange={(e) => setDesignId(e.target.value)}>
            <option value="">{t('scientist.selectADesign')}</option>
            {[...active].sort((a, b) => b.elo - a.elo).map((d) => (
              <option key={d.id} value={d.id}>{d.title}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>{t('scientist.verdict')}</label>
          <select value={verdict} onChange={(e) => setVerdict(e.target.value as any)}>
            <option value="pass">{t('scientist.pass')}</option>
            <option value="revise">{t('scientist.revise')}</option>
            <option value="reject">{t('scientist.reject')}</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label>{t('scientist.review')}</label>
        <textarea rows={3} value={narrative} onChange={(e) => setNarrative(e.target.value)} placeholder={t('scientist.yourAssessmentAndRationale')} />
      </div>
      <label style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>{t('scientist.scoresOptional')}</label>
      <div className="row wrap gap-md" style={{ margin: '6px 0 12px' }}>
        {CRITERIA_KEYS.map((k) => (
          <div key={k} className="col" style={{ width: 110 }}>
            <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>{t(`criterion.${k}`)}</span>
            <input
              type="number"
              min={0}
              max={10}
              value={scores[k] ?? ''}
              placeholder="–"
              onChange={(e) =>
                setScores((s) => ({ ...s, [k]: e.target.value === '' ? undefined : Math.max(0, Math.min(10, +e.target.value)) }))
              }
            />
          </div>
        ))}
      </div>
      <div className="row">
        <span className="spacer" />
        <button className="btn btn-primary btn-sm" disabled={!designId || !narrative.trim() || busy} onClick={submit}>{t('scientist.submitReview')}</button>
      </div>
    </div>
  )
}
