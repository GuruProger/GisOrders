import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/msw'
import { ForgotPasswordForm } from './ForgotPasswordForm'
import { TestProviders } from '@/test/providers'

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  localStorage.clear()
})
afterAll(() => server.close())

test('shows validation error for an empty email', async () => {
  render(<ForgotPasswordForm />, { wrapper: TestProviders })

  await userEvent.click(screen.getByRole('button', { name: 'Отправить инструкцию' }))

  expect(await screen.findByText('Введите email')).toBeInTheDocument()
})

test('submits the email and shows a success message', async () => {
  server.use(
    http.post('/api/v1/users/forgot-password', () =>
      HttpResponse.json({ detail: 'Инструкция отправлена на email' }),
    ),
  )

  render(<ForgotPasswordForm />, { wrapper: TestProviders })

  await userEvent.type(screen.getByLabelText('Email'), 'anna@example.com')
  await userEvent.click(screen.getByRole('button', { name: 'Отправить инструкцию' }))

  await vi.waitFor(() =>
    expect(
      screen.getByText('Инструкция по восстановлению пароля отправлена на указанный email.'),
    ).toBeInTheDocument(),
  )
  expect(screen.queryByRole('button', { name: 'Отправить инструкцию' })).not.toBeInTheDocument()
})

test('shows the server error above the submit button', async () => {
  server.use(
    http.post('/api/v1/users/forgot-password', () =>
      HttpResponse.json({ detail: 'Пользователь с таким email не найден' }, { status: 400 }),
    ),
  )

  render(<ForgotPasswordForm />, { wrapper: TestProviders })

  await userEvent.type(screen.getByLabelText('Email'), 'unknown@example.com')
  await userEvent.click(screen.getByRole('button', { name: 'Отправить инструкцию' }))

  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('Пользователь с таким email не найден')
})
