import { existsSync, promises as fs, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Project } from '@shared/domain'

/** Resolve the existing prefix even when the user is creating a new subdirectory. */
function canonicalPath(path: string): string {
  let parent = resolve(path)
  const suffix: string[] = []
  while (!existsSync(parent)) {
    if (dirname(parent) === parent) throw new Error('Project folder is inaccessible')
    suffix.unshift(basename(parent))
    parent = dirname(parent)
  }
  return join(realpathSync(parent), ...suffix)
}

export function containsPath(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

export function checkProjectLocation(path: string, projects: Iterable<Project>, ownId?: string): void {
  const candidate = canonicalPath(path)
  for (const project of projects) {
    if (project.id === ownId) continue
    const existing = canonicalPath(project.folderPath)
    if (containsPath(existing, candidate) || containsPath(candidate, existing)) {
      throw new Error(`Project folders cannot overlap. Choose a location outside "${project.title}".`)
    }
  }
}

/** Include unlinked projects and older nested layouts. Never follow directory links. */
export async function checkRemoval(path: string, projects: Iterable<Project>, ownId?: string): Promise<void> {
  const root = realpathSync(path)
  for (const project of projects) {
    if (project.id !== ownId && containsPath(root, canonicalPath(project.folderPath))) {
      throw new Error('Cannot safely delete a folder containing another project')
    }
  }
  async function inspect(directory: string): Promise<void> {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === 'project.json' && (directory !== root || !ownId)) {
        throw new Error('Cannot safely delete a folder containing another project')
      }
      if (entry.isDirectory()) await inspect(join(directory, entry.name))
    }
  }
  await inspect(root)
}
