import { describe, expect, it } from 'vitest'
import { DEFAULT_SIZES } from '../shared/constants'
import { wholesaleAccountInputSchema, wholesaleRequestInputSchema, type WholesaleAccountInput, type WholesaleRequestInput } from '../shared/schemas'
import { loginRateLimited, pinIpLimited, resetLoginAttempts, resetPinIpAttempts } from './auth'
import { Mutex } from './mutex'
import { MemoryStore } from './repo/memory'
import { OrderService } from './service'
import { WholesaleService, generatePin } from './wholesale'

function setup() {
  let t = Date.parse('2026-12-04T03:00:00Z')
  const clock = () => new Date((t += 1000))
  const store = new MemoryStore()
  const lock = new Mutex()
  const orders = new OrderService(store, DEFAULT_SIZES, clock, lock)
  const ws = new WholesaleService(store, DEFAULT_SIZES, clock, lock)
  return { orders, ws, store }
}

const group = (name: string, status: 'open' | 'closed' = 'open') => ({
  name,
  description: '',
  product_name: name,
  default_unit_price: 200000,
  status,
})

const account = (prices: { group_id: string; price: number }[], over: Partial<WholesaleAccountInput> = {}): WholesaleAccountInput => ({
  customer: { name: 'Chị Hoa sỉ', phone: '0901234567', facebook_url: '', address: 'Chợ Ninh Hiệp' },
  prices,
  status: 'open',
  note: '',
  ...over,
})

const request = (lines: WholesaleRequestInput['lines'], over: Partial<WholesaleRequestInput> = {}): WholesaleRequestInput => ({
  lines,
  desired_date: '2026-12-10',
  note: 'Giao trước 10h',
  ...over,
})

async function withAccount() {
  const env = setup()
  const a = await env.orders.createGroup(group('Váy Noel'))
  const b = await env.orders.createGroup(group('Áo len'))
  const c = await env.orders.createGroup(group('Quần nỉ'))
  const { account: acc, pin } = await env.ws.createAccount(
    account([
      { group_id: a.id, price: 120000 },
      { group_id: b.id, price: 90000 },
    ]),
  )
  return { ...env, a, b, c, acc, pin }
}

describe('Khách sỉ — tài khoản', () => {
  it('size mặc định là 0 → 7', () => {
    expect(DEFAULT_SIZES).toEqual(['0', '1', '2', '3', '4', '5', '6', '7'])
  })

  it('PIN tự sinh 6 số; đúng PIN mới vào được; không lộ mã băm', async () => {
    const { ws, acc, pin } = await withAccount()
    expect(pin).toMatch(/^\d{6}$/)
    expect(generatePin()).toMatch(/^\d{6}$/)
    expect(acc).not.toHaveProperty('pin_hash')
    expect(acc).not.toHaveProperty('pin_enc')
    expect(acc.pin).toBe(pin)
    expect((await ws.getAccount(acc.id)).pin).toBe(pin)
    const { pin: next } = await ws.resetPin(acc.id, '4321')
    expect(next).toBe('4321')
    expect((await ws.getAccount(acc.id)).pin).toBe('4321')
    await ws.resetPin(acc.id, pin)
    expect(acc.token).toMatch(/^[A-Za-z0-9_-]{22}$/)
    await expect(ws.login(acc.token, '000000' === pin ? '111111' : '000000')).rejects.toMatchObject({ status: 401 })
    const s = await ws.login(acc.token, pin)
    expect((await ws.session(acc.token, { a: s.accountId, v: s.version })).id).toBe(acc.id)
    await expect(ws.login('sai-link', pin)).rejects.toMatchObject({ status: 404 })
  })

  it('đổi PIN (tự đặt) hoặc đổi link: phiên cũ hết hiệu lực', async () => {
    const { ws, acc, pin } = await withAccount()
    const s = await ws.login(acc.token, pin)
    expect(await ws.resetPin(acc.id, '2468')).toEqual({ pin: '2468' })
    await expect(ws.session(acc.token, { a: s.accountId, v: s.version })).rejects.toMatchObject({ status: 401 })
    await expect(ws.login(acc.token, pin)).rejects.toMatchObject({ status: 401 })
    const s2 = await ws.login(acc.token, '2468')
    const moved = await ws.resetLink(acc.id)
    expect(moved.token).not.toBe(acc.token)
    await expect(ws.login(acc.token, '2468')).rejects.toMatchObject({ status: 404 })
    await expect(ws.session(moved.token, { a: s2.accountId, v: s2.version })).rejects.toMatchObject({ status: 401 })
  })

  it('khóa thì không vào được; mỗi khách chỉ một link sỉ; bắt buộc chọn nhóm và giá', async () => {
    const { ws, acc, pin, a } = await withAccount()
    await ws.updateAccount(acc.id, account([{ group_id: a.id, price: 100000 }], { status: 'locked' }))
    await expect(ws.login(acc.token, pin)).rejects.toMatchObject({ status: 403 })
    await expect(ws.createAccount(account([{ group_id: a.id, price: 1 }]))).rejects.toMatchObject({ status: 409 })
    expect(wholesaleAccountInputSchema.safeParse(account([])).success).toBe(false)
    expect(wholesaleAccountInputSchema.safeParse(account([{ group_id: a.id, price: 0 }])).success).toBe(false)
  })

  it('đóng / mở đặt hàng cho tất cả (khách đã khóa giữ nguyên)', async () => {
    const { ws, acc, a } = await withAccount()
    const other = await ws.createAccount(account([{ group_id: a.id, price: 1000 }], { customer: { name: 'B', phone: '0987654321', facebook_url: '', address: '' }, status: 'locked' }))
    expect(await ws.setStatusAll('closed')).toEqual({ changed: 1 })
    expect((await ws.getAccount(acc.id)).status).toBe('closed')
    expect((await ws.getAccount(other.account.id)).status).toBe('locked')
  })
})

