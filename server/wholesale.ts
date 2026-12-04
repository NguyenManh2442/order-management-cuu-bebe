import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { WHOLESALE_SOURCE } from '../shared/constants'
import { normalizeSize } from '../shared/phone'
import type { WholesaleAccountInput, WholesaleRequestInput } from '../shared/schemas'
import { summarizeItems } from '../shared/stats'
import type {
  Order,
  OrderGroup,
  OrderItem,
  WholesaleAccount,
  WholesaleAccountView,
  WholesalePortal,
  WholesalePrice,
  WholesaleRequest,
  WholesaleRequestLine,
} from '../shared/types'
import { AppError, conflict, notFound } from './errors'
import { Mutex } from './mutex'
import { burnPasswordTime, hashPassword, verifyPassword } from './password'
import { openPin, sealPin } from './pin-box'
import type { DataStore, Snapshot } from './repo/types'
import { EMPTY_GHN_FIELDS, nextDailyCode, nextOrderCode, upsertCustomer } from './service'

/** Tài khoản lấy từ phiên đăng nhập (đã kiểm tra lúc nhận request). */
export type SessionAccount = Pick<WholesaleAccount, 'id' | 'token' | 'session_version'>

/** PIN 6 số ngẫu nhiên (có thể bắt đầu bằng 0). */
export function generatePin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

/** Mã trong link /si/<token>: 128 bit ngẫu nhiên. */
const newToken = () => randomBytes(16).toString('base64url')

export function parsePrices(json: string): WholesalePrice[] {
  try {
    const list: unknown = JSON.parse(json || '[]')
    if (!Array.isArray(list)) return []
    return list.filter(
      (p): p is WholesalePrice =>
        !!p && typeof p.group_id === 'string' && typeof p.price === 'number' && Number.isInteger(p.price) && p.price > 0,
    )
  } catch {
    return []
  }
}

const isWholesaleOrder = (o: Order, customerId: string) => o.source === WHOLESALE_SOURCE && o.customer_id === customerId && !!o.request_code

/** Một mẫu trong lần đặt sau khi kiểm tra: nhóm, giá riêng của khách, số lượng theo size. */
interface PlannedLine {
  group: OrderGroup
  price: number
  sizes: { size: string; quantity: number }[]
}

export class WholesaleService {
  constructor(
    private store: DataStore,
    private sizes: string[],
    private clock: () => Date = () => new Date(),
    /** Dùng chung với OrderService: mọi thao tác ghi chạy tuần tự. */
    private writeLock = new Mutex(),
  ) {}

  // ---------- Shop quản lý khách sỉ ----------

  async listAccounts(): Promise<WholesaleAccountView[]> {
    const snap = await this.store.snapshot()
    return snap.wholesale.map((a) => this.view(snap, a)).sort((a, b) => a.customer.name.localeCompare(b.customer.name, 'vi'))
  }

  async getAccount(id: string): Promise<WholesaleAccountView> {
    const snap = await this.store.snapshot()
    return this.view(snap, this.account(snap, id))
  }

