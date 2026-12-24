import { useEffect, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { studyAncestorIds, studiesOfProject, visibleStudyTreeRows } from '@shared/studyTree'
import { useI18n } from '../i18n'
import { useStore, type ViewKey } from '../store/useStore'
import {
  destinations,
  projectNavigation,
  projectStudiesDestination,
  studyAnalysisNavigation,
  studyWorkflowNavigation,
  type Destination
} from '../navigation'
import { computeSidebarIndicators } from '../sidebarStatus'
import { ProjectPicker } from '../components/ProjectPicker'
import { BrandLogo } from '../components/BrandLogo'
import { IconChevron, IconPlus, IconSettings, IconSidePanel } from '../components/Icons'

const ANALYSIS_OPEN_KEY = 'sidebar-analysis-open'
const STUDY_COLLAPSED_KEY = 'sidebar-studies-collapsed'

/** Studies whose sub-studies were folded away, restored from the previous session. */
function readCollapsedStudies(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STUDY_COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

export function Sidebar({ compact, onToggle }: { compact: boolean; onToggle: () => void }): JSX.Element {
  const { t, number } = useI18n()
  const [tip, setTip] = useState<{ key: ViewKey; position: CSSProperties } | null>(null)
  const [analysisOpen, setAnalysisOpen] = useState(() => localStorage.getItem(ANALYSIS_OPEN_KEY) === 'true')

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTip(null)
    }
    const reset = () => setTip(null)
    window.addEventListener('keydown', dismiss)
    window.addEventListener('resize', reset)
    return () => {
      window.removeEventListener('keydown', dismiss)
      window.removeEventListener('resize', reset)
    }
  }, [])

  const {
    view,
    setView,
    snapshot,
    openDesign,
    projects,
    selectedProjectId,
    campaigns,
    selectedId,
    selectCampaign,
    requestCreateStudy,
    workspaceTasks,
    planningSuggestions
  } = useStore()

  // Auto-expand Analysis group when navigating directly to one of its views.
  const inAnalysisView = studyAnalysisNavigation.some((item) => item.key === view)
  useEffect(() => {
    if (inAnalysisView && !analysisOpen) {
      setAnalysisOpen(true)
    }
  }, [inAnalysisView, analysisOpen])

  const toggleAnalysis = () => {
    const next = !analysisOpen
    setAnalysisOpen(next)
    localStorage.setItem(ANALYSIS_OPEN_KEY, String(next))
  }

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null
  const projectStudies = activeProject ? studiesOfProject(campaigns, activeProject.id) : []

  // Sub-studies fold away under their parent, and the folded set survives restarts.
  const [collapsedStudies, setCollapsedStudies] = useState<Set<string>>(readCollapsedStudies)
  useEffect(() => {
    localStorage.setItem(STUDY_COLLAPSED_KEY, JSON.stringify([...collapsedStudies]))
  }, [collapsedStudies])
  // Keep the active study in view: its ancestors are never left folded.
  useEffect(() => {
    const selected = selectedId ? campaigns.find((study) => study.id === selectedId) : undefined
    if (!selected) return
    const ancestors = studyAncestorIds(selected, campaigns)
    setCollapsedStudies((prev) =>
      ancestors.some((id) => prev.has(id)) ? new Set([...prev].filter((id) => !ancestors.includes(id))) : prev
    )
  }, [selectedId, campaigns])
  const studyRows = visibleStudyTreeRows(projectStudies, collapsedStudies)
  const toggleStudy = (studyId: string) =>
    setCollapsedStudies((prev) => {
      const next = new Set(prev)
      if (next.has(studyId)) next.delete(studyId)
      else next.add(studyId)
      return next
    })

  const counts: Partial<Record<ViewKey, number>> = {
    designs: snapshot?.designs.filter((d) => d.status !== 'rejected').length,
    tournament: snapshot?.matches.length,
    experiments: snapshot?.results?.length,
    log: snapshot?.events.length
  }

  const { running: activity, attention, runningCount } = computeSidebarIndicators({
    campaigns,
    projects,
    snapshot,
    workspaceTasks,
    planningSuggestions,
    t
  })

  const analysisRunning = studyAnalysisNavigation.some((item) => activity.has(item.key))
  const analysisAttention = !analysisRunning && studyAnalysisNavigation.some((item) => attention.has(item.key))

  const purpose = (key: ViewKey) => t(`sidebar.purpose.${key}`)
  const showTip = (key: ViewKey, button: HTMLButtonElement) => {
    const buttonRect = button.getBoundingClientRect()
    const sidebar = button.closest('.sidebar')
    if (!sidebar) return
    const left = sidebar.getBoundingClientRect().right + 6
    const position = buttonRect.top < window.innerHeight / 2
      ? { left, top: buttonRect.top }
      : { left, bottom: window.innerHeight - buttonRect.bottom }
    setTip({ key, position })
  }
  const tipProps = (key: ViewKey) => ({
    'aria-description': [purpose(key), ...(activity.get(key) ?? []), ...(attention.get(key) ?? [])].join(' '),
    onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType !== 'touch') showTip(key, event.currentTarget)
    },
    onPointerLeave: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (!event.currentTarget.matches(':focus-visible')) setTip(null)
    },
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(':focus-visible')) showTip(key, event.currentTarget)
    },
    onBlur: () => setTip(null)
  })

  const navigate = (next: ViewKey) => {
    setTip(null)
    openDesign(null)
    setView(next)
  }

  const selectStudy = async (studyId: string) => {
    setTip(null)
    openDesign(null)
    await selectCampaign(studyId)
    if (view === 'campaigns' || view === 'studies') setView('dashboard')
  }

  const toggleLabel = t(compact ? 'navigation.expandSidebar' : 'navigation.collapseSidebar')
  const taskSummary = t('sidebar.runningTasks', { count: runningCount })

  const tipLabel = tip?.key === 'settings' ? 'common.settings'
    : destinations.find((item) => item.key === tip?.key)?.label

  const settingsRunning = activity.has('settings')
  const settingsAttention = attention.has('settings')

  const renderNavItem = ({ key, label, icon: Icon }: Destination) => {
    const name = t(label)
    const count = counts[key]
    const isRunning = activity.has(key)
    const needsAttention = !isRunning && attention.has(key)
    const details = count ? `${name} (${number(count)})` : name
    return (
      <button
        key={key}
        type="button"
        className="nav-item"
        aria-current={view === key ? 'page' : undefined}
        aria-label={details}
        {...tipProps(key)}
        onClick={() => navigate(key)}
      >
        <span className="nav-symbol">
          <Icon size={17} />
          {compact && isRunning && <span className="nav-spinner nav-symbol-indicator" aria-hidden="true" />}
          {compact && needsAttention && <span className="nav-attention nav-symbol-indicator" aria-hidden="true" />}
        </span>
        {!compact && <>
          <span className="nav-label">{name}</span>
          {(!!count || isRunning || needsAttention) && (
            <span className="nav-trailing">
              {!!count && <span className="nav-count">{number(count)}</span>}
              {isRunning && <span className="nav-spinner" aria-hidden="true" />}
              {needsAttention && <span className="nav-attention" aria-hidden="true" />}
            </span>
          )}
        </>}
      </button>
    )
  }

  return (
    <aside id="research-sidebar" className={`sidebar${compact ? ' compact' : ''}`}>
      <div className="brand" title="StrainForge AI（菌构 AI）— AI Co-Scientist for Rational Strain Engineering">
        <div className="brand-mark"><BrandLogo size={31} /></div>
        {!compact && <span className="brand-title">StrainForge AI</span>}
      </div>

      {/* 1. Top-level Project Switcher & Folder Actions */}
      {!compact && <ProjectPicker />}

      <nav className="nav" aria-label={t('navigation.mainNavigation')} onScroll={() => setTip(null)}>
        {/* 2. Project-level shared modules (Project Hub, Shared Literature, Shared Knowledge) */}
        <div className="nav-group" role="group" aria-label={t('navigation.projectSection')}>
          {!compact && <div className="nav-section" aria-hidden="true">{t('navigation.projectAssets')}</div>}
          {projectNavigation.map(renderNavItem)}
        </div>

        {/* 3. Studies inside the Active Project */}
        <div className="nav-group nav-studies" role="group" aria-label={t('sidebar.studies')}>
          {!compact && (
            <div className="nav-section nav-section-with-action">
              <span>{t('sidebar.studies')}</span>
              <span className="nav-section-line" aria-hidden="true" />
              {activeProject && <button
                type="button"
                className="sidebar-mini-btn"
                onClick={() => requestCreateStudy(activeProject.id)}
                title={t('projects.newStudy')}
                aria-label={t('projects.newStudy')}
              >
                <IconPlus size={13} />
              </button>}
            </div>
          )}
          {renderNavItem(projectStudiesDestination)}
          {!compact && activeProject && (projectStudies.length === 0 ? (
              <button
                type="button"
                className="nav-study-empty"
                onClick={() => requestCreateStudy(activeProject.id)}
              >
                <IconPlus size={13} />
                <span>{t('projects.createFirstStudy')}</span>
              </button>
            ) : (
              <div className="study-list">
                {studyRows.map(({ study, depth, hasChildren }) => {
                  const active = study.id === selectedId
                  const running = study.status === 'running'
                  const collapsed = collapsedStudies.has(study.id)
                  const foldLabel = t(collapsed ? 'projects.expandSubStudies' : 'projects.collapseSubStudies', { study: study.title })
                  return (
                    <div key={study.id} className="study-row" style={{ paddingLeft: depth * 12 }}>
                      {hasChildren ? (
                        <button
                          type="button"
                          className="study-toggle"
                          aria-expanded={!collapsed}
                          aria-label={foldLabel}
                          title={foldLabel}
                          onClick={() => toggleStudy(study.id)}
                        >
                          <IconChevron size={12} className={`nav-chevron${collapsed ? '' : ' is-open'}`} />
                        </button>
                      ) : (
                        <span className="study-toggle-space" aria-hidden="true" />
                      )}
                      <button
                        type="button"
                        className={`study-item${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        title={study.title}
                        onClick={() => void selectStudy(study.id)}
                      >
                        {running ? (
                          <span className="nav-spinner study-spinner" aria-hidden="true" />
                        ) : (
                          <span className={`study-dot status-${study.status}`} aria-hidden="true" />
                        )}
                        <span className="study-item-title">{study.title}</span>
                      </button>
                    </div>
                  )
                })}
              </div>
          ))}
        </div>

        {/* 4. Current Study DBTL Workflow */}
        <div className="nav-group" role="group" aria-label={t('navigation.labWorkflow')}>
          {!compact && <div className="nav-section" aria-hidden="true">{t('navigation.labWorkflow')}</div>}
          {studyWorkflowNavigation.map(renderNavItem)}
        </div>

        {/* 5. Collapsible Analysis & Monitoring */}
        <div className="nav-group" role="group" aria-label={t('navigation.analysis')}>
          {!compact ? (
            <>
              <button
                type="button"
                className="nav-section-toggle"
                aria-expanded={analysisOpen}
                onClick={toggleAnalysis}
              >
                <IconChevron size={12} className={`nav-chevron${analysisOpen ? ' is-open' : ''}`} />
                <span>{t('navigation.analysis')}</span>
                <span className="nav-section-line" aria-hidden="true" />
                {!analysisOpen && analysisRunning && <span className="nav-spinner" aria-hidden="true" />}
                {!analysisOpen && analysisAttention && <span className="nav-attention" aria-hidden="true" />}
              </button>
              {analysisOpen && studyAnalysisNavigation.map(renderNavItem)}
            </>
          ) : (
            studyAnalysisNavigation.map(renderNavItem)
          )}
        </div>
      </nav>

      <footer className="sidebar-footer">
        <div className="sidebar-activity" role="status" title={runningCount ? taskSummary : undefined}>
          {runningCount > 0 && <>
            <span className="nav-spinner" aria-hidden="true" />
            {compact && <span aria-hidden="true">{number(runningCount)}</span>}
            <span className={compact ? 'visually-hidden' : undefined}>{taskSummary}</span>
          </>}
        </div>
        <div className="sidebar-actions">
          <button
            type="button"
            className="nav-item"
            aria-current={view === 'settings' ? 'page' : undefined}
            aria-label={t('common.settings')}
            {...tipProps('settings')}
            onClick={() => navigate('settings')}
          >
            <span className="nav-symbol">
              <IconSettings size={17} />
              {compact && settingsRunning && <span className="nav-spinner nav-symbol-indicator" aria-hidden="true" />}
              {compact && !settingsRunning && settingsAttention && <span className="nav-attention nav-symbol-indicator" aria-hidden="true" />}
            </span>
            {!compact && <>
              <span className="nav-label">{t('common.settings')}</span>
              {(settingsRunning || settingsAttention) && (
                <span className="nav-trailing">
                  {settingsRunning && <span className="nav-spinner" aria-hidden="true" />}
                  {!settingsRunning && settingsAttention && <span className="nav-attention" aria-hidden="true" />}
                </span>
              )}
            </>}
          </button>
          <button
            type="button"
            className="sidebar-toggle"
            aria-label={toggleLabel}
            title={toggleLabel}
            aria-expanded={!compact}
            aria-controls="research-sidebar"
            onClick={onToggle}
          >
            <IconSidePanel size={17} compact={compact} />
          </button>
        </div>
      </footer>

      {tip && tipLabel && createPortal(
        <div className="sidebar-tip" style={tip.position} aria-hidden="true" role="tooltip">
          <strong>{t(tipLabel)}</strong>
          <div>{purpose(tip.key)}</div>
          {activity.get(tip.key)?.map((task, index) => (
            <div className="sidebar-tip-activity" key={`run-${index}`}>{task}</div>
          ))}
          {attention.get(tip.key)?.map((note, index) => (
            <div className="sidebar-tip-attention" key={`attn-${index}`}>{note}</div>
          ))}
        </div>,
        document.body
      )}
    </aside>
  )
}
