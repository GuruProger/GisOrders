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

test('shows a success state with a login link after verifying', async () => {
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

  expect(await screen.findByRole('status')).toHaveTextContent(/Email успешно подтверждён/)
  expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')
  expect(screen.queryByRole('button', { name: 'Подтвердить' })).not.toBeInTheDocument()
})

test('shows an invalid-link state without a form when the token is missing', async () => {
  let requests = 0
  server.use(
    http.post('/api/v1/users/verify-email', () => {
      requests += 1
      return HttpResponse.json(null)
    }),
  )

  render(
    <TestProviders initialEntries={['/verify-email']}>
      <Routes>
        <Route path="/verify-email" element={<VerifyEmailForm />} />
      </Routes>
    </TestProviders>,
  )

  expect(
    await screen.findByText(/Ссылка подтверждения email недействительна/),
  ).toBeInTheDocument()
  expect(screen.queryByLabelText('Токен подтверждения')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Подтвердить' })).not.toBeInTheDocument()
  expect(requests).toBe(0)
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
