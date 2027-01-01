/** What the server checks tokens with. */
export function libsqlPublicKey(password: string): string
/** What programs sign in with. It does not expire. */
export function libsqlToken(password: string): string
