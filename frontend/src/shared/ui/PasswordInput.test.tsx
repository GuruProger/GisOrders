import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FormEvent } from 'react'
import { PasswordInput } from './PasswordInput'

function renderField(onSubmit: (event: FormEvent<HTMLFormElement>) => void) {
  return render(
    <form onSubmit={onSubmit}>
      <label htmlFor="secret">Пароль</label>
      <PasswordInput id="secret" aria-describedby="secret-hint" />
      <p id="secret-hint">Не менее 8 символов</p>
    </form>,
  )
}

test('toggles visibility, keeps the value and never submits the form', async () => {
  const onSubmit = vi.fn((event: FormEvent<HTMLFormElement>) => event.preventDefault())
  renderField(onSubmit)

  const input = screen.getByLabelText('Пароль')
  const toggle = screen.getByRole('button', { name: 'Показать пароль' })

  expect(input).toHaveAttribute('type', 'password')
  expect(input).toHaveAttribute('aria-describedby', 'secret-hint')
  expect(toggle).toHaveAttribute('type', 'button')
  expect(toggle).toHaveAttribute('aria-pressed', 'false')

  await userEvent.type(input, 'Secret123')
  await userEvent.click(toggle)

  expect(onSubmit).not.toHaveBeenCalled()
  expect(input).toHaveAttribute('type', 'text')
  expect(input).toHaveValue('Secret123')
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(toggle).toHaveAccessibleName('Скрыть пароль')

  await userEvent.click(toggle)

  expect(input).toHaveAttribute('type', 'password')
  expect(toggle).toHaveAccessibleName('Показать пароль')
  expect(onSubmit).not.toHaveBeenCalled()
})
