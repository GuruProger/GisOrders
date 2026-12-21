import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Route, Routes, useLocation } from 'react-router'
import { server } from '@/test/msw'
import { ResetPasswordForm } from './ResetPasswordForm'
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

test('shows validation errors for empty passwords', async () => {
  render(
    <TestProviders initialEntries={['/reset-password']}>
      <Routes>
        <Route
          path="/reset-password"
          element={<ResetPasswordForm token="reset-123" />}
        />
      </Routes>
    </TestProviders>,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Сбросить пароль' }))

  expect(await screen.findByText('Пароль должен содержать минимум 8 символов')).toBeInTheDocument()
  expect(await screen.findAllByText('Подтвердите пароль')).toHaveLength(2)
})

test('shows a mismatch error when the passwords differ', async () => {
  render(
    <TestProviders initialEntries={['/reset-password']}>
      <Routes>
        <Route
          path="/reset-password"
          element={<ResetPasswordForm token="reset-123" />}
        />
      </Routes>
    </TestProviders>,
  )

  await userEvent.type(screen.getByLabelText('Пароль'), 'Password123')
  await userEvent.type(screen.getByLabelText('Подтвердите пароль'), 'Password124')
  await userEvent.click(screen.getByRole('button', { name: 'Сбросить пароль' }))

  expect(await screen.findByText('Пароли не совпадают')).toBeInTheDocument()
  const confirm = screen.getByLabelText('Подтвердите пароль')
  expect(confirm).toHaveAttribute('aria-invalid', 'true')
  expect(confirm).toHaveAttribute(
    'aria-describedby',
    expect.stringContaining('reset-password-confirm-error'),
  )
})

test('shows a success state with a login link after resetting', async () => {
  server.use(
    http.post('/api/v1/users/reset-password', () => HttpResponse.json(null)),
  )

  render(
    <TestProviders initialEntries={['/reset-password']}>
      <Routes>
        <Route
          path="/reset-password"
          element={<ResetPasswordForm token="reset-123" />}
        />
        <Route path="/login" element={<LocationProbe />} />
      </Routes>
    </TestProviders>,
  )

  await userEvent.type(screen.getByLabelText('Пароль'), 'Password123')
  await userEvent.type(screen.getByLabelText('Подтвердите пароль'), 'Password123')
  await userEvent.click(screen.getByRole('button', { name: 'Сбросить пароль' }))

  expect(await screen.findByRole('status')).toHaveTextContent(/Пароль успешно изменён/)
  expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')
  expect(screen.queryByRole('button', { name: 'Сбросить пароль' })).not.toBeInTheDocument()
})

test('shows an invalid-link state without a form when the token is missing', async () => {
  let requests = 0
  server.use(
    http.post('/api/v1/users/reset-password', () => {
      requests += 1
      return HttpResponse.json(null)
    }),
  )

  render(
    <TestProviders initialEntries={['/reset-password']}>
      <Routes>
        <Route path="/reset-password" element={<ResetPasswordForm />} />
      </Routes>
    </TestProviders>,
  )

  expect(
    await screen.findByText(/Ссылка для сброса пароля недействительна/),
  ).toBeInTheDocument()
  expect(screen.queryByLabelText('Пароль')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Сбросить пароль' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Запросить новую ссылку' })).toHaveAttribute(
    'href',
    '/forgot-password',
  )
  expect(requests).toBe(0)
})

test('toggles password visibility in both fields', async () => {
  render(
    <TestProviders initialEntries={['/reset-password']}>
      <Routes>
        <Route
          path="/reset-password"
          element={<ResetPasswordForm token="reset-123" />}
        />
      </Routes>
    </TestProviders>,
  )

  const toggles = screen.getAllByRole('button', { name: 'Показать пароль' })
  expect(toggles).toHaveLength(2)
  expect(screen.getByLabelText('Пароль')).toHaveAttribute('type', 'password')

  await userEvent.click(toggles[0]!)

  expect(screen.getByLabelText('Пароль')).toHaveAttribute('type', 'text')
  expect(screen.getByLabelText('Подтвердите пароль')).toHaveAttribute('type', 'password')
  expect(toggles[0]).toHaveAttribute('aria-pressed', 'true')
})

test('sends the token and new password to the API', async () => {
  let body: unknown = null
  server.use(
    http.post('/api/v1/users/reset-password', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(null)
    }),
  )

  render(
    <TestProviders initialEntries={['/reset-password']}>
      <Routes>
        <Route
          path="/reset-password"
          element={<ResetPasswordForm token="reset-123" />}
        />
      </Routes>
    </TestProviders>,
  )

  await userEvent.type(screen.getByLabelText('Пароль'), 'Password123')
  await userEvent.type(screen.getByLabelText('Подтвердите пароль'), 'Password123')
  await userEvent.click(screen.getByRole('button', { name: 'Сбросить пароль' }))

  await vi.waitFor(() =>
    expect(body).toEqual({ token: 'reset-123', new_password: 'Password123' }),
  )
})
