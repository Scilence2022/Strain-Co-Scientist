import { safeStorage } from 'electron'
import type { AppSettings } from '@shared/domain'

const ENCRYPTED_PREFIX = 'enc:v1:'

/**
 * Symmetric local secret cipher. In Electron this delegates to the OS keychain
 * via `safeStorage` (macOS Keychain, Windows DPAPI, Linux libsecret). Tests can
 * inject a deterministic stub to verify persistence without an OS keychain.
 */
export interface SecretCipher {
  readonly available: boolean
  encrypt(plain: string): string
  decrypt(encoded: string): string
}

export function electronSecretCipher(): SecretCipher {
  const available = (): boolean => {
    try {
      if (!safeStorage?.isEncryptionAvailable()) return false
      if (process.platform !== 'linux') return true
      const backend = safeStorage.getSelectedStorageBackend?.()
      return Boolean(backend && backend !== 'basic_text' && backend !== 'unknown')
    } catch {
      return false
    }
  }
  return {
    get available() {
      return available()
    },
    encrypt(plain: string): string {
      return safeStorage.encryptString(plain).toString('base64')
    },
    decrypt(encoded: string): string {
      return safeStorage.decryptString(Buffer.from(encoded, 'base64'))
    }
  }
}

export function isEncryptedSecret(value: string | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX)
}

function mapSecrets(settings: AppSettings, transform: (value: string, slot: string) => string): AppSettings {
  const optional = (value: string | undefined, slot: string) =>
    transform(value ?? '', slot) || (value === undefined ? undefined : '')
  const copy = structuredClone(settings)
  for (const [provider, account] of Object.entries(copy.llm.providers)) {
    if (!account) continue
    account.apiKey = transform(account.apiKey, `provider:${provider}`)
    for (const [id, profile] of Object.entries(account.profiles ?? {})) {
      if (profile) profile.apiKey = transform(profile.apiKey ?? '', `profile:${provider}:${id}`)
    }
  }
  copy.mcp.deepResearch.accessToken = optional(copy.mcp.deepResearch.accessToken, 'mcp:deepResearch')
  copy.mcp.codexomics.accessToken = optional(copy.mcp.codexomics.accessToken, 'mcp:codexomics')
  for (const srv of copy.mcp.servers ?? []) {
    if (srv) srv.accessToken = optional(srv.accessToken, `registry:${srv.id}`)
  }
  if (copy.mcpServer) {
    copy.mcpServer.accessToken = transform(copy.mcpServer.accessToken ?? '', 'mcp:exposure') || undefined
  }
  return copy
}

export type SavedSecrets = Map<string, { encrypted: string; readable: boolean }>

/** Persist only secure ciphertext. Degraded environments can still use session-only credentials. */
export function encryptSettingsSecrets(
  settings: AppSettings,
  cipher: SecretCipher,
  previous: Readonly<SavedSecrets> = new Map(),
  saved: SavedSecrets = new Map()
): AppSettings {
  const available = cipher.available
  return mapSecrets(settings, (value, slot) => {
    const existing = previous.get(slot)
    if (!value || !available) {
      if (existing && (value || !existing.readable)) {
        saved.set(slot, existing)
        return existing.encrypted
      }
      return ''
    }
    try {
      const encrypted = `${ENCRYPTED_PREFIX}${cipher.encrypt(value)}`
      saved.set(slot, { encrypted, readable: true })
      return encrypted
    } catch {
      throw new Error('Could not save credentials securely. Unlock the OS credential store and try again.')
    }
  })
}

/** Read legacy plaintext for migration and track ciphertext that could not be unlocked. */
export function decryptSettingsSecrets(
  settings: AppSettings,
  cipher: SecretCipher,
  saved: SavedSecrets = new Map()
): AppSettings {
  const available = cipher.available
  return mapSecrets(settings, (value, slot) => {
    if (!isEncryptedSecret(value)) return value
    if (available) {
      try {
        const plain = cipher.decrypt(value.slice(ENCRYPTED_PREFIX.length))
        saved.set(slot, { encrypted: value, readable: true })
        return plain
      } catch {
        // Leave this ciphertext on disk until the credential is replaced.
      }
    }
    saved.set(slot, { encrypted: value, readable: false })
    return ''
  })
}
