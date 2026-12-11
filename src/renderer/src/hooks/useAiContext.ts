import { useEffect, useMemo } from 'react'
import { chatScopeForContext, type ChatViewContext } from '@shared/chat'
import { useStore, type ViewKey } from '../store/useStore'
import { useChatStore, type ViewContextPatch } from '../store/useChatStore'

/**
 * Register the active view's live sub-context (selected records, active tab,
 * filters, and summary) so the unified AI chat panel stays aware of what the
 * user is inspecting.
 */
export function useAiContext(patch: ViewContextPatch | null, active = true): void {
  const setViewContext = useChatStore((s) => s.setViewContext)
  const view = useStore((s) => s.view)
  const campaignId = useStore((s) => s.selectedId)
  const projectId = useStore((s) => s.selectedProjectId)
  const signature = active && patch ? JSON.stringify(patch) : ''

  useEffect(() => {
    if (!active || !patch) return
    const registration = { patch, view, campaignId, projectId }
    setViewContext(registration)
    return () => {
      if (useChatStore.getState().viewContext === registration) setViewContext(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, signature, view, campaignId, projectId, setViewContext])
}

export function buildEffectiveAiContext(params: {
  view: ViewKey
  selectedId: string | null
  /** The project in view. Its engineering plan is shared by its studies, so it is context even without a study. */
  selectedProjectId?: string | null
  selectedDesignId: string | null
  experimentSection: string
  knowledgeTab: string
  sourceRecordId: string | null
  viewContext: ViewContextPatch | null
}): ChatViewContext {
  const {
    view,
    selectedId,
    selectedProjectId = null,
    selectedDesignId,
    experimentSection,
    knowledgeTab,
    sourceRecordId,
    viewContext
  } = params

  const subView =
    viewContext?.subView ??
    (view === 'experiments'
      ? experimentSection
      : view === 'knowledge'
        ? knowledgeTab
        : undefined)

  const defaultSelectedLit = view === 'literature' && sourceRecordId ? sourceRecordId : undefined
  const defaultSelectedEntry =
    view === 'knowledge' && knowledgeTab !== 'search' && sourceRecordId ? sourceRecordId : undefined
  const defaultSelectedMeta = view === 'overview' && sourceRecordId ? sourceRecordId : undefined
  const defaultSelectedResult =
    view === 'experiments' && experimentSection === 'notebook' && sourceRecordId ? sourceRecordId : undefined

  return {
    view,
    campaignId: selectedId,
    ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
    ...(subView ? { subView } : {}),
    ...(selectedDesignId ? { selectedDesignId } : {}),
    ...(viewContext?.selectedMatchId ? { selectedMatchId: viewContext.selectedMatchId } : {}),
    ...(viewContext?.selectedPathwayId ? { selectedPathwayId: viewContext.selectedPathwayId } : {}),
    ...(viewContext?.selectedHostOptionId ? { selectedHostOptionId: viewContext.selectedHostOptionId } : {}),
    ...((viewContext?.selectedLiteratureId ?? defaultSelectedLit)
      ? { selectedLiteratureId: viewContext?.selectedLiteratureId ?? defaultSelectedLit }
      : {}),
    ...((viewContext?.selectedKnowledgeEntryId ?? defaultSelectedEntry)
      ? { selectedKnowledgeEntryId: viewContext?.selectedKnowledgeEntryId ?? defaultSelectedEntry }
      : {}),
    ...((viewContext?.selectedMetaReviewId ?? defaultSelectedMeta)
      ? { selectedMetaReviewId: viewContext?.selectedMetaReviewId ?? defaultSelectedMeta }
      : {}),
    ...((viewContext?.selectedResultId ?? defaultSelectedResult)
      ? { selectedResultId: viewContext?.selectedResultId ?? defaultSelectedResult }
      : {}),
    ...(viewContext?.selectedStrainId ? { selectedStrainId: viewContext.selectedStrainId } : {}),
    ...(viewContext?.activeFilters ? { activeFilters: viewContext.activeFilters } : {}),
    ...(viewContext?.summary ? { summary: viewContext.summary } : {})
  }
}

export function useEffectiveAiContext(): {
  live: ChatViewContext
  effective: ChatViewContext
  isLocked: boolean
} {
  const view = useStore((s) => s.view)
  const selectedId = useStore((s) => s.selectedId)
  const selectedProjectId = useStore((s) => s.selectedProjectId)
  const selectedDesignId = useStore((s) => s.selectedDesignId)
  const experimentSection = useStore((s) => s.experimentSection)
  const knowledgeTab = useStore((s) => s.knowledgeTab)
  const sourceRecordId = useStore((s) => s.sourceRecordId)
  const viewContext = useChatStore((s) => s.viewContext)
  const lockedContext = useChatStore((s) => s.lockedContext)

  const live = useMemo(
    () =>
      buildEffectiveAiContext({
        view,
        selectedId,
        selectedProjectId,
        selectedDesignId,
        experimentSection,
        knowledgeTab,
        sourceRecordId,
        viewContext: viewContext?.view === view && viewContext.campaignId === selectedId &&
          viewContext.projectId === selectedProjectId ? viewContext.patch : null
      }),
    [view, selectedId, selectedProjectId, selectedDesignId, experimentSection, knowledgeTab, sourceRecordId, viewContext]
  )

  const isLocked = lockedContext !== null && chatScopeForContext(lockedContext) === chatScopeForContext(live)
  return {
    live,
    effective: isLocked ? lockedContext : live,
    isLocked
  }
}
