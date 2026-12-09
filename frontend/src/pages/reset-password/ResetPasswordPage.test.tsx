import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Route, Routes, useLocation } from 'react-router'
import { server } from '@/test/msw'
import { TestProviders } from '@/test/providers'
import { ResetPasswordPage } from './ResetPasswordPage'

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
          path="/reset-password"
          element={
            <>
              <ResetPasswordPage />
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
    http.post('/api/v1/users/reset-password', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(null)
    }),
  )

  renderPage('/reset-password#token=reset-123')

  expect(screen.getByDisplayValue('reset-123')).toBeInTheDocument()

  await waitFor(() =>
    expect(screen.getByTestId('location')).not.toHaveTextContent('reset-123'),
  )
  expect(screen.getByTestId('location')).toHaveTextContent('/reset-password')

  await userEvent.type(screen.getByLabelText('Пароль'), 'Password123')
  await userEvent.type(screen.getByLabelText('Подтвердите пароль'), 'Password123')
  await userEvent.click(screen.getByRole('button', { name: 'Сбросить пароль' }))

  await vi.waitFor(() =>
    expect(body).toEqual({ token: 'reset-123', new_password: 'Password123' }),
  )
  await vi.waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent('/login'),
  )
})

test('ignores a token supplied in the query string', async () => {
  let body: unknown = null
  server.use(
    http.post('/api/v1/users/reset-password', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(null)
    }),
  )

  renderPage('/reset-password?token=reset-123')

  expect(screen.queryByDisplayValue('reset-123')).not.toBeInTheDocument()

  await userEvent.type(screen.getByLabelText('Пароль'), 'Password123')
  await userEvent.type(screen.getByLabelText('Подтвердите пароль'), 'Password123')
  await userEvent.click(screen.getByRole('button', { name: 'Сбросить пароль' }))

  await vi.waitFor(() =>
    expect(body).toEqual({ token: '', new_password: 'Password123' }),
  )
})
