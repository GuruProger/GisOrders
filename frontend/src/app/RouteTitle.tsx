import type { ReactNode } from 'react'
import { useDocumentTitle } from '@/shared/lib/use-document-title'

/**
 * Wraps a route element with a static tab title. Used for auth screens, which
 * live outside the app shell and therefore cannot rely on its title listener.
 */
export function RouteTitle({ title, children }: { title: string; children: ReactNode }) {
  useDocumentTitle(title)
  return <>{children}</>
}
