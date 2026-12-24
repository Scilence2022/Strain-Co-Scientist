/** Minimal Node 22+ SQLite API used by this local server. The repository's
 * @types/node 20 predates node:sqlite, so the declaration is intentionally
 * limited to the native synchronous methods used by the team modules.
 */
declare module 'node:sqlite' {
  export type SQLInputValue = string | number | bigint | Uint8Array | null
  export type SQLOutputValue = string | number | bigint | Uint8Array | null
  export interface StatementSync {
    run(...params: SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint }
    get(...params: SQLInputValue[]): Record<string, SQLOutputValue> | undefined
    all(...params: SQLInputValue[]): Record<string, SQLOutputValue>[]
  }
  export class DatabaseSync {
    constructor(location: string)
    exec(sql: string): void
    prepare(sql: string): StatementSync
    close(): void
  }
}
