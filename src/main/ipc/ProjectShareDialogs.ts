import { BrowserWindow, dialog } from 'electron'
import { constants } from 'node:fs'
import { lstat, link, open, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { TextDecoder } from 'node:util'
import type { Engine } from '../engine/Engine'
import { MAX_SHARE_JSON_BYTES } from '../memory/ProjectShare'
import type { ProjectShareOptions, ProjectSharePreview } from '@shared/projectShare'
import type { AttachProjectFolderResult, ExportFileResult } from '@shared/ipc'

/** Read only a selected regular file, never more than the format's permitted bytes.
 * Keep the exact verified text across preview and import, even if the disk file
 * is modified after the user confirms the preview. */
async function readShareFile(path: string): Promise<string> {
  const before = await lstat(path)
  if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_SHARE_JSON_BYTES) {
    throw new Error('Invalid or oversized project share file')
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || before.ino !== opened.ino || before.dev !== opened.dev ||
        opened.size > MAX_SHARE_JSON_BYTES || opened.size !== before.size) {
      throw new Error('Project share file changed before verification')
    }
    const buffer = Buffer.alloc(opened.size)
    let bytes = 0
    while (bytes < buffer.length) {
      const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, bytes)
      if (!bytesRead) break
      bytes += bytesRead
    }
    const extra = await handle.read(Buffer.alloc(1), 0, 1, bytes)
    const after = await handle.stat()
    if (bytes !== buffer.length || extra.bytesRead || opened.size !== after.size || opened.mtimeMs !== after.mtimeMs) {
      throw new Error('Project share file changed during verification')
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } finally { await handle.close() }
}

/** Prevent imported text from disguising another field or adding a fake
 * instruction to the native confirmation dialog. Only rendering is changed. */
export function display(text: string, length = 200): string {
  const safe = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')
  return safe.length > length ? safe.slice(0, length) + '…' : safe
}
function list(items: string[], zh: boolean, limit = 12): string {
  const visible = items.slice(0, limit).map((item) => '• ' + display(item))
  if (items.length > limit) visible.push(zh ? `…另有 ${items.length - limit} 项未在此列出` : `…${items.length - limit} more not displayed here`)
  return visible.join('\n') || (zh ? '（无）' : '(none)')
}
export function detail(preview: ProjectSharePreview, zh: boolean): string {
  const created = new Date(preview.exportedAt).toLocaleString()
  const size = (preview.totalBytes / 1048576).toFixed(2)
  const omitted = preview.omissionCounts
  const managedCount = omitted?.managedFiles ?? (zh ? '未知（清单不可用）' : 'unknown (inventory unavailable)')
  const omittedCounts = omitted ? (zh
    ? `未包含（仅数量）：${omitted.conversations} 个会话、${omitted.messages} 条消息、${omitted.literatureAttachments} 个文献附件、${managedCount} 个符合条件但未选中的托管文件。不计外部或不支持的文件。`
    : `Omitted (counts only): ${omitted.conversations} conversations, ${omitted.messages} messages, ${omitted.literatureAttachments} literature attachments, ${managedCount} eligible unselected managed files. External or unsupported files are not counted.`) : ''
  return (zh
    ? [
      `格式版本：${preview.version}；导出时间：${created}`,
      `来源标识：${display(preview.originProjectId)}\n修订：${display(preview.revisionId)}\n包标识：${display(preview.packageId)}`,
      `${preview.studyCount} 项研究、${preview.knowledgeCount} 条知识、${preview.literatureCount} 条书目、${preview.attachmentCount} 个附件、${preview.conversationCount} 个会话（${preview.messageCount} 条消息）。${preview.fileCount} 个文件，共 ${size} MiB。`,
      '包含内容：\n' + list(preview.includedCategories, zh),
      `显式选择的托管文件（${preview.selectedFiles.length}）：\n` + list(preview.selectedFiles, zh),
      '遗漏及限制：\n' + list(preview.omissions, zh),
      omittedCounts,
      '包内可能有敏感数据。此格式未加密；完整性校验不能证明发送者身份或数据授权。'
    ]
    : [
      `Format version: ${preview.version}; exported: ${created}`,
      `Origin: ${display(preview.originProjectId)}\nRevision: ${display(preview.revisionId)}\nPackage: ${display(preview.packageId)}`,
      `${preview.studyCount} studies, ${preview.knowledgeCount} knowledge entries, ${preview.literatureCount} citations, ${preview.attachmentCount} attachments, ${preview.conversationCount} conversations (${preview.messageCount} messages). ${preview.fileCount} files, ${size} MiB.`,
      'Included scope:\n' + list(preview.includedCategories, zh),
      `Explicitly selected managed files (${preview.selectedFiles.length}):\n` + list(preview.selectedFiles, zh),
      'Omissions and limitations:\n' + list(preview.omissions, zh),
      omittedCounts,
      'The package may contain sensitive data. It is not encrypted; integrity checks do not authenticate the sender or establish permission to share.'
     ]).filter(Boolean).join('\n\n')
}

/** Native confirmation is required even if a trusted renderer calls export
 * directly. No IPC method accepts an arbitrary import/export path or raw text. */