describe('Khách sỉ — đặt hàng', () => {
  it('chỉ thấy mẫu được phép và đang mở, với giá riêng của khách', async () => {
    const { ws, orders, acc, a, b } = await withAccount()
    await orders.updateGroup(b.id, group('Áo len', 'closed'))
    const portal = await ws.portal(await ws.session(acc.token, await loginOf(ws, acc.token)))
    expect(portal.groups).toEqual([{ id: a.id, name: 'Váy Noel', product_name: 'Váy Noel', description: '', price: 120000 }])
    expect(portal.sizes).toEqual(DEFAULT_SIZES)
    expect(portal.customer_name).toBe('Chị Hoa sỉ')
  })

  it('một lần đặt nhiều mẫu → mỗi mẫu một đơn "Chờ xác nhận", cùng mã, giá theo khách, không gửi GHN', async () => {
    const { ws, orders, acc, a, b } = await withAccount()
    const r = await ws.createRequest(
      acc,
      request([
        { group_id: a.id, sizes: [{ size: '0', quantity: 2 }, { size: '3', quantity: 5 }, { size: '7', quantity: 0 }] },
        { group_id: b.id, sizes: [{ size: '1', quantity: 10 }] },
      ]),
    )
    expect(r.code).toBe('SI261204-01')
    expect(r.editable).toBe(true)
    expect(r.total_quantity).toBe(17)
    expect(r.total_amount).toBe(7 * 120000 + 10 * 90000)
    expect(r.lines.map((l) => [l.group_name, l.sizes])).toEqual([
      ['Áo len', [{ size: '1', quantity: 10 }]],
      ['Váy Noel', [{ size: '0', quantity: 2 }, { size: '3', quantity: 5 }]],
    ])
    const list = await orders.listOrders()
    expect(list).toHaveLength(2)
    expect(list.every((o) => o.status === 'pending' && o.source === 'wholesale' && o.request_code === r.code)).toBe(true)
    expect(list.every((o) => o.desired_date === '2026-12-10' && o.note === 'Giao trước 10h')).toBe(true)
    expect(new Set(list.map((o) => o.order_code)).size).toBe(2)
    expect((await ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '2', quantity: 1 }] }]))).code).toBe('SI261204-02')
  })

  it('từ chối mẫu không được phép, mẫu đã đóng, size lạ, lần đặt trống', async () => {
    const { ws, orders, acc, a, b, c } = await withAccount()
    const one = (group_id: string, size = '1') => request([{ group_id, sizes: [{ size, quantity: 1 }] }])
    await expect(ws.createRequest(acc, one(c.id))).rejects.toMatchObject({ status: 400 })
    await expect(ws.createRequest(acc, one(a.id, 'XL'))).rejects.toThrow(/Size "XL"/)
    await expect(ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 0 }] }]))).rejects.toThrow(/Chưa nhập/)
    await orders.updateGroup(b.id, group('Áo len', 'closed'))
    await expect(ws.createRequest(acc, one(b.id))).rejects.toThrow(/ngừng nhận đơn/)
  })

  it('shop đóng đặt hàng: không đặt / sửa được nhưng vẫn hủy được', async () => {
    const { ws, acc, a } = await withAccount()
    const r = await ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 3 }] }]))
    await ws.setStatusAll('closed')
    await expect(ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 1 }] }]))).rejects.toMatchObject({ status: 403 })
    await expect(ws.updateRequest(acc, r.code, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 1 }] }]))).rejects.toMatchObject({ status: 403 })
    const cancelled = await ws.cancelRequest(acc, r.code, r.updated_at)
    expect(cancelled.lines.every((l) => l.status === 'cancelled')).toBe(true)
    expect(cancelled.editable).toBe(false)
  })

  it('sửa khi chưa xác nhận: đổi số lượng, thêm mẫu, bỏ mẫu', async () => {
    const { ws, orders, store, acc, a, b } = await withAccount()
    const r = await ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 3 }] }]))
    const keptId = r.lines[0].order_id
    const r2 = await ws.updateRequest(
      acc,
      r.code,
      request([{ group_id: b.id, sizes: [{ size: '4', quantity: 6 }] }], { expected_updated_at: r.updated_at, desired_date: '' }),
    )
    expect(r2.lines.map((l) => [l.group_name, l.total_quantity])).toEqual([['Áo len', 6]])
    expect(r2.desired_date).toBe('')
    expect((await orders.listOrders()).map((o) => o.group_id)).toEqual([b.id])
    const r3 = await ws.updateRequest(
      acc,
      r.code,
      request(
        [
          { group_id: b.id, sizes: [{ size: '4', quantity: 2 }, { size: '5', quantity: 2 }] },
          { group_id: a.id, sizes: [{ size: '0', quantity: 1 }] },
        ],
        { expected_updated_at: r2.updated_at },
      ),
    )
    expect(r3.total_quantity).toBe(5)
    expect(r3.lines.find((l) => l.group_id === b.id)!.order_id).toBe(r2.lines[0].order_id)
    expect(r3.lines.some((l) => l.order_id === keptId)).toBe(false)
    // Không còn dòng sản phẩm mồ côi của mẫu đã bỏ.
    const snap = await store.snapshot()
    expect(snap.items.filter((i) => i.order_id === keptId)).toHaveLength(0)
    expect(snap.items.reduce((s, i) => s + i.quantity, 0)).toBe(5)
  })

  it('shop đã xác nhận (hoặc vừa sửa) thì khách không sửa / hủy được nữa', async () => {
    const { ws, orders, acc, a } = await withAccount()
    const r = await ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 3 }] }]))
    const again = request([{ group_id: a.id, sizes: [{ size: '1', quantity: 1 }] }], { expected_updated_at: r.updated_at })
    const [order] = await orders.listOrders()
    await orders.updateOrderStatus(order.id, { status: 'confirmed', expected_updated_at: order.updated_at })
    await expect(ws.updateRequest(acc, r.code, again)).rejects.toMatchObject({ status: 409 })
    await expect(ws.cancelRequest(acc, r.code)).rejects.toMatchObject({ status: 409 })
    expect((await ws.listRequests(await ws.session(acc.token, await loginOf(ws, acc.token))))[0].editable).toBe(false)
  })

  it('đổi PIN / đổi link: phiên cũ không ghi được nữa (kể cả khi lần kiểm tra phiên đọc dữ liệu cũ)', async () => {
    const { ws, acc, a } = await withAccount()
    const one = request([{ group_id: a.id, sizes: [{ size: '1', quantity: 1 }] }])
    const r = await ws.createRequest(acc, one)
    await ws.resetPin(acc.id, '2468')
    await expect(ws.createRequest(acc, one)).rejects.toMatchObject({ status: 401 })
    await expect(ws.updateRequest(acc, r.code, one)).rejects.toMatchObject({ status: 401 })
    await expect(ws.cancelRequest(acc, r.code)).rejects.toMatchObject({ status: 401 })
    const fresh = await ws.getAccount(acc.id)
    await ws.resetLink(acc.id)
    await expect(ws.createRequest(fresh, one)).rejects.toMatchObject({ status: 401 })
    const moved = await ws.getAccount(acc.id)
    expect((await ws.createRequest(moved, one)).code).toBe('SI261204-02')
  })

  it('mỗi đơn chỉ một mẫu', () => {
    const line = { group_id: 'g', sizes: [{ size: '1', quantity: 1 }] }
    const base = { desired_date: '', note: '' }
    expect(wholesaleRequestInputSchema.safeParse({ ...base, lines: [line] }).success).toBe(true)
    expect(wholesaleRequestInputSchema.safeParse({ ...base, lines: [line, { ...line, group_id: 'h' }] }).success).toBe(false)
  })

  it('không xem / sửa được lần đặt của khách sỉ khác', async () => {
    const { ws, acc, a } = await withAccount()
    const r = await ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 3 }] }]))
    const other = await ws.createAccount(
      account([{ group_id: a.id, price: 1000 }], { customer: { name: 'B', phone: '0987654321', facebook_url: '', address: '' } }),
    )
    await expect(ws.cancelRequest(other.account, r.code)).rejects.toMatchObject({ status: 404 })
    const otherAcc = await ws.session(other.account.token, await loginOf(ws, other.account.token, other.pin))
    expect(await ws.listRequests(otherAcc)).toEqual([])
  })

  it('shop sửa đơn sỉ: giữ nguồn, mã lần đặt, ngày mong muốn; xóa khách đang là khách sỉ bị chặn', async () => {
    const { ws, orders, acc, a } = await withAccount()
    await ws.createRequest(acc, request([{ group_id: a.id, sizes: [{ size: '1', quantity: 3 }] }]))
    const [o] = await orders.listOrders()
    const edited = await orders.updateOrder(o.id, {
      group_id: a.id,
      customer: { name: o.customer.name, phone: o.customer.phone, facebook_url: '', address: '' },
      items: [{ size: '1', quantity: 4, unit_price: 120000 }],
      status: 'confirmed',
      note: o.note,
      expected_updated_at: o.updated_at,
    })
    expect(edited).toMatchObject({ source: 'wholesale', request_code: o.request_code, desired_date: '2026-12-10' })
    await expect(orders.deleteCustomer(o.customer_id)).rejects.toThrow(/khách sỉ/)
  })
})

