import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Route, Routes, useLocation } from 'react-router'
import { server } from '@/test/msw'
import { VerifyEmailForm } from './VerifyEmailForm'
import { TestProviders } from '@/test/providers'

function LocationProbe() {
  const location = useLocation()
  return <p data-testid="location">{location.pathname}</p>
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  localStorage.clear()
})
afterAll(() => server.close())

test('submits the token and redirects to login', async () => {
  server.use(
    http.post('/api/v1/users/verify-email', () => HttpResponse.json(null)),
  )

  render(
    <TestProviders initialEntries={['/verify-email']}>
      <Routes>
        <Route
          path="/verify-email"
          element={<VerifyEmailForm token="verify-123" />}
        />
        <Route path="/login" element={<LocationProbe />} />
      </Routes>
    </TestProviders>,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Подтвердить' }))

  await vi.waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
})

test('sends the token to the API', async () => {
  let body: unknown = null
  server.use(
    http.post('/api/v1/users/verify-email', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(null)
    }),
  )

  render(
    <TestProviders initialEntries={['/verify-email']}>
      <Routes>
        <Route
          path="/verify-email"
          element={<VerifyEmailForm token="verify-123" />}
        />
      </Routes>
    </TestProviders>,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Подтвердить' }))

  await vi.waitFor(() => expect(body).toEqual({ token: 'verify-123' }))
})
