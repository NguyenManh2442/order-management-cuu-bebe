import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { WholesaleRequestInput } from '@shared/schemas'
import type { WholesalePortal, WholesaleRequest } from '@shared/types'
import { ApiError, api } from './api'

/** Gọi API trang đặt hàng của khách sỉ: /api/ws/<token>/… (phiên riêng bằng mã PIN). */
const base = (token: string) => `/ws/${encodeURIComponent(token)}`
const pkeys = {
  portal: (token: string) => ['ws', token, 'portal'] as const,
  requests: (token: string) => ['ws', token, 'requests'] as const,
}

/** 401 = chưa nhập PIN (hoặc phiên cũ do shop đổi PIN / link): hiện màn nhập PIN, không thử lại. */
export const needsPin = (err: unknown) => err instanceof ApiError && err.status === 401

export const usePortal = (token: string) =>
  useQuery({
    queryKey: pkeys.portal(token),
    queryFn: () => api.get<WholesalePortal>(`${base(token)}/portal`),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    // Shop có thể đóng / mở đặt hàng bất cứ lúc nào: quay lại tab là tải lại.
    refetchOnWindowFocus: true,
  })

export const useWholesaleRequests = (token: string, enabled: boolean) =>
  useQuery({
    queryKey: pkeys.requests(token),
    queryFn: () => api.get<WholesaleRequest[]>(`${base(token)}/requests`),
    enabled,
    retry: false,
    refetchOnWindowFocus: true,
  })

function useInvalidatePortal(token: string) {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['ws', token] })
}

export function usePortalLogin(token: string) {
  const invalidate = useInvalidatePortal(token)
  return useMutation({ mutationFn: (pin: string) => api.post(`${base(token)}/login`, { pin }), onSuccess: invalidate })
}

export function usePortalLogout(token: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.post(`${base(token)}/logout`),
    onSettled: () => qc.removeQueries({ queryKey: ['ws', token] }),
  })
}

export function useSubmitRequest(token: string) {
  const invalidate = useInvalidatePortal(token)
  return useMutation({
    mutationFn: (v: { code?: string; input: WholesaleRequestInput }) =>
      v.code
        ? api.put<WholesaleRequest>(`${base(token)}/requests/${encodeURIComponent(v.code)}`, v.input)
        : api.post<WholesaleRequest>(`${base(token)}/requests`, v.input),
    onSettled: invalidate,
  })
}

export function useCancelRequest(token: string) {
  const invalidate = useInvalidatePortal(token)
  return useMutation({
    mutationFn: (r: Pick<WholesaleRequest, 'code' | 'updated_at'>) =>
      api.post<WholesaleRequest>(`${base(token)}/requests/${encodeURIComponent(r.code)}/cancel`, { expected_updated_at: r.updated_at }),
    onSettled: invalidate,
  })
}
