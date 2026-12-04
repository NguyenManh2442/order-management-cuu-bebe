import * as AlertDialog from '@radix-ui/react-alert-dialog'
import {
  ArrowLeft,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleX,
  Clock,
  ClipboardList,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Minus,
  PackageCheck,
  PackageSearch,
  Pencil,
  Plus,
  Send,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { toast } from 'sonner'
import { normalizeSize } from '@shared/phone'
import type { WholesaleRequestInput } from '@shared/schemas'
import type { WholesaleGroupOption, WholesalePortal, WholesaleRequest } from '@shared/types'
import { sizeTone } from '@/components/stats'
import { StatusBadge } from '@/components/status'
import { Button } from '@/components/ui/button'
import { Dropdown } from '@/components/ui/dropdown'
import { Input, Textarea } from '@/components/ui/input'
import { ApiError, errorMessage } from '@/lib/api'
import { cn, dateKey, formatDateTime, formatNumber, formatVND } from '@/lib/utils'
import {
  needsPin,
  useCancelRequest,
  usePortal,
  usePortalLogin,
  usePortalLogout,
  useSubmitRequest,
  useWholesaleRequests,
} from '@/lib/wholesale-portal'

/** Đơn đang đặt dở: một mẫu, số lượng theo size. */
interface Draft {
  group_id: string
  /** size → số lượng */
  sizes: Record<string, number>
  desired_date: string
  note: string
  /** Đang sửa đơn nào (null = đặt mới). */
  editing: { code: string; updated_at: string } | null
}
const EMPTY_DRAFT: Draft = {
  group_id: '',
  sizes: {},
  desired_date: '',
  note: '',
  editing: null,
}

const qtyOf = (sizes: Record<string, number> | undefined) => Object.values(sizes ?? {}).reduce((s, n) => s + n, 0)

/** "2026-12-10" → "Thứ 5, 10/12/2026" */
function dayLabel(ymd: string): string {
  if (!ymd) return ''
  const d = new Date(`${ymd}T00:00:00`)
  const wd = d.getDay()
  return `${wd === 0 ? 'Chủ nhật' : `Thứ ${wd + 1}`}, ${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`
}

/** Phần đang đặt dở lưu trên máy khách (tắt Zalo mở lại vẫn còn). Không có bộ nhớ thì vẫn dùng được bình thường. */
function useDraft(token: string) {
  const key = `si-draft-v2:${token}`
  const [draft, setDraft] = useState<Draft>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Draft> | null
      if (!raw || typeof raw.group_id !== 'string' || !raw.sizes || typeof raw.sizes !== 'object') return EMPTY_DRAFT
      return { ...EMPTY_DRAFT, ...raw }
    } catch {
      return EMPTY_DRAFT
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(draft))
    } catch {
      // Trình duyệt chặn lưu: bỏ qua.
    }
  }, [key, draft])
  return [draft, setDraft] as const
}

export function WholesalePortalPage() {
  const token = useParams().token ?? ''
  const portal = usePortal(token)

  useEffect(() => {
    document.title = 'Đặt hàng sỉ · Đơn Hàng Nhà Cừu'
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow'
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])

  return (
    <div className="min-h-dvh bg-background">
      {portal.isPending ? (
        <Shell>
          <div className="flex justify-center py-16">
            <LoaderCircle className="size-8 animate-spin text-muted-foreground" />
          </div>
        </Shell>
      ) : portal.error ? (
        needsPin(portal.error) ? (
          <PinScreen token={token} />
        ) : (
          <Shell>
            <Notice
              icon={portal.error instanceof ApiError && portal.error.status === 403 ? LockKeyhole : PackageSearch}
              title={
                portal.error instanceof ApiError && portal.error.status === 404
                  ? 'Link đặt hàng không đúng'
                  : portal.error instanceof ApiError && portal.error.status === 403
                    ? 'Link đặt hàng đang bị khóa'
                    : 'Không tải được trang đặt hàng'
              }
              text={
                portal.error instanceof ApiError && portal.error.status === 404
                  ? 'Link không đúng hoặc shop đã đổi link mới. Bạn nhắn shop để lấy lại link nhé.'
                  : errorMessage(portal.error)
              }
            />
          </Shell>
        )
      ) : (
        <Portal token={token} portal={portal.data} />
      )}
    </div>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-lg px-4 py-6">
      <header className="mb-5 text-center">
        <div className="text-2xl font-bold tracking-tight">Đơn Hàng Nhà Cừu</div>
        <div className="text-sm text-muted-foreground">Đặt hàng sỉ</div>
      </header>
      {children}
    </div>
  )
}

