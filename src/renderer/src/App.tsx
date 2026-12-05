import { useI18n, type MessageKey } from './i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore, type ViewKey } from './store/useStore'
import {
  IconCampaigns,
  IconDashboard,
  IconExpert,
  IconExperiment,
  IconGraph,
  IconLog,
  IconOverview,
  IconBeaker,
  IconTournament
} from './components/Icons'
import { Sidebar } from './views/Sidebar'
import { TopBar } from './views/TopBar'
import { Dashboard } from './views/Dashboard'
import { Campaigns } from './views/Campaigns'
import { EngineeringPlanning } from './views/EngineeringPlanning'
import { Workbench } from './views/Workbench'
import { DesignsExplorer, DesignDrawer } from './views/DesignsExplorer'
import { TournamentView } from './views/TournamentView'
import { ProximityView } from './views/ProximityView'
import { ResearchOverview } from './views/ResearchOverview'
import { ExperimentsView } from './views/ExperimentsView'
import { ExpertView } from './views/ExpertView'
import { ActivityLog } from './views/ActivityLog'
import { Settings } from './views/Settings'

export const NAV: {
  key: ViewKey
  label: MessageKey
  group: MessageKey
  icon: (p: { size?: number }) => JSX.Element
}[] = [
  { key: 'dashboard', label: 'common.researchWorkbench', group: 'navigation.labWorkflow', icon: IconDashboard },
  { key: 'campaigns', label: 'common.researchProjects', group: 'navigation.labWorkflow', icon: IconCampaigns },
  { key: 'hosts', label: 'common.hostSelection', group: 'navigation.labWorkflow', icon: IconBeaker },
  { key: 'pathways', label: 'common.metabolicPathways', group: 'navigation.labWorkflow', icon: IconGraph },
  { key: 'designs', label: 'common.metabolicTargets', group: 'navigation.labWorkflow', icon: IconBeaker },
  {
    key: 'experiments',
    label: 'common.experimentsResults',
    group: 'navigation.labWorkflow',
    icon: IconExperiment
  },
  { key: 'overview', label: 'common.engineeringRoadmap', group: 'navigation.labWorkflow', icon: IconOverview },
  { key: 'expert', label: 'common.scientistInput', group: 'navigation.labWorkflow', icon: IconExpert },
  { key: 'monitor', label: 'navigation.researchMonitor', group: 'navigation.researchDetails', icon: IconDashboard },
  { key: 'tournament', label: 'navigation.aiComparisons', group: 'navigation.researchDetails', icon: IconTournament },
  { key: 'proximity', label: 'navigation.strategyMap', group: 'navigation.researchDetails', icon: IconGraph },
  { key: 'log', label: 'common.activityLog', group: 'navigation.researchDetails', icon: IconLog }
]

const SIDEBAR_MIN = 180
const SIDEBAR_MAX = 420
const SIDEBAR_KEY = 'sidebar-width'

export default function App(): JSX.Element {
  const { t } = useI18n()
  const {
    ready,
    view,
    init,
    settings,
    error,
    clearError,
    loadingSnapshot,
    refreshSnapshot,
    snapshot,
    selectedId,
    selectedDesignId,
    openDesign
  } = useStore()
  const { width: sidebarW, startResize, resizing } = useSidebarWidth()

  useEffect(() => {
    void init()
    document.body.classList.add(`platform-${navigatorPlatform()}`)
    const onError = (event: PromiseRejectionEvent) => {
      useStore.getState().reportError(event.reason)
    }
    window.addEventListener('unhandledrejection', onError)
    return () => window.removeEventListener('unhandledrejection', onError)
  }, [init])

  // Apply the selected colour theme to the document root.
  useEffect(() => {
    const theme = settings?.ui.theme ?? 'dark'
    document.documentElement.setAttribute('data-theme', theme)
  }, [settings?.ui.theme])

  if (!ready) {
    return (
      <div className="app" style={{ gridTemplateColumns: '1fr', gridTemplateAreas: '"main"' }}>
        <div className="empty" style={{ height: '100vh' }}>
          {error ? (
            <div className="col gap-sm" role="alert">
              <p>{t('navigation.loadError', { error })}</p>
              <button className="btn btn-primary" onClick={() => void init()}>{t('common.retry')}</button>
            </div>
          ) : (
            t('navigation.loadingStrainCoScientist')
          )}
        </div>
      </div>
    )
  }

  const selected = snapshot?.designs.find((d) => d.id === selectedDesignId)

  return (
    <div className="app" style={{ gridTemplateColumns: `${sidebarW}px 1fr` }}>
      <Sidebar />
      <TopBar />
      <main className="main">
        {error && (
          <div className="card row gap-sm" role="alert">
            <span>{error}</span>
            <button className="btn btn-sm" onClick={() => void refreshSnapshot()}>{t('common.retry')}</button>
            <button className="btn btn-sm btn-ghost" onClick={clearError}>{t('common.dismiss')}</button>
          </div>
        )}
        {loadingSnapshot ? (
          <div className="empty" role="status">{t('navigation.loadingProject')}</div>
        ) : (
          <div key={selectedId}>{renderView(view)}</div>
        )}
      </main>
      {selected && !loadingSnapshot && (
        <DesignDrawer key={selected.id} design={selected} onClose={() => openDesign(null)} />
      )}
      <div
        className={`splitter${resizing ? ' dragging' : ''}`}
        style={{ left: sidebarW }}
        onPointerDown={startResize}
        role="separator"
        aria-orientation="vertical"
        aria-label={t('navigation.resizeSidebar')}
      />
    </div>
  )
}

/** Persisted, drag-resizable sidebar width. */
function useSidebarWidth(): {
  width: number
  resizing: boolean
  startResize: (e: React.PointerEvent) => void
} {
  const [width, setWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem(SIDEBAR_KEY))
    return saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX ? saved : 216
  })
  const [resizing, setResizing] = useState(false)
  const frame = useRef<number | null>(null)

  const startResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    setResizing(true)
    document.body.classList.add('is-resizing')

    const onMove = (ev: PointerEvent) => {
      if (frame.current != null) return
      frame.current = requestAnimationFrame(() => {
        frame.current = null
        const next = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, ev.clientX))
        setWidth(next)
      })
    }
    const onUp = () => {
      setResizing(false)
      document.body.classList.remove('is-resizing')
      if (frame.current != null) {
        cancelAnimationFrame(frame.current)
        frame.current = null
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setWidth((w) => {
        localStorage.setItem(SIDEBAR_KEY, String(w))
        return w
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [])

  return { width, resizing, startResize }
}

function renderView(view: ViewKey): JSX.Element {
  switch (view) {
    case 'dashboard':
      return <Workbench />
    case 'monitor':
      return <Dashboard />
    case 'campaigns':
      return <Campaigns />
    case 'hosts':
      return <EngineeringPlanning key="hosts" stage="hosts" />
    case 'pathways':
      return <EngineeringPlanning key="pathways" stage="pathways" />
    case 'designs':
      return <DesignsExplorer />
    case 'tournament':
      return <TournamentView />
    case 'proximity':
      return <ProximityView />
    case 'overview':
      return <ResearchOverview />
    case 'experiments':
      return <ExperimentsView />
    case 'expert':
      return <ExpertView />
    case 'log':
      return <ActivityLog />
    case 'settings':
      return <Settings />
  }
}

function navigatorPlatform(): string {
  return navigator.userAgent.includes('Mac') ? 'darwin' : 'other'
}
