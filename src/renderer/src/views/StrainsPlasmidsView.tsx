import { useEffect, useId, useMemo, useState } from 'react'
import { useI18n, type Translate } from '../i18n'
import type { Campaign, CampaignSnapshot, Project, StrainDesign, StrainInstance } from '@shared/domain'
import { formatGenotypeSummary } from '@shared/strainLineage'
import { buildStudyTree, flattenStudyTree, indentedStudyLabel, studiesOfProject } from '@shared/studyTree'
import { projectAssetNotationLimits, type Plasmid, type PlasmidInput, type ProjectAssetSource, type ProjectStrain } from '@shared/projectAssets'
import { useStore, type AssetTab } from '../store/useStore'
import { useAiContext } from '../hooks/useAiContext'
import { AssetNotation, AssetNotationEditor } from '../components/AssetNotation'
import { Drawer } from '../components/Drawer'
import { Empty } from '../components/ui'
import { IconDna, IconEdit, IconPlus, IconTrash } from '../components/Icons'

/** Shown where a list column has nothing to show. */
const NONE = '—'
const TABS: readonly AssetTab[] = ['strains', 'plasmids']
const PLASMID_FIELDS = [
  { field: 'backbone', label: 'assets.backbone', placeholder: 'assets.backbonePlaceholder' },
  { field: 'selectionMarker', label: 'assets.selectionMarker', placeholder: 'assets.selectionMarkerPlaceholder' },
  { field: 'originOfReplication', label: 'assets.originOfReplication', placeholder: 'assets.originOfReplicationPlaceholder' }
] as const

type StudySource = Extract<ProjectAssetSource, { kind: 'study' }>

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

// Snapshots are only read here to name the design or strain record a citation points at.
const snapshotRequests = new Map<string, Promise<CampaignSnapshot | null>>()
function loadStudySnapshot(studyId: string): Promise<CampaignSnapshot | null> {
  let request = snapshotRequests.get(studyId)
  if (!request) {
    request = window.api.getSnapshot(studyId).catch(() => null).finally(() => snapshotRequests.delete(studyId))
    snapshotRequests.set(studyId, request)
  }
  return request
}

/** Snapshots of the given studies, filled in as each one loads. */
function useStudySnapshots(studyIds: readonly string[]): Map<string, CampaignSnapshot> {
  const [snapshots, setSnapshots] = useState<Map<string, CampaignSnapshot>>(() => new Map())
  const key = studyIds.join('\n')
  useEffect(() => {
    let cancelled = false
    for (const studyId of key ? key.split('\n') : []) {
      void loadStudySnapshot(studyId).then((snapshot) => {
        if (!cancelled && snapshot) setSnapshots((prev) => new Map(prev).set(studyId, snapshot))
      })
    }
    return () => {
      cancelled = true
    }
  }, [key])
  return snapshots
}

/** What a study citation points at inside its study: "design title · strain label". */
function citedRecordLabel(source: StudySource, snapshot?: CampaignSnapshot): string {
  if (!snapshot || (!source.designId && !source.strainId)) return ''
  const design = source.designId ? snapshot.designs.find(({ id }) => id === source.designId) : undefined
  const strain = source.strainId ? snapshot.strains?.find(({ id }) => id === source.strainId) : undefined
  return [design?.title, strain?.label].filter(Boolean).join(' · ')
}

export function StrainsPlasmidsView(): JSX.Element {
  const { t } = useI18n()
  const { projects, selectedProjectId } = useStore()
  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null
  if (!activeProject) {
    return (
      <div className="page">
        <Empty icon={<IconDna size={36} />} title={t('topBar.noResearchProjectsYet')} hint={t('projects.emptyProjectsHint')} />
      </div>
    )
  }
  return <ProjectAssetLists key={activeProject.id} project={activeProject} />
}

