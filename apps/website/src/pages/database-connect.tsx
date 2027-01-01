export interface Credentials {
  username: string
  database: string
  password: string
  hostname: string
  port: number
  network?: string
  public?: { hostname: string; port: number; open?: boolean } | null
}
/** What an app needs to connect, from its own server or from the internet. */
export function connectionString(
  value: Credentials,
  from: 'apps' | 'internet' = 'apps',
) {
  const place = from === 'internet' && value.public ? value.public : value
  const user = `${encodeURIComponent(value.username)}:${encodeURIComponent(value.password)}`
  return `postgres://${user}@${place.hostname}:${place.port}/${encodeURIComponent(value.database)}`
}
