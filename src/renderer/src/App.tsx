import { useI18n } from './i18n'
import { useEffect, useState, type CSSProperties } from 'react'
import { useStore, type ViewKey } from './store/useStore'
import { useChatStore, CHAT_PANEL_MIN, CHAT_PANEL_MAX, clampChatWidth } from './store/useChatStore'
import { AiChatPanel } from './components/AiChatPanel'
import { Sidebar } from './views/Sidebar'
import { TopBar } from './views/TopBar'
import { Dashboard } from './views/Dashboard'
import { Campaigns } from './views/Campaigns'
import { ProjectStudies } from './views/ProjectStudies'
import { StudyForm } from './components/StudyForm'
import { projectIdOf } from '@shared/studyTree'
import { chatScopeForContext } from '@shared/chat'
import { LiteratureWorkspace } from './views/LiteratureWorkspace'
import { KnowledgeBase } from './views/KnowledgeBase'
import { StrainsPlasmidsView } from './views/StrainsPlasmidsView'
import { LiteratureResearch } from './views/LiteratureResearch'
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

const SIDEBAR_MIN = 180
const SIDEBAR_MAX = 420
const SIDEBAR_KEY = 'sidebar-width'

export default function App(): JSX.Element {
  const { t, setLocale } = useI18n()
  const {
    ready,
    view,
    init,
    settings,
    settingsThemePreview,
    error,
    clearError,
    loadingSnapshot,
    refreshSnapshot,
    snapshot,
    selectedId,
    selectedProjectId,
    selectedDesignId,
    openDesign
  } = useStore()
  const {
    open: chatOpen,
    width: chatWidth,
    toggleOpen: toggleChat,
    setWidth: saveChatWidth,
    unlockContext
  } = useChatStore()
  const [expandedWidth, setExpandedWidth] = useState(() => {
    const saved = Number(localStorage.getItem(SIDEBAR_KEY))
    return saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX ? saved : 216
  })
  const [compact, setCompact] = useState(() => localStorage.getItem('sidebar-compact') === 'true')
  const [resizing, setResizing] = useState(false)
  const [liveChatWidth, setLiveChatWidth] = useState(chatWidth)
  useEffect(() => {
    setLiveChatWidth(chatWidth)
  }, [chatWidth])
  const sidebarW = compact ? 80 : expandedWidth
  const chatW = chatOpen ? liveChatWidth : 0
  const fitWidth = (width: number) => Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width))
  const saveWidth = (width: number) => {
    const next = fitWidth(width)
    setExpandedWidth(next)
    localStorage.setItem(SIDEBAR_KEY, String(next))
  }
  const toggleSidebar = () => {
    localStorage.setItem('sidebar-compact', String(!compact))
    setCompact(!compact)
  }

  const chatScope = chatScopeForContext({ campaignId: selectedId, projectId: selectedProjectId })
  useEffect(() => {
    const locked = useChatStore.getState().lockedContext
    if (locked && chatScopeForContext(locked) !== chatScope) unlockContext()
  }, [chatScope, unlockContext])

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      const mod = navigatorPlatform() === 'darwin' ? event.metaKey : event.ctrlKey
      if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'j') {
        event.preventDefault()
        toggleChat()
      }
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [toggleChat])

  useEffect(() => {
    void init()
    document.body.classList.add(`platform-${navigatorPlatform()}`)
    const onError = (event: PromiseRejectionEvent) => {
      useStore.getState().reportError(event.reason)
    }
    window.addEventListener('unhandledrejection', onError)
    return () => window.removeEventListener('unhandledrejection', onError)
  }, [init])

  const theme = (view === 'settings' ? settingsThemePreview : null) ?? settings?.ui.theme
  useEffect(() => {
    if (!theme) return
    document.documentElement.setAttribute('data-theme', theme)
    void window.api.setNativeTheme(theme).catch(useStore.getState().reportError)
  }, [theme])

  // Restore the saved interface language once settings load. Unsaved changes
  // made in the Settings tab stay in effect until settings are saved again.
  useEffect(() => {
    if (settings?.ui.locale) setLocale(settings.ui.locale)
  }, [settings?.ui.locale])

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

  const appStyle = {
    gridTemplateColumns: chatOpen ? `${sidebarW}px minmax(0, 1fr) ${chatW}px` : `${sidebarW}px minmax(0, 1fr)`,
    gridTemplateAreas: chatOpen ? "'sidebar topbar topbar' 'sidebar main chat'" : "'sidebar topbar' 'sidebar main'",
    '--chat-w': `${chatW}px`
  } as CSSProperties

  return (
    <div className={`app${resizing ? ' is-resizing' : ''}`} style={appStyle}>
      <Sidebar compact={compact} onToggle={toggleSidebar} />
      <TopBar showProjectPicker={compact} />
      <main className="main">
        {error && (
          <div className="card row gap-sm" role="alert">
            <span>{error}</span>
            <button className="btn btn-sm" onClick={() => void refreshSnapshot()}>{t('common.retry')}</button>
            <button className="btn btn-sm btn-ghost" onClick={clearError}>{t('common.dismiss')}</button>
          </div>
        )}
        <div hidden={view !== 'literature'}><LiteratureWorkspace active={view === 'literature'} /></div>
        {view === 'studies' ? <ProjectStudies /> : view !== 'literature' && (loadingSnapshot ? (
          <div className="empty" role="status">{t('navigation.loadingProject')}</div>
        ) : (
          <div key={selectedId}>{renderView(view)}</div>
        ))}
      </main>
      {chatOpen && <AiChatPanel />}
      {chatOpen && (
        <div
          className="splitter splitter-chat"
          style={{ right: chatW }}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('chat.resizePanel')}
          aria-valuemin={CHAT_PANEL_MIN}
          aria-valuemax={CHAT_PANEL_MAX}
          aria-valuenow={liveChatWidth}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return
            event.currentTarget.setPointerCapture(event.pointerId)
            setResizing(true)
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              setLiveChatWidth(clampChatWidth(window.innerWidth - event.clientX))
            }
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              const next = clampChatWidth(window.innerWidth - event.clientX)
              setLiveChatWidth(next)
              saveChatWidth(next)
            }
          }}
          onLostPointerCapture={() => setResizing(false)}
          onKeyDown={(event) => {
            const widths: Record<string, number> = {
              ArrowLeft: liveChatWidth + 16,
              ArrowRight: liveChatWidth - 16,
              Home: CHAT_PANEL_MIN,
              End: CHAT_PANEL_MAX
            }
            if (!Object.hasOwn(widths, event.key)) return
            event.preventDefault()
            const next = clampChatWidth(widths[event.key])
            setLiveChatWidth(next)
            saveChatWidth(next)
          }}
        />
      )}
      {selected && !loadingSnapshot && (
        <DesignDrawer key={selected.id} design={selected} onClose={() => openDesign(null)} />
      )}
      <StudyEditor />
      {!compact && (
        <div
          className="splitter"
          style={{ left: sidebarW }}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('navigation.resizeSidebar')}
          aria-controls="research-sidebar"
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          aria-valuenow={expandedWidth}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return
            event.currentTarget.setPointerCapture(event.pointerId)
            setResizing(true)
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) setExpandedWidth(fitWidth(event.clientX))
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) saveWidth(event.clientX)
          }}
          onLostPointerCapture={() => setResizing(false)}
          onKeyDown={(event) => {
            const widths: Record<string, number> = {
              ArrowLeft: expandedWidth - 12, ArrowRight: expandedWidth + 12,
              Home: SIDEBAR_MIN, End: SIDEBAR_MAX
            }
            if (!Object.hasOwn(widths, event.key)) return
            event.preventDefault()
            saveWidth(widths[event.key])
          }}
        />
      )}
    </div>
  )
}