export function projectShareDialogs(engine: Engine) {
  let busy = false
  const getWindow = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  return {
    async export(projectId: string, options: ProjectShareOptions): Promise<ExportFileResult> {
      if (busy) return { ok: false, message: 'Another project sharing operation is in progress' }
      busy = true
      let temporary: string | undefined
      try {
        const { filename, contents, preview } = await engine.exportProjectShare(projectId, options)
        const win = getWindow()
        const zh = engine.getSettings().ui.locale === 'zh-CN'
        const review = {
          type: 'question' as const,
          title: zh ? '复核项目分享范围' : 'Review project share scope',
          message: display(preview.title),
          detail: detail(preview, zh) + '\n\n' + (zh
            ? '只有确认有权分享所列内容后才继续。项目仍保持原样。'
            : 'Proceed only if you are authorized to share the listed content. The original project remains unchanged.'),
          buttons: zh ? ['取消', '确认范围并选择保存位置'] : ['Cancel', 'Confirm scope and choose save location'],
          defaultId: 0, cancelId: 0, noLink: true
        }
        const confirmed = win ? await dialog.showMessageBox(win, review) : await dialog.showMessageBox(review)
        if (confirmed.response !== 1) return { ok: false, cancelled: true }
        const save = { defaultPath: filename, filters: [{ name: 'StrainForge project share', extensions: ['sfproj'] }] }
        const picked = win ? await dialog.showSaveDialog(win, save) : await dialog.showSaveDialog(save)
        if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true }
        if (!picked.filePath.toLowerCase().endsWith('.sfproj')) throw new Error('Choose a .sfproj filename for the share package')

        const candidate = `${picked.filePath}.${randomUUID()}.tmp`
        const handle = await open(candidate, 'wx', 0o600)
        temporary = candidate
        try { await handle.writeFile(contents, 'utf8'); await handle.sync() } finally { await handle.close() }
        // Publish only a fully written file, and never replace an existing one.
        // On filesystems without hard-link support, fail safely and ask for a
        // supported location rather than using an overwriting rename.
        await link(candidate, picked.filePath)
        return { ok: true, path: picked.filePath }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      } finally {
        if (temporary) await rm(temporary, { force: true }).catch(() => console.error('Could not remove temporary share package'))
        busy = false
      }
    },

    async import(): Promise<AttachProjectFolderResult> {
      if (busy) return { ok: false, message: 'Another project sharing operation is in progress' }
      busy = true
      try {
        const win = getWindow()
        const zh = engine.getSettings().ui.locale === 'zh-CN'
        const options = { properties: ['openFile'] as Array<'openFile'>, filters: [{ name: 'StrainForge project share', extensions: ['sfproj'] }] }
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true }
        const contents = await readShareFile(picked.filePaths[0])
        const preview = await engine.previewProjectShareImport(contents)
        const duplicate = preview.existing.some((project) => project.relation === 'same-package' || project.relation === 'same-revision')
        const relations = zh
          ? { 'same-package': '相同包', 'same-revision': '相同修订', 'same-origin': '同一来源的其他修订' }
          : { 'same-package': 'same package', 'same-revision': 'same revision', 'same-origin': 'other revision of this origin' }
        const existing = preview.existing.map((project) =>
          `${display(project.title)} [${display(project.projectId)}] — ${relations[project.relation]}`)
        const historicalChanges = zh
          ? `不继承历史待确认提议：${preview.historicalProposalsDiscarded} 项；不可用历史选择：${preview.unavailableSelections} 项。`
          : `Historical pending proposals not carried over: ${preview.historicalProposalsDiscarded}; unavailable historical selections: ${preview.unavailableSelections}.`
        const review = {
          type: 'question' as const,
          title: zh ? '已校验项目分享包 · 只读预览' : 'Verified project share · read-only preview',
          message: display(preview.title),
          detail: detail(preview, zh) + '\n\n' + (zh ? '本地相关项目：\n' : 'Related local projects:\n') +
            list(existing, zh) + '\n\n' + historicalChanges + '\n\n' + (zh
              ? '导入只会在选定位置创建独立副本，不会覆盖现有项目，也不会自动执行历史操作或调用外部服务。'
              : 'Import creates only an independent copy in the selected location. It will not overwrite any project or automatically execute historical actions or call external services.'),
          buttons: zh
            ? ['取消', duplicate ? '确认创建重复副本并选择位置' : '确认创建独立副本并选择位置']
            : ['Cancel', duplicate ? 'Confirm duplicate copy and choose location' : 'Confirm independent copy and choose location'],
          defaultId: 0, cancelId: 0, noLink: true
        }
        const confirmed = win ? await dialog.showMessageBox(win, review) : await dialog.showMessageBox(review)
        if (confirmed.response !== 1) return { ok: false, cancelled: true }
        const destinationOptions = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
        const destination = win ? await dialog.showOpenDialog(win, destinationOptions) : await dialog.showOpenDialog(destinationOptions)
        if (destination.canceled || !destination.filePaths[0]) return { ok: false, cancelled: true }
        const project = await engine.restoreProjectShare(contents, destination.filePaths[0], { allowDuplicate: duplicate })
        if (project.shareImportIncomplete) throw new Error('The shared-project import remains incomplete')
        // Receipt is informational. A dialog error must not turn a successful,
        // independently committed copy into a misleading failure.
        const receipt = {
          type: 'info' as const,
          title: zh ? '已导入独立项目副本' : 'Independent project copy imported',
          message: display(project.title),
          detail: detail(preview, zh) + '\n\n' + historicalChanges + '\n\n' +
            (zh ? `本地项目：${display(project.id)}\n位置：${display(project.folderPath, 1024)}`
              : `Local project: ${display(project.id)}\nLocation: ${display(project.folderPath, 1024)}`),
          buttons: ['OK'], noLink: true
        }
        try {
          if (win) await dialog.showMessageBox(win, receipt)
          else await dialog.showMessageBox(receipt)
        } catch { /* the import has already completed */ }
        return { ok: true, project, studiesLoaded: preview.studyCount }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      } finally { busy = false }
    }
  }
}
