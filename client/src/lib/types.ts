// Money arrives from the API as strings (e.g. "1160.00"). Keep it that way.
export type Role = 'OWNER' | 'MANAGER' | 'CASHIER';
export type PaymentMethod = 'CASH' | 'CARD' | 'MOBILE_MONEY' | 'BANK_TRANSFER' | 'STORE_CREDIT' | 'ACCOUNT';
export type MoneyChannel = 'CASH' | 'BANK' | 'MOBILE_MONEY';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  isActive?: boolean;
}

export interface Category {
  id: string;
  name: string;
  _count?: { products: number };
}

export interface Product {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  price: string;
  cost: string;
  stock: number;
  lowStockLevel: number;
  isActive: boolean;
  taxExempt: boolean;
  categoryId: string | null;
  supplierId: string | null;
  category: { id: string; name: string } | null;
  supplier?: { id: string; name: string } | null;
}

export interface SaleItem {
  id: string;
  productName: string;
  sku: string;
  unitPrice: string;
  unitCost: string;
  quantity: number;
  lineDiscount: string;
  lineTotal: string;
  taxExempt: boolean;
  refundedQty: number;
}

export interface Payment {
  id: string;
  method: PaymentMethod;
  amount: string;
  reference: string | null;
}

export interface Sale {
  id: string;
  number: number;
  receiptNo: string;
  status: 'COMPLETED' | 'VOIDED';
  currency: string;
  subtotal: string;
  discount: string;
  taxAmount: string;
  total: string;
  amountPaid: string;
  changeDue: string;
  createdAt: string;
  voidReason: string | null;
  refundedAmount: string;
  promoDiscount: string;
  loyaltyEarned: number;
  items: SaleItem[];
  payments: Payment[];
  createdBy: { id: string; name: string };
  voidedBy: { id: string; name: string } | null;
  customer: { id: string; name: string; phone: string | null; loyaltyPoints?: number } | null;
  promotion: { code: string } | null;
  refunds: Refund[];
  replayed?: boolean;
}

export interface Refund {
  id: string;
  number: number;
  creditNoteNo: string;
  receiptNo?: string;
  reason: string;
  method: PaymentMethod;
  amount: string;
  taxAmount: string;
  createdAt: string;
  createdBy?: { name: string };
  customer?: { name: string } | null;
  items: { id: string; saleItemId: string; quantity: number; amount: string; restock: boolean; saleItem?: { productName: string; sku: string } }[];
}

export interface Customer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  type: 'RETAIL' | 'BUSINESS';
  kraPin: string | null;
  creditLimit: string;
  balance: string;
  storeCredit: string;
  loyaltyPoints: number;
}

export interface CustomerProfile extends Customer {
  availableCredit: string;
  pointsValue: string;
  stats: { visits: number; lifetimeValue: string; averageBasket: string; lastVisit: string | null };
  favourites: { name: string; quantity: number }[];
  sales: { id: string; receiptNo: string; total: string; status: string; createdAt: string; refundedAmount: string }[];
  payments: { id: string; amount: string; method: MoneyChannel; reference: string | null; createdAt: string }[];
  refunds: { creditNoteNo: string; amount: string; method: PaymentMethod; createdAt: string }[];
}

export interface Promotion {
  id: string;
  code: string;
  description: string | null;
  type: 'PERCENT' | 'AMOUNT';
  value: string;
  minSpend: string;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  usedCount: number;
  isActive: boolean;
}

export interface HeldCart {
  id: string;
  label: string;
  createdAt: string;
  payload: { lines: unknown[]; discount?: string; customerId?: string; customerName?: string; promoCode?: string };
}

export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  kraPin: string | null;
  vatRegistered: boolean;
  balance: string;
  isActive: boolean;
  _count?: { products: number; purchaseOrders: number };
}

export interface PurchaseOrder {
  id: string;
  poNo: string;
  status: 'DRAFT' | 'ORDERED' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED';
  supplierId: string;
  supplier: { name: string };
  notes: string | null;
  total: string;
  createdAt: string;
  items: { id: string; productId: string; quantity: number; receivedQty: number; unitCost: string; product: { name: string; sku: string } }[];
}

export interface GoodsReceipt {
  id: string;
  grnNo: string;
  poNo: string | null;
  supplier: { name: string };
  supplierInvoice: string | null;
  netAmount: string;
  vatAmount: string;
  total: string;
  createdAt: string;
  receivedBy: { name: string };
  items: { id: string; quantity: number; unitCost: string; product: { name: string; sku: string } }[];
}

export interface ReorderLine {
  productId: string;
  name: string;
  sku: string;
  stock: number;
  lowStockLevel: number;
  soldPerDay: string;
  daysLeft: number | null;
  suggestedQty: number;
  unitCost: string;
  supplier: { id: string; name: string } | null;
}

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  description: string | null;
  isSystem: boolean;
  isActive: boolean;
  balance: string;
}

export interface JournalEntry {
  id: string;
  number: number;
  date: string;
  memo: string;
  source: string;
  createdBy: { name: string };
  lines: { id: string; debit: string; credit: string; memo: string | null; account: { code: string; name: string } }[];
}

export interface StatementLine {
  code: string;
  name: string;
  amount: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
  user: { name: string; role: Role } | null;
}

export interface Expense {
  id: string;
  category: string;
  description: string | null;
  amount: string;
  spentAt: string;
  paidFromTill: boolean;
  paidWith: MoneyChannel;
  reference: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdBy: { name: string };
  voidedBy?: { name: string } | null;
  account: { code: string; name: string } | null;
}

export interface CashSession {
  id: string;
  status: 'OPEN' | 'CLOSED';
  openingFloat: string;
  openedAt: string;
  closedAt: string | null;
  expectedCash: string | null;
  countedCash: string | null;
  variance: string | null;
  notes: string | null;
  openedBy?: { name: string };
  closedBy?: { name: string } | null;
  _count?: { sales: number };
}

export interface Settings {
  storeName: string;
  currency: string;
  taxRate: string;
  pricesIncludeTax: boolean;
}

export interface ReportSummary {
  disclaimer: string;
  currency: string;
  period: { from: string; to: string };
  sales: { count: number; voidedCount: number; grossSales: string; discounts: string; refunds: string; refundsCount: number; vat: string; netSales: string; averageSale: string };
  profit: { costOfGoodsSold: string; grossProfit: string; expenses: string; netProfit: string };
  paymentsByMethod: Record<PaymentMethod, string>;
  expensesByCategory: { category: string; amount: string }[];
  topProducts: { productName: string; quantity: number; revenue: string }[];
  daily: { day: string; total: string; count: number }[];
  inventory: { stockValueAtCost: string; lowStock: { id: string; name: string; sku: string; stock: number; lowStockLevel: number }[] };
}

export interface Analytics {
  disclaimer: string;
  currency: string;
  byHour: { hour: number; count: number; total: string }[];
  byWeekday: { weekday: number; count: number; total: string }[];
  categories: { category: string; quantity: number; revenue: string; cost: string; margin: string; marginPct: string }[];
  staff: { name: string; count: number; total: string; discounts: string; averageSale: string }[];
  deadStock: { id: string; name: string; sku: string; stock: number; value: string; lastSold: string | null }[];
  customers: { identified: number; repeat: number };
}
