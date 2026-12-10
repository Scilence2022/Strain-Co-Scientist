import { useI18n } from '../i18n'
import { useState } from 'react'
import { useStore } from '../store/useStore'
import { destinations } from '../navigation'
import { ProjectPicker } from '../components/ProjectPicker'
import { CampaignStatusPill } from '../components/ui'
import { IconChat, IconPause, IconPlay, IconStop } from '../components/Icons'
import { useChatStore } from '../store/useChatStore'
import { getProvider, getProviderProfile } from '@shared/providers'
import { shouldReviewLiterature } from '@shared/literature'

export function TopBar({ showProjectPicker }: { showProjectPicker: boolean }): JSX.Element {
  const { t } = useI18n()
  const { selectedId, selectedProjectId, projects, view, snapshot, settings, setView } = useStore()
  const chatOpen = useChatStore((s) => s.open)
  const toggleChat = useChatStore((s) => s.toggleOpen)
  const runningChatCount = useChatStore((s) => {
    const active = new Set<string>()
    for (const [id, st] of Object.entries(s.streamStatusByConversation)) {
      if (st.phase !== 'idle') active.add(id)
    }
    for (const [id, msgs] of Object.entries(s.messagesByConversation)) {
      if (msgs.some((m) => m.status === 'streaming')) active.add(id)
    }
    return active.size
  })
  const unreadChatCount = useChatStore((s) => Object.keys(s.unreadConversations).length)
  const [busy, setBusy] = useState(false)
  const control = async (action: () => Promise<void> | null | undefined) => {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch (err) {
      useStore.getState().reportError(err)
    } finally {
      setBusy(false)
    }
  }
  const campaign = snapshot?.campaign
  const status = campaign?.status
  const awaitingLiterature = snapshot && shouldReviewLiterature(snapshot)
  const literatureAction = !['dashboard', 'pathways', 'literature-research'].includes(view) && (
    <button className="btn btn-sm btn-primary" onClick={() => setView('literature-research')}>
      {t('literature.openResearchStep')}
    </button>
  )

  const title = t(destinations.find((item) => item.key === view)?.label ?? 'common.settings')
  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? null
  const showBreadcrumb = !showProjectPicker && activeProject && campaign && !['campaigns', 'studies', 'settings'].includes(view)

  const onStart = () => (selectedId ? window.api.startCampaign(selectedId) : undefined)
  const onPause = () => (selectedId ? window.api.pauseCampaign(selectedId) : undefined)
  const onResume = () => (selectedId ? window.api.resumeCampaign(selectedId) : undefined)
  const onStop = () => (selectedId ? window.api.stopCampaign(selectedId) : undefined)

  // Usable when the providers serving the configured tiers have a key (or are
  // keyless local servers).
  const llm = settings?.llm
  const hasApiKey =
    !!llm &&
    [llm.tiers.highTier, llm.tiers.fastTier].every((ref) => {
      const acct = llm.providers[ref.provider]
      const profile = getProviderProfile(acct, ref.profileId)
      return (
        !!acct?.enabled &&
        !!profile && (!!profile.apiKey.trim() || getProvider(ref.provider)?.requiresApiKey === false)
      )
    })

  return (
    <header className="topbar">
      <div className="topbar-heading">
        <div className="topbar-title">{title}</div>
        {showBreadcrumb && (
          <div className="topbar-breadcrumb" title={`${activeProject.title} / ${campaign.title}`}>
            <span>{activeProject.title}</span>
            <span className="topbar-sep" aria-hidden="true">/</span>
            <span className="topbar-breadcrumb-study">{campaign.title}</span>
          </div>
        )}
      </div>
      <div className="topbar-spacer" />

      {showProjectPicker && <ProjectPicker compact />}

      {campaign && (
        <div className="row gap-sm">
          {status === 'running' ? (
            <>
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void control(onPause)}
                title={t('topBar.pause')}
              >
                <IconPause size={14} />{' '}{t('topBar.pause')}</button>
              <button
                className="btn btn-sm btn-danger"
                disabled={busy}
                aria-label={t('topBar.stopResearch')}
                onClick={() => void control(onStop)}
                title={t('topBar.stop')}
              >
                <IconStop size={14} />
              </button>
            </>
          ) : status === 'paused' ? (
            <>
              {awaitingLiterature ? literatureAction : (
                <button
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => (hasApiKey ? void control(onResume) : setView('settings'))}
                >
                  <IconPlay size={14} />{' '}{t('topBar.resume')}
                </button>
              )}
              <button
                className="btn btn-sm btn-danger"
                disabled={busy}
                aria-label={t('topBar.stopResearch')}
                onClick={() => void control(onStop)}
              >
                <IconStop size={14} />
              </button>
            </>
          ) : awaitingLiterature ? literatureAction : (
            <button
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => (hasApiKey ? void control(onStart) : setView('settings'))}
            >
              <IconPlay size={14} />{' '}
              {!hasApiKey
                ? t('topBar.setUpResearch')
                : status === 'completed' || status === 'stopped'
                  ? t('topBar.researchAgain')
                  : t('topBar.startResearch')}
            </button>
          )}
        </div>
      )}

      {status && <CampaignStatusPill status={status} />}

      <button
        className="btn btn-sm btn-ghost"
        onClick={() => setView('settings')}
        title={t('topBar.configureModelsAndEvidenceSources')}
      >
        {hasApiKey ? t('topBar.researchConfigured') : t('providers.setupNeeded')}
      </button>

      <button
        type="button"
        className={`btn btn-sm ${chatOpen ? 'btn-primary' : ''}`}
        aria-pressed={chatOpen}
        onClick={toggleChat}
        title={`${t('chat.toggle')} (${navigator.userAgent.includes('Mac') ? '⌘J' : 'Ctrl+J'})`}
      >
        <IconChat size={14} /> {t('chat.title')}
        {runningChatCount > 0 ? (
          <span className="chat-running-badge" title={t('chat.runningCount', { count: runningChatCount })}>
            <span className="chat-pulse-dot" />
            {runningChatCount}
          </span>
        ) : !chatOpen && unreadChatCount > 0 ? (
          <span className="chat-unread-dot" aria-label={t('chat.unreadBadge')} />
        ) : null}
      </button>
    </header>
  )
}
