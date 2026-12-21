import {
  EMPTY_FORM,
  createOrderSchema,
  orderSchema,
  toOrderUpdateInput,
  type OrderFormValues,
} from './schema'

const baseValues: OrderFormValues = {
  ...EMPTY_FORM,
  title: 'Спилить сухое дерево',
  description: 'Дерево во дворе, нужен аккуратный спил.',
  deadline: '2020-01-01T10:00',
  address: 'Москва, ул. Лесная, 1',
  tree_type: 'сосна',
  tree_height: '12',
  tree_diameter: '35',
}

const point = { lat: 55.75, lon: 37.61 }

test('create schema rejects a past deadline', () => {
  expect(orderSchema.safeParse(baseValues).success).toBe(false)
})

test('edit schema allows an unchanged past deadline but rejects a changed one', () => {
  const schema = createOrderSchema({
    unchangedDeadline: () => '2020-01-01T10:00',
  })

  expect(schema.safeParse(baseValues).success).toBe(true)
  expect(
    schema.safeParse({ ...baseValues, deadline: '2019-05-01T10:00' }).success,
  ).toBe(false)
})

test('edit payload omits an unchanged deadline and keeps a changed one', () => {
  const unchanged = toOrderUpdateInput(baseValues, point, '2020-01-01T10:00')
  expect(unchanged).not.toHaveProperty('deadline')
  expect(unchanged).toMatchObject({
    title: 'Спилить сухое дерево',
    photos: [],
    lat: point.lat,
    lon: point.lon,
  })

  const futureDeadline = '2099-12-01T10:00'
  const changed = toOrderUpdateInput(
    { ...baseValues, deadline: futureDeadline },
    point,
    '2020-01-01T10:00',
  )
  expect(changed.deadline).toBe(new Date(futureDeadline).toISOString())
})
