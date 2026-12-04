import { Copy, DoorClosed, DoorOpen, ExternalLink, Plus, Store } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { WHOLESALE_STATUS_LABELS, type WholesaleStatus } from '@shared/constants'
import type { WholesaleAccountView } from '@shared/types'
import { PageHeader } from '@/components/page-header'
import { copyText } from '@/components/public-link'
import { EmptyState, ErrorState, ListSkeleton } from '@/components/states'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { errorMessage } from '@/lib/api'
import { useWholesaleAccounts, useWholesaleStatusAll } from '@/lib/queries'
import { cn, formatDateTime } from '@/lib/utils'

export const wholesaleUrl = (token: string) => `${window.location.origin}/si/${token}`

/** Tin nhắn gửi khách kèm link + PIN (không có PIN thì chỉ gửi link). */
export function wholesaleMessage(url: string, pin?: string) {
  return pin
    ? `Dạ shop gửi link đặt hàng sỉ ạ:\n${url}\nMã PIN: ${pin}\nMở link, nhập mã PIN là chọn mẫu, số lượng từng size để đặt được ạ.`
    : `Dạ shop gửi link đặt hàng sỉ ạ:\n${url}\nMở link, nhập mã PIN shop đã gửi là đặt được ạ.`
}

const STATUS_TONE: Record<WholesaleStatus, string> = {
  open: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  closed: 'border-amber-200 bg-amber-50 text-amber-900',
  locked: 'border-zinc-300 bg-zinc-100 text-zinc-700',
}

export function WholesaleStatusBadge({ status, className }: { status: WholesaleStatus; className?: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap', STATUS_TONE[status], className)}>
      {WHOLESALE_STATUS_LABELS[status]}
    </span>
  )
}

function AccountCard({ a }: { a: WholesaleAccountView }) {
  const openGroups = a.prices.filter((p) => p.group_status === 'open')
  return (
    <li className="relative grid gap-2 rounded-xl border bg-card p-4 shadow-xs transition-colors hover:bg-secondary/40">
      <Link to={`/wholesale/${a.id}/edit`} className="absolute inset-0 rounded-xl" aria-label={`Sửa khách sỉ ${a.customer.name}`} />
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-semibold">{a.customer.name}</div>
          <div className="text-sm text-muted-foreground">{a.customer.phone}</div>
        </div>
        <WholesaleStatusBadge status={a.status} className="shrink-0" />
      </div>
      <p className="line-clamp-2 text-sm">
        <span className="text-muted-foreground">{openGroups.length} mẫu đang đặt được: </span>
        {openGroups.map((p) => p.group_name).join(', ') || '—'}
      </p>
      <div className="text-xs text-muted-foreground">
        {a.request_count ? `${a.request_count} lần đặt · gần nhất ${formatDateTime(a.last_request_at)}` : 'Chưa đặt lần nào'}
      </div>
      <div className="relative z-10 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            copyText(wholesaleMessage(wholesaleUrl(a.token), a.pin || undefined)).then((ok) =>
              ok ? toast.success(a.pin ? 'Đã sao chép tin nhắn (link + PIN)' : 'Đã sao chép link (chưa kèm PIN)') : toast.error('Trình duyệt chặn sao chép'),
            )
          }
        >
          <Copy /> {a.pin ? 'Sao chép link + PIN' : 'Sao chép link'}
        </Button>
        {a.request_count > 0 && (
          <Button asChild variant="ghost" size="sm">
            <Link to={`/orders?source=wholesale&q=${encodeURIComponent(a.customer.phone)}`}>
              <ExternalLink /> Xem đơn
            </Link>
          </Button>
        )}
      </div>
    </li>
  )
}

export function WholesalePage() {
  const { data, isPending, error, refetch } = useWholesaleAccounts()
  const setAll = useWholesaleStatusAll()
  const [confirm, setConfirm] = useState<'open' | 'closed' | null>(null)
  const active = data?.filter((a) => a.status !== 'locked') ?? []
  const openCount = active.filter((a) => a.status === 'open').length

  return (
    <>
      <PageHeader
        title="Khách sỉ"
        subtitle="Link riêng có mã PIN để khách sỉ tự đặt số lượng theo size"
        back="/customers"
        actions={
          <Button asChild>
            <Link to="/wholesale/new">
              <Plus /> <span className="hidden sm:inline">Thêm khách sỉ</span>
            </Link>
          </Button>
        }
      />
      {active.length > 0 && (
        <section
          className={cn(
            'mb-4 flex flex-wrap items-center gap-3 rounded-xl border p-3',
            openCount ? 'border-emerald-200 bg-emerald-50' : 'border-amber-300 bg-amber-50',
          )}
        >
          <Store className="size-5 shrink-0" />
          <div className="min-w-0 flex-1 text-sm">
            <b>{openCount ? `Đang nhận đơn sỉ: ${openCount}/${active.length} khách` : 'Đang đóng nhận đơn sỉ'}</b>
            <div className="text-muted-foreground">Đóng đặt hàng: khách vẫn xem và hủy được đơn chưa xác nhận, nhưng không đặt / sửa được.</div>
          </div>
          {openCount > 0 && (
            <Button variant="destructive-outline" onClick={() => setConfirm('closed')}>
              <DoorClosed /> Đóng đặt hàng tất cả
            </Button>
          )}
          {openCount < active.length && (
            <Button variant="success" onClick={() => setConfirm('open')}>
              <DoorOpen /> Mở lại tất cả
            </Button>
          )}
        </section>
      )}
      {isPending ? (
        <ListSkeleton rows={3} />
      ) : error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : !data.length ? (
        <EmptyState
          title="Chưa có khách sỉ"
          description="Thêm khách sỉ, chọn mẫu và giá riêng, app tạo link + mã PIN để gửi khách tự đặt hàng."
          action={
            <Button asChild size="lg">
              <Link to="/wholesale/new">
                <Plus /> Thêm khách sỉ
              </Link>
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.map((a) => (
            <AccountCard key={a.id} a={a} />
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === 'closed' ? 'Đóng đặt hàng cho tất cả khách sỉ?' : 'Mở lại đặt hàng cho tất cả khách sỉ?'}
        description={
          confirm === 'closed'
            ? 'Khách sỉ không gửi được đơn mới, không sửa được đơn. Đơn đã đặt vẫn giữ nguyên. Khách đã khóa không đổi.'
            : 'Mọi khách sỉ (trừ khách đã khóa) đặt hàng lại được.'
        }
        confirmLabel={confirm === 'closed' ? 'Đóng đặt hàng' : 'Mở lại'}
        destructive={confirm === 'closed'}
        loading={setAll.isPending}
        onConfirm={() =>
          confirm &&
          setAll.mutate(confirm, {
            onSuccess: (r) => {
              toast.success(confirm === 'closed' ? `Đã đóng đặt hàng (${r.changed} khách)` : `Đã mở lại đặt hàng (${r.changed} khách)`)
              setConfirm(null)
            },
            onError: (err) => toast.error(errorMessage(err)),
          })
        }
      />
    </>
  )
}
