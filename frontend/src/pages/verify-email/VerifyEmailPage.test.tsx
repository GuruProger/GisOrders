import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Route, Routes, useLocation } from 'react-router'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { VerifyEmailPage } from './VerifyEmailPage'

function LocationProbe() {
  const location = useLocation()
  return (
    <p data-testid="location">
      {location.pathname}
      {location.search}
      {location.hash}
    </p>
  )
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  localStorage.clear()
})
afterAll(() => server.close())

function renderPage(entry: string) {
  render(
    <TestProviders initialEntries={[entry]}>
      <Routes>
        <Route
          path="/verify-email"
          element={
            <>
              <VerifyEmailPage />
              <LocationProbe />
            </>
          }
        />
        <Route path="/login" element={<LocationProbe />} />
      </Routes>
    </TestProviders>,
  )
}

test('reads the token from the hash, scrubs it, and submits after the scrub', async () => {
  let body: unknown = null
  server.use(
    http.post('/api/v1/users/verify-email', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(null)
    }),
  )

  renderPage('/verify-email#token=verify-123')

  expect(screen.getByLabelText('Токен подтверждения')).toHaveValue('verify-123')

  await waitFor(() =>
    expect(screen.getByTestId('location')).not.toHaveTextContent('verify-123'),
  )
  expect(screen.getByTestId('location')).toHaveTextContent('/verify-email')

  await userEvent.click(screen.getByRole('button', { name: 'Подтвердить' }))

  await vi.waitFor(() => expect(body).toEqual({ token: 'verify-123' }))
  expect(
    await screen.findByRole('heading', { name: 'Email подтверждён' }),
  ).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Email успешно подтверждён.')
  expect(screen.getByRole('link', { name: 'Перейти ко входу' })).toHaveAttribute('href', '/login')
  // The success screen stays until the user follows the login link.
  expect(screen.getByTestId('location')).toHaveTextContent('/verify-email')
  expect(screen.getByTestId('location')).not.toHaveTextContent('/login')
})

test('shows an invalid-link state and sends no request without a token', async () => {
  let requests = 0
  server.use(
    http.post('/api/v1/users/verify-email', () => {
      requests += 1
      return HttpResponse.json(null)
    }),
  )

  renderPage('/verify-email?token=verify-123')

  expect(
    screen.getByRole('heading', { name: 'Ссылка недействительна' }),
  ).toBeInTheDocument()
  expect(screen.queryByLabelText('Токен подтверждения')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Подтвердить' })).not.toBeInTheDocument()
  expect(requests).toBe(0)
})

test('treats an empty hash token as an invalid link', async () => {
  renderPage('/verify-email#token=')

  expect(
    screen.getByRole('heading', { name: 'Ссылка недействительна' }),
  ).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Подтвердить' })).not.toBeInTheDocument()
})
