/// <reference path="./sqlite.d.ts" />
import { chmodSync, lstatSync, openSync, closeSync, realpathSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface TeamMigration {
  id: string
  up: (sqlite: DatabaseSync) => void
}

/** Development-only, server-owned SQLite persistence. Never expose this DB to clients. */
export class TeamDatabase {
  readonly sqlite: DatabaseSync
  private activeTransaction = false
  private closed = false
  private readonly lockPath: string

  constructor(path: string, migrations: readonly TeamMigration[] = []) {
    if (!path || path === ':memory:') throw new Error('An explicit persistent team database path is required')
    const requested = resolve(path)
    const parent = realpathSync(dirname(requested))
    if (process.platform !== 'win32' && (lstatSync(parent).mode & 0o077) !== 0) throw new Error('Team database directory must be owner-only')
    const absolute = join(parent, basename(requested))
    let created = false
    try {
      const fd = openSync(absolute, 'wx', 0o600)
      created = true
      closeSync(fd)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const info = lstatSync(absolute)
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('Team database must be a regular local file')
    if (process.platform !== 'win32') {
      if (created) chmodSync(absolute, 0o600)
      else if ((info.mode & 0o077) !== 0) throw new Error('Team database permissions must be owner-only')
    }
    this.lockPath = absolute + '.service-lock'
    // Deliberately refuse a second service process. If a process dies before
    // cleanup, an operator must verify it has stopped before removing its lock.
    const lock = openSync(this.lockPath, 'wx', 0o600)
    closeSync(lock)
    try { this.sqlite = new DatabaseSync(absolute) }
    catch (error) { unlinkSync(this.lockPath); throw error }
    try {
      this.sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;')
      this.migrate(migrations)
    } catch (error) { this.sqlite.close(); unlinkSync(this.lockPath); throw error }
  }
  private migrate(migrations: readonly TeamMigration[]): void {
    const ids = migrations.map(m => m.id)
    if (ids.some(id => !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) || new Set(ids).size !== ids.length) throw new Error('Invalid or duplicate team migration ID')
    this.transaction(() => {
      this.sqlite.exec('CREATE TABLE IF NOT EXISTS team_schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)')
      const applied = this.sqlite.prepare('SELECT id FROM team_schema_migrations').all().map(row => String(row.id))
      if (applied.some(id => !ids.includes(id))) throw new Error('Team database contains an unsupported migration; upgrade the service')
      for (const migration of migrations) {
        if (applied.includes(migration.id)) continue
        migration.up(this.sqlite)
        this.sqlite.prepare('INSERT INTO team_schema_migrations (id, applied_at) VALUES (?, ?)').run(migration.id, Date.now())
      }
    })
  }
  transaction<T>(fn: () => T): T {
    if (this.closed || this.activeTransaction) throw new Error('Invalid team database transaction state')
    this.sqlite.exec('BEGIN IMMEDIATE')
    this.activeTransaction = true
    try {
      const result = fn()
      if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('Team transactions must be synchronous')
      this.sqlite.exec('COMMIT')
      return result
    } catch (error) {
      this.sqlite.exec('ROLLBACK')
      throw error
    } finally { this.activeTransaction = false }
  }
  close(): void {
    if (this.closed) return
    this.sqlite.close()
    this.closed = true
    unlinkSync(this.lockPath)
  }
}
