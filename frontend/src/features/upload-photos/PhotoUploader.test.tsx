import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { uploadImage } from '@/api/uploads'
import { compressImage } from './compress'
import { PhotoUploader } from './PhotoUploader'

vi.mock('@/api/uploads', () => ({ uploadImage: vi.fn() }))
vi.mock('./compress', () => ({ compressImage: vi.fn(async (file: File) => file) }))

beforeEach(() => {
  vi.mocked(uploadImage).mockReset()
  vi.mocked(compressImage).mockReset()
  vi.mocked(compressImage).mockImplementation(async (file: File) => file)
})

test('allows gallery selection: multiple is set and capture is not forced', () => {
  render(<PhotoUploader photos={[]} onChange={vi.fn()} />)

  const input = screen.getByLabelText(/Добавьте фото дерева/)
  expect(input).toHaveAttribute('type', 'file')
  expect(input).toHaveAttribute('multiple')
  expect(input).not.toHaveAttribute('capture')
})

test('shows a focus ring on the drop zone while the hidden input is focused', () => {
  render(<PhotoUploader photos={[]} onChange={vi.fn()} />)

  const input = screen.getByLabelText(/Добавьте фото дерева/)
  const dropZone = screen.getByText('Добавьте фото дерева или участка').closest('label')
  expect(dropZone).not.toBeNull()

  fireEvent.focus(input)
  expect(dropZone).toHaveClass('ring-2', 'ring-leaf-500')

  fireEvent.blur(input)
  expect(dropZone).not.toHaveClass('ring-2')
})

test('delete buttons meet the 44px touch target and remove uploaded photos', async () => {
  const onChange = vi.fn()
  render(<PhotoUploader photos={['/media/a.jpg']} onChange={onChange} />)

  const remove = screen.getByRole('button', { name: 'Удалить фотографию 1' })
  expect(remove).toHaveClass('size-11', 'min-h-11', 'min-w-11')

  await userEvent.click(remove)
  expect(onChange).toHaveBeenCalledWith([])
})

test('failed uploads expose a 44px retry button and a 44px local remove button', async () => {
  vi.mocked(uploadImage).mockRejectedValueOnce(new Error('upload failed'))
  render(<PhotoUploader photos={[]} onChange={vi.fn()} />)

  const input = screen.getByLabelText(/Добавьте фото дерева/)
  await userEvent.upload(input, new File(['image'], 'tree.png', { type: 'image/png' }))

  const retry = await screen.findByRole('button', { name: 'Повторить' })
  expect(retry).toHaveClass('min-h-11', 'min-w-11')

  const remove = screen.getByRole('button', { name: 'Убрать tree.png' })
  expect(remove).toHaveClass('size-11', 'min-h-11', 'min-w-11')
})
