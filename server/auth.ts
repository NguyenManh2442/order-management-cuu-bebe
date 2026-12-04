import { createHmac, timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { config } from './config'
import { burnPasswordTime, verifyPassword } from './password'

const COOKIE = 'sid'
export function checkCredentials(username: string, password: string): boolean {
  if (config.demoLogin) return username === 'demo' && password === 'demo'
  const stored = config.users.get(username)
  if (!stored) {
    burnPasswordTime(password)
    return false
  }
  return verifyPassword(password, stored)
}

function sign(payload: string): string {
  return createHmac('sha256', config.sessionSecret).update(payload).digest('base64url')
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
}

export function setSession(res: Response, username: string) {
  const maxAge = config.sessionDays * 86400
  const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + maxAge * 1000 })).toString('base64url')
  const attrs = [`${COOKIE}=${payload}.${sign(payload)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`]
  if (config.cookieSecure) attrs.push('Secure')
  res.setHeader('Set-Cookie', attrs.join('; '))
}

export function clearSession(res: Response) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`)
}

export function getSessionUser(req: Request): string | null {
  const raw = readCookie(req, COOKIE)
  if (!raw) return null
  const [payload, sig] = raw.split('.')
  if (!payload || !sig) return null
  const expected = Buffer.from(sign(payload))
  const actual = Buffer.from(sig)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
  try {
    const { u, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { u: string; exp: number }
    if (Date.now() > exp) return null
    // Tài khoản đã bị gỡ khỏi APP_USERS thì phiên cũ hết hiệu lực.
    if (!config.demoLogin && !config.users.has(u)) return null
    return u
  } catch {
    return null
  }
}

// ---------- Cổng đăng nhập bí mật ----------
// Đặt ADMIN_LOGIN_KEY thì chỉ máy đã mở link /api/auth/gate/<khóa> mới thấy form và gọi được API đăng nhập.
// Khách (sỉ / tra cứu đơn) xóa đường dẫn trên URL chỉ thấy trang trống, không biết có trang quản trị.

const GATE_COOKIE = 'lgate'
const GATE_DAYS = 365
const gateSign = (payload: string) => createHmac('sha256', config.sessionSecret).update(`gate.${payload}`).digest('base64url')

export function setLoginGate(res: Response) {
  const maxAge = GATE_DAYS * 86400
  const payload = String(Date.now() + maxAge * 1000)
  // Path=/api/auth: chỉ gửi kèm khi gọi API đăng nhập. Lax: mở link từ bookmark / tin nhắn vẫn nhận cookie.
  const attrs = [`${GATE_COOKIE}=${payload}.${gateSign(payload)}`, 'Path=/api/auth', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`]
  if (config.cookieSecure) attrs.push('Secure')
  res.setHeader('Set-Cookie', attrs.join('; '))
}

/** Máy này được thấy trang đăng nhập không (luôn có khi chưa đặt ADMIN_LOGIN_KEY). */
export function loginGateOpen(req: Request): boolean {
  if (!config.adminLoginKey) return true
  const raw = readCookie(req, GATE_COOKIE)
  if (!raw) return false
  const [payload, sig] = raw.split('.')
  if (!payload || !sig) return false
  const expected = Buffer.from(gateSign(payload))
  const actual = Buffer.from(sig)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false
  return Number(payload) > Date.now()
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = getSessionUser(req)
  if (!user) {
    res.status(401).json({ error: 'Phiên đăng nhập đã hết, vui lòng đăng nhập lại.' })
    return
  }
  // Chống CSRF: cookie SameSite=Strict + yêu cầu header tùy biến mà form HTML không gửi được.
  if (req.method !== 'GET' && req.get('X-Requested-With') !== 'fetch') {
    res.status(403).json({ error: 'Yêu cầu không hợp lệ' })
    return
  }
  res.locals.user = user
  next()
}

