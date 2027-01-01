/** Runs beside one database and passes on the connections of its visitors. */
import { startListener } from './forwarding.js'

const { target, port, sources } = JSON.parse(process.env.DATABASE_PUBLIC!) as {
  target: string
  port: number
  sources: string[]
}
const rule = {
  protocol: 'tcp',
  port,
  target_port: port,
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
