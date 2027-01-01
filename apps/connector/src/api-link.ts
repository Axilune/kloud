import { connect } from 'node:tls'

/** Whether the address of Kloud accepts only hybrid post-quantum TLS too. */
export function hybridLink(apiUrl: string, timeout = 5000): Promise<boolean> {
  const url = new URL(apiUrl)
  if (url.protocol !== 'https:') return Promise.resolve(false)
  return new Promise((resolve) => {
    const socket = connect({
      host: url.hostname,
      port: Number(url.port || 443),
      servername: url.hostname,
      // Nothing else is offered, so a connection proves that it works. Every
      // other connection also offers it, next to the older ones.
      ecdhCurve: 'X25519MLKEM768',
      minVersion: 'TLSv1.3',
    })
    const done = (result: boolean) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const timer = setTimeout(() => done(false), timeout)
    socket.once('secureConnect', () => done(true))
    socket.once('error', () => done(false))
  })
}