/** Giới hạn đăng nhập sai: tối đa 10 lần / 15 phút / IP. */
const attempts = new Map<string, { count: number; reset: number }>()
export function loginRateLimited(ip: string): boolean {
  const now = Date.now()
  const a = attempts.get(ip)
  if (!a || a.reset < now) {
    attempts.set(ip, { count: 1, reset: now + 15 * 60_000 })
    return false
  }
  a.count++
  return a.count > 10
}
export function resetLoginAttempts(ip: string) {
  attempts.delete(ip)
}

// ---------- Phiên khách sỉ (trang /si/<token>) ----------
// Cookie riêng, tên khác, chữ ký có tiền tố riêng: không bao giờ dùng thay phiên của shop được và ngược lại.
// SameSite=Lax (không Strict): khách mở link từ Zalo / Messenger vẫn giữ đăng nhập.
// Chống CSRF cho thao tác ghi bằng header X-Requested-With như phần của shop.

const WS_COOKIE = 'wsid'
const WS_DAYS = 30
const wsSign = (payload: string) => createHmac('sha256', config.sessionSecret).update(`ws.${payload}`).digest('base64url')

export function setWholesaleSession(res: Response, accountId: string, version: number) {
  const maxAge = WS_DAYS * 86400
  const payload = Buffer.from(JSON.stringify({ a: accountId, v: version, exp: Date.now() + maxAge * 1000 })).toString('base64url')
  const attrs = [`${WS_COOKIE}=${payload}.${wsSign(payload)}`, 'Path=/api/ws', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`]
  if (config.cookieSecure) attrs.push('Secure')
  res.setHeader('Set-Cookie', attrs.join('; '))
}

export function clearWholesaleSession(res: Response) {
  res.setHeader('Set-Cookie', `${WS_COOKIE}=; Path=/api/ws; HttpOnly; SameSite=Lax; Max-Age=0`)
}

export function getWholesaleSession(req: Request): { a: string; v: number } | null {
  const raw = readCookie(req, WS_COOKIE)
  if (!raw) return null
  const [payload, sig] = raw.split('.')
  if (!payload || !sig) return null
  const expected = Buffer.from(wsSign(payload))
  const actual = Buffer.from(sig)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
  try {
    const { a, v, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { a: string; v: number; exp: number }
    if (typeof a !== 'string' || typeof v !== 'number' || !(Date.now() <= exp)) return null
    return { a, v }
  } catch {
    return null
  }
}

/** PIN sai: tối đa 5 lần / 15 phút cho mỗi link (và 10 lần / IP như đăng nhập của shop). */
const pinFails = new Map<string, { count: number; reset: number }>()
export function pinLocked(token: string): boolean {
  const f = pinFails.get(token)
  if (!f) return false
  if (f.reset < Date.now()) {
    pinFails.delete(token)
    return false
  }
  return f.count >= 5
}
export function recordPinFail(token: string) {
  const now = Date.now()
  const f = pinFails.get(token)
  if (!f || f.reset < now) {
    if (pinFails.size >= 10_000) pinFails.clear()
    pinFails.set(token, { count: 1, reset: now + 15 * 60_000 })
  } else f.count++
}
export function clearPinFails(token: string) {
  pinFails.delete(token)
}

/**
 * Giới hạn nhập PIN theo IP (mọi link): tối đa 20 lần / 15 phút. Bộ đếm riêng, không dùng chung với
 * đăng nhập của shop — nếu dùng chung, đăng nhập khách sỉ thành công sẽ xóa luôn số lần đoán mật khẩu shop.
 */
const pinIpAttempts = new Map<string, { count: number; reset: number }>()
export function pinIpLimited(ip: string): boolean {
  const now = Date.now()
  const a = pinIpAttempts.get(ip)
  if (!a || a.reset < now) {
    if (pinIpAttempts.size >= 10_000) pinIpAttempts.clear()
    pinIpAttempts.set(ip, { count: 1, reset: now + 15 * 60_000 })
    return false
  }
  a.count++
  return a.count > 20
}
export function resetPinIpAttempts(ip: string) {
  pinIpAttempts.delete(ip)
}