/** Đăng nhập lại để lấy phiên (PIN của khách đầu tiên được lưu lúc tạo). */
const pins = new Map<string, string>()
async function loginOf(ws: WholesaleService, token: string, pin?: string) {
  if (pin) pins.set(token, pin)
  const p = pin ?? pins.get(token)
  if (p) {
    const s = await ws.login(token, p)
    return { a: s.accountId, v: s.version }
  }
  // Không có PIN: đặt PIN mới cho tài khoản của link này.
  const acc = (await ws.listAccounts()).find((x) => x.token === token)!
  const { pin: fresh } = await ws.resetPin(acc.id)
  pins.set(token, fresh)
  const s = await ws.login(token, fresh)
  return { a: s.accountId, v: s.version }
}

describe('Giới hạn nhập PIN theo IP', () => {
  it('bộ đếm riêng: đăng nhập khách sỉ thành công không xóa số lần đoán mật khẩu shop', () => {
    const ip = 'test-ip-pin'
    for (let i = 0; i < 10; i++) expect(loginRateLimited(ip)).toBe(false)
    resetPinIpAttempts(ip)
    expect(loginRateLimited(ip)).toBe(true)
    resetLoginAttempts(ip)
    for (let i = 0; i < 20; i++) expect(pinIpLimited(ip)).toBe(false)
    expect(pinIpLimited(ip)).toBe(true)
    resetPinIpAttempts(ip)
  })
})