function ProjectAssetLists({ project }: { project: Project }): JSX.Element {
  const { t, number } = useI18n()
  const { campaigns, assetTab, openAssets, selectCampaign, setView } = useStore()
  const projectId = project.id
  const revision = useStore((state) => state.projectAssetRevisions[projectId])
  const projectStudies = useMemo(
    () => studiesOfProject(campaigns, projectId),
    [campaigns, projectId]
  )
  const [strains, setStrains] = useState<ProjectStrain[] | null>(null)
  const [plasmids, setPlasmids] = useState<Plasmid[] | null>(null)
  const [strainForm, setStrainForm] = useState<{ strain: ProjectStrain | null } | null>(null)
  const [plasmidForm, setPlasmidForm] = useState<{ plasmid: Plasmid | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A citation that names a design or a strain record needs its study loaded to be labelled.
  const citedStudyIds = useMemo(() => {
    const ids = new Set<string>()
    for (const { source } of [...(strains ?? []), ...(plasmids ?? [])]) {
      if (source.kind === 'study' && (source.designId || source.strainId)) ids.add(source.studyId)
    }
    return [...ids]
  }, [strains, plasmids])
  const snapshots = useStudySnapshots(citedStudyIds)

  useAiContext({ subView: assetTab })

  useEffect(() => {
    let cancelled = false
    void Promise.allSettled([window.api.listProjectStrains(projectId), window.api.listPlasmids(projectId)])
      .then(([nextStrains, nextPlasmids]) => {
        if (cancelled) return
        if (nextStrains.status === 'fulfilled') setStrains(nextStrains.value)
        if (nextPlasmids.status === 'fulfilled') setPlasmids(nextPlasmids.value)
        const failures = [nextStrains, nextPlasmids].filter((result) => result.status === 'rejected')
        setError(failures.map((failure) => messageOf(failure.reason)).join('\n') || null)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, revision])

  const remove = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const openStudy = async (studyId: string): Promise<void> => {
    await selectCampaign(studyId)
    setView('dashboard')
  }
  const sourceCell = (source: ProjectAssetSource): JSX.Element => (
    <AssetSourceCell source={source} studies={projectStudies} snapshots={snapshots} onOpenStudy={openStudy} />
  )
  const editButtons = (
    name: string,
    editLabel: string,
    onEdit: () => void,
    onDelete: () => void
  ): JSX.Element => (
    <div className="row gap-sm">
      <button
        type="button"
        className="btn btn-icon btn-ghost"
        title={editLabel}
        aria-label={`${editLabel} ${name}`}
        disabled={busy}
        onClick={onEdit}
      >
        <IconEdit size={14} />
      </button>
      <button
        type="button"
        className="btn btn-icon btn-ghost"
        title={t('projects.delete')}
        aria-label={`${t('projects.delete')} ${name}`}
        disabled={busy}
        onClick={onDelete}
      >
        <IconTrash size={14} />
      </button>
    </div>
  )
  const counts: Record<AssetTab, number | undefined> = { strains: strains?.length, plasmids: plasmids?.length }
  const add = () =>
    assetTab === 'strains' ? setStrainForm({ strain: null }) : setPlasmidForm({ plasmid: null })

  return (
    <div className="page col gap-lg">
      <header className="page-heading">
        <div>
          <div className="eyebrow">{project.title}</div>
          <h1>{t('navigation.strainsPlasmids')}</h1>
          <p className="muted">{t(assetTab === 'strains' ? 'assets.strainsHint' : 'assets.plasmidsHint')}</p>
        </div>
        <button type="button" className="btn btn-primary" disabled={counts[assetTab] === undefined} onClick={add}>
          <IconPlus size={15} />{' '}{t(assetTab === 'strains' ? 'assets.addStrain' : 'assets.addPlasmid')}
        </button>
      </header>

      <nav className="tabs asset-tabs" aria-label={t('navigation.strainsPlasmids')}>
        {TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            className={`tab${assetTab === tab ? ' active' : ''}`}
            aria-current={assetTab === tab ? 'page' : undefined}
            onClick={() => openAssets(tab)}
          >
            {t(tab === 'strains' ? 'assets.strains' : 'assets.plasmids')}
            {counts[tab] !== undefined && <span>{number(counts[tab]!)}</span>}
          </button>
        ))}
      </nav>

      {error && (
        <div className="form-error row gap-sm" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setError(null)}>
            {t('common.dismiss')}
          </button>
        </div>
      )}

      {assetTab === 'strains' && (strains === null ? null : strains.length === 0 ? (
        <Empty
          icon={<IconDna size={36} />}
          title={t('assets.noStrainsTitle')}
          hint={t('assets.noStrainsHint')}
          action={
            <button type="button" className="btn btn-primary" onClick={add}>{t('assets.addStrain')}</button>
          }
        />
      ) : (
        <div className="table-scroll">
          <table className="table asset-table">
            <thead>
              <tr>
                <th scope="col">{t('assets.name')}</th>
                <th scope="col">{t('assets.host')}</th>
                <th scope="col" className="asset-strain-genotype-column">{t('assets.genotype')}</th>
                <th scope="col">{t('assets.plasmidsCarried')}</th>
                <th scope="col">{t('assets.source')}</th>
                <th scope="col" className="asset-actions-column"><span className="visually-hidden">{t('projects.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {strains.map((strain) => {
                const carried = (plasmids ?? []).filter(({ id }) => strain.plasmidIds.includes(id))
                return (
                  <tr key={strain.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{strain.name}</div>
                      {strain.notes && <div className="faint asset-notes" title={strain.notes}>{strain.notes}</div>}
                    </td>
                    <td className="muted">{strain.host || <span className="faint">{NONE}</span>}</td>
                    <td>
                      {strain.genotype?.trim() ? (
                        <AssetNotation value={strain.genotype} label={t('assets.genotype')} name={strain.name} />
                      ) : (
                        <span className="asset-notation-empty">{t('assets.notRecorded')}</span>
                      )}
                    </td>
                    <td>
                      {carried.length ? (
                        <div className="row wrap" style={{ gap: 4 }}>
                          {carried.map((plasmid) => (
                            <span key={plasmid.id} className="intervention-tag">{plasmid.name}</span>
                          ))}
                        </div>
                      ) : (
                        <span className="faint">{NONE}</span>
                      )}
                    </td>
                    <td>{sourceCell(strain.source)}</td>
                    <td>
                      {editButtons(
                        strain.name,
                        t('assets.editStrain'),
                        () => setStrainForm({ strain }),
                        () => void remove(async () => {
                          if (confirm(t('assets.deleteStrainConfirm', { name: strain.name }))) {
                            await window.api.removeProjectStrain(projectId, strain.id)
                          }
                        })
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}

      {assetTab === 'plasmids' && (plasmids === null ? null : plasmids.length === 0 ? (
        <Empty
          icon={<IconDna size={36} />}
          title={t('assets.noPlasmidsTitle')}
          hint={t('assets.noPlasmidsHint')}
          action={
            <button type="button" className="btn btn-primary" onClick={add}>{t('assets.addPlasmid')}</button>
          }
        />
      ) : (
        <div className="table-scroll">
          <table className="table asset-table">
            <thead>
              <tr>
                <th scope="col">{t('assets.name')}</th>
                <th scope="col" className="asset-plasmid-construct-column">{t('assets.plasmidConstruct')}</th>
                <th scope="col">{t('assets.usedInStrains')}</th>
                <th scope="col">{t('assets.source')}</th>
                <th scope="col" className="asset-actions-column"><span className="visually-hidden">{t('projects.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {plasmids.map((plasmid) => {
                const carriers = (strains ?? []).filter(({ plasmidIds }) => plasmidIds.includes(plasmid.id))
                return (
                  <tr key={plasmid.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{plasmid.name}</div>
                      {plasmid.notes && <div className="faint asset-notes" title={plasmid.notes}>{plasmid.notes}</div>}
                    </td>
                    <td><PlasmidConstruct plasmid={plasmid} /></td>
                    <td>
                      {carriers.length ? (
                        <div className="row wrap" style={{ gap: 4 }}>
                          {carriers.map(({ id, name }) => (
                            <span key={id} className="intervention-tag">{name}</span>
                          ))}
                        </div>
                      ) : (
                        <span className="faint">{NONE}</span>
                      )}
                    </td>
                    <td>{sourceCell(plasmid.source)}</td>
                    <td>
                      {editButtons(
                        plasmid.name,
                        t('assets.editPlasmid'),
                        () => setPlasmidForm({ plasmid }),
                        () => void remove(async () => {
                          if (confirm(t('assets.deletePlasmidConfirm', { name: plasmid.name }))) {
                            await window.api.removePlasmid(projectId, plasmid.id)
                          }
                        })
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}

      {strainForm && (
        <StrainForm
          projectId={projectId}
          subtitle={t('projects.newStudySubtitle', { project: project.title })}
          strain={strainForm.strain}
          plasmids={plasmids ?? []}
          studies={projectStudies}
          onClose={() => setStrainForm(null)}
          onSaved={() => setStrainForm(null)}
        />
      )}
      {plasmidForm && (
        <PlasmidForm
          projectId={projectId}
          subtitle={t('projects.newStudySubtitle', { project: project.title })}
          plasmid={plasmidForm.plasmid}
          studies={projectStudies}
          onClose={() => setPlasmidForm(null)}
          onSaved={() => setPlasmidForm(null)}
        />
      )}
    </div>
  )
}

function PlasmidConstruct({ plasmid }: { plasmid: Plasmid }): JSX.Element {
  const { t } = useI18n()
  const fields = PLASMID_FIELDS.filter(({ field }) => plasmid[field]?.trim())
  const insert = plasmid.insert?.trim() ? plasmid.insert : undefined
  if (!fields.length && !insert) return <span className="asset-notation-empty">{t('assets.notRecorded')}</span>

  return (
    <div className="asset-construct">
      {fields.length > 0 && (
        <dl className="asset-construct-facts">
          {fields.map(({ field, label }) => (
            <div key={field}>
              <dt>{t(label)}</dt>
              <dd><code>{plasmid[field]}</code></dd>
            </div>
          ))}
        </dl>
      )}
      {insert && (
        <div className="asset-construct-insert">
          <span className="asset-construct-label">{t('assets.insert')}</span>
          <AssetNotation value={insert} label={t('assets.insert')} name={plasmid.name} />
        </div>
      )}
    </div>
  )
}

function AssetSourceCell({
  source,
  studies,
  snapshots,
  onOpenStudy
}: {
  source: ProjectAssetSource
  studies: Campaign[]
  snapshots: Map<string, CampaignSnapshot>
  onOpenStudy: (studyId: string) => Promise<void>
}): JSX.Element {
  const { t } = useI18n()
  if (source.kind === 'custom') {
    return (
      <div className="col asset-source" style={{ gap: 3 }}>
        <span className="badge">{t('assets.source.customBadge')}</span>
        <span className="muted">{source.origin}</span>
      </div>
    )
  }
  const study = studies.find(({ id }) => id === source.studyId)
  const detail = citedRecordLabel(source, snapshots.get(source.studyId))
  return (
    <div className="col asset-source" style={{ gap: 3 }}>
      <span className="badge accent">{t('assets.source.studyLabel')}</span>
      {study ? (
        <button type="button" className="text-button" title={t('projects.openStudy')} onClick={() => void onOpenStudy(study.id)}>
          {study.title}
        </button>
      ) : (
        <span className="badge warn">{t('assets.source.studyUnavailable')}</span>
      )}
      {detail && <span className="faint">{detail}</span>}
    </div>
  )
}

/**
 * Where a strain or plasmid came from: a study of this project (optionally one
 * of its designs, or for a strain one of its strain records), or a custom
 * origin. Picking a design or strain record hands it to the form to prefill.
 */
function AssetSourceFields({
  value,
  onChange,
  studies,
  allowStrainRecord,
  onPick
}: {
  value: ProjectAssetSource
  onChange: (next: ProjectAssetSource) => void
  studies: Campaign[]
  allowStrainRecord: boolean
  onPick: (design?: StrainDesign, strain?: StrainInstance) => void
}): JSX.Element {
  const { t } = useI18n()
  const groupId = useId()
  const studyId = value.kind === 'study' ? value.studyId : ''
  const snapshots = useStudySnapshots(studyId ? [studyId] : [])
  const snapshot = snapshots.get(studyId)
  // A study deleted after it was cited stays selectable so the record can still be edited.
  const citedStudyGone = !!studyId && !studies.some(({ id }) => id === studyId)
  const studyOptions = flattenStudyTree(buildStudyTree(studies))

  return (
    <>
      <div className="field">
        <label>{t('assets.source')}</label>
        <div className="row gap-md wrap">
          <label className="checkbox-row">
            <input
              type="radio"
              name={groupId}
              checked={value.kind === 'study'}
              onChange={() => onChange({ kind: 'study', studyId: '' })}
            />{' '}
            {t('assets.source.study')}
          </label>
          <label className="checkbox-row">
            <input
              type="radio"
              name={groupId}
              checked={value.kind === 'custom'}
              onChange={() => onChange({ kind: 'custom', origin: '' })}
            />{' '}
            {t('assets.source.custom')}
          </label>
        </div>
      </div>
      {value.kind === 'study' ? (
        <>
          <div className="field">
            <label htmlFor={`${groupId}-study`}>{t('assets.source.studyLabel')}</label>
            <select
              id={`${groupId}-study`}
              value={studyId}
              onChange={(e) => onChange({ kind: 'study', studyId: e.target.value })}
            >
              <option value="">{t('assets.source.chooseStudy')}</option>
              {citedStudyGone && (
                <option value={studyId} disabled>{t('assets.source.studyUnavailable')}</option>
              )}
              {studyOptions.map(({ study, depth }) => (
                <option key={study.id} value={study.id}>{indentedStudyLabel(study.title, depth)}</option>
              ))}
            </select>
          </div>
          {studyId && snapshot && (
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor={`${groupId}-design`}>{t('assets.source.designOptional')}</label>
                <select
                  id={`${groupId}-design`}
                  value={value.designId ?? ''}
                  onChange={(e) => {
                    const designId = e.target.value
                    onChange({ kind: 'study', studyId, designId: designId || undefined, ...(value.strainId ? { strainId: value.strainId } : {}) })
                    onPick(designId ? snapshot.designs.find(({ id }) => id === designId) : undefined)
                  }}
                >
                  <option value="">{t('common.notSpecified')}</option>
                  {snapshot.designs.map((design) => (
                    <option key={design.id} value={design.id}>{design.title}</option>
                  ))}
                </select>
                <span className="hint">{t('assets.source.designHint')}</span>
              </div>
              {allowStrainRecord && (
                <div className="field">
                  <label htmlFor={`${groupId}-strain`}>{t('assets.source.strainRecordOptional')}</label>
                  <select
                    id={`${groupId}-strain`}
                    value={value.strainId ?? ''}
                    onChange={(e) => {
                      const strainId = e.target.value
                      onChange({ kind: 'study', studyId, strainId: strainId || undefined, ...(value.designId ? { designId: value.designId } : {}) })
                      onPick(undefined, strainId ? snapshot.strains?.find(({ id }) => id === strainId) : undefined)
                    }}
                  >
                    <option value="">{t('common.notSpecified')}</option>
                    {(snapshot.strains ?? []).map((strain) => (
                      <option key={strain.id} value={strain.id}>{strain.label}</option>
                    ))}
                  </select>
                  <span className="hint">{t('assets.source.strainRecordHint')}</span>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="field">
          <label htmlFor={`${groupId}-origin`}>{t('assets.source.customOrigin')}</label>
          <input
            id={`${groupId}-origin`}
            value={value.origin}
            onChange={(e) => onChange({ kind: 'custom', origin: e.target.value })}
            placeholder={t('assets.source.customOriginPlaceholder')}
          />
        </div>
      )}
    </>
  )
}

/** The citation to store, without empty optional parts. */
function cleanSource(source: ProjectAssetSource): ProjectAssetSource {
  if (source.kind === 'custom') return { kind: 'custom', origin: source.origin.trim() }
  return {
    kind: 'study',
    studyId: source.studyId,
    ...(source.designId ? { designId: source.designId } : {}),
    ...(source.strainId ? { strainId: source.strainId } : {})
  }
}

function sourceProblem(source: ProjectAssetSource, t: Translate): string | null {
  if (source.kind === 'study') return source.studyId ? null : t('assets.source.studyRequired')
  return source.origin.trim() ? null : t('assets.source.originRequired')
}

function StrainForm({
  projectId,
  subtitle,
  strain,
  plasmids,
  studies,
  onClose,
  onSaved
}: {
  projectId: string
  /** Names the project a new record is added to. */
  subtitle: string
  /** The record being edited, or null to add one. */
  strain: ProjectStrain | null
  plasmids: Plasmid[]
  studies: Campaign[]
  onClose: () => void
  onSaved: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [name, setName] = useState(strain?.name ?? '')
  const [host, setHost] = useState(strain?.host ?? '')
  const [genotype, setGenotype] = useState(strain?.genotype ?? '')
  const [plasmidIds, setPlasmidIds] = useState<string[]>(strain?.plasmidIds ?? [])
  const [source, setSource] = useState<ProjectAssetSource>(strain?.source ?? { kind: 'custom', origin: '' })
  const [notes, setNotes] = useState(strain?.notes ?? '')
  const [saving, setSaving] = useState(false)
  // Set once Save is pressed, so a missing source is only pointed out then.
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = sourceProblem(source, t)
  const genotypeTooLong = genotype.length > projectAssetNotationLimits.genotype

  // Choosing what the study produced fills in the fields the scientist left empty.
  const applyPick = (design?: StrainDesign, record?: StrainInstance): void => {
    setName((current) => current.trim() ? current : record?.label ?? design?.title ?? current)
    setGenotype((current) => current.trim() ? current : record?.genotypeSummary ?? (design ? formatGenotypeSummary(design.interventions) : current))
    setHost((current) => current.trim() ? current : design?.chassis ?? current)
    setNotes((current) => current.trim() ? current : record?.notes ?? design?.summary ?? current)
  }

  const submit = async () => {
    if (saving) return
    setTried(true)
    if (!name.trim() || problem || genotypeTooLong) return
    setSaving(true)
    setError(null)
    try {
      await window.api.saveProjectStrain(
        projectId,
        { name: name.trim(), host, genotype, plasmidIds, source: cleanSource(source), notes },
        strain?.id ?? null
      )
      onSaved()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      title={t(strain ? 'assets.editStrain' : 'assets.newStrainTitle')}
      subtitle={strain ? undefined : subtitle}
      onClose={() => { if (!saving) onClose() }}
    >
      <form
        id="strain-editor"
        className="drawer-body col gap-md asset-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="grid grid-2">
          <div className="field">
            <label htmlFor="strain-name">{t('assets.name')}</label>
            <input
              id="strain-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('assets.strainNamePlaceholder')}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="strain-host">{t('assets.host')}</label>
            <input
              id="strain-host"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder={t('assets.hostPlaceholder')}
            />
          </div>
        </div>
        <div className="asset-genetics-editor">
          <AssetNotationEditor
            id="strain-genotype"
            label={t('assets.genotype')}
            value={genotype}
            onChange={setGenotype}
            limit={projectAssetNotationLimits.genotype}
            hint={t('assets.genotypeEditorHint')}
            placeholder={t('assets.genotypePlaceholder')}
          />
        </div>
        <AssetSourceFields
          value={source}
          onChange={setSource}
          studies={studies}
          allowStrainRecord
          onPick={applyPick}
        />
        <div className="field">
          <label>{t('assets.plasmidsCarried')}</label>
          {plasmids.length === 0 ? (
            <span className="hint">{t('assets.noPlasmidsYet')}</span>
          ) : (
            <div className="col" style={{ gap: 6 }}>
              {plasmids.map((plasmid) => (
                <label key={plasmid.id} className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={plasmidIds.includes(plasmid.id)}
                    onChange={(e) =>
                      setPlasmidIds((current) =>
                        e.target.checked ? [...current, plasmid.id] : current.filter((id) => id !== plasmid.id)
                      )
                    }
                  />{' '}
                  {plasmid.name}
                  {plasmid.selectionMarker ? ` (${plasmid.selectionMarker})` : ''}
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="strain-notes">{t('assets.notes')}</label>
          <textarea id="strain-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        {(error || (tried && problem)) && <div className="form-error" role="alert">{error ?? problem}</div>}
      </form>
      <div className="drawer-footer">
        <span className="spacer" />
        <button type="button" className="btn" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
        <button
          type="submit"
          form="strain-editor"
          className="btn btn-primary"
          disabled={saving || !name.trim() || genotypeTooLong}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </Drawer>
  )
}

function PlasmidForm({
  projectId,
  subtitle,
  plasmid,
  studies,
  onClose,
  onSaved
}: {
  projectId: string
  /** Names the project a new record is added to. */
  subtitle: string
  /** The record being edited, or null to add one. */
  plasmid: Plasmid | null
  studies: Campaign[]
  onClose: () => void
  onSaved: () => void
}): JSX.Element {
  const { t } = useI18n()
  const [input, setInput] = useState<PlasmidInput>(
    plasmid
      ? {
          name: plasmid.name,
          backbone: plasmid.backbone,
          selectionMarker: plasmid.selectionMarker,
          originOfReplication: plasmid.originOfReplication,
          insert: plasmid.insert,
          source: plasmid.source,
          notes: plasmid.notes
        }
      : { name: '', source: { kind: 'custom', origin: '' } }
  )
  const [saving, setSaving] = useState(false)
  // Set once Save is pressed, so a missing source is only pointed out then.
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = sourceProblem(input.source, t)
  const insertTooLong = (input.insert?.length ?? 0) > projectAssetNotationLimits.insert
  const set = (field: keyof Omit<PlasmidInput, 'source' | 'name'>, value: string) =>
    setInput((current) => ({ ...current, [field]: value }))
  const optional = (value: string | undefined): string | undefined => value || undefined

  const applyPick = (design?: StrainDesign): void => {
    setInput((current) =>
      design
        ? {
            ...current,
            name: current.name.trim() ? current.name : design.title,
            insert: current.insert?.trim() ? current.insert : design.interventions.map((iv) => [iv.type, iv.targets.join(', ')].join(' ')).join('; '),
            notes: current.notes?.trim() ? current.notes : design.summary
          }
        : current
    )
  }

  const submit = async () => {
    if (saving) return
    setTried(true)
    if (!input.name.trim() || problem || insertTooLong) return
    setSaving(true)
    setError(null)
    try {
      await window.api.savePlasmid(
        projectId,
        {
          name: input.name.trim(),
          backbone: optional(input.backbone),
          selectionMarker: optional(input.selectionMarker),
          originOfReplication: optional(input.originOfReplication),
          insert: optional(input.insert),
          source: cleanSource(input.source),
          notes: optional(input.notes)
        },
        plasmid?.id ?? null
      )
      onSaved()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Drawer
      title={t(plasmid ? 'assets.editPlasmid' : 'assets.newPlasmidTitle')}
      subtitle={plasmid ? undefined : subtitle}
      onClose={() => { if (!saving) onClose() }}
    >
      <form
        id="plasmid-editor"
        className="drawer-body col gap-md asset-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="field">
          <label htmlFor="plasmid-name">{t('assets.name')}</label>
          <input
            id="plasmid-name"
            value={input.name}
            onChange={(e) => setInput((current) => ({ ...current, name: e.target.value }))}
            placeholder={t('assets.plasmidNamePlaceholder')}
            required
          />
        </div>
        <section className="asset-genetics-editor" aria-labelledby="plasmid-construct-heading">
          <h3 id="plasmid-construct-heading">{t('assets.plasmidConstruct')}</h3>
          <div className="grid grid-3">
            {PLASMID_FIELDS.map(({ field, label, placeholder }) => (
              <div className="field" key={field}>
                <label htmlFor={`plasmid-${field}`}>{t(label)}</label>
                <input
                  id={`plasmid-${field}`}
                  className="mono"
                  value={input[field] ?? ''}
                  onChange={(event) => set(field, event.target.value)}
                  placeholder={t(placeholder)}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>
            ))}
          </div>
          <AssetNotationEditor
            id="plasmid-insert"
            label={t('assets.insert')}
            value={input.insert ?? ''}
            onChange={(value) => set('insert', value)}
            limit={projectAssetNotationLimits.insert}
            hint={t('assets.insertEditorHint')}
          />
        </section>
        <AssetSourceFields value={input.source} onChange={(source) => setInput((current) => ({ ...current, source }))} studies={studies} allowStrainRecord={false} onPick={applyPick} />
        <div className="field">
          <label htmlFor="plasmid-notes">{t('assets.notes')}</label>
          <textarea id="plasmid-notes" rows={3} value={input.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
        </div>
        {(error || (tried && problem)) && <div className="form-error" role="alert">{error ?? problem}</div>}
      </form>
      <div className="drawer-footer">
        <span className="spacer" />
        <button type="button" className="btn" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
        <button
          type="submit"
          form="plasmid-editor"
          className="btn btn-primary"
          disabled={saving || !input.name.trim() || insertTooLong}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </Drawer>
  )
}
