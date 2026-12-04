import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { config } from './config'

/**
 * Mã hóa PIN khách sỉ (AES-256-GCM, khóa suy từ SESSION_SECRET) để shop xem lại và gửi khách.
 * Đăng nhập vẫn kiểm tra bằng pin_hash; bản mã hóa chỉ trả về cho admin đã đăng nhập.
 */
const key = () => createHash('sha256').update(`wholesale-pin.${config.sessionSecret}`).digest()

export function sealPin(pin: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  const data = Buffer.concat([cipher.update(pin, 'utf8'), cipher.final()])
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')}`
}

/** '' khi không có hoặc không giải mã được (ví dụ đã đổi SESSION_SECRET). */
export function openPin(sealed: string): string {
  if (!sealed.startsWith('v1.')) return ''
  try {
    const buf = Buffer.from(sealed.slice(3), 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12))
    decipher.setAuthTag(buf.subarray(12, 28))
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}
