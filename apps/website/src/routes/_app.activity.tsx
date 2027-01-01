import { createFileRoute, redirect } from '@tanstack/react-router'

/** The old address of the list of deployments. */
export const Route = createFileRoute('/_app/activity')({
  beforeLoad: () => {
    throw redirect({ to: '/deployments', replace: true })
  },
})