function Notice({ icon: Icon, title, text }: { icon: typeof PackageSearch; title: string; text: string }) {
  return (
    <div className="rounded-xl border bg-card p-6 text-center">
      <Icon className="mx-auto size-10 text-muted-foreground/60" />
      <p className="mt-3 font-medium">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{text}</p>
    </div>
  )
}

function PinScreen({ token }: { token: string }) {
  const login = usePortalLogin(token)
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    login.mutate(pin, { onError: (err) => setError(errorMessage(err)) })
  }
  return (
    <Shell>
      <form onSubmit={submit} className="grid gap-4 rounded-2xl border bg-card p-6 shadow-xs">
        <div className="text-center">
          <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-secondary">
            <LockKeyhole className="size-6" />
          </span>
          <h1 className="mt-3 text-lg font-semibold">Nhập mã PIN</h1>
          <p className="mt-1 text-sm text-muted-foreground">Mã PIN shop đã gửi cho bạn cùng link này. Máy này sẽ được nhớ 30 ngày.</p>
        </div>
        <Input
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={8}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          placeholder="••••••"
          aria-label="Mã PIN"
          aria-invalid={!!error}
          className="h-14 text-center font-mono text-2xl tracking-[0.4em] md:h-14"
        />
        {error && (
          <p role="alert" className="text-center text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={pin.length < 4} loading={login.isPending}>
          Vào đặt hàng
        </Button>
      </form>
    </Shell>
  )
}

function Portal({ token, portal }: { token: string; portal: WholesalePortal }) {
  const [tab, setTab] = useState<'order' | 'history'>('order')
  const [step, setStep] = useState<'pick' | 'review'>('pick')
  const [draft, setDraft] = useDraft(token)
  const requests = useWholesaleRequests(token, true)
  const logout = usePortalLogout(token)
  const closed = portal.status === 'closed'
  const top = useRef<HTMLDivElement>(null)

  // Mẫu shop đã gỡ / đóng thì coi như chưa chọn. Chỉ có một mẫu thì chọn sẵn.
  const group = portal.groups.find((g) => g.id === draft.group_id) ?? (portal.groups.length === 1 ? portal.groups[0] : undefined)
  const quantity = group ? qtyOf(draft.sizes) : 0
  const amount = group ? quantity * group.price : 0

  const go = (next: () => void) => {
    next()
    top.current?.scrollIntoView({ block: 'start' })
  }
  const setQty = (size: string, q: number) =>
    setDraft((d) => {
      const sizes = { ...d.sizes }
      if (q > 0) sizes[size] = Math.min(q, 10_000)
      else delete sizes[size]
      return { ...d, sizes }
    })

  const startEdit = (r: WholesaleRequest) => {
    const line = r.lines.find((l) => l.status !== 'cancelled')
    if (!line) return
    const available = portal.groups.some((g) => g.id === line.group_id)
    setDraft({
      group_id: available ? line.group_id : '',
      sizes: Object.fromEntries(line.sizes.map((s) => [s.size, s.quantity])),
      desired_date: r.desired_date,
      note: r.note,
      editing: { code: r.code, updated_at: r.updated_at },
    })
    if (!available) toast.warning(`Mẫu "${line.group_name}" đã ngừng nhận đơn. Chọn mẫu khác hoặc hủy đơn.`, { duration: 8000 })
    go(() => {
      setTab('order')
      setStep('pick')
    })
  }

  return (
    <div ref={top} className="mx-auto max-w-3xl scroll-mt-0 px-4 pt-4 pb-40">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-lg font-bold tracking-tight">Đơn Hàng Nhà Cừu</div>
          <div className="truncate text-sm text-muted-foreground">
            Đặt hàng sỉ · <b className="text-foreground">{portal.customer_name}</b>
          </div>
        </div>
        <Button variant="ghost" size="sm" onClick={() => logout.mutate()} loading={logout.isPending} aria-label="Thoát">
          <LogOut /> <span className="hidden sm:inline">Thoát</span>
        </Button>
      </header>

      <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-secondary p-1" role="tablist">
        {(
          [
            ['order', ShoppingBag, draft.editing ? `Sửa ${draft.editing.code}` : 'Đặt hàng'],
            ['history', ClipboardList, `Đơn đã đặt${requests.data ? ` (${requests.data.length})` : ''}`],
          ] as const
        ).map(([key, Icon, label]) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => go(() => setTab(key))}
            className={cn(
              'flex h-11 items-center justify-center gap-2 truncate rounded-lg px-2 text-sm font-medium',
              tab === key ? 'bg-card shadow-sm' : 'text-muted-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" /> <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {closed && (
        <p role="status" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <b>Shop đang tạm đóng nhận đơn sỉ.</b> Bạn vẫn xem được đơn đã đặt và hủy đơn shop chưa xác nhận.
        </p>
      )}

      {tab === 'history' ? (
        <History token={token} requests={requests} onEdit={startEdit} closed={closed} editingCode={draft.editing?.code} />
      ) : step === 'review' && group ? (
        <Review
          token={token}
          portal={portal}
          group={group}
          draft={draft}
          setDraft={setDraft}
          onBack={() => go(() => setStep('pick'))}
          onDone={() =>
            go(() => {
              setDraft(EMPTY_DRAFT)
              setStep('pick')
              setTab('history')
            })
          }
        />
      ) : (
        <div className="mt-4 grid gap-4">
          {draft.editing && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
              <Pencil className="size-4" /> Đang sửa đơn <b className="font-mono">{draft.editing.code}</b>
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setDraft(EMPTY_DRAFT)}>
                <X /> Bỏ sửa
              </Button>
            </div>
          )}
          {portal.groups.length ? (
            <>
              <section className="grid gap-1.5 rounded-2xl border bg-card p-4 shadow-xs">
                <label htmlFor="si-group" className="text-sm font-medium">
                  Mẫu muốn đặt
                </label>
                <Dropdown
                  id="si-group"
                  value={group?.id ?? ''}
                  placeholder="— Chọn mẫu —"
                  disabled={closed}
                  onChange={(id) => setDraft((d) => ({ ...d, group_id: id }))}
                  options={portal.groups.map((g) => ({
                    value: g.id,
                    label: g.name,
                    description: `Giá sỉ ${formatVND(g.price)}${g.product_name && g.product_name !== g.name ? ` · ${g.product_name}` : ''}`,
                  }))}
                />
                <p className="text-xs text-muted-foreground">Mỗi đơn một mẫu. Muốn đặt mẫu khác thì gửi đơn này rồi đặt tiếp đơn mới.</p>
              </section>
              {group ? (
                <GroupCard
                  group={group}
                  sizes={portal.sizes}
                  value={draft.sizes}
                  disabled={closed}
                  onQty={setQty}
                  onSet={(sizes) => setDraft((d) => ({ ...d, sizes }))}
                />
              ) : (
                <Notice icon={ShoppingBag} title="Chọn mẫu ở trên" text="Chọn mẫu xong sẽ hiện bảng nhập số lượng theo từng size." />
              )}
            </>
          ) : (
            <Notice icon={PackageSearch} title="Chưa có mẫu nào để đặt" text="Shop chưa mở mẫu nào cho bạn. Nhắn shop để được thêm mẫu nhé." />
          )}
        </div>
      )}

      {tab === 'order' && step === 'pick' && !closed && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur">
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs text-muted-foreground">
                {group ? group.name : 'Chưa chọn mẫu'} · <b className="text-foreground tabular-nums">{formatNumber(quantity)}</b> sản phẩm
              </div>
              <div className="text-lg font-bold tabular-nums">{formatVND(amount)}</div>
            </div>
            <Button size="lg" disabled={!quantity} onClick={() => go(() => setStep('review'))}>
              Xem lại đơn <Check />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Bảng size × số lượng của một mẫu. */
function GroupCard({
  group,
  sizes,
  value,
  disabled,
  onQty,
  onSet,
}: {
  group: WholesaleGroupOption
  sizes: string[]
  value: Record<string, number>
  disabled: boolean
  onQty: (size: string, quantity: number) => void
  onSet: (sizes: Record<string, number>) => void
}) {
  const quantity = qtyOf(value)
  const addRi = (n: number) => onSet(Object.fromEntries(sizes.map((s) => [normalizeSize(s), Math.min(10_000, (value[normalizeSize(s)] ?? 0) + n)])))
  return (
    <section className={cn('rounded-2xl border bg-card p-4 shadow-xs', quantity > 0 && 'border-primary/60 ring-1 ring-primary/30')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{group.name}</h2>
          {group.product_name && group.product_name !== group.name && <div className="text-sm text-muted-foreground">{group.product_name}</div>}
          {group.description && <p className="mt-1 text-sm whitespace-pre-line text-muted-foreground">{group.description}</p>}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-xs text-muted-foreground">Giá sỉ</div>
          <div className="font-bold tabular-nums">{formatVND(group.price)}</div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-8" role="group" aria-label={`Số lượng theo size — ${group.name}`}>
        {sizes.map((raw) => {
          const size = normalizeSize(raw)
          const q = value[size] ?? 0
          return (
            <div key={size} className={cn('grid gap-1 rounded-xl border p-1.5', q > 0 ? sizeTone(size) : 'bg-background')}>
              <div className="text-center text-sm font-bold">Size {size}</div>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                disabled={disabled}
                value={q || ''}
                placeholder="0"
                onChange={(e) => onQty(size, Number(e.target.value.replace(/\D/g, '').slice(0, 5)) || 0)}
                onFocus={(e) => e.target.select()}
                aria-label={`${group.name} size ${size}`}
                className="h-11 w-full min-w-0 rounded-lg border bg-card text-center text-lg font-bold tabular-nums placeholder:font-normal placeholder:text-muted-foreground/40 focus:ring-2 focus:ring-primary focus:outline-none disabled:opacity-50"
              />
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  disabled={disabled || q === 0}
                  onClick={() => onQty(size, q - 1)}
                  className="flex h-8 items-center justify-center rounded-md border bg-card disabled:opacity-30"
                  aria-label={`Bớt 1 size ${size}`}
                >
                  <Minus className="size-4" />
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onQty(size, q + 1)}
                  className="flex h-8 items-center justify-center rounded-md border bg-card disabled:opacity-30"
                  aria-label={`Thêm 1 size ${size}`}
                >
                  <Plus className="size-4" />
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => addRi(1)} title="Mỗi size thêm 1 chiếc">
          <Plus /> 1 ri (đủ size)
        </Button>
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => addRi(5)} title="Mỗi size thêm 5 chiếc">
          <Plus /> 5 ri
        </Button>
        {quantity > 0 && (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onSet({})}>
            <Trash2 /> Xóa
          </Button>
        )}
        <span className="ml-auto text-sm tabular-nums">
          {quantity > 0 ? (
            <>
              <b>{formatNumber(quantity)}</b> sp · <b>{formatVND(quantity * group.price)}</b>
            </>
          ) : (
            <span className="text-muted-foreground">Chưa chọn</span>
          )}
        </span>
      </div>
    </section>
  )
}

/** Bảng số lượng theo size: mỗi size một dòng, ghi rõ "Size 1", "Size 2"… */
function SizeTable({ sizes, unitPrice }: { sizes: { size: string; quantity: number }[]; unitPrice: number }) {
  const total = sizes.reduce((s, x) => s + x.quantity, 0)
  return (
    <table className="w-full text-sm tabular-nums">
      <thead>
        <tr className="border-b text-xs text-muted-foreground">
          <th className="py-1.5 text-left font-medium">Size</th>
          <th className="py-1.5 text-right font-medium">Số lượng</th>
          <th className="py-1.5 text-right font-medium">Thành tiền</th>
        </tr>
      </thead>
      <tbody>
        {sizes.map(({ size, quantity }) => (
          <tr key={size} className="border-b border-dashed">
            <td className="py-1.5">
              <span className={cn('inline-block rounded-md border px-2 py-0.5 font-semibold whitespace-nowrap', sizeTone(size))}>Size {size}</span>
            </td>
            <td className="py-1.5 text-right text-base font-bold">{formatNumber(quantity)}</td>
            <td className="py-1.5 text-right">{formatVND(quantity * unitPrice)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td className="pt-2 font-semibold">Tổng</td>
          <td className="pt-2 text-right text-base font-bold">{formatNumber(total)}</td>
          <td className="pt-2 text-right font-bold">{formatVND(total * unitPrice)}</td>
        </tr>
      </tfoot>
    </table>
  )
}

function Review({
  token,
  portal,
  group,
  draft,
  setDraft,
  onBack,
  onDone,
}: {
  token: string
  portal: WholesalePortal
  group: WholesaleGroupOption
  draft: Draft
  setDraft: (fn: (d: Draft) => Draft) => void
  onBack: () => void
  onDone: () => void
}) {
  const submit = useSubmitRequest(token)
  const today = dateKey(new Date().toISOString())
  const sizes = portal.sizes
    .map(normalizeSize)
    .filter((s) => (draft.sizes[s] ?? 0) > 0)
    .map((size) => ({ size, quantity: draft.sizes[size] }))
  const quantity = sizes.reduce((s, x) => s + x.quantity, 0)

  const send = () => {
    const input: WholesaleRequestInput = {
      lines: [{ group_id: group.id, sizes }],
      desired_date: draft.desired_date,
      note: draft.note,
      expected_updated_at: draft.editing?.updated_at,
    }
    submit.mutate(
      { code: draft.editing?.code, input },
      {
        onSuccess: (r) => {
          toast.success(draft.editing ? `Đã lưu thay đổi đơn ${r.code}` : `Đã gửi đơn ${r.code}. Shop sẽ xác nhận sớm!`, { duration: 6000 })
          onDone()
        },
        onError: (err) => toast.error(errorMessage(err), { duration: 8000 }),
      },
    )
  }

  return (
    <div className="mt-4 grid gap-4">
      <Button variant="ghost" className="justify-self-start" onClick={onBack}>
        <ArrowLeft /> Quay lại chọn số lượng
      </Button>
      <section className="rounded-2xl border bg-card p-4 shadow-xs">
        <h2 className="font-semibold">{draft.editing ? `Sửa đơn ${draft.editing.code}` : 'Xem lại đơn'}</h2>
        <div className="mt-2 flex items-start justify-between gap-2">
          <span className="font-medium">{group.name}</span>
          <span className="shrink-0 text-sm text-muted-foreground tabular-nums">Giá sỉ {formatVND(group.price)}</span>
        </div>
        <div className="mt-2">
          <SizeTable sizes={sizes} unitPrice={group.price} />
        </div>
      </section>

      <section className="grid gap-4 rounded-2xl border bg-card p-4 shadow-xs">
        <div className="grid gap-1.5">
          <label htmlFor="desired_date" className="flex items-center gap-2 text-sm font-medium">
            <CalendarDays className="size-4" /> Ngày muốn nhận hàng
          </label>
          <Input
            id="desired_date"
            type="date"
            min={today}
            value={draft.desired_date}
            onChange={(e) => setDraft((d) => ({ ...d, desired_date: e.target.value }))}
          />
          <p className="text-xs text-muted-foreground">
            {draft.desired_date ? dayLabel(draft.desired_date) : 'Không bắt buộc — để trống nếu nhận lúc nào cũng được.'}
          </p>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="note" className="text-sm font-medium">
            Ghi chú cho shop
          </label>
          <Textarea
            id="note"
            rows={3}
            maxLength={1000}
            placeholder="Ví dụ: giao trước 10h sáng, đóng mỗi size một túi…"
            value={draft.note}
            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
          />
        </div>
        <div className="rounded-lg bg-secondary/60 p-3 text-sm">
          <div className="font-medium">{portal.customer_name}</div>
          <div className="text-muted-foreground">{portal.phone}</div>
          {portal.address && <div className="text-muted-foreground">{portal.address}</div>}
          <div className="mt-1 text-xs text-muted-foreground">Cần đổi thông tin nhận hàng? Ghi vào ghi chú hoặc nhắn shop.</div>
        </div>
      </section>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <Button variant="outline" size="lg" onClick={onBack} disabled={submit.isPending}>
            Sửa
          </Button>
          <Button size="lg" className="flex-1" loading={submit.isPending} disabled={!quantity} onClick={send}>
            <Send /> {draft.editing ? 'Lưu thay đổi' : `Gửi đơn · ${formatVND(quantity * group.price)}`}
          </Button>
        </div>
      </div>
    </div>
  )
}

interface RequestLook {
  text: string
  icon: typeof Clock
  /** Viền khung đơn */
  frame: string
  /** Dải đầu khung */
  band: string
  /** Nhãn trạng thái */
  badge: string
}
function requestLabel(r: WholesaleRequest): RequestLook {
  if (r.lines.every((l) => l.status === 'cancelled')) {
    return { text: 'Đã hủy', icon: CircleX, frame: 'border-zinc-300', band: 'bg-zinc-100 text-zinc-700', badge: 'bg-zinc-500 text-white' }
  }
  if (r.editable) {
    return { text: 'Chờ shop xác nhận', icon: Clock, frame: 'border-amber-300', band: 'bg-amber-50 text-amber-950', badge: 'bg-amber-500 text-white' }
  }
  if (r.lines.filter((l) => l.status !== 'cancelled').every((l) => l.status === 'delivered')) {
    return {
      text: 'Đã giao',
      icon: PackageCheck,
      frame: 'border-emerald-300',
      band: 'bg-emerald-50 text-emerald-950',
      badge: 'bg-emerald-600 text-white',
    }
  }
  return { text: 'Shop đã xác nhận', icon: CircleCheck, frame: 'border-blue-300', band: 'bg-blue-50 text-blue-950', badge: 'bg-blue-600 text-white' }
}

function History({
  token,
  requests,
  onEdit,
  closed,
  editingCode,
}: {
  token: string
  requests: ReturnType<typeof useWholesaleRequests>
  onEdit: (r: WholesaleRequest) => void
  closed: boolean
  editingCode?: string
}) {
  const cancel = useCancelRequest(token)
  const [confirm, setConfirm] = useState<WholesaleRequest | null>(null)
  // Đơn đã giao / đã hủy mặc định thu gọn; mã trong đây là đơn khách đã bấm mở ra (hoặc thu lại).
  const [toggled, setToggled] = useState<Set<string>>(() => new Set())
  const toggle = (code: string) =>
    setToggled((t) => {
      const next = new Set(t)
      if (!next.delete(code)) next.add(code)
      return next
    })
  if (requests.isPending) {
    return (
      <div className="flex justify-center py-16">
        <LoaderCircle className="size-8 animate-spin text-muted-foreground" />
      </div>
    )
  }
  if (requests.error) return <Notice icon={PackageSearch} title="Không tải được đơn đã đặt" text={errorMessage(requests.error)} />
  if (!requests.data.length)
    return <Notice icon={ClipboardList} title="Bạn chưa đặt đơn nào" text="Chọn số lượng ở mục “Đặt hàng” rồi gửi đơn cho shop." />

  return (
    <div className="mt-4 grid gap-4">
      {requests.data.map((r) => {
        const label = requestLabel(r)
        const mixed = new Set(r.lines.map((l) => l.status)).size > 1
        const cancelled = label.text === 'Đã hủy'
        const foldable = cancelled || label.text === 'Đã giao'
        const collapsed = foldable !== toggled.has(r.code)
        const live = r.lines.filter((l) => l.status !== 'cancelled')
        const head = (
          <>
            <span className="min-w-0">
              <span className="block font-mono text-lg leading-tight font-bold">{r.code}</span>
              <span className="block text-xs opacity-75">Đặt lúc {formatDateTime(r.created_at)}</span>
            </span>
            <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold', label.badge)}>
              <label.icon className="size-3.5" /> {label.text}
            </span>
          </>
        )
        if (collapsed) {
          return (
            <section key={r.code} className={cn('overflow-hidden rounded-2xl border-2 bg-card shadow-sm', label.frame)}>
              <button type="button" onClick={() => toggle(r.code)} aria-expanded={false} className="block w-full text-left">
                <span className={cn('flex items-center justify-between gap-2 px-4 py-2.5', label.band)}>{head}</span>
                <span className="flex items-center justify-between gap-3 px-4 py-3">
                  <span className="min-w-0">
                    <span className={cn('block truncate font-semibold', cancelled && 'text-muted-foreground line-through')}>
                      {(cancelled ? r.lines : live).map((l) => l.group_name).join(', ')}
                    </span>
                    <span className="block text-sm text-muted-foreground tabular-nums">
                      {cancelled ? (
                        'Không tính tiền'
                      ) : (
                        <>
                          {formatNumber(r.total_quantity)} sp · <b className="text-foreground">{formatVND(r.total_amount)}</b>
                        </>
                      )}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-sm font-medium">
                    Xem <ChevronDown className="size-4" />
                  </span>
                </span>
              </button>
            </section>
          )
        }
        return (
          <section key={r.code} className={cn('overflow-hidden rounded-2xl border-2 bg-card shadow-sm', label.frame)}>
            <div className={cn('flex items-center justify-between gap-2 px-4 py-2.5', label.band)}>{head}</div>
            <div className="grid gap-3 p-4">
              {r.desired_date && (
                <div className="flex items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-sm">
                  <CalendarDays className="size-4 shrink-0" /> Muốn nhận: <b>{dayLabel(r.desired_date)}</b>
                </div>
              )}
              {r.lines.map((l) => (
                <div key={l.order_id} className={cn('grid gap-2', l.status === 'cancelled' && 'opacity-60')}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn('text-base font-semibold', l.status === 'cancelled' && 'line-through')}>{l.group_name}</span>
                    <span className="shrink-0 text-sm text-muted-foreground tabular-nums">Giá sỉ {formatVND(l.unit_price)}</span>
                  </div>
                  <div className="rounded-xl border bg-background px-3 py-1">
                    <SizeTable sizes={l.sizes} unitPrice={l.unit_price} />
                  </div>
                  {mixed && <StatusBadge status={l.status} className="justify-self-start" />}
                </div>
              ))}
              {r.note && (
                <p className="rounded-lg border-l-4 border-primary/40 bg-secondary/60 px-3 py-2 text-sm whitespace-pre-line">
                  <span className="font-medium">Ghi chú:</span> {r.note}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-secondary/40 px-4 py-3">
              {label.text === 'Đã hủy' ? (
                <span className="text-sm font-medium text-muted-foreground">Đơn đã hủy · không tính tiền</span>
              ) : (
                <span>
                  <span className="block text-xs text-muted-foreground">Tổng đơn · {formatNumber(r.total_quantity)} sp</span>
                  <span className="block text-xl font-bold tabular-nums">{formatVND(r.total_amount)}</span>
                </span>
              )}
              {r.editable ? (
                <span className="flex gap-2">
                  <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirm(r)}>
                    <X /> Hủy đơn
                  </Button>
                  {!closed && live.length === 1 && (
                    <Button size="sm" onClick={() => onEdit(r)} disabled={editingCode === r.code}>
                      <Pencil /> {editingCode === r.code ? 'Đang sửa' : 'Sửa'}
                    </Button>
                  )}
                </span>
              ) : foldable ? (
                <Button variant="outline" size="sm" onClick={() => toggle(r.code)} aria-expanded>
                  <ChevronUp /> Thu gọn
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">Cần đổi? Nhắn shop nhé.</span>
              )}
            </div>
          </section>
        )
      })}
      <p className="text-center text-xs text-muted-foreground">Đơn sửa / hủy được khi shop chưa xác nhận.</p>

      <AlertDialog.Root open={!!confirm} onOpenChange={(o) => !o && !cancel.isPending && setConfirm(null)}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <AlertDialog.Content className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-2xl bg-card p-5 shadow-xl sm:inset-x-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2">
            <AlertDialog.Title className="text-lg font-semibold">Hủy đơn {confirm?.code}?</AlertDialog.Title>
            <AlertDialog.Description className="mt-2 text-sm text-muted-foreground">
              Shop sẽ không làm đơn này nữa. Muốn đặt lại thì gửi đơn mới.
            </AlertDialog.Description>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialog.Cancel asChild>
                <Button variant="outline" size="lg" className="sm:h-10 sm:text-sm">
                  Không hủy
                </Button>
              </AlertDialog.Cancel>
              <Button
                variant="destructive"
                size="lg"
                className="sm:h-10 sm:text-sm"
                loading={cancel.isPending}
                onClick={() =>
                  confirm &&
                  cancel.mutate(confirm, {
                    onSuccess: () => {
                      toast.success(`Đã hủy đơn ${confirm.code}`)
                      setConfirm(null)
                    },
                    onError: (err) => {
                      toast.error(errorMessage(err))
                      setConfirm(null)
                    },
                  })
                }
              >
                Hủy đơn
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  )
}
