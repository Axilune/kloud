import type { MeshServer } from './mesh-admin'
import { deviceConnected, lastSeen, type MeshDevice } from './mesh-devices'
import { cn } from '@/lib/utils'

const box = { width: 225, height: 58, gap: 24 }
const columns = [20, 412, 805]
const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text

/**
 * Who is connected to whom. Servers that the others connect to are in the
 * middle, those that only dial out on the left, and devices on the right.
 */
export function NetworkMap({
  members,
  devices,
}: {
  members: MeshServer[]
  devices: MeshDevice[]
}) {
  const open = members.filter((node) => node.endpoint)
  // Without one, nobody is connected, and they simply stand in the middle.
  const middle = open.length ? open : members
  const left = open.length ? members.filter((node) => !node.endpoint) : []
  const most = Math.max(left.length, middle.length, devices.length)
  const step = box.height + box.gap
  const height = most * step - box.gap + 48
  const top = (count: number, index: number) =>
    (height - (count * step - box.gap)) / 2 + index * step
  const place = new Map<string, { x: number; y: number }>()
  for (const [x, items] of [
    [columns[0]!, left],
    [columns[1]!, middle],
    [columns[2]!, devices],
  ] as const)
    items.forEach((item, index) =>
      place.set(item.id, { x, y: top(items.length, index) }),
    )
  const linked = (a: MeshServer, b: MeshServer) =>
    a.connected.includes(b.name) || b.connected.includes(a.name)

  const lines: { key: string; path: string; on: boolean }[] = []
  const across = (from: string, to: string, on: boolean) => {
    const a = place.get(from),
      b = place.get(to)
    if (!a || !b) return
    const x = a.x + box.width,
      y = a.y + box.height / 2,
      end = b.y + box.height / 2,
      half = (x + b.x) / 2
    lines.push({
      key: `${from}/${to}`,
      path: `M${x} ${y}H${half}V${end}H${b.x}`,
      on,
    })
  }
  for (const node of left) {
    const reached = middle.filter((other) => linked(node, other))
    for (const other of reached) across(node.id, other.id, true)
    if (!reached.length && middle[0]) across(node.id, middle[0].id, false)
  }
  middle.forEach((node, index) => {
    for (const other of middle.slice(index + 1)) {
      if (!linked(node, other)) continue
      const a = place.get(node.id)!,
        b = place.get(other.id)!
      const apart = Math.round((b.y - a.y) / step)
      // Past the boxes in between, further out the more there are.
      const x = a.x + box.width,
        out = x + 14 * apart
      lines.push({
        key: `${node.id}/${other.id}`,
        path:
          apart === 1
            ? `M${a.x + box.width / 2} ${a.y + box.height}V${b.y}`
            : `M${x} ${a.y + 14}H${out}V${b.y + 44}H${x}`,
        on: true,
      })
    }
  })
  for (const device of devices)
    across(device.entry_connector, device.id, deviceConnected(device))

  const boxes = [
    ...[...left, ...middle].map((node) => ({
      id: node.id,
      name: node.name,
      detail: [
        node.address,
        node.endpoint
          ? 'others connect here'
          : node.connected.length
            ? 'connected'
            : 'not connected',
      ]
        .filter(Boolean)
        .join(', '),
      on: !!node.connected.length || (!!node.endpoint && node.reporting),
    })),
    ...devices.map((device) => ({
      id: device.id,
      name: device.name,
      detail: `${device.address}, ${deviceConnected(device) ? 'connected' : device.seen ? 'offline' : 'never connected'}`,
      on: deviceConnected(device),
    })),
  ]
  const said = [
    ...members.map((node) =>
      node.connected.length
        ? `${node.name} is connected to ${node.connected.join(', ')}.`
        : `${node.name} is not connected to another server.`,
    ),
    ...devices.map(
      (device) =>
        `${device.name} is ${deviceConnected(device) ? 'connected' : `offline, ${lastSeen(device)}`}.`,
    ),
  ]
  return (
    <div
      role="region"
      aria-label="Map of the network"
      tabIndex={0}
      className="overflow-x-auto rounded-xl border border-border bg-card"
    >
      <svg
        role="img"
        aria-label={said.join(' ')}
        viewBox={`0 0 1050 ${height}`}
        className="block w-full min-w-[760px] font-sans"
      >
        {lines.map((line) => (
          <path
            key={line.key}
            d={line.path}
            fill="none"
            strokeWidth={1.5}
            strokeDasharray={line.on ? undefined : '5 5'}
            className={line.on ? 'stroke-primary' : 'stroke-control'}
          />
        ))}
        {boxes.map((item) => {
          const { x, y } = place.get(item.id)!
          return (
            <g key={item.id}>
              <rect
                x={x}
                y={y}
                width={box.width}
                height={box.height}
                rx={10}
                className={cn(
                  'fill-background',
                  item.on ? 'stroke-primary' : 'stroke-control',
                )}
              />
              <text
                x={x + 16}
                y={y + 25}
                fontSize={14}
                fontWeight={600}
                className="fill-foreground"
              >
                {cut(item.name, 24)}
              </text>
              <text
                x={x + 16}
                y={y + 43}
                fontSize={12.5}
                className="fill-muted-foreground"
              >
                {cut(item.detail, 33)}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
