import { useEffect, useState } from 'react'
import { Terminal } from 'lucide-react'
import type { Connector } from '../api'
import { ContainerTerminal } from './container-terminal'
import QuickTip from './quickTip'
import { Alert, AlertDescription } from './ui/alert'
import { Button } from './ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './ui/dialog'

/** A shell on the server itself, if its connector was set up for that. */
export function HostTerminal({ server }: { server: Connector }) {
  const [open, setOpen] = useState(false),
    [error, setError] = useState('')
  const available =
    !server.revoked &&
    !server.stale &&
    server.capabilities.includes('host-terminal')
  useEffect(() => {
    if (!available) setOpen(false)
  }, [available])
  return (
    <>
      <QuickTip
        content={
          available
            ? 'Open a shell on this server'
            : 'The server has to be connected, with the SSH terminal turned on in its connector'
        }
        portal
      >
        <span tabIndex={available ? -1 : 0} className="inline-flex">
          <Button
            disabled={!available}
            onClick={() => {
              setError('')
              setOpen(true)
            }}
          >
            <Terminal aria-hidden="true" />
            Terminal
          </Button>
        </span>
      </QuickTip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-5xl">
          <DialogTitle>Terminal of {server.name}</DialogTitle>
          <DialogDescription>
            A shell on the server itself, with the SSH account of its connector.
          </DialogDescription>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {open && (
            <ContainerTerminal
              key={server.id}
              path={`/admin/connectors/${server.id}/terminal`}
              onError={setError}
              label="Host SSH terminal"
            />
          )}
          <Button onClick={() => setOpen(false)}>Disconnect</Button>
        </DialogContent>
      </Dialog>
    </>
  )
}
