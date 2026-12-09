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
      return typeof safeStorage?.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()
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

export function encryptSecret(value: string, cipher: SecretCipher): string {
  if (!value || isEncryptedSecret(value) || !cipher.available) return value
  try {
    return `${ENCRYPTED_PREFIX}${cipher.encrypt(value)}`
  } catch (err) {
    console.error('Could not encrypt credential with OS keychain; storing unencrypted fallback', err)
    return value
  }
}

export function decryptSecret(value: string, cipher: SecretCipher): string {
  if (!isEncryptedSecret(value)) return value
  if (!cipher.available) {
    console.warn('Encrypted credential found in settings, but OS keychain encryption is unavailable')
    return ''
  }
  try {
    return cipher.decrypt(value.slice(ENCRYPTED_PREFIX.length))
  } catch (err) {
    console.error('Could not decrypt stored credential; re-enter it in Settings', err)
    return ''
  }
}

function mapSecrets(settings: AppSettings, transform: (value: string) => string): AppSettings {
  const copy = structuredClone(settings)
  for (const account of Object.values(copy.llm.providers)) {
    if (!account) continue
    if (account.apiKey) account.apiKey = transform(account.apiKey)
    if (account.profiles) {
      for (const profile of Object.values(account.profiles)) {
        if (profile?.apiKey) profile.apiKey = transform(profile.apiKey)
      }
    }
  }
  if (copy.mcp.deepResearch.accessToken) {
    copy.mcp.deepResearch.accessToken = transform(copy.mcp.deepResearch.accessToken)
  }
  if (copy.mcp.codexomics.accessToken) {
    copy.mcp.codexomics.accessToken = transform(copy.mcp.codexomics.accessToken)
  }
  if (copy.mcp.servers) {
    for (const srv of copy.mcp.servers) {
      if (srv?.accessToken) srv.accessToken = transform(srv.accessToken)
    }
  }
  if (copy.mcpServer?.accessToken) {
    copy.mcpServer.accessToken = transform(copy.mcpServer.accessToken)
  }
  return copy
}

/** Return a copy of `settings` with API keys and MCP tokens encrypted for disk storage. */
export function encryptSettingsSecrets(settings: AppSettings, cipher: SecretCipher): AppSettings {
  return mapSecrets(settings, (value) => encryptSecret(value, cipher))
}

/** Return a copy of `settings` with encrypted API keys and MCP tokens restored to plaintext. */
export function decryptSettingsSecrets(settings: AppSettings, cipher: SecretCipher): AppSettings {
  return mapSecrets(settings, (value) => decryptSecret(value, cipher))
}
