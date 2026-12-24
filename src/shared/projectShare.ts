import type { ProjectBackupPreview } from './ipc'

export interface ProjectShareOptions {
  confirmedScope: true
  includeChat: boolean
  includeLiteratureAttachments: boolean
  /** Exact relative managed file paths; directories and external files are never followed. */
  selectedFiles: string[]
}

export interface ProjectShareFileCandidate {
  path: string
  bytes: number
}

/** Counts only: intentionally omitted data remains unavailable, not missing
 * or implicitly attached. null means a bounded inventory could not count it. */
export interface ProjectShareOmissionCounts {
  conversations: number
  messages: number
  literatureAttachments: number
  managedFiles: number | null
}

export interface ProjectShareManifest {
  format: 'strainforge-project-share'
  version: 1
  packageId: string
  originProjectId: string
  revisionId: string
  exportedAt: number
  includedCategories: string[]
  omissions: string[]
  omissionCounts?: ProjectShareOmissionCounts
  selectedFiles: string[]
  manifestSha256: string
}

export interface ProjectSharePreview extends ProjectBackupPreview {
  version: 1
  packageId: string
  originProjectId: string
  revisionId: string
  includedCategories: string[]
  omissions: string[]
  omissionCounts?: ProjectShareOmissionCounts
  selectedFiles: string[]
}
