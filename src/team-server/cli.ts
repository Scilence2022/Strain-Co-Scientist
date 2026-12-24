import { readDevDevices } from './auth'
import { createTeamService } from './service'
import { teamMembershipMigration, teamMembershipRoutes } from './membership'
import { teamDiscussionMigration, teamDiscussionRoutes } from './discussion'
import { teamVersionMigration, teamVersionRoutes } from './version-store'

async function main() {
  const databasePath = process.env.STRAINFORGE_TEAM_DB
  const config = process.env.STRAINFORGE_TEAM_DEV_AUTH_FILE
  if (process.env.STRAINFORGE_TEAM_MODE !== 'development' || !databasePath || !config) throw new Error('Explicit development mode, database and private device provisioning file required')
  const portText = process.env.STRAINFORGE_TEAM_PORT ?? '3928'
  if (!/^\d+$/.test(portText)) throw new Error('Invalid port')
  const service = createTeamService({ databasePath, devDevices: readDevDevices(config),
    migrations: [teamMembershipMigration, teamVersionMigration, teamDiscussionMigration], routes: [...teamMembershipRoutes, ...teamVersionRoutes, ...teamDiscussionRoutes] })
  try {
    const address = await service.listen(Number(portText))
    console.log(`Development team service listening on http://${address.host}:${address.port}`)
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void service.close().catch(() => { process.exitCode = 1 }) })
  } catch { await service.close(); throw new Error('Team service could not listen') }
}
void main().catch(() => { console.error('Team service failed to start; verify explicit dev configuration and local database permissions.'); process.exitCode = 1 })
