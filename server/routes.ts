import { timingSafeEqual } from 'node:crypto'
import { Router, type Request } from 'express'
import type { ZodType } from 'zod'
import {
  bulkOrderStatusInputSchema,
  batchCreateInputSchema,
  batchOrdersInputSchema,
  batchUpdateInputSchema,
  expenseInputSchema,
  ghnBulkPrintInputSchema,
  printedInputSchema,
  ghnCancelInputSchema,
  ghnDraftSchema,
  ghnSettingsInputSchema,
  ghnShipmentInputSchema,
  ghnPlacesQuerySchema,
  ghnShopsQuerySchema,
  groupCostInputSchema,
  groupInputSchema,
  loginInputSchema,
  orderInputSchema,
  orderStatusInputSchema,
  publicLinkInputSchema,
  wholesaleAccountInputSchema,
  wholesaleBulkStatusInputSchema,
  wholesaleLoginInputSchema,
  wholesalePinInputSchema,
  wholesaleRequestInputSchema,
} from '../shared/schemas'
import type { AppConfig } from '../shared/types'
import {
  checkCredentials,
  clearPinFails,
  clearSession,
  clearWholesaleSession,
  getSessionUser,
  getWholesaleSession,
  loginGateOpen,
  loginRateLimited,
  pinIpLimited,
  pinLocked,
  recordPinFail,
  requireAuth,
  resetLoginAttempts,
  resetPinIpAttempts,
  setLoginGate,
  setSession,
  setWholesaleSession,
} from './auth'
import { config } from './config'
import { AppError } from './errors'
import type { GhnRuntime } from './ghn/settings'
import type { OrderService } from './service'
import type { WholesaleService } from './wholesale'

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body)
  if (!result.success) {
    const first = result.error.issues[0]
    throw new AppError(400, first ? `${first.path.join('.')}: ${first.message}` : 'Dữ liệu không hợp lệ')
  }
  return result.data
}

const param = (req: Request, name: string) => String(req.params[name])

/** Tối đa 60 lượt tra cứu / phút / IP cho trang công khai. */
const publicHits = new Map<string, { count: number; reset: number }>()
function publicRateLimited(ip: string): boolean {
  const now = Date.now()
  const hit = publicHits.get(ip)
  if (!hit || hit.reset < now) {
    if (publicHits.size >= 10_000) {
      // Dọn IP đã hết hạn; vẫn đầy thì bỏ các IP cũ nhất (Map giữ thứ tự thêm vào) —
      // không xóa sạch để kẻ dò không thể tự reset bộ đếm của mình.
      for (const [key, v] of publicHits) if (v.reset < now) publicHits.delete(key)
      for (const key of publicHits.keys()) {
        if (publicHits.size < 10_000) break
        publicHits.delete(key)
      }
    }
    publicHits.delete(ip)
    publicHits.set(ip, { count: 1, reset: now + 60_000 })
    return false
  }
  return ++hit.count > 60
}

