import { BrowserWindow, dialog } from 'electron'
import type { Engine } from '../engine/Engine'
import type { ProjectShareOptions } from '@shared/projectShare'
import type { TeamClientResult, TeamImportResult } from '@shared/teamWorkspaceClient'
import { approvedTeamOrigin, TeamClientError, TeamWorkspaceClient } from './TeamWorkspaceClient'
import { detail, display } from './ProjectShareDialogs'

/** Scoped, purpose-built main-process actions. The renderer never receives
 * package bytes, a token, an arbitrary fetch function or a filesystem path argument. */
export function teamWorkspaceDialogs(engine: Engine, client = new TeamWorkspaceClient()) {
  let busy = false
  const zh = () => engine.getSettings().ui.locale === 'zh-CN'
  const tr = (en: string, cn: string) => zh() ? cn : en
  const win = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const errorCode = (error: unknown) => error instanceof TeamClientError ? error.code : 'LOCAL_OPERATION_FAILED'
  async function result<T>(fn: () => Promise<T>): Promise<TeamClientResult<T>> {
    try { return { ok: true, value: await fn() } } catch (error) { return { ok: false, code: errorCode(error) } }
  }
  async function exclusive<T>(fn: () => Promise<TeamClientResult<T>>): Promise<TeamClientResult<T>> {
    if (busy) return { ok: false, code: 'BUSY' }
    busy = true
    try { return await fn() } catch (error) { return { ok: false, code: errorCode(error) } }
    finally { busy = false }
  }
  async function confirm(title: string, message: string, detail: string, button: string) {
    const options = {
      type: 'question' as const, title, message, detail,
      buttons: [tr('Cancel', '取消'), button], defaultId: 0, cancelId: 0, noLink: true
    }
    const window = win()
    const answer = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
    return answer.response === 1
  }
  async function target(teamId: string, projectId?: string): Promise<string> {
    const connection = client.status()
    if (!connection) throw new TeamClientError('DISCONNECTED')
    const teams = await client.listTeams()
    const team = teams.find(t => t.id === teamId)
    if (!team) throw new TeamClientError('FORBIDDEN')
    const project = projectId ? (await client.listProjects(teamId)).find(p => p.id === projectId) : undefined
    if (projectId && !project) throw new TeamClientError('FORBIDDEN')
    return `${connection.origin}\n${tr('Team', '团队')}: ${display(team.name)} [${team.id}]${project ? `\n${tr('Project', '项目')}: ${display(project.name)} [${project.id}]` : ''}`
  }
  return {
    status: () => client.status(),
    connect: (input: { url: string; token: string }) => exclusive(async () => {
      const origin = approvedTeamOrigin(input.url)
      if (!await confirm(tr('Connect to Team Workspace', '连接团队工作区'), origin, tr(
        'This is a local loopback development service, not a cloud connection. Your provisioned credential is sent only to this origin; it is not saved. Connect only to a service you started or trust.',
        '这是本机回环地址开发服务，不是云端连接。凭据仅发送至此地址，不会保存。仅连接您启动或信任的服务。'
      ), tr('Connect', '连接'))) return { ok: false, cancelled: true }
      return result(() => client.connect(origin, input.token))
    }),
    disconnect: () => { client.disconnect(); return { ok: true } },
    listTeams: () => result(() => client.listTeams()),
    listProjects: (teamId: string) => result(() => client.listProjects(teamId)),
    listTeamMembers: (teamId: string) => result(() => client.listTeamMembers(teamId)),
    listProjectMembers: (teamId: string, projectId: string) => result(() => client.listProjectMembers(teamId, projectId)),
    listDrafts: (teamId: string, projectId: string) => result(() => client.listDrafts(teamId, projectId)),
    listRevisions: (teamId: string, projectId: string) => result(() => client.listRevisions(teamId, projectId)),
    discussion: (teamId:string,projectId:string,type:'draft'|'revision',targetId:string) => result(()=>client.discussion(teamId,projectId,type,targetId)),
    appendDiscussion: (teamId:string,projectId:string,type:'draft'|'revision',targetId:string,input:{operationId:string;text:string;decision:'approve'|'request-changes'|'note'|null;baseRevision:string|null}) => exclusive(async()=>{
      const session=client.status()
      const destination=await target(teamId,projectId)
      let packageDetail=''
      if(input.decision!==null){
        if(type!=='draft') return {ok:false,code:'INVALID_REQUEST'}
        const {draft,package:contents}=await client.fetchDraft(teamId,projectId,targetId)
        if(draft.status!=='draft'||draft.baseRevision!==input.baseRevision) return {ok:false,code:'CONFLICT'}
        const preview=await engine.previewProjectShareImport(contents)
        packageDetail='\n\n'+display(preview.title)+'\n'+detail(preview,zh())
      } else await client.discussion(teamId,projectId,type,targetId)
      if(!await confirm(tr('Record human discussion','记录人工讨论'),input.decision??tr('Comment','评论'),
        destination+'\n'+type+' '+targetId+'\n'+tr('Base','基准')+': '+(input.baseRevision??'—')+packageDetail+'\n\n'+display(input.text,2000)+'\n\n'+tr('Append a permanent plain-text record. This does not publish, sync or execute anything.','追加永久纯文本记录。不会发布、同步或执行任何任务。'),tr('Confirm record','确认记录'))) return {ok:false,cancelled:true}
      if(JSON.stringify(client.status())!==JSON.stringify(session)) return {ok:false,code:'DISCONNECTED'}
      return result(()=>client.appendDiscussion(teamId,projectId,type,targetId,input))
    }),
    createTeam: (name: string) => exclusive(async () => {
      const connection = client.status()
      if (!connection) throw new TeamClientError('DISCONNECTED')
      if (!await confirm(tr('Create team', '创建团队'), display(name), connection.origin, tr('Create', '创建'))) return { ok: false, cancelled: true }
      return result(() => client.createTeam(name))
    }),
    createProject: (teamId: string, name: string) => exclusive(async () => {
      if (!await confirm(tr('Create team project', '创建团队项目'), display(name), await target(teamId),
        tr('Create empty team project', '创建空团队项目'))) return { ok: false, cancelled: true }
      return result(() => client.createProject(teamId, name))
    }),
    setMember: (teamId: string, projectId: string | null, userId: string, role: string | null) => exclusive(async () => {
      const destination = await target(teamId, projectId ?? undefined)
      const message = role === null ? tr('Remove membership', '移除成员资格') : tr('Grant or change membership', '授予或更改成员资格')
      if (!await confirm(message, userId, destination + '\n' + (role === null ? tr('Remove access', '移除访问资格') : `${tr('Role', '角色')}: ${role}`) + '\n' +
        tr('Changes affect this remote service only. The service enforces authorization.', '更改仅影响此远程服务。服务端负责授权检查。'),
        tr('Confirm membership change', '确认成员资格更改'))) return { ok: false, cancelled: true }
      return result(async () => {
        if (projectId) await client.setProjectMember(teamId, projectId, userId, role)
        else await client.setTeamMember(teamId, userId, role)
        return true
      })
    }),
    uploadDraft: (localProjectId: string, teamId: string, projectId: string, baseRevision: string | null, options: ProjectShareOptions) => exclusive(async () => {
      const destination = await target(teamId, projectId)
      const prepared = await engine.exportProjectShare(localProjectId, options)
      if (!await confirm(tr('Review team draft upload', '复核团队草稿上传'), display(prepared.preview.title),
        destination + `\n${tr('Base revision', '基准修订')}: ${baseRevision ?? tr('(none / first)', '（无 / 首次）')}\n\n` +
        detail(prepared.preview, zh()) + '\n\n' + tr(
          'Upload this reviewed share to the selected service as a draft. It may contain confidential content. The draft is not a published revision. No local project will be changed or synced.',
          '将已复核的分享包上传至所选服务，作为草稿。内容可能包含保密数据。草稿不是已发布修订。本地项目不会被修改或同步。'
        ), tr('Confirm scope and upload draft', '确认范围并上传草稿'))) return { ok: false, cancelled: true }
      return result(() => client.uploadDraft(teamId, projectId, baseRevision, prepared.contents))
    }),
    publishDraft: (teamId: string, projectId: string, draftId: string) => exclusive(async () => {
      const destination = await target(teamId, projectId)
      const { draft, package: contents } = await client.fetchDraft(teamId, projectId, draftId)
      if (draft.status !== 'draft') return { ok: false, code: 'CONFLICT' }
      const preview = await engine.previewProjectShareImport(contents)
      if (!await confirm(tr('Review and publish team revision', '复核并发布团队修订'), display(preview.title),
        destination + `\n${tr('Draft', '草稿')}: ${draft.id}\n${tr('Base revision', '基准修订')}: ${draft.baseRevision ?? tr('(none / first)', '（无 / 首次）')}\n\n` +
        detail(preview, zh()) + '\n\n' + tr(
          'Publish this exact verified draft only if authorized. A stale base is rejected; nothing is merged or overwritten on this computer.',
          '仅在有权发布时确认此已校验草稿。基准过期会被拒绝，本机不会发生合并或覆盖。'
        ), tr('Approve and publish', '批准并发布'))) return { ok: false, cancelled: true }
      return result(() => client.publishDraft(teamId, projectId, draftId, draft.baseRevision, draft.receipt))
    }),
    reconcile: (teamId: string, projectId: string) => exclusive(async () => {
      const destination = await target(teamId, projectId)
      const outcome = await client.reconcilePending(teamId, projectId)
      if (!outcome) return { ok: true, value: 'none' as const }
      const found = outcome.confirmedId
      if (!await confirm(tr('Reconcile uncertain team operation', '核对结果不确定的团队操作'), outcome.pending.operationId,
        destination + '\n' + (found
          ? `${tr('Confirmed remote record', '已确认远程记录')}: ${found}`
          : tr('No matching operation is visible yet. This does NOT prove it failed; it may still be processing. Review the remote lists before choosing a separate new intent.', '尚未发现匹配操作，这并不证明操作失败，可能仍在处理中。请选择新的独立意图之前复核远程列表。')),
        tr('Acknowledge reconciled state', '确认核对结果'))) return { ok: false, cancelled: true }
      client.acknowledgePending(outcome.pending.operationId)
      return { ok: true, value: found ? 'found' as const : 'not-found' as const }
    }),
    importRevision: async (teamId: string, projectId: string, revisionId: string): Promise<TeamImportResult> => {
      if (busy) return { ok: false, code: 'BUSY' }
      busy = true
      let restoreAttempted = false
      try {
        const destination = await target(teamId, projectId)
        if (!await confirm(tr('Download team revision', '下载团队修订'), revisionId,
          destination + '\n' + tr('Download for read-only preview; no local project is created yet.', '仅下载以供只读预览，尚不创建本地项目。'),
          tr('Download for preview', '下载并预览'))) return { ok: false, cancelled: true }
        const { revision, package: contents } = await client.fetchRevision(teamId, projectId, revisionId)
        const preview = await engine.previewProjectShareImport(contents)
        const duplicate = preview.existing.some(item => item.relation !== 'same-origin')
        const matches = preview.existing.map(item => `${display(item.title)} [${item.relation}]`).slice(0, 12).join('\n')
        if (!await confirm(tr('Import independent team project copy', '导入独立团队项目副本'), display(preview.title),
          destination + `\n${tr('Published revision', '已发布修订')}: ${revision.id}\n\n` + detail(preview, zh()) + '\n\n' +
          `${tr('Related local projects', '本地相关项目')}: ${preview.existing.length}\n${matches}\n` +
          `${tr('Historical pending proposals excluded', '不继承历史待确认提议')}: ${preview.historicalProposalsDiscarded}; ${tr('unavailable selections', '不可用历史选择')}: ${preview.unavailableSelections}.\n` +
          tr('No local data is overwritten. Historical actions will not be executed or synced.', '不会覆盖本地数据，也不会执行或同步历史操作。'),
          duplicate ? tr('Confirm duplicate copy and choose location', '确认创建重复副本并选择位置') : tr('Confirm independent copy and choose location', '确认独立副本并选择位置'))) {
          return { ok: false, cancelled: true }
        }
        const window = win()
        const options = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
        const folder = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
        if (folder.canceled || !folder.filePaths[0]) return { ok: false, cancelled: true }
        // Same bytes that passed preview and hash verification; no re-fetch.
        restoreAttempted = true
        const project = await engine.restoreProjectShare(contents, folder.filePaths[0], { allowDuplicate: duplicate })
        if (project.shareImportIncomplete) return { ok: false, code: 'LOCAL_IMPORT_INCOMPLETE' }
        return { ok: true, project, studiesLoaded: preview.studyCount }
      } catch (error) { return { ok: false, code: restoreAttempted ? 'LOCAL_IMPORT_INCOMPLETE' : errorCode(error) } }
      finally { busy = false }
    }
  }
}
