import { describe, expect, it, vi } from 'vitest'
import { createAppStore, REFERENCE_TASK } from '../src/renderer/src/store/useStore'
import { DEFAULT_SETTINGS, type Project } from '../src/shared/domain'
import type { HostOption } from '../src/shared/engineering'
import type { EngineEvent, PreloadBridge } from '../src/shared/ipc'
import type { MetabolicReference } from '../src/shared/metabolicReference'
import { campaign, deferred, design, snapshot } from './fixtures'

/** The project a study belongs to; a study's project is named after it when the study stands alone. */
function project(id = 'campaign1'): Project {
  return { id, createdAt: 1, updatedAt: 1, title: 'Test campaign', productTarget: 'Test product', folderPath: '' }
}

function setup() {
  let listener!: (event: EngineEvent) => void
  const unsubscribe = vi.fn()
  const api = {
    getSettings: vi.fn().mockResolvedValue(structuredClone(DEFAULT_SETTINGS)),
    listCampaigns: vi.fn().mockResolvedValue([campaign()]),
    getSnapshot: vi.fn().mockResolvedValue(snapshot()),
    lookupMetabolicReference: vi.fn(),
    suggestEngineeringOptions: vi.fn<PreloadBridge['suggestEngineeringOptions']>(),
    onEngineEvent: vi.fn((handler) => { listener = handler; return unsubscribe })
  }
  const store = createAppStore(() => api as unknown as PreloadBridge)
  return { store, api, unsubscribe, emit: (event: EngineEvent) => listener(event) }
}