function sameSecret(actual: string | undefined, expected: string): boolean {
  const a = Buffer.from(actual ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Mã trong link khách sỉ: ký tự base64url. */
const WS_TOKEN_RE = /^[A-Za-z0-9_-]{4,64}$/

export function createApiRouter(service: OrderService, ghnRuntime: GhnRuntime, wholesale: WholesaleService): Router {
  const api = Router()

  /**
   * Callback trạng thái đơn của GHN. Không dùng phiên đăng nhập: xác thực bằng header
   * X-Webhook-Secret khai báo ở "Header tùy chỉnh" khi cấu hình webhook trên GHN.
   */
  api.post('/ghn/webhook', async (req, res) => {
    const secret = ghnRuntime.settings?.webhook_secret
    const shipping = ghnRuntime.shipping
    if (!shipping || !secret) throw new AppError(404, 'Webhook GHN chưa được bật (chưa có webhook secret trong Thiết lập GHN)')
    if (!sameSecret(req.get('X-Webhook-Secret'), secret)) throw new AppError(401, 'Sai X-Webhook-Secret')
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new AppError(400, 'Payload không hợp lệ')
    const matched = await shipping.handleWebhook(req.body)
    res.json({ ok: true, matched })
  })

  /** Link đăng nhập bí mật của shop: ghi cookie "mở cổng" rồi chuyển sang trang đăng nhập. Sai khóa trả 404 như API không tồn tại. */
  api.get('/auth/gate/:key', (req, res) => {
    const ip = req.ip ?? 'unknown'
    if (!config.adminLoginKey || !sameSecret(param(req, 'key'), config.adminLoginKey)) {
      loginRateLimited(ip)
      throw new AppError(404, 'Không tìm thấy API')
    }
    setLoginGate(res)
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.redirect(302, '/login')
  })

  api.post('/auth/login', (req, res) => {
    // Máy chưa mở link đăng nhập bí mật: giả như không có API này.
    if (!loginGateOpen(req)) throw new AppError(404, 'Không tìm thấy API')
    const ip = req.ip ?? 'unknown'
    if (loginRateLimited(ip)) throw new AppError(429, 'Đăng nhập sai quá nhiều lần, thử lại sau 15 phút.')
    const { username, password } = parse(loginInputSchema, req.body)
    if (!checkCredentials(username, password)) throw new AppError(401, 'Sai tên đăng nhập hoặc mật khẩu')
    resetLoginAttempts(ip)
    setSession(res, username)
    res.json({ username })
  })

  api.post('/auth/logout', (_req, res) => {
    clearSession(res)
    res.json({ ok: true })
  })

  api.get('/auth/me', (req, res) => {
    const username = getSessionUser(req)
    if (!username) throw new AppError(401, 'Chưa đăng nhập')
    res.json({ username })
  })

  /**
   * Trang tra cứu đơn cho khách — không cần đăng nhập, chỉ cần mã bí mật trong link.
   * Giới hạn lượt gọi để không ai dò mã hay làm cạn quota Google Sheets.
   */
  api.get('/public/orders/:token', async (req, res) => {
    if (publicRateLimited(req.ip ?? 'unknown')) throw new AppError(429, 'Bạn tra cứu quá nhanh, vui lòng thử lại sau ít phút.')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.json(await service.getPublicOrder(param(req, 'token')))
  })

  // ---------- Trang đặt hàng của khách sỉ: /si/<token> + mã PIN, không dùng phiên của shop ----------

  api.use('/ws', (req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    if (publicRateLimited(req.ip ?? 'unknown')) throw new AppError(429, 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.')
    if (req.method !== 'GET' && req.get('X-Requested-With') !== 'fetch') throw new AppError(403, 'Yêu cầu không hợp lệ')
    next()
  })
  const wsToken = (req: Request) => {
    const token = param(req, 'token')
    if (!WS_TOKEN_RE.test(token)) throw new AppError(404, 'Không tìm thấy link đặt hàng')
    return token
  }
  const wsAccount = (req: Request) => wholesale.session(wsToken(req), getWholesaleSession(req))

  api.post('/ws/:token/login', async (req, res) => {
    const token = wsToken(req)
    const ip = req.ip ?? 'unknown'
    if (pinLocked(token) || pinIpLimited(ip)) throw new AppError(429, 'Nhập sai mã PIN quá nhiều lần, thử lại sau 15 phút.')
    const { pin } = parse(wholesaleLoginInputSchema, req.body)
    let session: { accountId: string; version: number }
    try {
      session = await wholesale.login(token, pin)
    } catch (err) {
      if (err instanceof AppError && err.status === 401) recordPinFail(token)
      throw err
    }
    clearPinFails(token)
    resetPinIpAttempts(ip)
    setWholesaleSession(res, session.accountId, session.version)
    res.json({ ok: true })
  })
  api.post('/ws/:token/logout', (_req, res) => {
    clearWholesaleSession(res)
    res.json({ ok: true })
  })
  api.get('/ws/:token/portal', async (req, res) => {
    res.json(await wholesale.portal(await wsAccount(req)))
  })
  api.get('/ws/:token/requests', async (req, res) => {
    res.json(await wholesale.listRequests(await wsAccount(req)))
  })
  api.post('/ws/:token/requests', async (req, res) => {
    const account = await wsAccount(req)
    res.status(201).json(await wholesale.createRequest(account, parse(wholesaleRequestInputSchema, req.body)))
  })
  api.put('/ws/:token/requests/:code', async (req, res) => {
    const account = await wsAccount(req)
    res.json(await wholesale.updateRequest(account, param(req, 'code'), parse(wholesaleRequestInputSchema, req.body)))
  })
  api.post('/ws/:token/requests/:code/cancel', async (req, res) => {
    const account = await wsAccount(req)
    const expected = typeof req.body?.expected_updated_at === 'string' ? req.body.expected_updated_at : undefined
    res.json(await wholesale.cancelRequest(account, param(req, 'code'), expected))
  })

  /** Thông tin công khai cho màn đăng nhập (không chứa bí mật). */
  api.get('/auth/hints', (req, res) => {
    const open = loginGateOpen(req)
    res.json({ login_open: open, demo_login: open && config.demoLogin })
  })

  api.use(requireAuth)

  api.get('/config', (_req, res) => {
    const body: AppConfig = { sizes: config.sizes, data_source: config.dataSource, ghn: ghnRuntime.publicConfig() }
    res.json(body)
  })

  api.get('/ghn/settings', (_req, res) => {
    res.json(ghnRuntime.view())
  })
  api.post('/ghn/settings/shops', async (req, res) => {
    const { env, token } = parse(ghnShopsQuerySchema, req.body)
    res.json(await ghnRuntime.listShops(env, token))
  })
  api.post('/ghn/settings/places', async (req, res) => {
    const q = parse(ghnPlacesQuerySchema, req.body)
    res.json(await ghnRuntime.places(q.env, q.token, q.shop_id, q.province_id))
  })
  api.put('/ghn/settings', async (req, res) => {
    res.json(await ghnRuntime.save(parse(ghnSettingsInputSchema, req.body)))
  })

  const ghn = () => {
    if (!ghnRuntime.shipping) throw new AppError(404, 'Chưa thiết lập Giao Hàng Nhanh — vào "Thiết lập GHN" để kết nối.')
    return ghnRuntime.shipping
  }
  api.get('/ghn/provinces', async (_req, res) => {
    res.json(await ghn().provinces())
  })
  api.get('/ghn/wards', async (req, res) => {
    const provinceId = Number(req.query.province_id)
    if (!Number.isInteger(provinceId) || provinceId <= 0) throw new AppError(400, 'Thiếu province_id')
    res.json(await ghn().wards(provinceId))
  })
  const positiveId = (v: unknown, name: string) => {
    const n = Number(v)
    if (!Number.isInteger(n) || n <= 0) throw new AppError(400, `Thiếu ${name}`)
    return n
  }
  // Danh mục địa chỉ hệ cũ 3 cấp (Tỉnh → Quận/Huyện → Phường/Xã).
  api.get('/ghn/old/provinces', async (_req, res) => {
    res.json(await ghn().oldProvinces())
  })
  api.get('/ghn/old/districts', async (req, res) => {
    res.json(await ghn().districts(positiveId(req.query.province_id, 'province_id')))
  })
  api.get('/ghn/old/wards', async (req, res) => {
    res.json(await ghn().oldWards(positiveId(req.query.district_id, 'district_id')))
  })
  api.post('/ghn/sync', async (_req, res) => {
    res.json(await ghn().syncAll())
  })
  api.post('/orders/:id/ghn/preview', async (req, res) => {
    res.json(await ghn().preview(param(req, 'id'), parse(ghnShipmentInputSchema, req.body)))
  })
  api.post('/orders/:id/ghn', async (req, res) => {
    res.status(201).json(await ghn().createShipment(param(req, 'id'), parse(ghnShipmentInputSchema, req.body)))
  })
  api.put('/orders/:id/ghn/draft', async (req, res) => {
    res.json(await ghn().saveDraft(param(req, 'id'), parse(ghnDraftSchema, req.body)))
  })
  api.delete('/orders/:id/ghn/draft', async (req, res) => {
    res.json(await ghn().saveDraft(param(req, 'id'), null))
  })
  api.post('/orders/:id/ghn/sync', async (req, res) => {
    res.json(await ghn().syncShipment(param(req, 'id')))
  })
  api.post('/orders/:id/ghn/cancel', async (req, res) => {
    const { expected_updated_at } = parse(ghnCancelInputSchema, req.body)
    res.json(await ghn().cancelShipment(param(req, 'id'), expected_updated_at))
  })
  api.post('/orders/:id/ghn/print', async (req, res) => {
    res.json({ url: await ghn().printUrl(param(req, 'id')) })
  })
  api.post('/ghn/print', async (req, res) => {
    res.json(await ghn().printUrlMany(parse(ghnBulkPrintInputSchema, req.body).order_ids))
  })

  api.get('/groups', async (_req, res) => {
    res.json(await service.listGroups())
  })
  api.post('/groups', async (req, res) => {
    res.status(201).json(await service.createGroup(parse(groupInputSchema, req.body)))
  })
  api.get('/groups/:id', async (req, res) => {
    res.json(await service.getGroup(param(req, 'id')))
  })
  api.put('/groups/:id', async (req, res) => {
    res.json(await service.updateGroup(param(req, 'id'), parse(groupInputSchema, req.body)))
  })

  api.get('/batches', async (_req, res) => {
    res.json(await service.listBatches())
  })
  api.get('/batches/:id', async (req, res) => {
    res.json(await service.getBatch(param(req, 'id')))
  })
  api.post('/batches', async (req, res) => {
    res.status(201).json(await service.createBatch(parse(batchCreateInputSchema, req.body)))
  })
  api.put('/batches/:id', async (req, res) => {
    res.json(await service.updateBatch(param(req, 'id'), parse(batchUpdateInputSchema, req.body)))
  })
  api.delete('/batches/:id', async (req, res) => {
    await service.deleteBatch(param(req, 'id'))
    res.status(204).end()
  })
  api.post('/batches/:id/orders', async (req, res) => {
    res.json(await service.setBatchOrders(param(req, 'id'), parse(batchOrdersInputSchema, req.body)))
  })
  // ---------- Khách sỉ (shop quản lý) ----------
  api.get('/wholesale', async (_req, res) => {
    res.json(await wholesale.listAccounts())
  })
  api.post('/wholesale', async (req, res) => {
    res.status(201).json(await wholesale.createAccount(parse(wholesaleAccountInputSchema, req.body)))
  })
  api.post('/wholesale/status', async (req, res) => {
    res.json(await wholesale.setStatusAll(parse(wholesaleBulkStatusInputSchema, req.body).status))
  })
  api.get('/wholesale/:id', async (req, res) => {
    res.json(await wholesale.getAccount(param(req, 'id')))
  })
  api.put('/wholesale/:id', async (req, res) => {
    res.json(await wholesale.updateAccount(param(req, 'id'), parse(wholesaleAccountInputSchema, req.body)))
  })
  api.delete('/wholesale/:id', async (req, res) => {
    await wholesale.deleteAccount(param(req, 'id'))
    res.status(204).end()
  })
  api.post('/wholesale/:id/pin', async (req, res) => {
    res.json(await wholesale.resetPin(param(req, 'id'), parse(wholesalePinInputSchema, req.body).pin))
  })
  api.post('/wholesale/:id/link', async (req, res) => {
    res.json(await wholesale.resetLink(param(req, 'id')))
  })

  api.post('/orders/printed', async (req, res) => {
    const { order_ids, printed } = parse(printedInputSchema, req.body)
    res.json(await service.setPrinted(order_ids, printed))
  })

  api.get('/expenses', async (_req, res) => {
    res.json(await service.listExpenses())
  })
  api.post('/expenses', async (req, res) => {
    res.status(201).json(await service.createExpense(parse(expenseInputSchema, req.body)))
  })
  api.put('/expenses/:id', async (req, res) => {
    res.json(await service.updateExpense(param(req, 'id'), parse(expenseInputSchema, req.body)))
  })
  api.delete('/expenses/:id', async (req, res) => {
    const expected = typeof req.query.expected_updated_at === 'string' ? req.query.expected_updated_at : undefined
    await service.deleteExpense(param(req, 'id'), expected)
    res.status(204).end()
  })

  api.post('/groups/:id/costs', async (req, res) => {
    res.status(201).json(await service.createCost(param(req, 'id'), parse(groupCostInputSchema, req.body)))
  })
  api.put('/groups/:id/costs/:costId', async (req, res) => {
    res.json(await service.updateCost(param(req, 'id'), param(req, 'costId'), parse(groupCostInputSchema, req.body)))
  })
  api.delete('/groups/:id/costs/:costId', async (req, res) => {
    const expected = typeof req.query.expected_updated_at === 'string' ? req.query.expected_updated_at : undefined
    await service.deleteCost(param(req, 'id'), param(req, 'costId'), expected)
    res.status(204).end()
  })

  api.get('/orders', async (_req, res) => {
    res.json(await service.listOrders())
  })
  api.post('/orders', async (req, res) => {
    res.status(201).json(await service.createOrder(parse(orderInputSchema, req.body)))
  })
  api.get('/orders/:id', async (req, res) => {
    res.json(await service.getOrder(param(req, 'id')))
  })
  api.put('/orders/:id', async (req, res) => {
    res.json(await service.updateOrder(param(req, 'id'), parse(orderInputSchema, req.body)))
  })
  api.post('/orders/bulk-status', async (req, res) => {
    res.json(await service.bulkUpdateStatus(parse(bulkOrderStatusInputSchema, req.body)))
  })
  api.post('/orders/:id/public-link', async (req, res) => {
    res.json(await service.publicLink(param(req, 'id'), parse(publicLinkInputSchema, req.body).regenerate))
  })
  api.patch('/orders/:id/status', async (req, res) => {
    res.json(await service.updateOrderStatus(param(req, 'id'), parse(orderStatusInputSchema, req.body)))
  })
  api.delete('/orders/:id', async (req, res) => {
    const expected = typeof req.query.expected_updated_at === 'string' ? req.query.expected_updated_at : undefined
    await service.deleteOrder(param(req, 'id'), expected)
    res.status(204).end()
  })

  api.get('/customers', async (_req, res) => {
    res.json(await service.listCustomers())
  })
  api.get('/customers/lookup', async (req, res) => {
    const phone = typeof req.query.phone === 'string' ? req.query.phone : ''
    res.json(phone ? await service.findCustomerByPhone(phone) : null)
  })
  api.get('/customers/:id', async (req, res) => {
    res.json(await service.getCustomer(param(req, 'id')))
  })
  api.delete('/customers/:id', async (req, res) => {
    const expected = typeof req.query.expected_updated_at === 'string' ? req.query.expected_updated_at : undefined
    await service.deleteCustomer(param(req, 'id'), expected)
    res.status(204).end()
  })

  return api
}
