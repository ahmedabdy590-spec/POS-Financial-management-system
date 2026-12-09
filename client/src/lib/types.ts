// Money arrives from the API as strings (e.g. "1160.00"). Keep it that way.
export type Role = 'OWNER' | 'MANAGER' | 'CASHIER';
export type PaymentMethod = 'CASH' | 'CARD' | 'MOBILE_MONEY';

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
  categoryId: string | null;
  category: { id: string; name: string } | null;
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
  items: SaleItem[];
  payments: Payment[];
  createdBy: { id: string; name: string };
  voidedBy: { id: string; name: string } | null;
  customer: { id: string; name: string; phone: string | null } | null;
  replayed?: boolean;
}

export interface Expense {
  id: string;
  category: string;
  description: string | null;
  amount: string;
  spentAt: string;
  paidFromTill: boolean;
  createdBy: { name: string };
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
  sales: { count: number; voidedCount: number; grossSales: string; discounts: string; vat: string; netSales: string; averageSale: string };
  profit: { costOfGoodsSold: string; grossProfit: string; expenses: string; netProfit: string };
  paymentsByMethod: Record<PaymentMethod, string>;
  expensesByCategory: { category: string; amount: string }[];
  topProducts: { productName: string; quantity: number; revenue: string }[];
  daily: { day: string; total: string; count: number }[];
  inventory: { stockValueAtCost: string; lowStock: { id: string; name: string; sku: string; stock: number; lowStockLevel: number }[] };
}
