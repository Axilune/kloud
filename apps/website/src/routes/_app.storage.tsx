import { createFileRoute } from '@tanstack/react-router'
import { StoragePage } from '../pages/storage'

export const Route = createFileRoute('/_app/storage')({
  component: StoragePage,
})
