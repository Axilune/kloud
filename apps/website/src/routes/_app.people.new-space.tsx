import { createFileRoute } from '@tanstack/react-router'
import { NewSpacePage } from '../pages/people'

export const Route = createFileRoute('/_app/people/new-space')({
  component: Page,
})
function Page() {
  return <NewSpacePage />
}
