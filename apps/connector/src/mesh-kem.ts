/**
 * Agrees on a WireGuard preshared key with every other server, using ML-KEM-768.
 * WireGuard mixes it into its own X25519 handshake, so an attacker has to break
 * both. Like the WireGuard keys themselves, the public keys come from Kloud.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  encapsulate,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
} from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MeshKem, MeshPeer } from '@kloud/protocol/mesh'

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex')
// DER in front of the raw 1184 bytes of an ML-KEM-768 public key (RFC 9935).
const spki = Buffer.from('308204b2300b0609608648016503040402038204a100', 'hex')
const rawPublic = (key: KeyObject) =>
  createPublicKey(key)
    .export({ format: 'der', type: 'spki' })
    .subarray(spki.length)
    .toString('base64')
const importPublic = (raw: string) =>
  createPublicKey({
    key: Buffer.concat([spki, Buffer.from(raw, 'base64')]),
    format: 'der',
    type: 'spki',
  })

interface Saved {
  private_key: string
  // What this server chose, by the WireGuard key of the other one.
  chosen: Record<string, { for: string; ciphertext: string; secret: string }>
}

export class MeshKemAgreement {
  private constructor(
    private path: string,
    private own: string,
    private key: KeyObject,
    private saved: Saved,
    private accepted = new Map<string, { id: string; psk: string }>(),
  ) {}

  static async load(root: string, own: string) {
    const path = join(root, 'post-quantum.json')
    let saved: Saved | undefined
    try {
      saved = JSON.parse(await readFile(path, 'utf8')) as Saved
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const key = saved
      ? createPrivateKey(saved.private_key)
      : generateKeyPairSync('ml-kem-768').privateKey
    const agreement = new MeshKemAgreement(path, own, key, {
      private_key: key.export({ format: 'pem', type: 'pkcs8' }).toString(),
      chosen: saved?.chosen ?? {},
    })
    if (!saved) await agreement.store()
    return agreement
  }
  private async store() {
    await writeFile(`${this.path}.new`, JSON.stringify(this.saved), {
      mode: 0o600,
    })
    await rename(`${this.path}.new`, this.path)
  }
  /** Bound to both servers and to the exact message, so nothing can be reused. */
  private derive(
    secret: Buffer,
    sender: string,
    receiver: string,
    receiverKem: string,
    ciphertext: string,
  ) {
    return Buffer.from(
      hkdfSync(
        'sha256',
        secret,
        Buffer.alloc(0),
        [
          'kloud-mesh-psk-v1',
          sender,
          receiver,
          digest(receiverKem),
          digest(ciphertext),
        ].join('\n'),
        32,
      ),
    ).toString('base64')
  }

  /** Adds the preshared keys that both sides have. */
  async apply(peers: MeshPeer[]): Promise<MeshPeer[]> {
    let changed = false
    const known = new Set(peers.map((peer) => peer.public_key))
    for (const key of Object.keys(this.saved.chosen))
      if (!known.has(key)) {
        delete this.saved.chosen[key]
        changed = true
      }
    for (const key of this.accepted.keys())
      if (!known.has(key)) this.accepted.delete(key)
    const result = peers.map(({ kem, ...peer }) => {
      if (!kem || peer.preshared_key) return peer
      const other = peer.public_key
      if (this.own < other) {
        const id = digest(kem.public_key)
        let mine = this.saved.chosen[other]
        if (mine?.for !== id) {
          const { sharedKey, ciphertext } = encapsulate(
            importPublic(kem.public_key),
          )
          const text = ciphertext.toString('base64')
          mine = {
            for: id,
            ciphertext: text,
            secret: this.derive(
              sharedKey,
              this.own,
              other,
              kem.public_key,
              text,
            ),
          }
          this.saved.chosen[other] = mine
          changed = true
        }
        // The other side goes first. Until then both keep the old handshake.
        return kem.accepted === digest(mine.ciphertext)
          ? { ...peer, preshared_key: mine.secret }
          : peer
      }
      if (!kem.ciphertext) {
        this.accepted.delete(other)
        return peer
      }
      const id = digest(kem.ciphertext)
      let theirs = this.accepted.get(other)
      if (theirs?.id !== id) {
        const secret = decapsulate(
          this.key,
          Buffer.from(kem.ciphertext, 'base64'),
        )
        theirs = {
          id,
          psk: this.derive(
            secret,
            other,
            this.own,
            rawPublic(this.key),
            kem.ciphertext,
          ),
        }
        this.accepted.set(other, theirs)
      }
      return { ...peer, preshared_key: theirs.psk }
    })
    if (changed) await this.store()
    return result
  }
  /** What the other servers need. Secrets never leave this server. */
  report(): MeshKem {
    return {
      public_key: rawPublic(this.key),
      wrapped: Object.fromEntries(
        Object.entries(this.saved.chosen).map(([key, value]) => [
          key,
          { for: value.for, ciphertext: value.ciphertext },
        ]),
      ),
      accepted: Object.fromEntries(
        [...this.accepted].map(([key, value]) => [key, value.id]),
      ),
    }
  }
}
