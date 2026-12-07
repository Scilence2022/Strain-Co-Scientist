import { useMemo, useState } from 'react'
import { useI18n } from '../i18n'
import type { CampaignSnapshot, InterventionType } from '@shared/domain'
import { INTERVENTION_LABELS } from '@shared/domain'
import { analyzeLineageEffects, formatGenotypeSummary, type LineageNode } from '@shared/strainLineage'
import { parseExperimentalBatch } from '@shared/batchImport'
import {
  exportPlateMapCsv,
  generatePlackettBurmanMatrix,
  generatePromoterRbsGrid,
  generateSingleFactorDeconvolution,
  type DoEFactor
} from '@shared/doe'
import { exportName } from '@shared/workbench'
import { ExportButton } from '../components/ExportButton'

const INTERVENTION_TYPES = Object.keys(INTERVENTION_LABELS) as InterventionType[]

const SAMPLE_CSV = `design,strain,is_control,measured,unit,metric,conditions,assay,substrate_consumed,od600,time_hours
,WT,true,1.2,g/L,titer,M9 glucose,HPLC,20,3.2,24
,WT,true,1.3,g/L,titer,M9 glucose,HPLC,20,3.4,24
,WT,true,1.1,g/L,titer,M9 glucose,HPLC,20,3.1,24
`;

