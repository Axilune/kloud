import { createFileRoute } from '@tanstack/react-router'
import { DeploymentPage } from '../pages/deployments'

export const Route = createFileRoute('/_app/deployments/$deploymentId')({
  remountDeps: ({ params }) => params,
  component: Page,
})
function Page() {
  return <DeploymentPage id={Route.useParams().deploymentId} />
}
