import { useState } from 'react'

/** Runs one request at a time and keeps what went wrong. */
export function useAction(done?: () => void) {
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  async function run(name: string, action: () => Promise<unknown>) {
    setBusy(name)
    setError('')
    try {
      await action()
      done?.()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work')
      return false
    } finally {
      setBusy('')
    }
  }
  return { busy, error, setError, run }
}
