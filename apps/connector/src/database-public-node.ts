/** Runs beside one database and passes on the connections of its visitors. */
import { startListener } from './forwarding.js'

const { target, sources } = JSON.parse(process.env.DATABASE_PUBLIC!) as {
  target: string
  sources: string[]
}
const rule = {
  protocol: 'tcp',
  port: 5432,
  target_port: 5432,
  sources,
} as const
// The name keeps working when the database restarts with another address.
const listener = await startListener(
  { ...rule, sources: [...sources], bind_address: '0.0.0.0' },
  target,
)
for (const name of ['SIGTERM', 'SIGINT'] as const)
  process.once(name, () => {
    listener.close()
    process.exit()
  })
