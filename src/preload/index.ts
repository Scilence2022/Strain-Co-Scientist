import { contextBridge, ipcRenderer } from 'electron'
import { ENGINE_EVENT_CHANNEL, type EngineEvent, type PreloadBridge } from '@shared/ipc'

/**
 * The typed bridge exposed to the renderer as `window.api`. Every method is a
 * thin ipcRenderer.invoke; engine events are pushed over a single channel.
 */
const api: PreloadBridge = {
  getSettings: () => ipcRenderer.invoke('getSettings'),
  saveSettings: (settings) => ipcRenderer.invoke('saveSettings', settings),
  setNativeTheme: (theme) => ipcRenderer.invoke('setNativeTheme', theme),
  getSystemStatus: () => ipcRenderer.invoke('getSystemStatus'),
  getMcpServerStatus: () => ipcRenderer.invoke('getMcpServerStatus'),
  openDataDirectory: () => ipcRenderer.invoke('openDataDirectory'),
  rebuildSearchIndex: () => ipcRenderer.invoke('rebuildSearchIndex'),
  compactStorage: () => ipcRenderer.invoke('compactStorage'),
  testSimulationSidecar: (...args) => ipcRenderer.invoke('testSimulationSidecar', ...args),
  installSimulationSidecar: (...args) => ipcRenderer.invoke('installSimulationSidecar', ...args),
  downloadSimulationModel: (host) => ipcRenderer.invoke('downloadSimulationModel', host),
  pickSimulationModelFile: () => ipcRenderer.invoke('pickSimulationModelFile'),
  pickSimulationPythonFile: () => ipcRenderer.invoke('pickSimulationPythonFile'),
  testMcp: (...args) => ipcRenderer.invoke('testMcp', ...args),
  testRegistryMcp: (server) => ipcRenderer.invoke('testRegistryMcp', server),
  pingLlm: (...args) => ipcRenderer.invoke('pingLlm', ...args),
  listProviderModels: (...args) => ipcRenderer.invoke('listProviderModels', ...args),
  runCitationReview: (input) => ipcRenderer.invoke('runCitationReview', input),
  setLiteratureResearchStatus: (...args) => ipcRenderer.invoke('setLiteratureResearchStatus', ...args),
  listLiterature: (...args) => ipcRenderer.invoke('listLiterature', ...args),
  searchLiterature: (...args) => ipcRenderer.invoke('searchLiterature', ...args),
  collectLiterature: (...args) => ipcRenderer.invoke('collectLiterature', ...args),
  addLiteratureCandidate: (...args) => ipcRenderer.invoke('addLiteratureCandidate', ...args),
  saveLiterature: (...args) => ipcRenderer.invoke('saveLiterature', ...args),
  importLiterature: (...args) => ipcRenderer.invoke('importLiterature', ...args),
  removeLiterature: (...args) => ipcRenderer.invoke('removeLiterature', ...args),
  openLiteratureFile: (...args) => ipcRenderer.invoke('openLiteratureFile', ...args),
  previewLiteratureFile: (...args) => ipcRenderer.invoke('previewLiteratureFile', ...args),
  searchLiteratureFullText: (...args) => ipcRenderer.invoke('searchLiteratureFullText', ...args),
  listKnowledgeEntries: (...args) => ipcRenderer.invoke('listKnowledgeEntries', ...args),
  saveKnowledgeEntry: (...args) => ipcRenderer.invoke('saveKnowledgeEntry', ...args),
  removeKnowledgeEntry: (...args) => ipcRenderer.invoke('removeKnowledgeEntry', ...args),
  listSharedKnowledgeEntries: () => ipcRenderer.invoke('listSharedKnowledgeEntries'),
  saveSharedKnowledgeEntry: (...args) => ipcRenderer.invoke('saveSharedKnowledgeEntry', ...args),
  removeSharedKnowledgeEntry: (entryId) => ipcRenderer.invoke('removeSharedKnowledgeEntry', entryId),
  promoteKnowledgeEntry: (...args) => ipcRenderer.invoke('promoteKnowledgeEntry', ...args),
  searchGlobalKnowledge: (...args) => ipcRenderer.invoke('searchGlobalKnowledge', ...args),
  listKnowledgeProposals: (...args) => ipcRenderer.invoke('listKnowledgeProposals', ...args),
  acceptKnowledgeProposal: (...args) => ipcRenderer.invoke('acceptKnowledgeProposal', ...args),
  removeKnowledgeProposal: (...args) => ipcRenderer.invoke('removeKnowledgeProposal', ...args),
  exportProjectArchive: (campaignId) => ipcRenderer.invoke('exportProjectArchive', campaignId),
  importProjectArchive: (...args) => ipcRenderer.invoke('importProjectArchive', ...args),
  exportProjectBackup: (projectId) => ipcRenderer.invoke('exportProjectBackup', projectId),
  restoreProjectBackup: () => ipcRenderer.invoke('restoreProjectBackup'),
  listShareableProjectFiles: (projectId) => ipcRenderer.invoke('listShareableProjectFiles', projectId),
  exportProjectShare: (...args) => ipcRenderer.invoke('exportProjectShare', ...args),
  importProjectShare: () => ipcRenderer.invoke('importProjectShare'),
  teamStatus: () => ipcRenderer.invoke('teamStatus'),
  teamConnect: (...args) => ipcRenderer.invoke('teamConnect', ...args),
  teamDisconnect: () => ipcRenderer.invoke('teamDisconnect'),
  teamListTeams: () => ipcRenderer.invoke('teamListTeams'),
  teamListProjects: (...args) => ipcRenderer.invoke('teamListProjects', ...args),
  teamListTeamMembers: (...args) => ipcRenderer.invoke('teamListTeamMembers', ...args),
  teamListProjectMembers: (...args) => ipcRenderer.invoke('teamListProjectMembers', ...args),
  teamCreateTeam: (...args) => ipcRenderer.invoke('teamCreateTeam', ...args),
  teamCreateProject: (...args) => ipcRenderer.invoke('teamCreateProject', ...args),
  teamSetMember: (...args) => ipcRenderer.invoke('teamSetMember', ...args),
  teamListDrafts: (...args) => ipcRenderer.invoke('teamListDrafts', ...args),
  teamListRevisions: (...args) => ipcRenderer.invoke('teamListRevisions', ...args),
  teamUploadDraft: (...args) => ipcRenderer.invoke('teamUploadDraft', ...args),
  teamDiscussion: (...args) => ipcRenderer.invoke('teamDiscussion', ...args),
  teamAppendDiscussion: (...args) => ipcRenderer.invoke('teamAppendDiscussion', ...args),
  teamPublishDraft: (...args) => ipcRenderer.invoke('teamPublishDraft', ...args),
  teamReconcile: (...args) => ipcRenderer.invoke('teamReconcile', ...args),
  teamImportRevision: (...args) => ipcRenderer.invoke('teamImportRevision', ...args),

  regenerateOverview: (id) => ipcRenderer.invoke('regenerateOverview', id),

  exportFile: (input) => ipcRenderer.invoke('exportFile', input),

  listProjects: () => ipcRenderer.invoke('listProjects'),
  createProject: (input) => ipcRenderer.invoke('createProject', input),
  updateProject: (projectId, patch) => ipcRenderer.invoke('updateProject', projectId, patch),
  deleteProject: (projectId, deleteFiles) => ipcRenderer.invoke('deleteProject', projectId, deleteFiles),
  openProjectFolder: (projectId) => ipcRenderer.invoke('openProjectFolder', projectId),
  getProjectFolderSummary: (projectId) => ipcRenderer.invoke('getProjectFolderSummary', projectId),
  pickProjectDirectory: () => ipcRenderer.invoke('pickProjectDirectory'),
  attachProjectFolder: (folderPath) => ipcRenderer.invoke('attachProjectFolder', folderPath),

  listCampaigns: () => ipcRenderer.invoke('listCampaigns'),
  createCampaign: (input) => ipcRenderer.invoke('createCampaign', input),
  updateStudyParameters: (studyId, parameters) => ipcRenderer.invoke('updateStudyParameters', studyId, parameters),
  deleteCampaign: (id) => ipcRenderer.invoke('deleteCampaign', id),
  updateStudyParent: (studyId, parentStudyId) => ipcRenderer.invoke('updateStudyParent', studyId, parentStudyId),
  getSnapshot: (id) => ipcRenderer.invoke('getSnapshot', id),
  listStudyRecords: (...args) => ipcRenderer.invoke('listStudyRecords', ...args),
  updateTournamentConfig: (id, config) => ipcRenderer.invoke('updateTournamentConfig', id, config),

  suggestEngineeringOptions: (id, stage) => ipcRenderer.invoke('suggestEngineeringOptions', id, stage),
  updateEngineeringPlan: (id, decision) => ipcRenderer.invoke('updateEngineeringPlan', id, decision),
  lookupMetabolicReference: (id) => ipcRenderer.invoke('lookupMetabolicReference', id),
  searchMetabolicDatabase: (query) => ipcRenderer.invoke('searchMetabolicDatabase', query),
  runDesignSimulation: (campaignId, designId) => ipcRenderer.invoke('runDesignSimulation', campaignId, designId),

  startCampaign: (id) => ipcRenderer.invoke('startCampaign', id),
  pauseCampaign: (id) => ipcRenderer.invoke('pauseCampaign', id),
  resumeCampaign: (id) => ipcRenderer.invoke('resumeCampaign', id),
  stopCampaign: (id) => ipcRenderer.invoke('stopCampaign', id),

  updateLabContext: (id, context) => ipcRenderer.invoke('updateLabContext', id, context),
  refineGoal: (id, addendum) => ipcRenderer.invoke('refineGoal', id, addendum),
  submitExpertDesign: (input) => ipcRenderer.invoke('submitExpertDesign', input),
  submitExpertReview: (input) => ipcRenderer.invoke('submitExpertReview', input),
  flagDesign: (campaignId, designId, flagged) => ipcRenderer.invoke('flagDesign', campaignId, designId, flagged),

  recordExperimentalResult: (input) => ipcRenderer.invoke('recordExperimentalResult', input),
  importExperimentalBatch: (campaignId, inputs) =>
    ipcRenderer.invoke('importExperimentalBatch', campaignId, inputs),
  disputeResult: (campaignId, resultId, disputed) =>
    ipcRenderer.invoke('disputeResult', campaignId, resultId, disputed),
  saveStrainInstance: (input) => ipcRenderer.invoke('saveStrainInstance', input),
  removeStrainInstance: (campaignId, strainId) =>
    ipcRenderer.invoke('removeStrainInstance', campaignId, strainId),
  reopenCampaign: (id) => ipcRenderer.invoke('reopenCampaign', id),

  listProjectStrains: (projectId) => ipcRenderer.invoke('listProjectStrains', projectId),
  saveProjectStrain: (projectId, input, strainId) =>
    ipcRenderer.invoke('saveProjectStrain', projectId, input, strainId),
  removeProjectStrain: (projectId, strainId) =>
    ipcRenderer.invoke('removeProjectStrain', projectId, strainId),
  listPlasmids: (projectId) => ipcRenderer.invoke('listPlasmids', projectId),
  savePlasmid: (projectId, input, plasmidId) =>
    ipcRenderer.invoke('savePlasmid', projectId, input, plasmidId),
  removePlasmid: (projectId, plasmidId) =>
    ipcRenderer.invoke('removePlasmid', projectId, plasmidId),

  listChatConversations: (scopeId, opts) => ipcRenderer.invoke('listChatConversations', scopeId, opts),
  createChatConversation: (scopeId, title) => ipcRenderer.invoke('createChatConversation', scopeId, title),
  updateChatConversation: (conversationId, patch) =>
    ipcRenderer.invoke('updateChatConversation', conversationId, patch),
  deleteChatConversation: (conversationId) => ipcRenderer.invoke('deleteChatConversation', conversationId),
  duplicateChatConversation: (conversationId, upToMessageId) =>
    ipcRenderer.invoke('duplicateChatConversation', conversationId, upToMessageId),
  listChatMessages: (scopeId, conversationId) => ipcRenderer.invoke('listChatMessages', scopeId, conversationId),
  sendChatMessage: (input) => ipcRenderer.invoke('sendChatMessage', input),
  cancelChatStream: (scopeId, conversationId) => ipcRenderer.invoke('cancelChatStream', scopeId, conversationId),
  clearChatMessages: (scopeId, conversationId) => ipcRenderer.invoke('clearChatMessages', scopeId, conversationId),
  executeChatAction: (scopeId, messageId, proposalId, conversationId) =>
    ipcRenderer.invoke('executeChatAction', scopeId, messageId, proposalId, conversationId),
  dismissChatAction: (scopeId, messageId, proposalId, conversationId) =>
    ipcRenderer.invoke('dismissChatAction', scopeId, messageId, proposalId, conversationId),
  continueChatAfterAction: (input) => ipcRenderer.invoke('continueChatAfterAction', input),

  onEngineEvent: (handler: (event: EngineEvent) => void) => {
    const listener = (_e: unknown, event: EngineEvent): void => handler(event)
    ipcRenderer.on(ENGINE_EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ENGINE_EVENT_CHANNEL, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
