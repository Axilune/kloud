import { useState, type ChangeEvent } from 'react'
import { api } from './api'
import { ErrorMessage } from './components'
import { Alert, AlertDescription, AlertTitle } from './components/ui/alert'
import { Button, Input, Textarea } from './components/ui/controls'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from './components/ui/field'
import { Form } from './components/ui/form'
import { useAction } from './use-action'

/** What the server says about the certificate it shows to visitors. */
export interface CertificateDetails {
  source: 'uploaded' | 'automatic'
  expires: string | null
  issuer: string | null
  error: string | null
}
export interface UploadedCertificate {
  issuer: string
  expires: string
}
export const day = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

export function describeCertificate(
  details: CertificateDetails | null | undefined,
  uploaded: UploadedCertificate | null | undefined,
) {
  if (uploaded && details?.source !== 'uploaded')
    return Date.parse(uploaded.expires) < Date.now()
      ? `Your certificate from ${uploaded.issuer} expired on ${day(uploaded.expires)}. Kloud uses a free one until you upload the next.`
      : `Your certificate from ${uploaded.issuer} is being installed.`
  if (!details?.expires) return ''
  return details.source === 'uploaded'
    ? `Your certificate from ${details.issuer}, valid until ${day(details.expires)}. Upload the next one before then.`
    : `Free certificate from ${details.issuer ?? "Let's Encrypt"}, valid until ${day(details.expires)}. It renews itself.`
}

/** `path` is the route or tunnel the hostname belongs to. */
export function CertificateDialog({
  path,
  hostname,
  uploaded,
  freeAgain = () => api(`${path}/certificate`, 'DELETE'),
  onClose,
  onSaved,
}: {
  path: string
  hostname: string
  uploaded?: UploadedCertificate | null
  /** Goes back to the free one. Null where Kloud cannot get one. */
  freeAgain?: (() => Promise<unknown>) | null
  onClose: () => void
  onSaved: () => void
}) {
  const { busy, error, setError, run } = useAction(onSaved)
  const [values, setValues] = useState({
    certificate: '',
    chain: '',
    private_key: '',
  })
  const [warning, setWarning] = useState('')
  const field = (
    name: keyof typeof values,
    label: string,
    placeholder: string,
    help?: string,
  ) => (
    <Field>
      <FieldLabel htmlFor={`certificate-${name}`}>{label}</FieldLabel>
      <Textarea
        id={`certificate-${name}`}
        rows={3}
        spellCheck={false}
        autoComplete="off"
        className="font-mono text-[12.5px]"
        required={name !== 'chain'}
        placeholder={placeholder}
        value={values[name]}
        onChange={(event) =>
          setValues({ ...values, [name]: event.target.value })
        }
      />
      <Input
        type="file"
        aria-label={`${label} from a file`}
        accept=".pem,.crt,.cer,.key,.txt,.ca-bundle"
        onChange={async (event: ChangeEvent<HTMLInputElement>) => {
          const file = event.target.files?.[0]
          if (!file) return
          if (file.size > 100_000) return setError('This file is too large.')
          const text = await file.text()
          setValues((old) => ({ ...old, [name]: text }))
        }}
      />
      {help && <FieldDescription>{help}</FieldDescription>}
    </Field>
  )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>Certificate of {hostname}</DialogTitle>
        <DialogDescription>
          {freeAgain
            ? "Kloud gets a free certificate from Let's Encrypt and renews it. Upload one only if you bought it or your organization gave you one."
            : 'Upload a certificate that covers this name, and the next one before it ends.'}
        </DialogDescription>
        {warning ? (
          <>
            <Alert role="status">
              <AlertTitle>Saved, with a remark</AlertTitle>
              <AlertDescription>{warning}</AlertDescription>
            </Alert>
            <DialogFooter>
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <Form
            onSubmit={(event) => {
              event.preventDefault()
              void run('save', async () => {
                const answer = await api<{ warning: string | null }>(
                  `${path}/certificate`,
                  'PUT',
                  {
                    certificate: values.certificate,
                    private_key: values.private_key,
                    ...(values.chain.trim() ? { chain: values.chain } : {}),
                  },
                )
                setValues({ certificate: '', chain: '', private_key: '' })
                if (answer.warning) setWarning(answer.warning)
                else onClose()
              })
            }}
          >
            {field(
              'certificate',
              'Certificate',
              '-----BEGIN CERTIFICATE-----',
              'Often called fullchain.pem or your-domain.crt.',
            )}
            {field(
              'chain',
              'Chain (optional)',
              '-----BEGIN CERTIFICATE-----',
              'The ca-bundle file from your provider, when the certificate does not include it.',
            )}
            {field(
              'private_key',
              'Private key',
              '-----BEGIN PRIVATE KEY-----',
              'Stored encrypted, sent only to the server that receives the visitors, and never shown again.',
            )}
            <ErrorMessage message={error} />
            <DialogFooter>
              {uploaded && freeAgain && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!!busy}
                  className="sm:mr-auto"
                  onClick={() =>
                    void run('remove', async () => {
                      await freeAgain()
                      onClose()
                    })
                  }
                >
                  Use a free certificate instead
                </Button>
              )}
              <Button type="button" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!!busy}>
                {busy === 'save' ? 'Checking…' : 'Use this certificate'}
              </Button>
            </DialogFooter>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  )
}
