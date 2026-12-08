import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { App } from '@/app/App'
import { server } from '@/test/msw'

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  localStorage.clear()
})
afterAll(() => server.close())

test('redirects to the login page when there is no session', async () => {
  // No refresh cookie in the test environment: the server rejects the
  // bootstrap refresh, so the app must fall back to the login page.
  server.use(
    http.post('/api/v1/users/refresh', () =>
      HttpResponse.json(
        { detail: 'Нет сессии', error_code: 'refresh_token_missing' },
        { status: 401 },
      ),
    ),
  )

  render(<App />)

  expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument()
})