  /** Tạo khách sỉ: sinh link và PIN (lưu dạng băm + dạng mã hóa để shop xem lại). */
  createAccount(input: WholesaleAccountInput): Promise<{ account: WholesaleAccountView; pin: string }> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const now = this.clock().toISOString()
      this.checkGroups(snap, input)
      const customer = await upsertCustomer(this.store, snap, input.customer, now)
      if (snap.wholesale.some((w) => w.customer_id === customer.id)) {
        throw new AppError(409, `Khách ${customer.name} (${customer.phone}) đã có link đặt sỉ. Mở khách sỉ đó để sửa.`)
      }
      const pin = generatePin()
      const account: WholesaleAccount = {
        id: randomUUID(),
        customer_id: customer.id,
        token: newToken(),
        pin_hash: hashPassword(pin),
        pin_enc: sealPin(pin),
        prices_json: JSON.stringify(input.prices),
        status: input.status,
        session_version: 1,
        note: input.note.trim(),
        created_at: now,
        updated_at: now,
      }
      await this.store.insert('wholesale', [account])
      return { account: this.view(snap, account), pin }
    })
  }

  updateAccount(id: string, input: WholesaleAccountInput): Promise<WholesaleAccountView> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const current = this.account(snap, id)
      if (input.expected_updated_at && input.expected_updated_at !== current.updated_at) throw conflict('Khách sỉ')
      this.checkGroups(snap, input)
      const now = this.clock().toISOString()
      const customer = await upsertCustomer(this.store, snap, input.customer, now)
      if (snap.wholesale.some((w) => w.id !== id && w.customer_id === customer.id)) {
        throw new AppError(409, `Số ${customer.phone} đã là một khách sỉ khác.`)
      }
      const account: WholesaleAccount = {
        ...current,
        customer_id: customer.id,
        prices_json: JSON.stringify(input.prices),
        status: input.status,
        note: input.note.trim(),
        updated_at: now,
      }
      await this.store.update('wholesale', account)
      return this.view(snap, account)
    })
  }

  /** Xóa khách sỉ: link hết hiệu lực; đơn đã đặt và thông tin khách vẫn giữ. */
  deleteAccount(id: string): Promise<void> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      this.account(snap, id)
      await this.store.remove('wholesale', [id])
    })
  }

  /** Đổi PIN (trống = tự sinh 6 số). Các máy đang đăng nhập phải nhập PIN mới. */
  resetPin(id: string, pin?: string): Promise<{ pin: string }> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const current = this.account(snap, id)
      const next = pin || generatePin()
      await this.store.update('wholesale', {
        ...current,
        pin_hash: hashPassword(next),
        pin_enc: sealPin(next),
        session_version: current.session_version + 1,
        updated_at: this.clock().toISOString(),
      })
      return { pin: next }
    })
  }

  /** Đổi link: link cũ hết hiệu lực ngay (lỡ gửi nhầm người). PIN giữ nguyên. */
  resetLink(id: string): Promise<WholesaleAccountView> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const current = this.account(snap, id)
      const account = { ...current, token: newToken(), session_version: current.session_version + 1, updated_at: this.clock().toISOString() }
      await this.store.update('wholesale', account)
      return this.view(snap, account)
    })
  }

  /** Mở / đóng đặt hàng cho mọi khách sỉ (khách đã khóa giữ nguyên). */
  setStatusAll(status: 'open' | 'closed'): Promise<{ changed: number }> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const now = this.clock().toISOString()
      const changed = snap.wholesale
        .filter((a) => a.status !== 'locked' && a.status !== status)
        .map((a) => ({ ...a, status, updated_at: now }))
      if (changed.length) await this.store.updateMany('wholesale', changed)
      return { changed: changed.length }
    })
  }

  // ---------- Khách sỉ (trang /si/<token>) ----------

  /** Kiểm tra PIN. Trả về thông tin để ghi phiên đăng nhập. */
  async login(token: string, pin: string): Promise<{ accountId: string; version: number }> {
    const snap = await this.store.snapshot(true)
    const account = snap.wholesale.find((a) => a.token === token)
    if (!account) {
      burnPasswordTime(pin)
      throw notFound('link đặt hàng')
    }
    if (!verifyPassword(pin, account.pin_hash)) throw new AppError(401, 'Mã PIN không đúng')
    if (account.status === 'locked') throw new AppError(403, 'Link đặt hàng đã bị khóa. Liên hệ shop để được mở lại.')
    return { accountId: account.id, version: account.session_version }
  }

  /** Khách đang đăng nhập (phiên khớp link, chưa đổi PIN / link, chưa bị khóa). */
  async session(token: string, sess: { a: string; v: number } | null): Promise<WholesaleAccount> {
    const snap = await this.store.snapshot()
    const account = snap.wholesale.find((a) => a.token === token)
    if (!account) throw notFound('link đặt hàng')
    if (!sess || sess.a !== account.id || sess.v !== account.session_version) {
      throw new AppError(401, 'Nhập mã PIN để tiếp tục')
    }
    if (account.status === 'locked') throw new AppError(403, 'Link đặt hàng đã bị khóa. Liên hệ shop để được mở lại.')
    return account
  }

  async portal(account: WholesaleAccount): Promise<WholesalePortal> {
    const snap = await this.store.snapshot()
    const customer = snap.customers.find((c) => c.id === account.customer_id)
    const groups = new Map(snap.groups.map((g) => [g.id, g]))
    return {
      customer_name: customer?.name ?? '',
      phone: customer?.phone ?? '',
      address: customer?.address ?? '',
      status: account.status,
      sizes: this.sizes,
      groups: parsePrices(account.prices_json).flatMap((p) => {
        const g = groups.get(p.group_id)
        // Nhóm đã đóng (hết đợt) không hiện cho khách đặt nữa.
        return g && g.status === 'open'
          ? [{ id: g.id, name: g.name, product_name: g.product_name, description: g.description, price: p.price }]
          : []
      }),
    }
  }

  async listRequests(account: WholesaleAccount): Promise<WholesaleRequest[]> {
    const snap = await this.store.snapshot()
    return this.requests(snap, account.customer_id)
  }

  /** Khách gửi một lần đặt: mỗi mẫu thành một đơn "Chờ xác nhận", cùng mã lần đặt. */
  createRequest(sess: SessionAccount, input: WholesaleRequestInput): Promise<WholesaleRequest> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const account = this.orderingAccount(snap, sess)
      const lines = this.plan(snap, account, input)
      const nowDate = this.clock()
      const now = nowDate.toISOString()
      const code = nextDailyCode(
        'SI',
        2,
        snap.orders.map((o) => o.request_code).filter(Boolean),
        nowDate,
      )
      const codes = new Set(snap.orders.map((o) => o.order_code))
      const orders: Order[] = []
      const items: OrderItem[] = []
      for (const line of lines) {
        const orderCode = nextOrderCode(codes, nowDate)
        codes.add(orderCode)
        const id = randomUUID()
        const its = buildItems(line, id, now)
        items.push(...its)
        orders.push({
          id,
          order_code: orderCode,
          group_id: line.group.id,
          customer_id: account.customer_id,
          items_summary: summarizeItems(its),
          total_amount: its.reduce((s, i) => s + i.line_total, 0),
          status: 'pending',
          note: input.note.trim(),
          ...EMPTY_GHN_FIELDS,
          paid_amount: 0,
          public_token: '',
          delivered_at: '',
          batch_id: '',
          source: WHOLESALE_SOURCE,
          request_code: code,
          desired_date: input.desired_date,
          created_at: now,
          updated_at: now,
        })
      }
      // Dòng sản phẩm trước, đơn sau: lỗi giữa chừng chỉ để lại dòng mồ côi, không có đơn thiếu sản phẩm.
      await this.store.insert('items', items)
      await this.store.insert('orders', orders)
      snap.orders.push(...orders)
      snap.items.push(...items)
      return this.requests(snap, account.customer_id).find((r) => r.code === code)!
    })
  }

  /**
   * Sửa lần đặt khi shop chưa xác nhận: mẫu còn giữ thì thay số lượng, mẫu mới thì thêm đơn,
   * mẫu bỏ đi thì xóa đơn (đơn chưa xác nhận, chưa có gì phát sinh).
   */
  updateRequest(sess: SessionAccount, code: string, input: WholesaleRequestInput): Promise<WholesaleRequest> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const account = this.orderingAccount(snap, sess)
      const current = this.editableRequest(snap, account, code, input.expected_updated_at)
      const lines = this.plan(snap, account, input)
      const nowDate = this.clock()
      const now = nowDate.toISOString()
      const byGroup = new Map(current.map((o) => [o.group_id, o]))
      for (const line of lines) {
        if (byGroup.get(line.group.id)?.status === 'cancelled') {
          throw new AppError(400, `Mẫu "${line.group.name}" shop đã hủy trong lần đặt này. Đặt mẫu đó ở lần đặt mới.`)
        }
      }
      const codes = new Set(snap.orders.map((o) => o.order_code))
      const keep = new Set(lines.map((l) => l.group.id))
      const removed = current.filter((o) => o.status === 'pending' && !keep.has(o.group_id))
      const created: Order[] = []
      const updated: Order[] = []
      const newItems: OrderItem[] = []
      for (const line of lines) {
        const existing = byGroup.get(line.group.id)
        const id = existing?.id ?? randomUUID()
        const its = buildItems(line, id, now)
        newItems.push(...its)
        const fields = {
          items_summary: summarizeItems(its),
          total_amount: its.reduce((s, i) => s + i.line_total, 0),
          note: input.note.trim(),
          desired_date: input.desired_date,
          updated_at: now,
        }
        if (existing) {
          updated.push({ ...existing, ...fields, paid_amount: Math.min(existing.paid_amount, fields.total_amount) })
        } else {
          const orderCode = nextOrderCode(codes, nowDate)
          codes.add(orderCode)
          created.push({
            ...current[0],
            ...EMPTY_GHN_FIELDS,
            ...fields,
            id,
            order_code: orderCode,
            group_id: line.group.id,
            status: 'pending',
            paid_amount: 0,
            public_token: '',
            delivered_at: '',
            batch_id: '',
            created_at: now,
          })
        }
      }
      // Đơn shop đã hủy trong lần đặt: chỉ cập nhật ngày / ghi chú cho thống nhất, không đổi số lượng.
      for (const o of current) {
        if (o.status === 'cancelled') updated.push({ ...o, note: input.note.trim(), desired_date: input.desired_date, updated_at: now })
      }
      const touched = new Set([...updated.filter((o) => o.status !== 'cancelled'), ...removed].map((o) => o.id))
      await this.store.remove(
        'items',
        snap.items.filter((i) => touched.has(i.order_id)).map((i) => i.id),
      )
      await this.store.insert('items', newItems)
      if (updated.length) await this.store.updateMany('orders', updated)
      if (created.length) await this.store.insert('orders', created)
      if (removed.length) await this.store.remove('orders', removed.map((o) => o.id))

      const removedIds = new Set(removed.map((o) => o.id))
      const updatedById = new Map(updated.map((o) => [o.id, o]))
      snap.orders = [...snap.orders.filter((o) => !removedIds.has(o.id)).map((o) => updatedById.get(o.id) ?? o), ...created]
      snap.items = [...snap.items.filter((i) => !touched.has(i.order_id)), ...newItems]
      return this.requests(snap, account.customer_id).find((r) => r.code === code)!
    })
  }

  /** Khách hủy lần đặt khi shop chưa xác nhận (kể cả lúc shop đang đóng đặt hàng). */
  cancelRequest(sess: SessionAccount, code: string, expectedUpdatedAt?: string): Promise<WholesaleRequest> {
    return this.writeLock.run(async () => {
      const snap = await this.store.snapshot(true)
      const account = this.activeAccount(snap, sess)
      const current = this.editableRequest(snap, account, code, expectedUpdatedAt)
      const now = this.clock().toISOString()
      const changed = current.filter((o) => o.status === 'pending').map((o) => ({ ...o, status: 'cancelled' as const, updated_at: now }))
      await this.store.updateMany('orders', changed)
      const byId = new Map(changed.map((o) => [o.id, o]))
      snap.orders = snap.orders.map((o) => byId.get(o.id) ?? o)
      return this.requests(snap, account.customer_id).find((r) => r.code === code)!
    })
  }

  // ---------- Nội bộ ----------

  private account(snap: Snapshot, id: string): WholesaleAccount {
    const a = snap.wholesale.find((w) => w.id === id)
    if (!a) throw notFound('khách sỉ')
    return a
  }

  /**
   * Đọc lại tài khoản từ dữ liệu mới nhất trong lúc ghi: shop có thể vừa khóa, đổi PIN hoặc đổi link
   * (lần kiểm tra phiên trước đó có thể dùng dữ liệu đọc cache).
   */
  private activeAccount(snap: Snapshot, sess: SessionAccount): WholesaleAccount {
    const a = snap.wholesale.find((w) => w.id === sess.id)
    if (!a || a.token !== sess.token || a.session_version !== sess.session_version) {
      throw new AppError(401, 'Phiên đặt hàng đã hết hiệu lực. Nhập lại mã PIN để tiếp tục.')
    }
    if (a.status === 'locked') throw new AppError(403, 'Link đặt hàng đã bị khóa. Liên hệ shop để được mở lại.')
    return a
  }

  private orderingAccount(snap: Snapshot, sess: SessionAccount): WholesaleAccount {
    const a = this.activeAccount(snap, sess)
    if (a.status === 'closed') throw new AppError(403, 'Shop đang tạm đóng nhận đơn sỉ. Bạn vẫn xem và hủy được đơn đã đặt.')
    return a
  }

  private checkGroups(snap: Snapshot, input: WholesaleAccountInput) {
    for (const p of input.prices) {
      if (!snap.groups.some((g) => g.id === p.group_id)) throw notFound('nhóm đơn hàng')
    }
  }

  /** Lần đặt còn sửa / hủy được: mọi mẫu chưa hủy đều còn "Chờ xác nhận". */
  private editableRequest(snap: Snapshot, account: WholesaleAccount, code: string, expected?: string): Order[] {
    const orders = snap.orders.filter((o) => o.request_code === code && isWholesaleOrder(o, account.customer_id))
    if (!orders.length) throw notFound('lần đặt hàng')
    const latest = orders.reduce((m, o) => (o.updated_at > m ? o.updated_at : m), '')
    if (expected && expected !== latest) throw new AppError(409, 'Shop vừa cập nhật lần đặt này. Tải lại để xem trạng thái mới.')
    if (!orders.every((o) => o.status === 'pending' || o.status === 'cancelled') || !orders.some((o) => o.status === 'pending')) {
      throw new AppError(409, 'Shop đã xác nhận (hoặc đã hủy) lần đặt này nên không sửa / hủy được nữa. Nhắn shop nếu cần đổi.')
    }
    return orders
  }

  /** Kiểm tra lần đặt: mẫu được phép, đang mở, size hợp lệ; giá lấy từ giá riêng của khách (không tin giá gửi lên). */
  private plan(snap: Snapshot, account: WholesaleAccount, input: WholesaleRequestInput): PlannedLine[] {
    const prices = new Map(parsePrices(account.prices_json).map((p) => [p.group_id, p.price]))
    const groups = new Map(snap.groups.map((g) => [g.id, g]))
    const allowedSizes = this.sizes.map(normalizeSize)
    const seen = new Set<string>()
    const lines: PlannedLine[] = []
    for (const line of input.lines) {
      if (seen.has(line.group_id)) throw new AppError(400, 'Một mẫu bị chọn hai lần')
      seen.add(line.group_id)
      const group = groups.get(line.group_id)
      const price = prices.get(line.group_id)
      if (!group || price === undefined) throw new AppError(400, 'Có mẫu không còn trong danh sách được đặt. Tải lại trang.')
      const totals = new Map<string, number>()
      for (const { size, quantity } of line.sizes) {
        const s = normalizeSize(size)
        if (!allowedSizes.includes(s)) throw new AppError(400, `Size "${size}" không có trong danh sách size`)
        totals.set(s, (totals.get(s) ?? 0) + quantity)
      }
      const sizes = allowedSizes.filter((s) => (totals.get(s) ?? 0) > 0).map((size) => ({ size, quantity: totals.get(size)! }))
      if (!sizes.length) continue
      if (group.status !== 'open') throw new AppError(400, `Mẫu "${group.name}" đã ngừng nhận đơn. Bỏ mẫu này ra rồi gửi lại.`)
      lines.push({ group, price, sizes })
    }
    if (!lines.length) throw new AppError(400, 'Chưa nhập số lượng nào')
    return lines
  }

  private requests(snap: Snapshot, customerId: string): WholesaleRequest[] {
    const groups = new Map(snap.groups.map((g) => [g.id, g]))
    const items = new Map<string, OrderItem[]>()
    for (const it of snap.items) items.set(it.order_id, [...(items.get(it.order_id) ?? []), it])
    const byCode = new Map<string, Order[]>()
    for (const o of snap.orders) {
      if (!isWholesaleOrder(o, customerId)) continue
      byCode.set(o.request_code, [...(byCode.get(o.request_code) ?? []), o])
    }
    const order = this.sizes.map(normalizeSize)
    const rank = (s: string) => (order.includes(s) ? order.indexOf(s) : order.length)
    return [...byCode.entries()]
      .map(([code, orders]) => {
        const lines: WholesaleRequestLine[] = orders
          .map((o) => {
            const its = items.get(o.id) ?? []
            const sizes = its
              .map((i) => ({ size: normalizeSize(i.size), quantity: i.quantity }))
              .sort((a, b) => rank(a.size) - rank(b.size) || a.size.localeCompare(b.size))
            return {
              order_id: o.id,
              order_code: o.order_code,
              group_id: o.group_id,
              group_name: groups.get(o.group_id)?.name ?? '(Mẫu đã bị xóa)',
              status: o.status,
              unit_price: its[0]?.unit_price ?? 0,
              sizes,
              total_quantity: its.reduce((s, i) => s + i.quantity, 0),
              total_amount: o.total_amount,
            }
          })
          .sort((a, b) => a.group_name.localeCompare(b.group_name, 'vi'))
        const live = lines.filter((l) => l.status !== 'cancelled')
        return {
          code,
          created_at: orders.reduce((m, o) => (o.created_at < m ? o.created_at : m), orders[0].created_at),
          updated_at: orders.reduce((m, o) => (o.updated_at > m ? o.updated_at : m), ''),
          desired_date: orders[0].desired_date,
          note: orders[0].note,
          editable: orders.every((o) => o.status === 'pending' || o.status === 'cancelled') && orders.some((o) => o.status === 'pending'),
          lines,
          total_quantity: live.reduce((s, l) => s + l.total_quantity, 0),
          total_amount: live.reduce((s, l) => s + l.total_amount, 0),
        }
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  }

  private view(snap: Snapshot, a: WholesaleAccount): WholesaleAccountView {
    const { pin_hash: _hash, pin_enc, prices_json, ...rest } = a
    const groups = new Map(snap.groups.map((g) => [g.id, g]))
    const mine = snap.orders.filter((o) => isWholesaleOrder(o, a.customer_id))
    const customer = snap.customers.find((c) => c.id === a.customer_id) ?? {
      id: a.customer_id,
      name: '(Không rõ khách hàng)',
      phone: '',
      facebook_url: '',
      address: '',
      ghn_address: '',
      created_at: '',
      updated_at: '',
    }
    return {
      ...rest,
      pin: openPin(pin_enc),
      customer,
      prices: parsePrices(prices_json).map((p) => ({
        ...p,
        group_name: groups.get(p.group_id)?.name ?? '(Nhóm đã bị xóa)',
        group_status: groups.get(p.group_id)?.status ?? 'closed',
      })),
      request_count: new Set(mine.map((o) => o.request_code)).size,
      last_request_at: mine.reduce((m, o) => (o.created_at > m ? o.created_at : m), ''),
    }
  }
}

function buildItems(line: PlannedLine, orderId: string, now: string): OrderItem[] {
  return line.sizes.map(({ size, quantity }) => ({
    id: randomUUID(),
    order_id: orderId,
    product_name: line.group.product_name || line.group.name,
    size,
    quantity,
    unit_price: line.price,
    line_total: quantity * line.price,
    created_at: now,
  }))
}

