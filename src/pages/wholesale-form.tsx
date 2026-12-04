import { Copy, Eye, EyeOff, KeyRound, Link2, Save, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { WHOLESALE_STATUSES, WHOLESALE_STATUS_LABELS, type WholesaleStatus } from '@shared/constants'
import { PIN_RE, wholesaleAccountInputSchema, type WholesaleAccountInput } from '@shared/schemas'
import { FormSection, MoneyInput, StickyFormBar, useUnsavedChangesGuard } from '@/components/form-helpers'
import { PageHeader } from '@/components/page-header'
import { copyText } from '@/components/public-link'
import { EmptyState, ErrorState, ListSkeleton } from '@/components/states'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Field, Input, Textarea } from '@/components/ui/input'
import { errorMessage } from '@/lib/api'
import {
  useCreateWholesale,
  useDeleteWholesale,
  useGroups,
  useResetWholesaleLink,
  useResetWholesalePin,
  useUpdateWholesale,
  useWholesaleAccount,
} from '@/lib/queries'
import { cn, formatVND } from '@/lib/utils'
import { wholesaleMessage, wholesaleUrl } from './wholesale'

const STATUS_HINT: Record<WholesaleStatus, string> = {
  open: 'Khách đặt / sửa đơn được',
  closed: 'Chỉ xem và hủy đơn chưa xác nhận',
  locked: 'Không vào được link',
}

type Errors = Partial<Record<'name' | 'phone' | 'facebook_url' | 'address' | 'prices' | 'note', string>>

const EMPTY: WholesaleAccountInput = {
  customer: { name: '', phone: '', facebook_url: '', address: '' },
  prices: [],
  status: 'open',
  note: '',
}

/** Link + PIN vừa tạo / vừa đổi: hiện ngay để sao chép gửi khách (xem lại được ở trang sửa khách sỉ). */
function CredentialsDialog({ title, url, pin, onClose }: { title: string; url: string; pin?: string; onClose: () => void }) {
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      confirmLabel="Sao chép tin nhắn gửi khách"
      cancelLabel="Đóng"
      onConfirm={() =>
        copyText(wholesaleMessage(url, pin)).then((ok) =>
          ok ? toast.success('Đã sao chép — dán vào Zalo / Messenger gửi khách') : toast.error('Trình duyệt chặn sao chép, hãy chép tay'),
        )
      }
      description={
        <span className="grid gap-3 text-left">
          <span className="grid gap-1">
            <span className="text-xs">Link đặt hàng</span>
            <span className="rounded-lg bg-secondary px-3 py-2 font-mono text-sm break-all text-foreground select-all">{url}</span>
          </span>
          {pin && (
            <span className="grid gap-1">
              <span className="text-xs">Mã PIN</span>
              <span className="rounded-lg bg-secondary px-3 py-2 font-mono text-2xl font-bold tracking-[0.3em] text-foreground select-all">{pin}</span>
              <span className="text-xs">Xem lại PIN bất cứ lúc nào ở trang sửa khách sỉ này.</span>
            </span>
          )}
        </span>
      }
    />
  )
}

