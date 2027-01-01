const pattern = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/
/** A numbered release such as 0.1.0, not a build from a branch. */
export const isRelease = (version) => pattern.test(version)
/** Compares two releases. Anything else is never newer. */
export function isNewer(version, than) {
  const a = pattern.exec(version),
    b = pattern.exec(than)
  if (!a || !b) return false
  for (let i = 1; i < 4; i++)
    if (+a[i] !== +b[i]) return +a[i] > +b[i]
  return false
}
