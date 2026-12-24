import type { TeamDiscussionEntry } from '@shared/teamReview'
import { useEffect, useRef, useState } from 'react'
import type { Project } from '@shared/domain'
import type { ProjectShareFileCandidate } from '@shared/projectShare'
import type {
  TeamClientConnection, TeamClientDraft, TeamClientMember, TeamClientProject, TeamClientResult,
  TeamClientRevision, TeamClientTeam, ProjectClientMember
} from '@shared/teamWorkspaceClient'
import { Drawer } from './Drawer'
import { useI18n } from '../i18n'

function byteLabel(size: number): string { return `${(size / 1048576).toFixed(2)} MiB` }

/** Separate opt-in workspace: no implicit sync, no token storage or model/tool integration. */
export function TeamWorkspace({ localProjects, onClose, onImported, onRefreshLocal }: {
  localProjects: Project[]
  onClose: () => void
  onImported: (project: Project) => Promise<void>
  onRefreshLocal: () => Promise<void>
}): JSX.Element {
  const { locale } = useI18n()
  const tr = (en: string, zh: string) => locale === 'zh-CN' ? zh : en
  const tokenRef = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  const [connection, setConnection] = useState<TeamClientConnection | null>(null)
  const [teams, setTeams] = useState<TeamClientTeam[]>([])
  const [teamId, setTeamId] = useState('')
  const [projects, setProjects] = useState<TeamClientProject[]>([])
  const [projectId, setProjectId] = useState('')
  const [members, setMembers] = useState<TeamClientMember[]>([])
  const [projectMembers, setProjectMembers] = useState<ProjectClientMember[]>([])
  const [drafts, setDrafts] = useState<TeamClientDraft[]>([])
  const [revisions, setRevisions] = useState<TeamClientRevision[]>([])
  const [discussionTarget, setDiscussionTarget] = useState<{type:'draft'|'revision';id:string;baseRevision:string|null}|null>(null)
  const [discussionEntries,setDiscussionEntries]=useState<TeamDiscussionEntry[]>([])
  const [discussionText,setDiscussionText]=useState('')
  const [decision,setDecision]=useState<'approve'|'request-changes'|'note'|null>(null)
  const discussionOperation=useRef<string|null>(null)
  function resetDiscussion(){ setDiscussionTarget(null);setDiscussionEntries([]);setDiscussionText('');setDecision(null);discussionOperation.current=null }
  async function openDiscussion(type:'draft'|'revision',id:string,baseRevision:string|null){
    resetDiscussion()
    const entries=get(await window.api.teamDiscussion(teamId,projectId,type,id))
    if(entries){setDiscussionTarget({type,id,baseRevision});setDiscussionEntries(entries)}
  }
  const [base, setBase] = useState('')
  const [teamName, setTeamName] = useState('')
  const [projectName, setProjectName] = useState('')
  const [grantUser, setGrantUser] = useState('')
  const [grantScope, setGrantScope] = useState<'team' | 'project'>('project')
  const [grantRole, setGrantRole] = useState('viewer')
  const [localId, setLocalId] = useState('')
  const [files, setFiles] = useState<ProjectShareFileCandidate[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [chat, setChat] = useState(false)
  const [attachments, setAttachments] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    // Main-process session metadata only. No network request on mount.
    void window.api.teamStatus().then(state => { if (!cancelled) setConnection(state) }, () => {})
    return () => { cancelled = true }
  }, [])
  function message(code?: string): string {
    if (code === 'MUTATION_OUTCOME_UNKNOWN' || code === 'RECONCILE_REQUIRED') return tr('Remote outcome is uncertain. Reconcile this project, inspect the refreshed lists and explicitly choose a new operation; no automatic retry is performed.', '远程操作结果不确定。请核对本项目，复核刷新后的列表，然后明确选择新的操作；不会自动重试。')
    if (code === 'CONFLICT' || code?.includes('CONFLICT') || code === 'STALE_BASE') {
      return tr('Base or draft conflict: refresh and review the latest revision. Nothing is automatically merged or retried.',
        '基准或草稿冲突：请刷新并复核最新修订。系统不会自动合并或重试。')
    }
    if (code === 'FORBIDDEN' || code === 'UNAUTHORIZED') return tr('Access denied or credential expired. Check the assigned role and reconnect if needed.', '访问遭拒或凭据已失效，请检查角色，必要时重新连接。')
    if (code === 'LOCAL_ORIGIN_REQUIRED') return tr('Use an explicit HTTP loopback address, for example http://127.0.0.1:8787.', '请使用明确的 HTTP 回环地址，例如 http://127.0.0.1:8787。')
    if (code === 'DISCONNECTED') return tr('Not connected to Team Workspace.', '尚未连接团队工作区。')
    if (code === 'PACKAGE_INTEGRITY') return tr('Package integrity verification failed; nothing was imported.', '分享包完整性验证失败，未导入内容。')
    if (code === 'LOCAL_IMPORT_INCOMPLETE') return tr('Local import did not finish. Check the refreshed project list for a marked incomplete copy; existing projects were not overwritten.', '本地导入未完成。请检查刷新后的项目列表中是否有标记为未完成的副本；现有项目未被覆盖。')
    return tr('Operation failed. Refresh the current remote state before attempting any mutation again.', '操作失败。再次进行更改前请刷新当前远程状态。') + (code ? ` (${code})` : '')
  }
  async function act(fn: () => Promise<void>) {
    if (running.current) return
    running.current = true; setBusy(true); setNotice(''); setError('')
    try { await fn() }
    catch { setError(message()) }
    finally { running.current = false; setBusy(false) }
  }
  function get<T>(result: TeamClientResult<T>): T | undefined {
    if (!result.ok && !result.cancelled) setError(message(result.code))
    return result.ok ? result.value : undefined
  }
  function resetProject() {
    resetDiscussion()
    setProjectId(''); setProjectMembers([]); setDrafts([]); setRevisions([]); setBase(''); setConfirmed(false)
  }
  function resetTeam() {
    setTeamId(''); setProjects([]); setMembers([]); resetProject()
  }
  async function refreshTeams() {
    resetTeam()
    const result = get(await window.api.teamListTeams())
    setTeams(result ?? [])
  }
  async function chooseTeam(id: string) {
    setTeamId(id); setProjects([]); setMembers([]); resetProject()
    if (!id) return
    const [p, m] = await Promise.all([window.api.teamListProjects(id), window.api.teamListTeamMembers(id)])
    setProjects(get(p) ?? []); setMembers(get(m) ?? [])
  }
  async function chooseProject(id: string) {
    resetDiscussion()
    setProjectId(id); setDrafts([]); setRevisions([]); setProjectMembers([]); setBase(''); setConfirmed(false)
    if (!id || !teamId) return
    const [d, r, m] = await Promise.all([
      window.api.teamListDrafts(teamId, id), window.api.teamListRevisions(teamId, id), window.api.teamListProjectMembers(teamId, id)
    ])
    // Viewers intentionally do not see drafts. Do not suppress errors for
    // version and membership queries.
    if (!d.ok && d.code !== 'FORBIDDEN') get(d)
    const vs = (get(r) ?? []).sort((a,b) => b.sequence - a.sequence)
    setDrafts(d.ok ? d.value ?? [] : []); setRevisions(vs); setBase(vs[0]?.id ?? '')
    setProjectMembers(get(m) ?? [])
  }
  async function chooseLocal(id: string) {
    setLocalId(id); setFiles([]); setSelected(new Set()); setChat(false); setAttachments(false); setConfirmed(false)
    if (id) setFiles(await window.api.listShareableProjectFiles(id))
  }
  async function connect() {
    const token = tokenRef.current?.value ?? ''
    if (tokenRef.current) tokenRef.current.value = ''
    await act(async () => {
      const result = get(await window.api.teamConnect({ url, token }))
      if (result) { setConnection(result); await refreshTeams() }
      else setConnection(await window.api.teamStatus())
    })
  }
  async function disconnect() {
    await window.api.teamDisconnect()
    setConnection(null); setTeams([]); resetTeam(); setLocalId(''); setFiles([]); setSelected(new Set())
    setConfirmed(false); setChat(false); setAttachments(false)
    if (tokenRef.current) tokenRef.current.value = ''
  }
  const actor = connection?.actor.userId
  const teamRole = members.find(item => item.userId === actor)?.role
  const projectRole = projectMembers.find(item => item.userId === actor)?.role
  const mayCreateProject = teamRole === 'owner' || teamRole === 'admin'
  const mayUpload = projectRole === 'owner' || projectRole === 'contributor'
  const mayPublish = projectRole === 'owner' || projectRole === 'reviewer'
  const mayManageProject = projectRole === 'owner'
  const mayManageTeam = teamRole === 'owner' || teamRole === 'admin'

  return (
    <Drawer title={tr('Team Workspace', '团队工作区')} wide onClose={() => { if (!running.current) onClose() }}>
      <div className="drawer-body col gap-md">
        <p className="hint">{tr('Local-first development service. Explicit connect only; no cloud collaboration or automatic synchronization. Your local projects remain independent.',
          '本地优先开发服务。仅显式连接，不提供云端协作或自动同步。本地项目保持独立。')}</p>
        {!connection ? (
          <div className="card col gap-sm">
            <label className="field">
              <span>{tr('Local service URL', '本地服务地址')}</span>
              <input aria-label={tr('Local service URL', '本地服务地址')} placeholder="http://127.0.0.1:8787" value={url} onChange={e => setUrl(e.target.value)} disabled={busy} />
            </label>
            <label className="field">
              <span>{tr('Provisioned access token', '已分配的访问令牌')}</span>
              <input aria-label={tr('Provisioned access token', '已分配的访问令牌')} type="password" ref={tokenRef} autoComplete="off" spellCheck={false} disabled={busy} />
            </label>
            <button className="btn btn-primary" type="button" disabled={busy || !url.trim()} onClick={() => void connect()}>{tr('Connect', '连接')}</button>
            <span className="hint">{tr('The token is cleared from this form and retained only in main-process memory until disconnect or app exit.', '令牌提交后清空输入框，仅保留在主进程内存中，直至断开连接或退出。')}</span>
          </div>
        ) : (
          <>
            <div className="card col gap-xs">
              <strong>{connection.origin}</strong>
              <span>{tr('User', '用户')}: {connection.actor.userId} · {tr('Device', '设备')}: {connection.actor.deviceId}</span>
              <div className="row gap-sm wrap">
                <button type="button" className="btn" disabled={busy} onClick={() => void act(refreshTeams)}>{tr('Refresh teams', '刷新团队')}</button>
                <button type="button" className="btn" disabled={busy} onClick={() => void act(disconnect)}>{tr('Disconnect', '断开连接')}</button>
              </div>
            </div>
            <div className="card col gap-sm">
              <label className="field">
                <span>{tr('Team', '团队')}</span>
                <select aria-label={tr('Team', '团队')} disabled={busy} value={teamId} onChange={e => { const id = e.target.value; void act(() => chooseTeam(id)) }}>
                  <option value="">{tr('Select team', '选择团队')}</option>
                  {teams.map(team => <option value={team.id} key={team.id}>{team.name}</option>)}
                </select>
              </label>
              <div className="row gap-xs">
                <input aria-label={tr('New team name', '新团队名称')} placeholder={tr('New team name', '新团队名称')} disabled={busy} value={teamName} onChange={e => setTeamName(e.target.value)} />
                <button type="button" className="btn" disabled={busy || !teamName.trim()} onClick={() => void act(async () => {
                  const team = get(await window.api.teamCreateTeam(teamName.trim()))
                  if (team) { setTeamName(''); await refreshTeams(); await chooseTeam(team.id) }
                })}>{tr('Create team', '创建团队')}</button>
              </div>
              {teamId && (
                <>
                  <strong>{tr('Team members', '团队成员')}</strong>
                  <ul>{members.map(member => <li key={member.userId}>{member.userId} — {member.role}</li>)}</ul>
                  <label className="field">
                    <span>{tr('Team project', '团队项目')}</span>
                    <select aria-label={tr('Team project', '团队项目')} value={projectId} disabled={busy} onChange={e => { const id = e.target.value; void act(() => chooseProject(id)) }}>
                      <option value="">{tr('Select team project', '选择团队项目')}</option>
                      {projects.map(project => <option value={project.id} key={project.id}>{project.name}</option>)}
                    </select>
                  </label>
                  {mayCreateProject && (
                    <div className="row gap-xs">
                      <input aria-label={tr('New team project name', '新团队项目名称')} placeholder={tr('New team project name', '新团队项目名称')} disabled={busy} value={projectName} onChange={e => setProjectName(e.target.value)} />
                      <button type="button" className="btn" disabled={busy || !projectName.trim()} onClick={() => void act(async () => {
                        const project = get(await window.api.teamCreateProject(teamId, projectName.trim()))
                        if (project) { setProjectName(''); await chooseTeam(teamId); await chooseProject(project.id) }
                      })}>{tr('Create empty project', '创建空项目')}</button>
                    </div>
                  )}
                </>
              )}
            </div>
            {teamId && (mayManageTeam || mayManageProject) && (
              <div className="card col gap-sm">
                <strong>{tr('Member access', '成员权限')}</strong>
                <select aria-label={tr('Membership scope', '成员资格范围')} value={grantScope} disabled={busy} onChange={e => {
                  const scope = e.target.value as 'team' | 'project'; setGrantScope(scope); setGrantRole(scope === 'team' ? 'member' : 'viewer')
                }}>
                  <option value="team" disabled={!mayManageTeam}>{tr('Team membership', '团队成员资格')}</option>
                  <option value="project" disabled={!mayManageProject}>{tr('Project membership', '项目成员资格')}</option>
                </select>
                <input aria-label={tr('Provisioned user identifier', '已分配用户标识')} placeholder={tr('Provisioned user identifier', '已分配用户标识')} disabled={busy} value={grantUser} onChange={e => setGrantUser(e.target.value)} />
                <select aria-label={tr('Membership role', '成员角色')} disabled={busy} value={grantRole} onChange={e => setGrantRole(e.target.value)}>
                  {(grantScope === 'team' ? ['member', 'admin'] : ['viewer', 'reviewer', 'contributor']).map(role => <option key={role} value={role}>{role}</option>)}
                </select>
                <div className="row gap-xs wrap">
                  {[true, false].map(grant => (
                    <button key={String(grant)} type="button" className="btn" disabled={busy || !grantUser.trim() || (grantScope === 'team' ? !mayManageTeam : !mayManageProject)} onClick={() => void act(async () => {
                      const result = get(await window.api.teamSetMember(teamId, grantScope === 'project' ? projectId : null, grantUser.trim(), grant ? grantRole : null))
                      if (result) {
                        const current = projectId; await chooseTeam(teamId); if (current) await chooseProject(current)
                      }
                    })}>{grant ? tr('Grant/change role', '授予/更改角色') : tr('Remove access', '移除访问权限')}</button>
                  ))}
                </div>
                <span className="hint">{tr('Team and project grants are distinct. This is for locally provisioned users only; the server enforces current access and owner protection.', '团队与项目权限彼此独立。仅适用于已分配的本地用户；服务端检查当前权限与所有者保护。')}</span>
              </div>
            )}
            {projectId && (
              <>
                <div className="card col gap-sm">
                  <div className="row gap-xs wrap">
                    <strong>{tr('Project members', '项目成员')}</strong><span className="spacer" />
                    <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void act(() => chooseProject(projectId))}>{tr('Refresh project', '刷新项目')}</button>
                    <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void act(async () => {
                      const outcome = get(await window.api.teamReconcile(teamId, projectId))
                      if (outcome) {
                        await chooseProject(projectId)
                        setNotice(outcome === 'found' ? tr('Remote operation confirmed. Review the refreshed records.', '已确认远程操作，请复核刷新后的记录。') : outcome === 'not-found'
                          ? tr('Not visible yet; this does not prove failure. Review the refreshed records before a separate new operation.', '尚未发现，不代表失败。开展新的独立操作前请复核刷新后的记录。')
                          : tr('No unresolved operation in this session.', '本会话没有待核对操作。'))
                      }
                    })}>{tr('Reconcile uncertain operation', '核对结果不确定的操作')}</button>
                  </div>
                  <ul>{projectMembers.map(member => <li key={member.userId}>{member.userId} — {member.role}</li>)}</ul>
                  <strong>{tr('Published revisions', '已发布修订')}</strong>
                  {revisions.length === 0 && <span className="hint">{tr('No published revisions.', '尚无已发布修订。')}</span>}
                  {revisions.map(revision => (
                    <div key={revision.id} className="card row gap-sm wrap">
                      <div className="col gap-xs" style={{ flex: 1, minWidth: 200 }}>
                        <strong>#{revision.sequence} · {revision.createdBy}</strong>
                        <span style={{ overflowWrap: 'anywhere' }} className="hint">{revision.id} · {byteLabel(revision.receipt.bytes)}</span>
                      </div>
                      <button type="button" className="btn" disabled={busy} onClick={()=>void act(()=>openDiscussion('revision',revision.id,null))}>{tr('Discussion','讨论')}</button>
                      <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => {
                        const res = await window.api.teamImportRevision(teamId, projectId, revision.id)
                        if (res.ok && res.project) { await onImported(res.project); setNotice(tr('Independent local project imported.', '独立本地项目已导入。')) }
                        else if (!res.cancelled) {
                          try { await onRefreshLocal() } finally { setError(message(res.code)) }
                        }
                      })}>{tr('Import independent copy', '导入独立副本')}</button>
                    </div>
                  ))}
                  <strong>{tr('Draft review', '草稿复核')}</strong>
                  {drafts.length === 0 && <span className="hint">{tr('No visible drafts.', '没有可见草稿。')}</span>}
                  {drafts.map(draft => (
                    <div key={draft.id} className="card row gap-sm wrap">
                      <div className="col gap-xs" style={{ flex: 1, minWidth: 200 }}>
                        <strong>{draft.status} · {draft.createdBy}</strong>
                        <span className="hint" style={{ overflowWrap: 'anywhere' }}>{draft.id} · {byteLabel(draft.receipt.bytes)} · {tr('Base', '基准')}: {draft.baseRevision ?? '—'}</span>
                      </div>
                      <button type="button" className="btn" disabled={busy} onClick={()=>void act(()=>openDiscussion('draft',draft.id,draft.baseRevision))}>{tr('Discussion','讨论')}</button>
                      {mayPublish && draft.status === 'draft' && (
                        <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => {
                          const revision = get(await window.api.teamPublishDraft(teamId, projectId, draft.id))
                          if (revision) { await chooseProject(projectId); setNotice(tr('Revision published.', '修订已发布。')) }
                        })}>{tr('Review & publish', '复核并发布')}</button>
                      )}
                    </div>
                  ))}
                </div>
                {discussionTarget && <div className="card col gap-sm">
                  <div className="row gap-sm wrap"><strong>{tr('Human discussion','人工讨论')} · {discussionTarget.type} {discussionTarget.id}</strong>
                    <button type="button" className="btn" disabled={busy} onClick={resetDiscussion}>{tr('Close','关闭')}</button>
                    <button type="button" className="btn" disabled={busy} onClick={()=>void act(async()=>{const entries=get(await window.api.teamDiscussion(teamId,projectId,discussionTarget.type,discussionTarget.id));if(entries)setDiscussionEntries(entries)})}>{tr('Refresh discussion','刷新讨论')}</button>
                  </div>
                  {discussionEntries.length===0 && <span className="hint">{tr('No discussion records.','暂无讨论记录。')}</span>}
                  {discussionEntries.map(entry=><div key={entry.id} className="card col gap-xs">
                    <strong>{entry.createdBy} · {entry.kind}{entry.decision?' · '+entry.decision:''}</strong>
                    <span className="hint">{new Date(entry.createdAt).toLocaleString()}</span>
                    <span style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{entry.text}</span>
                  </div>)}
                  {projectRole && projectRole!=='viewer' && <>
                    <label className="field"><span>{tr('Record type','记录类型')}</span><select disabled={busy} value={decision??''} onChange={e=>{setDecision((e.target.value||null) as typeof decision);discussionOperation.current=null}}>
                      <option value="">{tr('Comment','评论')}</option>
                      {mayPublish&&discussionTarget.type==='draft'&&<>
                      <option value="approve">{tr('Review: approve','复核：同意')}</option>
                      <option value="request-changes">{tr('Review: request changes','复核：请求修改')}</option>
                      <option value="note">{tr('Review: note','复核：备注')}</option>
                      </>}
                    </select></label>
                    <textarea aria-label={tr('Discussion text','讨论文本')} value={discussionText} maxLength={2000} disabled={busy} onChange={e=>{setDiscussionText(e.target.value);discussionOperation.current=null}}/>
                    <span className="hint">{tr('A review record is not publication. No automatic action follows.','复核记录并非发布，不会触发自动操作。')}</span>
                    <button type="button" className="btn" disabled={busy||!discussionText.trim()} onClick={()=>void act(async()=>{
                      discussionOperation.current??=crypto.randomUUID()
                      const reply=await window.api.teamAppendDiscussion(teamId,projectId,discussionTarget.type,discussionTarget.id,{operationId:discussionOperation.current,text:discussionText,decision,baseRevision:decision?discussionTarget.baseRevision:null})
                      if(reply.ok&&reply.value){
                        setDiscussionEntries(previous=>previous.some(entry=>entry.id===reply.value!.id)?previous:[...previous,reply.value!])
                        setDiscussionText('');setDecision(null);discussionOperation.current=null
                        setNotice(tr('Discussion record saved.','讨论记录已保存。'))
                      }else if(!reply.cancelled){
                        setError(reply.code==='MUTATION_OUTCOME_UNKNOWN'?tr('Outcome uncertain. Refresh discussion first; retry unchanged text to reuse the same operation ID.','结果不确定。先刷新讨论；保持文本不变重试可复用同一操作编号。'):message(reply.code))
                      }
                    })}>{tr('Review & record','复核并记录')}</button>
                  </>}
                </div>}
                {mayUpload && (
                  <div className="card col gap-sm">
                    <strong>{tr('Upload a new draft from a local project', '从本地项目上传新草稿')}</strong>
                    <label className="field">
                      <span>{tr('Local project', '本地项目')}</span>
                      <select aria-label={tr('Local project', '本地项目')} value={localId} disabled={busy} onChange={e => { const id = e.target.value; void act(() => chooseLocal(id)) }}>
                        <option value="">{tr('Select local project', '选择本地项目')}</option>
                        {localProjects.filter(p => !p.shareImportIncomplete).map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>{tr('Explicit base revision', '明确基准修订')}</span>
                      <select aria-label={tr('Explicit base revision', '明确基准修订')} value={base} disabled={busy} onChange={e => { setBase(e.target.value); setConfirmed(false) }}>
                        <option value="">{tr('None / first revision only', '无 / 仅首次修订')}</option>
                        {revisions.map(revision => <option key={revision.id} value={revision.id}>#{revision.sequence} · {revision.id}</option>)}
                      </select>
                    </label>
                    <span className="hint">{tr('Base project records, scoped studies and knowledge are included. Optional chats, literature attachments and managed files are off by default. Review all sensitive data; upload is not encrypted by the .sfproj format.',
                      '包含基础项目记录、项目范围研究和知识。聊天、文献附件和托管文件默认不选。请复核敏感内容；.sfproj 格式本身不加密。')}</span>
                    <label className="checkbox-row"><input type="checkbox" disabled={busy} checked={chat} onChange={e => { setChat(e.target.checked); setConfirmed(false) }} />{tr('Include project chat', '包含项目聊天')}</label>
                    <label className="checkbox-row"><input type="checkbox" disabled={busy} checked={attachments} onChange={e => { setAttachments(e.target.checked); setConfirmed(false) }} />{tr('Include literature attachments', '包含文献附件')}</label>
                    <div className="col gap-xs" style={{ maxHeight: 180, overflowY: 'auto' }}>
                      {files.map(file => <label key={file.path} className="checkbox-row">
                        <input type="checkbox" disabled={busy} checked={selected.has(file.path)} onChange={e => {
                          const checked = e.target.checked; setSelected(previous => { const next = new Set(previous); if (checked) next.add(file.path); else next.delete(file.path); return next }); setConfirmed(false)
                        }} />
                        <span style={{ overflowWrap: 'anywhere' }}>{file.path} · {byteLabel(file.bytes)}</span>
                      </label>)}
                    </div>
                    <label className="checkbox-row"><input type="checkbox" disabled={busy || !localId} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{tr('I reviewed the selected scope and have permission to upload it.', '已复核选定范围，并有权上传。')}</label>
                    <button className="btn btn-primary" type="button" disabled={busy || !localId || !confirmed} onClick={() => void act(async () => {
                      const uploaded = get(await window.api.teamUploadDraft(localId, teamId, projectId, base || null, {
                        confirmedScope: true, includeChat: chat, includeLiteratureAttachments: attachments, selectedFiles: [...selected]
                      }))
                      if (uploaded) { await chooseProject(projectId); setNotice(tr('Draft uploaded, pending explicit review and publication.', '草稿已上传，等待明确复核及发布。')) }
                    })}>{tr('Review & upload draft', '复核并上传草稿')}</button>
                  </div>
                )}
              </>
            )}
          </>
        )}
        {busy && <div role="status">{tr('Working…', '处理中…')}</div>}
        {notice && <div role="status">{notice}</div>}
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="drawer-footer"><span className="spacer" /><button className="btn" type="button" disabled={busy} onClick={onClose}>{tr('Close', '关闭')}</button></div>
    </Drawer>
  )
}