function StudyEditor(): JSX.Element | null {
  const { pendingEditor, projects, campaigns, closeEditor } = useStore()
  if (!pendingEditor || pendingEditor.kind === 'project') return null
  if (pendingEditor.kind === 'edit-study') {
    const study = campaigns.find((entry) => entry.id === pendingEditor.studyId)
    const project = study && projects.find((entry) => entry.id === projectIdOf(study))
    return study && project
      ? <StudyForm key={study.id} project={project} study={study} onClose={closeEditor} />
      : null
  }
  const project = projects.find((entry) => entry.id === pendingEditor.projectId)
  const parent = campaigns.find((study) =>
    study.id === pendingEditor.parentStudyId && projectIdOf(study) === pendingEditor.projectId
  )
  return project && (!pendingEditor.parentStudyId || parent)
    ? <StudyForm key={parent ? `new-${parent.id}` : `new-${project.id}`} project={project} parent={parent} onClose={closeEditor} />
    : null
}

function renderView(view: Exclude<ViewKey, 'literature' | 'studies'>): JSX.Element {
  switch (view) {
    case 'dashboard':
      return <Workbench />
    case 'monitor':
      return <Dashboard />
    case 'campaigns':
      return <Campaigns />
    case 'knowledge':
      return <KnowledgeBase />
    case 'strains-plasmids':
      return <StrainsPlasmidsView />
    case 'hosts':
      return <EngineeringPlanning key="hosts" stage="hosts" />
    case 'pathways':
      return <EngineeringPlanning key="pathways" stage="pathways" />
    case 'literature-research':
      return <LiteratureResearch />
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