export function WholesaleFormPage() {
  const { id } = useParams()
  const isEdit = !!id
  const navigate = useNavigate()
  const groups = useGroups()
  const account = useWholesaleAccount(id)
  const create = useCreateWholesale()
  const update = useUpdateWholesale(id ?? '')
  const remove = useDeleteWholesale()
  const resetPin = useResetWholesalePin(id ?? '')
  const resetLink = useResetWholesaleLink(id ?? '')
  const [values, setValues] = useState<WholesaleAccountInput>(EMPTY)
  const [dirty, setDirty] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [credentials, setCredentials] = useState<{ title: string; url: string; pin?: string; then?: string } | null>(null)
  const [dialog, setDialog] = useState<'pin' | 'link' | 'delete' | null>(null)
  const [customPin, setCustomPin] = useState('')
  const [showPin, setShowPin] = useState(false)
  const guard = useUnsavedChangesGuard(dirty && !create.isPending && !update.isPending)

  const a = account.data
  const initialized = useRef(false)
  useEffect(() => {
    if (initialized.current || !a) return
    setValues({
      customer: { name: a.customer.name, phone: a.customer.phone, facebook_url: a.customer.facebook_url, address: a.customer.address },
      prices: a.prices.map((p) => ({ group_id: p.group_id, price: p.price })),
      status: a.status,
      note: a.note,
      expected_updated_at: a.updated_at,
    })
    initialized.current = true
  }, [a])

  // Nhóm đang mở lên trước; nhóm đã đóng vẫn hiện nếu khách đang có giá (để gỡ được).
  const groupRows = useMemo(() => {
    const chosen = new Set(values.prices.map((p) => p.group_id))
    return (groups.data ?? [])
      .filter((g) => g.status === 'open' || chosen.has(g.id))
      .sort((x, y) => (x.status === y.status ? x.name.localeCompare(y.name, 'vi') : x.status === 'open' ? -1 : 1))
  }, [groups.data, values.prices])

  if (isEdit && account.isPending) return <ListSkeleton rows={4} />
  if (isEdit && account.error) return <ErrorState error={account.error} onRetry={account.refetch} />
  if (isEdit && !a) return <EmptyState title="Không tìm thấy khách sỉ" />

  const change = (fn: (v: WholesaleAccountInput) => WholesaleAccountInput) => {
    setValues(fn)
    setDirty(true)
  }
  const setCustomer = (key: keyof WholesaleAccountInput['customer'], value: string) =>
    change((v) => ({ ...v, customer: { ...v.customer, [key]: value } }))
  const priceOf = (groupId: string) => values.prices.find((p) => p.group_id === groupId)
  const toggleGroup = (groupId: string, fallback: number) =>
    change((v) => ({
      ...v,
      prices: priceOf(groupId) ? v.prices.filter((p) => p.group_id !== groupId) : [...v.prices, { group_id: groupId, price: fallback }],
    }))
  const setPrice = (groupId: string, price: number) =>
    change((v) => ({ ...v, prices: v.prices.map((p) => (p.group_id === groupId ? { ...p, price } : p)) }))

  const save = () => {
    const parsed = wholesaleAccountInputSchema.safeParse(values)
    if (!parsed.success) {
      const next: Errors = {}
      for (const issue of parsed.error.issues) {
        const key = (issue.path[0] === 'customer' ? issue.path[1] : issue.path[0]) as keyof Errors
        next[key] ??= issue.path[0] === 'prices' && issue.path.length > 1 ? 'Nhập giá sỉ cho các nhóm đã chọn' : issue.message
      }
      setErrors(next)
      toast.error('Kiểm tra lại các ô báo đỏ')
      return
    }
    setErrors({})
    const onError = (err: unknown) => toast.error(errorMessage(err), { duration: 8000 })
    if (isEdit) {
      update.mutate(parsed.data, {
        onSuccess: (saved) => {
          toast.success('Đã lưu khách sỉ')
          setDirty(false)
          setValues((v) => ({ ...v, expected_updated_at: saved.updated_at }))
        },
        onError,
      })
    } else {
      create.mutate(parsed.data, {
        onSuccess: ({ account: created, pin }) => {
          setDirty(false)
          guard.allow()
          setCredentials({ title: `Đã tạo link cho ${created.customer.name}`, url: wholesaleUrl(created.token), pin, then: `/wholesale/${created.id}/edit` })
        },
        onError,
      })
    }
  }

  return (
    <>
      <PageHeader
        title={isEdit ? `Khách sỉ: ${a?.customer.name}` : 'Thêm khách sỉ'}
        subtitle="Chọn mẫu khách được đặt và giá sỉ riêng của khách"
        back="/wholesale"
      />
      <div className="grid max-w-3xl gap-4 pb-6">
        {isEdit && a && (
          <FormSection title="Link đặt hàng & mã PIN">
            <div className="grid gap-3">
              <div className="rounded-lg bg-secondary px-3 py-2 font-mono text-sm break-all">{wholesaleUrl(a.token)}</div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">Mã PIN</span>
                {a.pin ? (
                  <>
                    <span className="rounded-lg bg-secondary px-3 py-1.5 font-mono text-lg font-bold tracking-[0.25em] select-all">
                      {showPin ? a.pin : '•'.repeat(a.pin.length)}
                    </span>
                    <Button variant="ghost" size="sm" onClick={() => setShowPin((v) => !v)} aria-label={showPin ? 'Ẩn mã PIN' : 'Hiện mã PIN'}>
                      {showPin ? <EyeOff /> : <Eye />} {showPin ? 'Ẩn' : 'Hiện'}
                    </Button>
                  </>
                ) : (
                  <span className="text-sm text-amber-700">Không xem lại được (tạo từ trước). Bấm “Đổi PIN” để có PIN mới.</span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() =>
                    copyText(wholesaleMessage(wholesaleUrl(a.token), a.pin || undefined)).then((ok) =>
                      ok ? toast.success(a.pin ? 'Đã sao chép tin nhắn (link + PIN)' : 'Đã sao chép link (chưa kèm PIN)') : toast.error('Trình duyệt chặn sao chép'),
                    )
                  }
                >
                  <Copy /> {a.pin ? 'Sao chép link + PIN' : 'Sao chép link'}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setCustomPin('')
                    setDialog('pin')
                  }}
                >
                  <KeyRound /> Đổi PIN
                </Button>
                <Button variant="outline" onClick={() => setDialog('link')}>
                  <Link2 /> Đổi link
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Khách quên PIN thì sao chép gửi lại; PIN có thể đã lộ thì bấm “Đổi PIN”. Đổi PIN hoặc đổi link thì máy khách đang đăng nhập phải nhập lại.
              </p>
            </div>
          </FormSection>
        )}

        <FormSection title="Khách hàng">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Số điện thoại" htmlFor="phone" required error={errors.phone}>
              <Input id="phone" type="tel" inputMode="tel" autoComplete="off" value={values.customer.phone} onChange={(e) => setCustomer('phone', e.target.value)} aria-invalid={!!errors.phone} />
            </Field>
            <Field label="Tên khách" htmlFor="name" required error={errors.name}>
              <Input id="name" autoComplete="off" value={values.customer.name} onChange={(e) => setCustomer('name', e.target.value)} aria-invalid={!!errors.name} />
            </Field>
            <Field label="Địa chỉ nhận hàng" htmlFor="address" error={errors.address} className="sm:col-span-2">
              <Textarea id="address" rows={2} value={values.customer.address} onChange={(e) => setCustomer('address', e.target.value)} />
            </Field>
            <Field label="Link Facebook" htmlFor="facebook_url" error={errors.facebook_url} className="sm:col-span-2">
              <Input id="facebook_url" type="url" inputMode="url" placeholder="facebook.com/…" value={values.customer.facebook_url} onChange={(e) => setCustomer('facebook_url', e.target.value)} />
            </Field>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">Số điện thoại đã có trong danh sách khách thì dùng luôn khách đó (cập nhật thông tin mới).</p>
        </FormSection>

        <FormSection title="Trạng thái đặt hàng">
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
            {WHOLESALE_STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={values.status === s}
                onClick={() => change((v) => ({ ...v, status: s }))}
                className={cn(
                  'grid min-h-14 rounded-lg border px-3 py-2 text-left',
                  values.status === s ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-secondary',
                )}
              >
                <span className="text-sm font-semibold">{WHOLESALE_STATUS_LABELS[s]}</span>
                <span className="text-xs opacity-80">{STATUS_HINT[s]}</span>
              </button>
            ))}
          </div>
        </FormSection>

        <FormSection title={`Mẫu được đặt & giá sỉ (${values.prices.length})`}>
          {errors.prices && <p className="mb-2 text-sm text-destructive">{errors.prices}</p>}
          {groups.isPending ? (
            <ListSkeleton rows={2} />
          ) : !groupRows.length ? (
            <p className="text-sm text-muted-foreground">Chưa có nhóm nào đang mở. Tạo nhóm đơn hàng trước.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {groupRows.map((g) => {
                const p = priceOf(g.id)
                return (
                  <li key={g.id} className={cn('flex flex-wrap items-center gap-3 p-3', p && 'bg-primary/5')}>
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input
                        type="checkbox"
                        className="size-5 shrink-0 accent-primary"
                        checked={!!p}
                        onChange={() => toggleGroup(g.id, g.default_unit_price)}
                      />
                      <span className="min-w-0">
                        <span className="block font-medium break-words">{g.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {g.status === 'closed' ? 'Nhóm đã đóng — khách không thấy' : g.default_unit_price ? `Giá lẻ ${formatVND(g.default_unit_price)}` : 'Chưa có giá lẻ'}
                        </span>
                      </span>
                    </label>
                    {p && (
                      <div className="w-40 shrink-0">
                        <MoneyInput value={p.price} onChange={(v) => setPrice(g.id, v)} aria-label={`Giá sỉ ${g.name}`} aria-invalid={!p.price} />
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </FormSection>

        <FormSection title="Ghi chú (chỉ shop thấy)">
          <Textarea rows={2} value={values.note} maxLength={500} onChange={(e) => change((v) => ({ ...v, note: e.target.value }))} aria-label="Ghi chú" />
        </FormSection>

        {isEdit && (
          <Button variant="destructive-outline" className="justify-self-start" onClick={() => setDialog('delete')}>
            <Trash2 /> Xóa khách sỉ
          </Button>
        )}
      </div>

      <StickyFormBar className="md:max-w-3xl">
        <Button type="button" variant="outline" size="lg" className="md:h-10 md:text-sm" onClick={() => navigate('/wholesale')}>
          Hủy
        </Button>
        <Button size="lg" className="flex-1 md:h-10 md:flex-none md:text-sm" loading={create.isPending || update.isPending} onClick={save}>
          <Save /> {isEdit ? 'Lưu' : 'Tạo link đặt hàng'}
        </Button>
      </StickyFormBar>
      {guard.dialog}

      {credentials && (
        <CredentialsDialog
          title={credentials.title}
          url={credentials.url}
          pin={credentials.pin}
          onClose={() => {
            setCredentials(null)
            if (credentials.then) navigate(credentials.then, { replace: true })
          }}
        />
      )}
      {a && (
        <>
          <ConfirmDialog
            open={dialog === 'pin'}
            onOpenChange={(o) => !o && setDialog(null)}
            title="Đổi mã PIN"
            confirmLabel="Đổi PIN"
            loading={resetPin.isPending}
            onConfirm={() => {
              if (customPin && !PIN_RE.test(customPin)) {
                toast.error('PIN gồm 4–8 chữ số')
                return
              }
              resetPin.mutate(customPin, {
                onSuccess: ({ pin }) => {
                  setDialog(null)
                  setCredentials({ title: `PIN mới của ${a.customer.name}`, url: wholesaleUrl(a.token), pin })
                },
                onError: (err) => toast.error(errorMessage(err)),
              })
            }}
            description={
              <span className="grid gap-2 text-left">
                <span>Để trống thì app tự sinh 6 số. Máy khách đang đăng nhập sẽ phải nhập PIN mới.</span>
                <Input
                  inputMode="numeric"
                  maxLength={8}
                  placeholder="Tự sinh"
                  value={customPin}
                  onChange={(e) => setCustomPin(e.target.value.replace(/\D/g, ''))}
                  aria-label="PIN mới"
                  className="font-mono tracking-widest"
                />
              </span>
            }
          />
          <ConfirmDialog
            open={dialog === 'link'}
            onOpenChange={(o) => !o && setDialog(null)}
            title="Đổi link đặt hàng?"
            description="Link cũ hết hiệu lực ngay (dùng khi lỡ gửi nhầm người). Mã PIN giữ nguyên; nhớ gửi link mới cho khách."
            confirmLabel="Đổi link"
            loading={resetLink.isPending}
            onConfirm={() =>
              resetLink.mutate(undefined, {
                onSuccess: (v) => {
                  setDialog(null)
                  setCredentials({ title: 'Link mới', url: wholesaleUrl(v.token) })
                },
                onError: (err) => toast.error(errorMessage(err)),
              })
            }
          />
          <ConfirmDialog
            open={dialog === 'delete'}
            onOpenChange={(o) => !o && setDialog(null)}
            title={`Xóa khách sỉ ${a.customer.name}?`}
            description="Link đặt hàng hết hiệu lực. Đơn đã đặt và thông tin khách hàng vẫn giữ nguyên."
            confirmLabel="Xóa"
            destructive
            loading={remove.isPending}
            onConfirm={() =>
              remove.mutate(a.id, {
                onSuccess: () => {
                  toast.success('Đã xóa khách sỉ')
                  guard.allow()
                  navigate('/wholesale', { replace: true })
                },
                onError: (err) => toast.error(errorMessage(err)),
              })
            }
          />
        </>
      )}
    </>
  )
}
