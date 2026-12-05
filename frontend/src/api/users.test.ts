import { http, HttpResponse } from 'msw'
import { server } from '@/test/msw'
import { setAccessToken } from './token'
import { fetchUsers } from './users'

const sampleUser = {
  id: 1,
  email: 'a@example.com',
  username: 'a',
  phone_number: null,
  is_admin: false,
  is_active: true,
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  setAccessToken(null)
  localStorage.clear()
})
afterAll(() => server.close())

test('parses the wrapped { users, total } admin response', async () => {
  setAccessToken('access')
  server.use(
    http.get('/api/v1/users/', () =>
      HttpResponse.json({ users: [sampleUser], total: 1 }),
    ),
  )

  const result = await fetchUsers()

  expect(result.users).toHaveLength(1)
  expect(result.users[0]?.email).toBe('a@example.com')
  expect(result.total).toBe(1)
})

test('tolerates a bare array response', async () => {
  setAccessToken('access')
  server.use(http.get('/api/v1/users/', () => HttpResponse.json([sampleUser])))

  const result = await fetchUsers()

  expect(result.users).toHaveLength(1)
  expect(result.total).toBe(1)
})
