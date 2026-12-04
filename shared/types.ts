import type { BatchStatus, CostBasis, CostCategory, ExpenseCategory, GroupStatus, OrderStatus, WholesaleStatus } from './constants'
import type { GhnPublicConfig } from './ghn'

/** Mọi mốc thời gian là chuỗi ISO 8601 (UTC). Mọi số tiền là số nguyên VND. */

export interface Customer {
  id: string
  name: string
  phone: string
  facebook_url: string
  address: string
  /** Địa chỉ GHN đã chọn lần gần nhất (JSON GhnAddress), '' nếu chưa có. */
  ghn_address: string
  created_at: string
  updated_at: string
}

export interface OrderGroup {
  id: string
  name: string
  description: string
  product_name: string
  /** Đơn giá gợi ý khi thêm đơn vào nhóm, 0 = không có. */
  default_unit_price: number
  status: GroupStatus
  created_at: string
  updated_at: string
}

export interface Order {
  id: string
  order_code: string
  group_id: string
  customer_id: string
  /** Tóm tắt dạng "M x2, L x1" để đọc nhanh trên Google Sheets; không dùng để tính toán. */
  items_summary: string
  total_amount: number
  status: OrderStatus
  note: string
  /** Mã vận đơn GHN, '' nếu chưa gửi GHN. */
  ghn_order_code: string
  /** Mã đơn của shop đã gửi GHN (client_order_code) — để gửi lại an toàn không tạo trùng. */
  ghn_client_code: string
  /** Trạng thái thô của GHN (ready_to_pick, delivering…). */
  ghn_status: string
  /** Thời điểm GHN ghi nhận trạng thái trên — để bỏ qua webhook đến muộn/trùng. */
  ghn_status_at: string
  ghn_fee: number
  ghn_cod_amount: number
  ghn_expected_delivery: string
  /** Địa chỉ đầy đủ đã gửi GHN. */
  ghn_to_address: string
  /** Thông tin form GHN đang nhập dở (JSON GhnDraft), '' nếu không có nháp. */
  ghn_draft: string
  /** Khách đã cọc / chuyển khoản trước (VND). Còn phải thu = total_amount − paid_amount. */
  paid_amount: number
  /** Mã bí mật của link tra cứu đơn cho khách, '' nếu chưa tạo link. */
  public_token: string
  /** Thời điểm đơn chuyển sang "Đã giao" — mốc tính doanh thu theo tháng. '' = chưa giao / dữ liệu cũ. */
  delivered_at: string
  /** Lô xuất chứa đơn này ('' = chưa vào lô). Mỗi đơn chỉ thuộc một lô. */
  batch_id: string
  /** Lần in nhãn GHN gần nhất ('' = chưa in, hoặc đã bỏ đánh dấu để in lại). */
  printed_at: string
  /** '' = đơn shop nhập, 'wholesale' = khách sỉ tự đặt qua link (không gửi GHN). */
  source: string
  /** Mã lần đặt của khách sỉ (SI261204-01): một lần đặt nhiều mẫu tách thành nhiều đơn cùng mã. */
  request_code: string
  /** Ngày khách mong muốn nhận / trả hàng (YYYY-MM-DD), '' = không yêu cầu. */
  desired_date: string
  created_at: string
  updated_at: string
}

export interface OrderItem {
  id: string
  order_id: string
  product_name: string
  size: string
  quantity: number
  unit_price: number
  line_total: number
  created_at: string
}

/** Lịch sử mua của một khách (để cảnh báo khách hay hoàn/hủy đơn). */
export interface CustomerHistory {
  order_count: number
  delivered: number
  returned: number
  cancelled: number
}

/** Đơn hàng kèm khách hàng, các dòng sản phẩm và tên nhóm — dạng API trả về. */
export interface OrderView extends Order {
  customer: Customer
  items: OrderItem[]
  group_name: string
  /** Các đơn KHÁC của cùng khách (không tính đơn này). */
  customer_history: CustomerHistory
  /** Mã các đơn khác gửi chung vận đơn GHN đang hiệu lực với đơn này ([] = gửi riêng). */
  ghn_bundle: string[]
  /** Mã lô xuất ('' = chưa vào lô / lô đã bị xóa). */
  batch_code: string
}

/** Khách tìm theo SĐT, kèm lịch sử để cảnh báo ngay trên form tạo đơn. */
export interface CustomerLookup extends Customer {
  history: CustomerHistory
}

/** Thông tin đơn hiển thị trên trang tra cứu công khai cho khách — chỉ những gì khách cần. */
export interface PublicOrderView {
  order_code: string
  created_at: string
  status: OrderStatus
  group_name: string
  /** Tên khách như shop đã ghi, SĐT đã che bớt số. */
  customer_name: string
  customer_phone_masked: string
  /** Địa chỉ giao hàng: địa chỉ đã gửi GHN nếu có, không thì địa chỉ khách đã cho. */
  delivery_address: string
  items: Pick<OrderItem, 'product_name' | 'size' | 'quantity' | 'unit_price' | 'line_total'>[]
  total_amount: number
  paid_amount: number
  /** Số tiền khách còn phải trả (COD trên GHN nếu đã gửi hàng; gửi chung thì là tổng cả gói). */
  amount_due: number
  /** Đơn khác giao chung một gói với đơn này — hiện sản phẩm để khách thấy đủ hàng trong gói. */
  bundled_orders: {
    group_name: string
    items: Pick<OrderItem, 'product_name' | 'size' | 'quantity' | 'unit_price' | 'line_total'>[]
    total_amount: number
    paid_amount: number
  }[]
  shipment: {
    code: string
    status: string
    expected_delivery: string
    tracking_url: string
  } | null
}

