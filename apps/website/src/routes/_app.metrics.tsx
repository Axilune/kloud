import { createFileRoute } from '@tanstack/react-router'
import { MetricsPage } from '../pages/metrics'

export const Route = createFileRoute('/_app/metrics')({
  component: MetricsPage,
})
