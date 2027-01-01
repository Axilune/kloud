import { initializeGlobalAccounts } from './global-accounts.js'
import { cleanOrganizationExpirations } from './organizations.js'
import { serve } from '@hono/node-server'
import { app } from './app.js'
import { attachConnectors } from './connectors.js'
import { pool } from './db.js'
import { rememberVolumes } from './storage.js'
import { wildcardTick } from './wildcards.js'
import { updateTick } from './kloud-updates.js'
import { checkSchedule, recoverBackups } from './kloud-backup.js'

await initializeGlobalAccounts()

const port = Number(process.env.PORT ?? 3000)

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535')
}

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`API listening on http://localhost:${info.port}`)
})
const closeConnectors = attachConnectors(server as import('node:http').Server)
const cleanup = setInterval(() => {
  void cleanOrganizationExpirations().catch((error) =>
    console.error('Expiry cleanup failed:', error.message),
  )
}, 60000)
cleanup.unref()
void recoverBackups().catch((error) =>
  console.error('Backup cleanup failed:', error.message),
)
const backups = setInterval(() => {
  void rememberVolumes().catch((error) =>
    console.error('Volumes could not be remembered:', error.message),
  )
  void wildcardTick().catch((error) =>
    console.error('Wildcard certificates failed:', error.message),
  )
  void checkSchedule().catch((error) =>
    console.error('Backup schedule failed:', error.message),
  )
}, 60000)
backups.unref()
const updates = setInterval(() => {
  void updateTick().catch((error) =>
    console.error('Update of Kloud failed:', error.message),
  )
}, 5000)
updates.unref()

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(cleanup)
    clearInterval(backups)
    clearInterval(updates)
    closeConnectors()
    server.close(() => {
      void pool.end()
    })
  })
}