export interface SizeStat {
  size: string
  quantity: number
}

export interface GroupStats {
  order_count: number
  customer_count: number
  item_count: number
  sizes: SizeStat[]
  /** Tổng tiền các đơn trong phạm vi thống kê. */
  total_amount: number
  /** Doanh thu = tổng tiền các đơn "Đã giao" trong phạm vi thống kê. */
  revenue: number
}

export interface GroupWithStats extends OrderGroup {
  stats: GroupStats
}

/** Lô xuất: gom các đơn của một đợt xuất để tạo vận đơn, in nhãn, đổi trạng thái cùng lúc. */
export interface Batch {
  id: string
  /** LX261123-01 */
  code: string
  note: string
  status: BatchStatus
  created_at: string
  updated_at: string
}

export interface BatchSummary extends Batch {
  order_count: number
  /** Đơn có vận đơn GHN đang hiệu lực. */
  shipped_count: number
  /** Đơn có vận đơn và đã in nhãn. */
  printed_count: number
  /** Tổng sản phẩm (không tính đơn đã hủy). */
  item_count: number
}

export interface BatchDetail {
  batch: Batch
  orders: OrderView[]
}

/** Chi phí ngoài (chi phí chung của shop theo ngày, không thuộc nhóm hàng). */
export interface Expense {
  id: string
  /** Ngày chi, YYYY-MM-DD. */
  date: string
  category: ExpenseCategory
  name: string
  amount: number
  note: string
  created_at: string
  updated_at: string
}

/** Một dòng chi phí của nhóm (vải, phụ liệu, công may…). Thành tiền không lưu, luôn tính lại. */
export interface GroupCost {
  id: string
  group_id: string
  category: CostCategory
  name: string
  /** Có thể là số lẻ (1,2 mét). Với per_item: số lượng cho mỗi sản phẩm. */
  quantity: number
  unit: string
  unit_price: number
  basis: CostBasis
  note: string
  created_at: string
  updated_at: string
}

export interface GroupDetail {
  group: OrderGroup
  orders: OrderView[]
  costs: GroupCost[]
}

export interface CustomerSummary extends Customer {
  history: CustomerHistory
  order_count: number
  last_order_at: string | null
}

export interface CustomerDetail {
  customer: Customer
  orders: OrderView[]
}

export interface AppConfig {
  sizes: string[]
  data_source: 'demo' | 'sheets'
  /** null = chưa cấu hình GHN. */
  ghn: GhnPublicConfig | null
}

export interface SessionUser {
  username: string
}

export interface BulkStatusResult {
  updated: number
  /** Đơn không đổi được: mã đơn + lý do. */
  skipped: { id: string; order_code: string; reason: string }[]
}

/** Giá sỉ riêng của một khách cho một nhóm (mẫu) được phép đặt. */
export interface WholesalePrice {
  group_id: string
  price: number
}

/** Tài khoản khách sỉ (sheet WholesaleAccounts). PIN lưu dạng băm (để kiểm tra) và dạng mã hóa (để shop xem lại). */
export interface WholesaleAccount {
  id: string
  customer_id: string
  /** Mã bí mật trong link /si/<token>. */
  token: string
  pin_hash: string
  /** PIN mã hóa AES-GCM bằng khóa từ SESSION_SECRET; chỉ server giải mã. */
  pin_enc: string
  /** JSON WholesalePrice[]: các nhóm được đặt và giá riêng. */
  prices_json: string
  status: WholesaleStatus
  /** Tăng khi đổi PIN / đổi link: mọi máy đang đăng nhập phải đăng nhập lại. */
  session_version: number
  note: string
  created_at: string
  updated_at: string
}

/** Khách sỉ cho màn quản lý của shop (không có mã băm PIN). */
export interface WholesaleAccountView extends Omit<WholesaleAccount, 'pin_hash' | 'pin_enc' | 'prices_json'> {
  /** PIN hiện tại; '' nếu không xem lại được (khách tạo trước khi có tính năng, hoặc đã đổi SESSION_SECRET). */
  pin: string
  customer: Customer
  prices: (WholesalePrice & { group_name: string; group_status: GroupStatus })[]
  /** Số lần đặt và lần đặt gần nhất. */
  request_count: number
  last_request_at: string
}

/** Một mẫu khách sỉ được đặt, kèm giá riêng của khách. */
export interface WholesaleGroupOption {
  id: string
  name: string
  product_name: string
  description: string
  price: number
}

/** Dữ liệu trang đặt hàng của khách sỉ (sau khi nhập đúng PIN). */
export interface WholesalePortal {
  customer_name: string
  phone: string
  address: string
  status: WholesaleStatus
  sizes: string[]
  groups: WholesaleGroupOption[]
}

/** Một mẫu trong một lần đặt của khách sỉ (= một đơn của shop). */
export interface WholesaleRequestLine {
  order_id: string
  order_code: string
  group_id: string
  group_name: string
  status: OrderStatus
  unit_price: number
  sizes: { size: string; quantity: number }[]
  total_quantity: number
  total_amount: number
}

/** Một lần đặt của khách sỉ, như khách thấy trong "Đơn của tôi". */
export interface WholesaleRequest {
  code: string
  created_at: string
  /** Lần sửa gần nhất của cả lần đặt — gửi lại khi sửa để phát hiện shop vừa đổi. */
  updated_at: string
  desired_date: string
  note: string
  /** Còn sửa / hủy được: mọi mẫu đều đang "Chờ xác nhận". */
  editable: boolean
  lines: WholesaleRequestLine[]
  total_quantity: number
  total_amount: number
}
