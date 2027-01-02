import { isPublicIPv4, isPublicIPv6 } from '@kloud/protocol/addresses'

/** Why GitHub can never call Kloud, as far as its address already tells. */
export function unreachableFromGithub(origin: string) {
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const address = /^[\d.]+$/.test(host) || host.includes(':')
  if (
    address
      ? isPublicIPv4(host) || isPublicIPv6(host)
      : host.includes('.') &&
        !/\.(localhost|local|internal|lan|home|test|arpa)$/.test(host)
  )
    return null
  return `GitHub cannot reach Kloud at ${origin}, because that address only works on your own network. Set PUBLIC_ORIGIN to an address that is open to the internet, restart Kloud and deploy again. Until then, deploy by hand.`
}
