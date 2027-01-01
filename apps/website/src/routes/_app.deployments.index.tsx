import { createFileRoute } from '@tanstack/react-router'
import { DeploymentsPage } from '../pages/deployments'

export const Route = createFileRoute('/_app/deployments/')({
  component: DeploymentsPage,
})