export function LineageDoePanel({
  snapshot,
  onChanged
}: {
  snapshot: CampaignSnapshot
  onChanged: () => Promise<void>
}): JSX.Element {
  const { t } = useI18n()
  const strains = snapshot.strains ?? []
  const designs = snapshot.designs

  // -- 1. Strain lineage form state ------------------------------------------
  const [label, setLabel] = useState('')
  const [parentStrainId, setParentStrainId] = useState('')
  const [designId, setDesignId] = useState('')
  const [editType, setEditType] = useState<InterventionType>('knockout')
  const [editTarget, setEditTarget] = useState('')
  const [notes, setNotes] = useState('')
  const [strainBusy, setStrainBusy] = useState(false)
  const [strainError, setStrainError] = useState('')

  const analysis = useMemo(
    () => analyzeLineageEffects(strains, snapshot.results),
    [strains, snapshot.results]
  )

  const handleSaveStrain = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!label.trim()) return
    setStrainBusy(true)
    setStrainError('')
    try {
      const parent = strains.find((s) => s.id === parentStrainId)
      const linked = designs.find((d) => d.id === designId)
      const baseEdits = parent ? [...parent.appliedEdits] : []
      const newEdits = editTarget.trim()
        ? [
            ...baseEdits,
            {
              type: editType,
              targets: editTarget.split(',').map((s) => s.trim()).filter(Boolean),
              details: notes.trim() || `${editType} ${editTarget.trim()}`
            }
          ]
        : linked
          ? linked.interventions
          : baseEdits
      await window.api.saveStrainInstance({
        campaignId: snapshot.campaign.id,
        label: label.trim(),
        parentStrainId: parentStrainId || undefined,
        designId: designId || undefined,
        appliedEdits: newEdits,
        genotypeSummary: formatGenotypeSummary(newEdits),
        notes: notes.trim() || undefined
      })
      setLabel('')
      setEditTarget('')
      setNotes('')
      await onChanged()
    } catch (err) {
      setStrainError(err instanceof Error ? err.message : String(err))
    } finally {
      setStrainBusy(false)
    }
  }

  // -- 2. Batch CSV/TSV import state -----------------------------------------
  const [rawBatch, setRawBatch] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const [importStatus, setImportStatus] = useState('')

  const preview = useMemo(
    () =>
      rawBatch.trim()
        ? parseExperimentalBatch(rawBatch, {
            campaignId: snapshot.campaign.id,
            designs,
            strains
          })
        : null,
    [rawBatch, snapshot.campaign.id, designs, strains]
  )

  const handleImportBatch = async () => {
    if (!preview || !preview.records.length) return
    setImportBusy(true)
    setImportStatus('')
    try {
      const imported = await window.api.importExperimentalBatch(
        snapshot.campaign.id,
        preview.records
      )
      setImportStatus(t('experiments.batchImportedCount', { count: imported.length }))
      await onChanged()
    } catch (err) {
      setImportStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setImportBusy(false)
    }
  }

  // -- 3. DoE & 96-well plate generator state --------------------------------
  const [doeMode, setDoeMode] = useState<'single-factor' | 'plackett-burman' | 'promoter-rbs'>('single-factor')
  const [doeDesignId, setDoeDesignId] = useState(designs[0]?.id ?? '')
  const [pbFactorsRaw, setPbFactorsRaw] = useState('ldhA, pflB, adhE, pta')
  const [promotersRaw, setPromotersRaw] = useState('J23114, J23106, J23100')
  const [rbsRaw, setRbsRaw] = useState('B0032, B0030, B0034')
  const [targetGene, setTargetGene] = useState(snapshot.campaign.productTarget || 'pathway')
  const [replicates, setReplicates] = useState(3)

  const matrix = useMemo(() => {
    if (doeMode === 'single-factor') {
      const d = designs.find((item) => item.id === doeDesignId) ?? designs[0]
      if (d) return generateSingleFactorDeconvolution(d)
    }
    if (doeMode === 'promoter-rbs') {
      return generatePromoterRbsGrid(
        promotersRaw.split(',').map((s) => s.trim()).filter(Boolean),
        rbsRaw.split(',').map((s) => s.trim()).filter(Boolean),
        targetGene.trim() || 'pathway'
      )
    }
    const factors: DoEFactor[] = pbFactorsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name) => ({ name, low: 'WT (-)', high: 'Edited (+)' }))
    return generatePlackettBurmanMatrix(factors)
  }, [doeMode, doeDesignId, designs, pbFactorsRaw, promotersRaw, rbsRaw, targetGene])

  const renderNode = (node: LineageNode): JSX.Element => (
    <div key={node.strain.id} className="col gap-sm" style={{ marginLeft: node.depth * 18 }}>
      <div className="lineage-node">
        <div className="row wrap gap-sm">
          <b>{node.strain.label}</b>
          <span className="badge mono">{node.strain.genotypeSummary}</span>
          {node.relativeChange !== undefined && (
            <span className={`badge ${node.relativeChange >= 0 ? 'accent' : 'warn'}`}>
              {node.relativeChange >= 0 ? '+' : ''}
              {Math.round(node.relativeChange * 100)}%
            </span>
          )}
          <span className="hint">{t('experiments.strainResultsCount', { count: node.results.length })}</span>
          <span className="spacer" />
          <button
            className="btn btn-sm"
            onClick={async () => {
              await window.api.removeStrainInstance(snapshot.campaign.id, node.strain.id)
              await onChanged()
            }}
          >
            {t('experiments.removeStrainNode')}
          </button>
        </div>
        {node.strain.notes && <p className="hint">{node.strain.notes}</p>}
      </div>
      {node.children.map((child) => renderNode(child))}
    </div>
  )

  return (
    <div className="col gap-lg">
      {/* 1. Strain lineage & epistasis */}
      <section className="card pad-lg col gap-md">
        <div className="card-head">
          <h2 className="card-title">{t('experiments.strainLineageTitle')}</h2>
          <span className="badge">{strains.length}</span>
        </div>
        <p className="hint">{t('experiments.strainLineageHint')}</p>

        <form className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }} onSubmit={(e) => void handleSaveStrain(e)}>
          <input
            className="input"
            placeholder={t('experiments.strainLabelPlaceholder')}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
          />
          <select className="input" value={parentStrainId} onChange={(e) => setParentStrainId(e.target.value)}>
            <option value="">{t('experiments.rootParentNone')}</option>
            {strains.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
          <select className="input" value={designId} onChange={(e) => setDesignId(e.target.value)}>
            <option value="">{t('experiments.linkDesignOptional')}</option>
            {designs.map((d) => (
              <option key={d.id} value={d.id}>{d.title}</option>
            ))}
          </select>
          <select className="input" value={editType} onChange={(e) => setEditType(e.target.value as InterventionType)}>
            {INTERVENTION_TYPES.map((type) => (
              <option key={type} value={type}>{t(`intervention.${type}`)}</option>
            ))}
          </select>
          <input
            className="input"
            placeholder={t('experiments.addedEditTargetsPlaceholder')}
            value={editTarget}
            onChange={(e) => setEditTarget(e.target.value)}
          />
          <input
            className="input"
            placeholder={t('experiments.strainNotesPlaceholder')}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <button className="btn btn-primary btn-sm" type="submit" disabled={strainBusy}>
            {t('experiments.addStrainNode')}
          </button>
        </form>
        {strainError && <p className="hint" style={{ color: 'var(--red)' }}>{strainError}</p>}

        {analysis.roots.length > 0 && (
          <div className="col gap-sm">{analysis.roots.map((root) => renderNode(root))}</div>
        )}

        {(analysis.editEffects.length > 0 || analysis.epistasis.length > 0) && (
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="card">
              <div className="section-title">{t('experiments.marginalEditEffects')}</div>
              {analysis.editEffects.length ? (
                <div className="col gap-sm">
                  {analysis.editEffects.map((e) => (
                    <div key={e.editKey} className="row wrap gap-sm">
                      <span className="mono">{e.target}</span>
                      <span className="badge">{t(`intervention.${e.type}`)}</span>
                      <span className="spacer" />
                      <span className="mono">
                        {e.meanRelativeChange >= 0 ? '+' : ''}
                        {Math.round(e.meanRelativeChange * 100)}% (n={e.samples})
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="hint">{t('experiments.noEditEffectDataYet')}</p>
              )}
            </div>
            <div className="card">
              <div className="section-title">{t('experiments.epistasisDetection')}</div>
              {analysis.epistasis.length ? (
                <div className="col gap-sm">
                  {analysis.epistasis.map((ep) => (
                    <div key={ep.strainId} className="row wrap gap-sm">
                      <b>{ep.strainLabel}</b>
                      <span className={`badge ${ep.interaction === 'synergistic' ? 'accent' : ep.interaction === 'antagonistic' ? 'warn' : ''}`}>
                        {t(`experiments.epistasis.${ep.interaction}`)}
                      </span>
                      <span className="spacer" />
                      <span className="mono">
                        {Math.round(ep.observedRelativeChange * 100)}% vs {Math.round(ep.expectedAdditiveChange * 100)}%
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="hint">{t('experiments.noEpistasisDetectedYet')}</p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 2. Batch CSV/TSV Import + Welch t-test */}
      <section className="card pad-lg col gap-md">
        <div className="card-head">
          <h2 className="card-title">{t('experiments.batchImportTitle')}</h2>
          <button
            className="btn btn-sm"
            onClick={() => {
              const sampleDesign = designs[0]?.title ?? 'Design-1'
              setRawBatch(`${SAMPLE_CSV}${sampleDesign},Strain-A,false,2.1,g/L,titer,M9 glucose,HPLC,20,4.1,24\n${sampleDesign},Strain-A,false,2.3,g/L,titer,M9 glucose,HPLC,20,4.2,24\n${sampleDesign},Strain-A,false,2.0,g/L,titer,M9 glucose,HPLC,20,4.0,24`)
            }}
          >
            {t('experiments.loadSampleCsv')}
          </button>
        </div>
        <p className="hint">{t('experiments.batchImportHint')}</p>
        <textarea
          className="input mono"
          rows={5}
          placeholder="design,strain,is_control,measured,unit,metric,conditions,assay,substrate_consumed,od600,time_hours"
          value={rawBatch}
          onChange={(e) => setRawBatch(e.target.value)}
        />
        {preview && (
          <div className="col gap-sm">
            {preview.warnings.map((w, i) => (
              <p key={i} className="hint" style={{ color: 'var(--amber)' }}>{w}</p>
            ))}
            {preview.groups.map((g) => (
              <div key={g.key} className="lineage-node row wrap gap-sm">
                <b>{g.designTitle ?? g.strainLabel}</b>
                <span className="badge">{g.strainLabel}</span>
                <span className="badge accent">{t(`outcome.${g.suggestedOutcome}`)}</span>
                <span className="mono">{g.mean.toFixed(3)} ± {g.sd.toFixed(3)} (n={g.n})</span>
                {g.welch && <span className="badge mono">p={g.welch.pValue.toExponential(2)}</span>}
                {g.carbonYield !== undefined && <span className="hint">Y={g.carbonYield.toFixed(3)}</span>}
                {g.specificProductivity !== undefined && <span className="hint">q={g.specificProductivity.toFixed(4)}</span>}
              </div>
            ))}
            <div className="row wrap gap-sm">
              <button
                className="btn btn-primary btn-sm"
                disabled={importBusy || preview.records.length === 0}
                onClick={() => void handleImportBatch()}
              >
                {t('experiments.importMatchedRecords', { count: preview.records.length })}
              </button>
              {importStatus && <span className="hint">{importStatus}</span>}
            </div>
          </div>
        )}
      </section>

      {/* 3. DoE Matrix + 96-well CSV export */}
      <section className="card pad-lg col gap-md">
        <div className="card-head">
          <h2 className="card-title">{t('experiments.doeTitle')}</h2>
          <ExportButton
            name={exportName(snapshot.campaign, `doe-${doeMode}-96well.csv`)}
            contents={() => exportPlateMapCsv(matrix, { replicates })}
            label={t('experiments.exportPlateCsv')}
            csv
            disabled={!matrix.runs.length}
          />
        </div>
        <p className="hint">{matrix.notes}</p>
        <div className="row wrap gap-sm">
          <select className="input" value={doeMode} onChange={(e) => setDoeMode(e.target.value as typeof doeMode)}>
            <option value="single-factor">{t('experiments.doeMode.singleFactor')}</option>
            <option value="plackett-burman">{t('experiments.doeMode.plackettBurman')}</option>
            <option value="promoter-rbs">{t('experiments.doeMode.promoterRbs')}</option>
          </select>
          {doeMode === 'single-factor' && (
            <select className="input" value={doeDesignId} onChange={(e) => setDoeDesignId(e.target.value)}>
              {designs.map((d) => (
                <option key={d.id} value={d.id}>{d.title}</option>
              ))}
            </select>
          )}
          {doeMode === 'plackett-burman' && (
            <input className="input" value={pbFactorsRaw} onChange={(e) => setPbFactorsRaw(e.target.value)} />
          )}
          {doeMode === 'promoter-rbs' && (
            <>
              <input className="input" value={targetGene} onChange={(e) => setTargetGene(e.target.value)} />
              <input className="input" value={promotersRaw} onChange={(e) => setPromotersRaw(e.target.value)} />
              <input className="input" value={rbsRaw} onChange={(e) => setRbsRaw(e.target.value)} />
            </>
          )}
          <label className="row gap-xs hint">
            {t('experiments.replicatesCount')}
            <input
              className="input"
              type="number"
              min={1}
              max={12}
              style={{ width: 64 }}
              value={replicates}
              onChange={(e) => setReplicates(Math.max(1, Math.min(12, Number(e.target.value) || 3)))}
            />
          </label>
        </div>
        {matrix.runs.length > 0 && (
          <div className="col gap-sm">
            {matrix.runs.slice(0, 12).map((run) => (
              <div key={run.runNumber} className="lineage-node row wrap gap-sm">
                <span className="badge mono">#{run.runNumber}</span>
                <b>{run.label}</b>
                {run.isControl && <span className="badge accent">CTRL</span>}
                <span className="spacer" />
                <span className="hint mono">
                  {Object.entries(run.assignments)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(' · ')}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
