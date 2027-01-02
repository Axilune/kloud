/**
 * Copies text, also where the browser has no clipboard for pages: Kloud is
 * often opened over plain HTTP with the address of a server.
 */
export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  const before = document.activeElement as HTMLElement | null
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
  // An open window or menu keeps the focus inside itself, so the field goes there.
  ;(before?.closest('[role="dialog"],[role="menu"]') ?? document.body).append(
    field,
  )
  field.select()
  const copied = document.execCommand('copy')
  field.remove()
  before?.focus({ preventScroll: true })
  if (!copied) throw new Error('The browser did not allow copying.')
}
