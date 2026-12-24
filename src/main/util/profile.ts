import { lstatSync, readdirSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

/** Both source launches (package.json) and installed releases (productName). */
export const PROFILE_NAMES = [
  'strain-co-scientist',
  'Strain Co-Scientist',
  'strainforge-ai',
  'StrainForge AI'
] as const

const selectionFlag = '--strainforge-profile'

function samePath(a: string, b: string): boolean {
  const left = resolve(a)
  const right = resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** An explicit selection is never inferred from data or persisted silently. */
export function requestedProfile(argv: readonly string[]): string | undefined {
  const flags = argv.filter((arg) => arg === selectionFlag || arg.startsWith(selectionFlag + '='))
  if (flags.length === 0) return undefined
  if (flags.length !== 1 || !flags[0].startsWith(selectionFlag + '=')) {
    throw new Error('Specify exactly one --strainforge-profile=<absolute profile directory> option.')
  }
  const value = flags[0].slice(selectionFlag.length + 1)
  if (!isAbsolute(value)) throw new Error('--strainforge-profile requires an absolute profile directory.')
  return value
}

function isRealDirectory(path: string): boolean {
  try {
    if (!lstatSync(path).isDirectory()) {
      throw new Error('Expected a regular directory (not a symbolic link or file)')
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new Error(`Cannot inspect profile directory "${path}": ${String(error)}`)
  }
}

function containsProfile(path: string): boolean {
  if (!isRealDirectory(path)) return false
  const data = join(path, 'data')
  if (!isRealDirectory(data)) return false
  // Even an empty/partially created data directory is significant. Never infer
  // that it is disposable from its name, size, age or missing settings.json.
  // Do not open credential, SQLite or project data during discovery.
  try {
    readdirSync(data)
  } catch (error) {
    throw new Error(`Cannot read profile directory "${data}": ${String(error)}`)
  }
  return true
}

export function chooseProfileDirectory(appData: string, defaultUserData: string, explicit?: string): string {
  const candidates = PROFILE_NAMES.map((name) => join(appData, name))
  // Respect intentional isolated profiles (e.g. a test or --user-data-dir).
  // Do not discover real profiles or redirect a custom launch to them.
  if (!candidates.some((path) => samePath(path, defaultUserData))) {
    if (explicit !== undefined) throw new Error('--strainforge-profile cannot be combined with a custom user-data directory.')
    return defaultUserData
  }

  const existing = candidates.filter(containsProfile)
  if (explicit !== undefined) {
    const selected = existing.find((path) => samePath(path, explicit))
    if (!selected) {
      throw new Error('The selected profile is not an existing StrainForge AI or Strain Co-Scientist profile in the application-data directory.')
    }
    return selected
  }
  if (existing.length > 1) {
    throw new Error('More than one application data profile exists. No profile was selected and no data was merged or moved.\n\n' +
      existing.map((path) => '• ' + path).join('\n') +
      '\n\nQuit all application instances, back up each profile, and explicitly select one with --strainforge-profile=<absolute profile directory>. See docs/profile-recovery.md.')
  }
  // Preserve the sole existing directory in place, including SQLite WAL,
  // credential ciphertext and project registry paths. Nothing is copied.
  return existing[0] ?? defaultUserData
}
