import { Link, isRouteErrorResponse, useRouteError } from 'react-router'
import { useDocumentTitle } from '@/shared/lib/use-document-title'

function errorDetail(error: unknown): string | null {
  if (isRouteErrorResponse(error)) {
    return `${error.status} ${error.statusText}`.trim()
  }
  if (error instanceof Error && error.message) return error.message
  return null
}

/**
 * Russian replacement for React Router's default unlocalised error screen.
 * Rendered as a route `errorElement`, so it works both inside and outside the
 * authenticated shell.
 */
export function RouteError() {
  useDocumentTitle('Ошибка — GisOrders')
  const error = useRouteError()
  const detail = errorDetail(error)

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-4 text-center">
      <h1 className="text-2xl font-semibold text-forest-900">Что-то пошло не так</h1>
      <p className="max-w-md text-muted-strong">
        Не удалось открыть страницу. Обновите её или вернитесь на ленту заказов.
      </p>
      {detail && <p className="max-w-md text-xs text-muted">{detail}</p>}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-moss-600 px-4 text-base font-medium text-white transition-colors hover:bg-leaf-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
        >
          Обновить страницу
        </button>
        <Link
          to="/"
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-sage-100 px-4 text-base font-medium text-moss-600 transition-colors hover:bg-mint-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
        >
          На ленту
        </Link>
      </div>
    </main>
  )
}
