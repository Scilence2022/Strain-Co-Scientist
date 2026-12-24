import { BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { readFile, writeFile, stat, link, rm, open } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { MAX_BACKUP_JSON_BYTES, previewProjectBackup } from '../memory/ProjectBackup'
import type { ExportFileInput, ExportFileResult, GemModelDownloadResult, IpcApiChannel } from '@shared/ipc'
import type { CitationReviewInput } from '@shared/citationReview'
import { nativeThemeSource } from '@shared/domain'
import type { Engine } from '../engine/Engine'
import { projectShareDialogs } from './ProjectShareDialogs'
import { teamWorkspaceDialogs } from './TeamWorkspaceDialogs'
import { ipcArguments } from '@shared/validation'
import type { IpcMainInvokeEvent } from 'electron'
import { lookupMetabolicReference, searchMetabolicDatabase } from '../reference/metabolicReference'
import { runCitationReview } from '../reference/citationReview'
import { downloadGemModel } from '../simulation/GemModelDownload'

/** Show a native save dialog and write the supplied contents to disk. */
async function exportFile(input: ExportFileInput): Promise<ExportFileResult> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
  const opts = {
    defaultPath: input.defaultName,
    filters: input.filters ?? [{ name: 'All Files', extensions: ['*'] }]
  }
  const result = win
    ? await dialog.showSaveDialog(win, opts)
    : await dialog.showSaveDialog(opts)
  if (result.canceled || !result.filePath) return { ok: false, cancelled: true }
  try {
    await writeFile(result.filePath, input.contents, 'utf8')
    return { ok: true, path: result.filePath }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Registers one ipcMain.handle per IpcApi method. Channel names match the
 * method names in the IpcApi contract, so the preload bridge stays in lockstep
 * with the renderer's typed surface.
 */
export function registerIpc(engine: Engine, isTrusted: (event: IpcMainInvokeEvent) => boolean): void {
  let reviewingCitation = false
  const share = projectShareDialogs(engine)
  const team = teamWorkspaceDialogs(engine)
  const handlers: Record<IpcApiChannel, (...args: any[]) => unknown> = {
    getSettings: () => engine.getSettings(),
    saveSettings: (settings) => engine.saveSettings(settings),
    setNativeTheme: (theme) => { nativeTheme.themeSource = nativeThemeSource(theme) },
    getSystemStatus: () => engine.getSystemStatus(),
    getMcpServerStatus: () => engine.getMcpServerStatus(),
    openDataDirectory: async () => {
      const error = await shell.openPath(engine.dataDirectory)
      if (error) throw new Error(error)
    },
    rebuildSearchIndex: () => engine.rebuildSearchIndex(),
    compactStorage: () => engine.compactStorage(),
    testSimulationSidecar: (draft) => engine.testSimulationSidecar(draft),
    installSimulationSidecar: (draft) => engine.installSimulationSidecar(draft),
    downloadSimulationModel: async (host): Promise<GemModelDownloadResult> => {
      try {
        return { ok: true, path: await downloadGemModel(engine.dataDirectory, host) }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },
    pickSimulationModelFile: async () => {
      const options = {
        properties: ['openFile'] as Array<'openFile'>,
        filters: [{ name: 'GEM Model (SBML / JSON)', extensions: ['xml', 'sbml', 'json'] }]
      }
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
    },
    pickSimulationPythonFile: async () => {
      const options = {
        properties: ['openFile'] as Array<'openFile'>,
        ...(process.platform === 'win32'
          ? { filters: [{ name: 'Python Executable', extensions: ['exe', 'bat', 'cmd'] }] }
          : {})
      }
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
    },
    testMcp: (server, draft) => engine.testMcp(server, draft),
    testRegistryMcp: (server) => engine.testRegistryMcp(server),
    pingLlm: (draft) => engine.pingLlm(draft),
    listProviderModels: (provider, draft) => engine.listProviderModels(provider, draft),
    runCitationReview: async (input: CitationReviewInput) => {
      if (reviewingCitation) throw new Error('A citation review is already running')
      reviewingCitation = true
      try {
        return await runCitationReview(input, engine.getSettings())
      } finally {
        reviewingCitation = false
      }
    },

    setLiteratureResearchStatus: (id, pathwayId, status) => engine.setLiteratureResearchStatus(id, pathwayId, status),
    listLiterature: (id) => engine.literature.list(id),
    searchLiterature: (id, query) => engine.literature.search(id, query),
    collectLiterature: (id, query, limit) => engine.literature.collect(id, query, limit),
    addLiteratureCandidate: (id, candidate) => engine.literature.addCandidates(id, [candidate]),
    saveLiterature: (id, input, recordId) => engine.literature.save(id, input, recordId ?? undefined),
    importLiterature: async (id, recordId) => {
      const options = {
        properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
        filters: [{ name: 'PDF / TXT / Markdown / XML', extensions: ['pdf', 'txt', 'md', 'markdown', 'xml'] }]
      }
      const window = BrowserWindow.getFocusedWindow()
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
      if (result.canceled) return null
      const imported = await engine.literature.import(id, result.filePaths, recordId ?? undefined)
      await engine.fullText.index(id)
      const fullText = await engine.fullText.search(id, '')
      return { ...imported, fullText: fullText.status }
    },
    removeLiterature: (id, recordId) => engine.literature.remove(id, recordId),
    openLiteratureFile: async (id, recordId, fileId) => {
      const path = await engine.literature.filePath(id, recordId, fileId)
      const error = await shell.openPath(path)
      if (error) throw new Error(error)
    },
    previewLiteratureFile: (id, recordId, fileId) => engine.literature.preview(id, recordId, fileId),
    searchLiteratureFullText: (id, query) => engine.fullText.search(id, query),

    listKnowledgeEntries: (id) => engine.knowledge.list(id),
    saveKnowledgeEntry: (id, input, entryId) => engine.knowledge.save(id, input, entryId ?? undefined),
    removeKnowledgeEntry: (id, entryId) => engine.knowledge.remove(id, entryId),
    listSharedKnowledgeEntries: () => engine.knowledge.listShared(),
    saveSharedKnowledgeEntry: (input, entryId) => engine.knowledge.saveShared(input, entryId ?? undefined),
    removeSharedKnowledgeEntry: (entryId) => engine.knowledge.removeShared(entryId),
    promoteKnowledgeEntry: (id, entryId, tier) => engine.knowledge.promoteToShared(id, entryId, tier),
    searchGlobalKnowledge: (query, opts) => engine.searchGlobalKnowledge(query, opts),
    listKnowledgeProposals: (id) => engine.knowledgeProposals.list(id),
    acceptKnowledgeProposal: (id, proposalId, input) => engine.knowledge.acceptProposal(id, proposalId, input),
    removeKnowledgeProposal: (id, proposalId) => engine.knowledgeProposals.remove(id, proposalId),

    exportProjectArchive: async (id) => {
      const { filename, contents } = await engine.exportProjectArchive(id)
      return exportFile({
        defaultName: filename,
        contents,
        filters: [{ name: 'StrainForge AI Archive (.scs)', extensions: ['scs', 'json'] }]
      })
    },
    importProjectArchive: async (rawJson?: string) => {
      try {
        let contents = rawJson
        if (!contents) {
          const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
          const opts = {
            properties: ['openFile'] as Array<'openFile'>,
            filters: [{ name: 'StrainForge AI Archive (.scs / .json)', extensions: ['scs', 'json'] }]
          }
          const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
          if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true }
          contents = await readFile(picked.filePaths[0], 'utf8')
        }
        const imported = await engine.importProjectArchive(contents)
        return { ok: true, ...imported }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },

    exportProjectBackup: async (projectId: string) => {
      let temporary: string | undefined
      try {
        const { filename, contents } = await engine.exportProjectBackup(projectId)
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        const options = { defaultPath: filename, filters: [{ name: 'StrainForge project backup', extensions: ['scsb'] }] }
        const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
        if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true }
        const candidate = `${picked.filePath}.${randomUUID()}.tmp`
        const handle = await open(candidate, 'wx', 0o600)
        temporary = candidate
        try { await handle.writeFile(contents); await handle.sync() } finally { await handle.close() }
        // Exclusive publication prevents overwriting an earlier backup even when the OS save dialog permits it.
        await link(temporary, picked.filePath)
        return { ok: true, path: picked.filePath }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      } finally {
        if (temporary) await rm(temporary, { force: true }).catch((error) => console.error('Could not remove temporary backup file', error))
      }
    },
    restoreProjectBackup: async () => {
      try {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        const options = { properties: ['openFile'] as Array<'openFile'>, filters: [{ name: 'StrainForge project backup', extensions: ['scsb'] }] }
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true }
        const path = picked.filePaths[0]
        if ((await stat(path)).size > MAX_BACKUP_JSON_BYTES) throw new Error('Backup exceeds the supported size limit')
        const contents = await readFile(path, 'utf8')
        const preview = previewProjectBackup(contents)
        const zh = engine.getSettings().ui.locale === 'zh-CN'
        const confirmation = {
          type: 'question' as const, title: zh ? '已验证项目备份' : 'Verified project backup',
          message: preview.title,
          detail: zh ? `备份时间：${new Date(preview.exportedAt).toLocaleString()}\n${preview.studyCount} 项研究、${preview.knowledgeCount} 条知识、${preview.literatureCount} 条文献、${preview.attachmentCount} 个附件、${preview.conversationCount} 个会话（${preview.messageCount} 条消息）\n${preview.fileCount} 个项目文件，共 ${(preview.totalBytes / 1048576).toFixed(2)} MiB，校验通过。\n是否将独立副本恢复到新文件夹？不会覆盖现有项目或应用设置。` : `Backup: ${new Date(preview.exportedAt).toLocaleString()}
${preview.studyCount} studies, ${preview.knowledgeCount} knowledge entries, ${preview.literatureCount} literature records, ${preview.attachmentCount} attachments, ${preview.conversationCount} conversations (${preview.messageCount} messages)
${preview.fileCount} project files; ${(preview.totalBytes / 1048576).toFixed(2)} MiB verified.
Restore an independent copy into a new folder? Existing projects and application settings will not be replaced.`,
          buttons: zh ? ['取消', '选择恢复位置'] : ['Cancel', 'Choose restore location'], defaultId: 0, cancelId: 0
        }
        const confirmed = win ? await dialog.showMessageBox(win, confirmation) : await dialog.showMessageBox(confirmation)
        if (confirmed.response !== 1) return { ok: false, cancelled: true }
        const destinationOptions = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
        const destination = win ? await dialog.showOpenDialog(win, destinationOptions) : await dialog.showOpenDialog(destinationOptions)
        if (destination.canceled || !destination.filePaths[0]) return { ok: false, cancelled: true }
        const project = await engine.restoreProjectBackup(contents, destination.filePaths[0])
        return { ok: true, project, studiesLoaded: preview.studyCount }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    },

    listShareableProjectFiles: (projectId) => engine.listShareableProjectFiles(projectId),
    exportProjectShare: (projectId, options) => share.export(projectId, options),
    importProjectShare: () => share.import(),
    teamStatus: team.status,
    teamConnect: team.connect,
    teamDisconnect: team.disconnect,
    teamListTeams: team.listTeams,
    teamListProjects: team.listProjects,
    teamListTeamMembers: team.listTeamMembers,
    teamListProjectMembers: team.listProjectMembers,
    teamCreateTeam: team.createTeam,
    teamCreateProject: team.createProject,
    teamSetMember: team.setMember,
    teamListDrafts: team.listDrafts,
    teamListRevisions: team.listRevisions,
    teamUploadDraft: team.uploadDraft,
    teamDiscussion: team.discussion,
    teamAppendDiscussion: team.appendDiscussion,
    teamPublishDraft: team.publishDraft,
    teamReconcile: team.reconcile,
    teamImportRevision: team.importRevision,

    regenerateOverview: (id) => engine.regenerateOverview(id),

    exportFile: (input) => exportFile(input),

    listProjects: () => engine.listProjects(),
    createProject: (input) => engine.createProject(input),
    updateProject: (projectId, patch) => engine.updateProject(projectId, patch),
    deleteProject: (projectId, deleteFiles) => engine.deleteProject(projectId, deleteFiles),
    openProjectFolder: async (projectId) => {
      const dir = engine.projectDirectory(projectId)
      const error = await shell.openPath(dir)
      if (error) throw new Error(error)
    },
    getProjectFolderSummary: (projectId) => engine.getProjectFolderSummary(projectId),
    pickProjectDirectory: async () => {
      const options = {
        properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
      }
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
    },
    attachProjectFolder: async (folderPath?: string) => {
      let target = folderPath?.trim()
      if (!target) {
        const options = {
          properties: ['openDirectory'] as Array<'openDirectory'>
        }
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true }
        target = picked.filePaths[0]
      }
      try {
        const attached = await engine.attachProjectFolder(target)
        return { ok: true, ...attached }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },

    listCampaigns: () => engine.listCampaigns(),
    createCampaign: (input) => engine.createCampaign(input),
    updateStudyParameters: (studyId, parameters) => engine.updateStudyParameters(studyId, parameters),
    deleteCampaign: (id) => engine.deleteCampaign(id),
    updateStudyParent: (studyId, parentStudyId) => engine.updateStudyParent(studyId, parentStudyId),
    getSnapshot: (id) => engine.getSnapshot(id),
    listStudyRecords: (id) => engine.listStudyRecords(id),
    updateTournamentConfig: (id, config) => engine.updateTournamentConfig(id, config),

    suggestEngineeringOptions: (id, stage) => engine.suggestEngineeringOptions(id, stage),
    updateEngineeringPlan: (id, decision) => engine.updateEngineeringPlan(id, decision),
    lookupMetabolicReference,
    searchMetabolicDatabase,
    runDesignSimulation: (campaignId, designId) => engine.runDesignSimulation(campaignId, designId),

    startCampaign: (id) => engine.startCampaign(id),
    pauseCampaign: (id) => engine.pauseCampaign(id),
    resumeCampaign: (id) => engine.resumeCampaign(id),
    stopCampaign: (id) => engine.stopCampaign(id),

    updateLabContext: (id, context) => engine.updateLabContext(id, context),
    refineGoal: (id, addendum) => engine.refineGoal(id, addendum),
    submitExpertDesign: (input) => engine.submitExpertDesign(input),
    submitExpertReview: (input) => engine.submitExpertReview(input),
    flagDesign: (campaignId, designId, flagged) => engine.flagDesign(campaignId, designId, flagged),

    recordExperimentalResult: (input) => engine.recordExperimentalResult(input),
    importExperimentalBatch: (campaignId, inputs) => engine.importExperimentalBatch(campaignId, inputs),
    disputeResult: (campaignId, resultId, disputed) =>
      engine.disputeResult(campaignId, resultId, disputed),
    saveStrainInstance: (input) => engine.saveStrainInstance(input),
    removeStrainInstance: (campaignId, strainId) => engine.removeStrainInstance(campaignId, strainId),
    reopenCampaign: (id) => engine.reopenCampaign(id),

    listProjectStrains: (id) => engine.assets.listStrains(id),
    saveProjectStrain: (id, input, strainId) => engine.assets.saveStrain(id, input, strainId ?? undefined),
    removeProjectStrain: (id, strainId) => engine.assets.removeStrain(id, strainId),
    listPlasmids: (id) => engine.assets.listPlasmids(id),
    savePlasmid: (id, input, plasmidId) => engine.assets.savePlasmid(id, input, plasmidId ?? undefined),
    removePlasmid: (id, plasmidId) => engine.assets.removePlasmid(id, plasmidId),

    listChatConversations: (scopeId, opts) =>
      opts !== undefined ? engine.chat.listConversations(scopeId, opts) : engine.chat.listConversations(scopeId),
    createChatConversation: (scopeId, title) =>
      title !== undefined ? engine.chat.createConversation(scopeId, title) : engine.chat.createConversation(scopeId),
    updateChatConversation: (conversationId, patch) => engine.chat.updateConversation(conversationId, patch),
    deleteChatConversation: (conversationId) => engine.chat.deleteConversation(conversationId),
    duplicateChatConversation: (conversationId, upToMessageId) =>
      upToMessageId !== undefined
        ? engine.chat.duplicateConversation(conversationId, upToMessageId)
        : engine.chat.duplicateConversation(conversationId),
    listChatMessages: (scopeId, conversationId) =>
      conversationId !== undefined ? engine.chat.listMessages(scopeId, conversationId) : engine.chat.listMessages(scopeId),
    sendChatMessage: (input) => engine.chat.sendMessage(input),
    cancelChatStream: (scopeId, conversationId) =>
      conversationId !== undefined ? engine.chat.cancelStream(scopeId, conversationId) : engine.chat.cancelStream(scopeId),
    clearChatMessages: (scopeId, conversationId) =>
      conversationId !== undefined ? engine.chat.clearMessages(scopeId, conversationId) : engine.chat.clearMessages(scopeId),
    executeChatAction: (scopeId, messageId, proposalId, conversationId) =>
      conversationId !== undefined
        ? engine.chat.executeAction(scopeId, messageId, proposalId, conversationId)
        : engine.chat.executeAction(scopeId, messageId, proposalId),
    dismissChatAction: (scopeId, messageId, proposalId, conversationId) =>
      conversationId !== undefined
        ? engine.chat.dismissAction(scopeId, messageId, proposalId, conversationId)
        : engine.chat.dismissAction(scopeId, messageId, proposalId),
    continueChatAfterAction: (input) => engine.chat.continueAfterAction(input)
  }

  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrusted(event)) throw new Error('Untrusted IPC sender')
      const parsed = ipcArguments[channel as IpcApiChannel].safeParse(args)
      if (!parsed.success) {
        throw new Error(`Invalid ${channel} request: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`)
      }
      if (!Array.isArray(parsed.data)) throw new Error(`Invalid ${channel} request arguments`)
      return handler(...parsed.data)
    })
  }
}