describe('renderer synchronization', () => {
  it('invalidates project asset and knowledge lists independently of the selected study', async () => {
    const { store, emit } = setup()
    await store.getState().init()
    const before = store.getState().snapshot

    emit({ kind: 'project-assets-changed', projectId: 'another-project' })
    emit({ kind: 'project-assets-changed', projectId: 'campaign1' })
    emit({ kind: 'project-knowledge-changed', projectId: 'campaign1' })
    emit({ kind: 'shared-knowledge-changed' })

    expect(store.getState()).toMatchObject({
      projectAssetRevisions: { 'another-project': 1, campaign1: 1 },
      projectKnowledgeRevisions: { campaign1: 1 },
      sharedKnowledgeRevision: 1
    })
    expect(store.getState().snapshot).toBe(before)
    store.getState().dispose()
  })

  it('opens the original knowledge record and clears its selection when switching projects', async () => {
    const { store } = setup()
    store.getState().openKnowledgeSource('design', 'candidate')
    expect(store.getState()).toMatchObject({ view: 'designs', selectedDesignId: 'candidate', sourceRecordId: null })
    store.getState().openKnowledgeSource('literature', 'paper')
    expect(store.getState()).toMatchObject({ view: 'literature', selectedDesignId: null, sourceRecordId: 'paper' })
    store.getState().setView('literature')
    expect(store.getState().sourceRecordId).toBeNull()
    store.getState().openKnowledgeSource('result', 'run')
    expect(store.getState()).toMatchObject({ view: 'experiments', experimentSection: 'notebook', sourceRecordId: 'run' })
    store.getState().openExperiments('notebook')
    expect(store.getState().sourceRecordId).toBeNull()
    store.getState().openKnowledgeSource('roadmap', 'past-overview')
    expect(store.getState()).toMatchObject({ view: 'overview', sourceRecordId: 'past-overview' })
    store.getState().openKnowledgeSource('entry', 'lesson')
    expect(store.getState()).toMatchObject({ view: 'knowledge', knowledgeTab: 'entries', sourceRecordId: 'lesson', selectedDesignId: null })
    store.getState().selectKnowledgeTab('search')
    expect(store.getState()).toMatchObject({ view: 'knowledge', knowledgeTab: 'search', sourceRecordId: null })
    store.getState().setView('dashboard')
    store.getState().selectKnowledgeTab('entries')
    expect(store.getState()).toMatchObject({ view: 'knowledge', knowledgeTab: 'entries', sourceRecordId: null })
    store.getState().setView('dashboard')
    store.getState().setView('knowledge')
    expect(store.getState().knowledgeTab).toBe('search')
    store.getState().openKnowledgeSource('entry', 'lesson')
    await store.getState().selectCampaign('campaign1')
    expect(store.getState()).toMatchObject({ knowledgeTab: 'search', sourceRecordId: null })
  })

  it.each([true, false])('opens a project-owned knowledge hit when the project has studies (%s)', async (hasStudy) => {
    const { store, api } = setup()
    const target = project('target-project')
    const study = { ...campaign('target-study'), projectId: target.id }
    const targetSnapshot = { ...snapshot(study.id), campaign: study }
    await store.getState().init()
    store.setState({
      projects: [...store.getState().projects, target],
      campaigns: hasStudy ? [...store.getState().campaigns, study] : store.getState().campaigns
    })
    api.getSnapshot.mockClear().mockResolvedValue(targetSnapshot)

    await store.getState().openGlobalKnowledgeHit({
      recordId: 'entry', kind: 'knowledge', owner: { kind: 'project', id: target.id },
      campaignId: target.id, campaignTitle: target.title, title: 'Fixture entry', snippet: '', score: 1
    })

    expect(store.getState()).toMatchObject({
      selectedProjectId: target.id, selectedId: hasStudy ? study.id : null,
      view: 'knowledge', knowledgeTab: 'entries', sourceRecordId: 'entry'
    })
    if (hasStudy) expect(api.getSnapshot.mock.calls).toEqual([[study.id]])
    else expect(api.getSnapshot).not.toHaveBeenCalled()
  })

  it('switches to the project of a literature hit and opens the paper in its library', async () => {
    const { store, api } = setup()
    const target = project('target-project')
    const study = { ...campaign('target-study'), projectId: target.id }
    await store.getState().init()
    store.setState({ projects: [...store.getState().projects, target], campaigns: [...store.getState().campaigns, study] })
    api.getSnapshot.mockResolvedValue({ ...snapshot(study.id), campaign: study })

    await store.getState().openGlobalKnowledgeHit({
      recordId: 'paper', kind: 'literature', owner: { kind: 'project', id: target.id },
      campaignId: target.id, campaignTitle: target.title, title: 'Fixture paper', snippet: '', score: 1
    })

    expect(store.getState()).toMatchObject({
      selectedProjectId: target.id, selectedId: study.id, view: 'literature', sourceRecordId: 'paper'
    })
  })

  it('switches to a sibling study before focusing its record and opens shared hits independently', async () => {
    const { store, api } = setup()
    await store.getState().init()
    const sibling = { ...campaign('sibling'), projectId: 'campaign1' }
    store.setState({ campaigns: [...store.getState().campaigns, sibling] })
    api.getSnapshot.mockResolvedValue({ ...snapshot(sibling.id), campaign: sibling })

    store.getState().openKnowledgeSource('result', 'sibling-record', sibling.id)
    await vi.waitFor(() => expect(store.getState()).toMatchObject({
      selectedProjectId: 'campaign1', selectedId: sibling.id, view: 'experiments',
      sourceRecordId: 'sibling-record', experimentSection: 'notebook'
    }))

    await store.getState().openGlobalKnowledgeHit({
      recordId: 'shared-entry', kind: 'knowledge', owner: { kind: 'shared' },
      campaignId: '__shared__', campaignTitle: 'Lab knowledge', title: 'Fixture entry', snippet: '', score: 1
    })
    expect(store.getState()).toMatchObject({ view: 'knowledge', knowledgeTab: 'shared', sourceRecordId: 'shared-entry' })
  })

  it('initializes once and has one subscription under StrictMode', async () => {
    const { store, api, unsubscribe } = setup()
    await Promise.all([store.getState().init(), store.getState().init()])
    expect(api.onEngineEvent).toHaveBeenCalledTimes(1)
    expect(api.getSettings).toHaveBeenCalledTimes(1)
    store.getState().dispose()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('ignores late snapshots when switching campaigns quickly', async () => {
    const { store, api } = setup()
    const a = deferred<ReturnType<typeof snapshot>>()
    const b = deferred<ReturnType<typeof snapshot>>()
    api.getSnapshot.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    const first = store.getState().selectCampaign('a')
    const second = store.getState().selectCampaign('b')
    b.resolve(snapshot('b'))
    await second
    a.resolve(snapshot('a'))
    await first
    expect(store.getState().snapshot?.campaign.id).toBe('b')
    expect(store.getState().selectedId).toBe('b')
  })

  it('clears the previous campaign while loading and when deselected', async () => {
    const { store, api } = setup()
    await store.getState().init()
    const pending = deferred<ReturnType<typeof snapshot>>()
    api.getSnapshot.mockReturnValueOnce(pending.promise)
    const selecting = store.getState().selectCampaign('b')
    expect(store.getState().snapshot).toBeNull()
    await store.getState().selectCampaign(null)
    pending.resolve(snapshot('b'))
    await selecting
    expect(store.getState().snapshot).toBeNull()
  })

  it('replays events arriving during a snapshot refresh without duplicates', async () => {
    const { store, api, emit } = setup()
    await store.getState().init()
    const pending = deferred<ReturnType<typeof snapshot>>()
    api.getSnapshot.mockReturnValueOnce(pending.promise)
    const refresh = store.getState().refreshSnapshot()
    const item = design()
    emit({ kind: 'design-upsert', campaignId: 'campaign1', design: item })
    const snap = snapshot()
    snap.designs = [item]
    pending.resolve(snap)
    await refresh
    expect(store.getState().snapshot?.designs).toEqual([item])
  })

  it('keeps the current workspace and selection mounted during a background refresh', async () => {
    const { store, api } = setup()
    await store.getState().init()
    store.getState().openDesign('design1')
    const pending = deferred<ReturnType<typeof snapshot>>()
    api.getSnapshot.mockReturnValueOnce(pending.promise)
    const refresh = store.getState().refreshSnapshot()
    expect(store.getState().loadingSnapshot).toBe(false)
    expect(store.getState().snapshot?.campaign.id).toBe('campaign1')
    expect(store.getState().selectedDesignId).toBe('design1')
    pending.resolve(snapshot())
    await refresh
    expect(store.getState().selectedDesignId).toBe('design1')
  })

  it('keeps events received during initial loading', async () => {
    const { store, api, emit } = setup()
    const loading = deferred<ReturnType<typeof snapshot>>()
    api.getSnapshot.mockReturnValueOnce(loading.promise)
    const init = store.getState().init()
    emit({ kind: 'design-upsert', campaignId: 'campaign1', design: design() })
    loading.resolve(snapshot())
    await init
    expect(store.getState().snapshot?.designs).toHaveLength(1)
  })

  it('shows initialization errors and allows retrying', async () => {
    const { store, api } = setup()
    api.getSettings.mockRejectedValueOnce(new Error('Bridge unavailable'))
    await store.getState().init()
    expect(store.getState().error).toContain('Bridge unavailable')
    expect(store.getState().ready).toBe(false)
    await store.getState().init()
    expect(store.getState().ready).toBe(true)
    expect(store.getState().error).toBeNull()
  })

  it('updates campaign metadata across the list and selected snapshot', async () => {
    const { store, emit } = setup()
    await store.getState().init()
    const updated = { ...campaign(), title: 'New goal', status: 'running' as const }
    emit({ kind: 'campaign-upsert', campaignId: 'campaign1', campaign: updated })
    expect(store.getState().campaigns[0]).toEqual(updated)
    expect(store.getState().snapshot?.campaign).toEqual(updated)
  })

  it('tracks a pending suggestion for its project through navigation and counts only new options', async () => {
    const { store, api, emit } = setup()
    await store.getState().init()
    const existing: HostOption = { id: 'existing', host: { preset: 'ecoli' }, rationale: '', limitations: '', source: 'scientist' }
    const plan = { hosts: [existing], pathways: [] }
    // The plan is the project's: the engine announces it on the project, and each of its studies carries a copy.
    const projectId = 'campaign1'
    const planned = { ...project(projectId), engineering: plan }
    emit({ kind: 'project-upsert', project: planned })
    emit({ kind: 'campaign-upsert', campaignId: projectId, campaign: { ...campaign(), engineering: plan } })
    const response = deferred<Project>()
    api.suggestEngineeringOptions.mockReturnValueOnce(response.promise)
    const suggesting = store.getState().suggestOptions(projectId, 'hosts')
    expect(store.getState().planningSuggestions[projectId]?.hosts).toEqual({ status: 'running', startedAt: expect.any(Number) })
    await store.getState().suggestOptions(projectId, 'pathways')
    expect(api.suggestEngineeringOptions).toHaveBeenCalledExactlyOnceWith(projectId, 'hosts')

    store.getState().setView('pathways')
    api.getSnapshot.mockResolvedValueOnce(snapshot('other'))
    await store.getState().selectCampaign('other')
    expect(store.getState().planningSuggestions.other).toBeUndefined()
    response.resolve({
      ...planned,
      engineering: { ...plan, hosts: [...plan.hosts, { ...existing, id: 'new', source: 'model' }] }
    })
    await suggesting
    expect(store.getState().planningSuggestions[projectId]?.hosts).toEqual({ status: 'complete', addedIds: ['new'] })
    expect(store.getState().snapshot?.campaign.id).toBe('other')
  })

  it('leaves the plan of a project with a running study alone', async () => {
    const { store, api, emit } = setup()
    await store.getState().init()
    emit({ kind: 'campaign-upsert', campaignId: 'campaign1', campaign: { ...campaign(), status: 'running' } })
    await store.getState().suggestOptions('campaign1', 'hosts')
    expect(api.suggestEngineeringOptions).not.toHaveBeenCalled()
    expect(store.getState().planningSuggestions).toEqual({})
  })

  it('reads a project’s plan off its studies when the bridge lists no projects', async () => {
    const { store, api } = setup()
    const planned = campaign()
    planned.host = { preset: 'ecoli' }
    planned.engineering = { hosts: [], pathways: [] }
    api.listCampaigns.mockResolvedValue([planned])
    await store.getState().init()
    expect(store.getState().projects[0]).toMatchObject({
      id: planned.id, host: { preset: 'ecoli' }, engineering: { hosts: [], pathways: [] }
    })
  })

  it('records a failed suggestion and lets the project request another', async () => {
    const { store, api } = setup()
    await store.getState().init()
    api.suggestEngineeringOptions.mockRejectedValueOnce(new Error('Model unavailable'))
    await store.getState().suggestOptions('campaign1', 'hosts')
    expect(store.getState().planningSuggestions.campaign1?.hosts).toEqual({ status: 'failed', message: 'Model unavailable' })
    api.suggestEngineeringOptions.mockResolvedValueOnce(project())
    await store.getState().suggestOptions('campaign1', 'hosts')
    expect(api.suggestEngineeringOptions).toHaveBeenCalledTimes(2)
    expect(store.getState().planningSuggestions.campaign1?.hosts?.status).toBe('complete')
  })

  it('opens settings directly on the AI research assistant and storage tabs and closes any open design drawer', () => {
    const { store } = setup()
    store.getState().openDesign('design1')
    expect(store.getState().selectedDesignId).toBe('design1')
    store.getState().openSettings('assistant')
    expect(store.getState().view).toBe('settings')
    expect(store.getState().settingsTab).toBe('assistant')
    expect(store.getState().selectedDesignId).toBeNull()
    store.getState().openSettings('storage')
    expect(store.getState().view).toBe('settings')
    expect(store.getState().settingsTab).toBe('storage')
  })

  it('returns to the previous view and clears an unsaved theme preview when closing settings', () => {
    const { store } = setup()
    const { setView, openSettings, closeSettings, setSettingsThemePreview } = store.getState()
    setView('literature')
    setView('settings')
    setSettingsThemePreview('light')
    openSettings('appearance')
    expect(store.getState().settingsThemePreview).toBe('light')
    closeSettings()
    expect(store.getState().view).toBe('literature')
    expect(store.getState().settingsThemePreview).toBeNull()

    setView('knowledge')
    openSettings('storage')
    closeSettings()
    expect(store.getState().view).toBe('knowledge')
  })
})

describe('workspace tasks', () => {
  it('tracks an in-flight request across views and project changes and prevents duplicate starts', async () => {
    const { store, api, emit } = setup()
    await store.getState().init()
    const work = deferred<void>()
    const action = vi.fn(() => work.promise)
    const key = 'planning:campaign1'
    const task = { view: 'pathways', campaignId: 'campaign1', label: 'Loading options' } as const

    store.getState().setView('pathways')
    const running = store.getState().runWorkspaceTask(key, task, action)
    store.getState().setView('hosts')
    expect(store.getState().workspaceTasks.get(key)).toEqual({ ...task, status: 'running' })
    expect(await store.getState().runWorkspaceTask(key, { ...task, view: 'hosts' }, action)).toBe(false)
    expect(action).toHaveBeenCalledOnce()

    api.getSnapshot.mockResolvedValueOnce(snapshot('b'))
    await store.getState().selectCampaign('b')
    const updated = { ...campaign(), title: 'Updated project' }
    emit({ kind: 'campaign-upsert', campaignId: 'campaign1', campaign: updated })
    work.resolve()
    expect(await running).toBe(true)
    expect(store.getState().workspaceTasks.has(key)).toBe(false)
    expect(store.getState().campaigns[0]).toEqual(updated)
    expect(store.getState().snapshot?.campaign.id).toBe('b')
  })

  it('retains a background failure and clears it after a successful retry', async () => {
    const { store } = setup()
    const work = deferred<void>()
    const key = 'overview:campaign1'
    const task = { view: 'overview', campaignId: 'campaign1', label: 'Generating overview' } as const
    const running = store.getState().runWorkspaceTask(key, task, () => work.promise)

    store.getState().setView('log')
    work.reject(new Error("Error invoking remote method 'regenerateOverview': Error: Request failed"))
    expect(await running).toBe(false)
    store.getState().setView('overview')
    expect(store.getState().workspaceTasks.get(key)).toEqual({
      ...task, status: 'failed', message: 'Request failed'
    })
    expect(await store.getState().runWorkspaceTask(key, task, async () => {})).toBe(true)
    expect(store.getState().workspaceTasks.has(key)).toBe(false)
  })

  it('keeps the reference query and result when the lookup finishes on another view', async () => {
    const { store, api } = setup()
    const pending = deferred<MetabolicReference>()
    api.lookupMetabolicReference.mockReturnValueOnce(pending.promise)
    const result: MetabolicReference = { kind: 'pathway', id: 'record1', name: 'Reference record', url: '', reactions: [] }
    store.getState().setView('pathways')

    const running = store.getState().lookupReference(result.id)
    store.getState().setView('log')
    expect(store.getState().workspaceTasks.get(REFERENCE_TASK)?.status).toBe('running')
    expect(await store.getState().lookupReference('record2')).toBe(false)
    expect(api.lookupMetabolicReference).toHaveBeenCalledExactlyOnceWith(result.id)

    pending.resolve(result)
    expect(await running).toBe(true)
    store.getState().setView('pathways')
    expect(store.getState().referenceLookup).toEqual({ query: result.id, result })
    expect(store.getState().workspaceTasks.has(REFERENCE_TASK)).toBe(false)
  })

  it('applies live usage-updated events to the active snapshot', async () => {
    const { store, emit } = setup()
    await store.getState().init()
    const usage = {
      inputTokens: 1500,
      outputTokens: 350,
      cacheReadTokens: 800,
      cacheCreationTokens: 0,
      calls: 3,
      byAgent: {}
    }
    emit({ kind: 'usage-updated', campaignId: 'campaign1', usage })
    expect(store.getState().snapshot?.usage).toEqual(usage)
  })

  it('requests a sub-study under a chosen study and opens the strain and plasmid lists on a tab', () => {
    const { store } = setup()
    store.getState().requestCreateStudy('proj-1', 'study-a')
    expect(store.getState()).toMatchObject({
      view: 'dashboard',
      pendingEditor: { kind: 'new-study', projectId: 'proj-1', parentStudyId: 'study-a' }
    })
    store.getState().closeEditor()

    store.getState().requestCreateStudy('proj-1')
    expect(store.getState().pendingEditor).toEqual({ kind: 'new-study', projectId: 'proj-1' })
    store.getState().closeEditor()
    expect(store.getState().pendingEditor).toBeNull()

    store.getState().setView('studies')
    store.getState().requestEditStudy('study-a')
    expect(store.getState()).toMatchObject({
      view: 'studies',
      pendingEditor: { kind: 'edit-study', studyId: 'study-a' }
    })
    store.getState().closeEditor()

    store.getState().openKnowledgeSource('entry', 'lesson')
    store.getState().openAssets('plasmids')
    expect(store.getState()).toMatchObject({
      view: 'strains-plasmids', assetTab: 'plasmids', sourceRecordId: null, selectedDesignId: null
    })
    // Reopening without a tab returns to the one last used.
    store.getState().setView('dashboard')
    store.getState().openAssets()
    expect(store.getState()).toMatchObject({ view: 'strains-plasmids', assetTab: 'plasmids' })
    store.getState().openAssets('strains')
    expect(store.getState().assetTab).toBe('strains')
  })

  it('auto-selects a project study when switching to a study-scoped view after the first study arrives via campaign-upsert', async () => {
    const emptyProj = project('proj-empty')
    const newStudy = {
      ...campaign('study-first'),
      projectId: 'proj-empty',
      title: 'First Study',
      status: 'running' as const
    }
    const { store, api, emit } = setup()
    api.listCampaigns.mockResolvedValueOnce([])
    ;(api as Record<string, unknown>).listProjects = vi.fn().mockResolvedValueOnce([emptyProj])
    api.getSnapshot.mockImplementation(async (id: string) =>
      id === 'study-first' ? { ...snapshot('study-first'), campaign: newStudy } : null
    )

    await store.getState().init()
    expect(store.getState().selectedProjectId).toBe('proj-empty')
    expect(store.getState().selectedId).toBeNull()

    // AI assistant creates and starts the first study in proj-empty
    emit({ kind: 'campaign-upsert', campaignId: newStudy.id, campaign: newStudy })
    expect(store.getState().campaigns.map((c) => c.id)).toEqual(['study-first'])
    // Staying on Project Info keeps selectedId null so active workspace chat doesn't switch scope mid-stream
    expect(store.getState().selectedId).toBeNull()

    // Switching to Monitor automatically selects and loads the running study
    store.getState().setView('monitor')
    await vi.waitFor(() => {
      expect(store.getState().selectedId).toBe('study-first')
      expect(store.getState().snapshot?.campaign.id).toBe('study-first')
    })
    expect(api.getSnapshot).toHaveBeenCalledWith('study-first')
  })
})
