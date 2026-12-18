import type { ModuleKey, OrderStatus, Role, TenantSettings } from "@parosa/shared";

export interface Addon { id: string; name: string; pricePaise: number }

export interface Category { id: string; name: string; sort: number; is_active: boolean }

export interface MenuItem {
  id: string;
  category_id: string | null;
  name: string;
  description: string;
  price_paise: number;
  tax_rate_bp: number | null;
  is_veg: boolean;
  is_available: boolean;
  image_url: string;
  sort: number;
  addons: Addon[];
}

export interface DiningTable { id: string; label: string; seats: number; qr_token: string; qr_url: string; is_active: boolean; sort: number }

export interface OrderItem {
  id: string;
  name: string;
  qty: number;
  addons: Addon[];
  unit_price_paise: number;
  discount_paise?: number;
  total_paise: number;
  tax_rate_bp: number;
  is_veg: boolean;
  notes: string | null;
}

export interface Order {
  id: string;
  number: number;
  table_id?: string | null;
  table_label: string | null;
  source: "qr" | "pos" | "delivery";
  order_type: "dine_in" | "takeaway" | "delivery";
  delivery_platform?: "swiggy" | "zomato" | null;
  external_order_id?: string | null;
  delivery_status?: string | null;
  offline_key?: string | null;
  offline_meta?: { localNumber: number; clientTotalPaise: number; mismatch: boolean } | null;
  delivery_meta?: { unmapped?: string[]; packagingPaise?: number; gstPaidByPlatform?: boolean; cancelReason?: string | null; prepMinutes?: number };
  status: OrderStatus;
  payment_status: "unpaid" | "pending" | "paid" | "refunded";
  payment_method: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  notes: string | null;
  gross_paise?: number;
  discount_paise?: number;
  coupon_id?: string | null;
  loyalty_points_used?: number;
  subtotal_paise: number;
  tax_paise: number;
  round_off_paise: number;
  total_paise: number;
  public_token: string;
  kitchen_visible: boolean;
  created_at: string;
  updated_at: string;
  invoice_id?: string | null;
  items: OrderItem[];
}

export interface ModuleInfo {
  key: ModuleKey;
  name: string;
  description: string;
  status: "available" | "planned";
  on: boolean;
  allowed: boolean;
  enabled: boolean;
}

export interface Me {
  user: { id: string; name: string; role: Role; email: string };
  tenant: {
    id: string;
    slug: string;
    name: string;
    plan: string;
    branding: TenantSettings["branding"];
    settings: TenantSettings;
    modules: ModuleKey[];
  };
  modules: ModuleInfo[];
}

export interface InvoiceData {
  seller: { name: string; legalName?: string; gstin?: string; address?: string; stateCode?: string; gstRegistered: boolean };
  buyer: { name?: string | null; phone?: string | null };
  order: { id: string; number: number; table?: string | null; type: string; placedAt: string };
  lines: { name: string; addons: string[]; qty: number; unitPaise: number; rateBp: number; discountPaise?: number; taxablePaise: number; taxPaise: number; totalPaise: number }[];
  summary: { rateBp: number; taxablePaise: number; cgstPaise: number; sgstPaise: number }[];
  discounts?: { label: string; amountPaise: number }[];
  totals: { grossPaise?: number; discountPaise?: number; subtotalPaise: number; cgstPaise: number; sgstPaise: number; roundOffPaise: number; totalPaise: number };
  payment: { status: string; method: string | null };
  footer?: string;
  pricesIncludeTax: boolean;
}

export interface Invoice { id: string; invoice_no: string; issued_at: string; total_paise: number; data: InvoiceData }
