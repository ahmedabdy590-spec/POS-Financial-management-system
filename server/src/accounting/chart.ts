// Default chart of accounts for a Kenyan retail store.
// Codes: 1xxx assets, 2xxx liabilities, 3xxx equity, 4xxx revenue, 5xxx cost of sales, 6xxx expenses.
import type { AccountType, MoneyChannel, PaymentMethod } from '../generated/prisma/enums.js';

export const ACC = {
  CASH: '1000',
  MOBILE_MONEY: '1010',
  CARD_CLEARING: '1020',
  BANK: '1030',
  RECEIVABLES: '1100',
  INVENTORY: '1200',
  VAT_INPUT: '1300',
  PAYABLES: '2000',
  VAT_OUTPUT: '2100',
  STORE_CREDIT: '2200',
  OWNER_CAPITAL: '3000',
  OWNER_DRAWINGS: '3100',
  OPENING_EQUITY: '3900',
  SALES: '4000',
  SALES_RETURNS: '4100',
  COGS: '5000',
  STOCK_ADJUSTMENTS: '5100',
  CASH_OVER_SHORT: '5200',
  LOYALTY: '5300',
  OTHER_EXPENSES: '6090',
} as const;

export const SYSTEM_ACCOUNTS: { code: string; name: string; type: AccountType; description?: string }[] = [
  { code: '1000', name: 'Cash on Hand (Till)', type: 'ASSET' },
  { code: '1010', name: 'M-Pesa / Mobile Money', type: 'ASSET' },
  { code: '1020', name: 'Card Settlements Receivable', type: 'ASSET', description: 'Card sales not yet paid out by the bank' },
  { code: '1030', name: 'Bank Account', type: 'ASSET' },
  { code: '1100', name: 'Accounts Receivable', type: 'ASSET', description: 'Customers buying on credit' },
  { code: '1200', name: 'Inventory', type: 'ASSET' },
  { code: '1300', name: 'VAT Input (Recoverable)', type: 'ASSET' },
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY', description: 'What we owe suppliers' },
  { code: '2100', name: 'VAT Output Payable', type: 'LIABILITY', description: 'VAT collected, owed to KRA' },
  { code: '2200', name: 'Customer Store Credit', type: 'LIABILITY' },
  { code: '3000', name: "Owner's Capital", type: 'EQUITY' },
  { code: '3100', name: "Owner's Drawings", type: 'EQUITY' },
  { code: '3900', name: 'Opening Balance Equity', type: 'EQUITY' },
  { code: '4000', name: 'Sales Revenue', type: 'REVENUE' },
  { code: '4100', name: 'Sales Returns', type: 'REVENUE', description: 'Contra-revenue for refunds' },
  { code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE' },
  { code: '5100', name: 'Inventory Adjustments & Shrinkage', type: 'EXPENSE' },
  { code: '5200', name: 'Cash Over / Short', type: 'EXPENSE' },
  { code: '5300', name: 'Loyalty Rewards', type: 'EXPENSE' },
  { code: '6000', name: 'Rent', type: 'EXPENSE' },
  { code: '6010', name: 'Utilities', type: 'EXPENSE' },
  { code: '6020', name: 'Salaries & Wages', type: 'EXPENSE' },
  { code: '6030', name: 'Transport & Delivery', type: 'EXPENSE' },
  { code: '6040', name: 'Marketing & Advertising', type: 'EXPENSE' },
  { code: '6050', name: 'Repairs & Maintenance', type: 'EXPENSE' },
  { code: '6060', name: 'Office & Shop Supplies', type: 'EXPENSE' },
  { code: '6070', name: 'Bank & M-Pesa Charges', type: 'EXPENSE' },
  { code: '6090', name: 'Other Expenses', type: 'EXPENSE' },
];

/** Accounts that hold cash or near-cash: used by the cash flow statement. */
export const CASH_ACCOUNTS: string[] = [ACC.CASH, ACC.MOBILE_MONEY, ACC.CARD_CLEARING, ACC.BANK];

/** Where a sale payment lands in the ledger. */
export function paymentAccount(method: PaymentMethod): string {
  switch (method) {
    case 'CASH':
      return ACC.CASH;
    case 'MOBILE_MONEY':
      return ACC.MOBILE_MONEY;
    case 'CARD':
      return ACC.CARD_CLEARING;
    case 'BANK_TRANSFER':
      return ACC.BANK;
    case 'STORE_CREDIT':
      return ACC.STORE_CREDIT;
    case 'ACCOUNT':
      return ACC.RECEIVABLES;
  }
}

export function channelAccount(channel: MoneyChannel): string {
  switch (channel) {
    case 'CASH':
      return ACC.CASH;
    case 'BANK':
      return ACC.BANK;
    case 'MOBILE_MONEY':
      return ACC.MOBILE_MONEY;
  }
}

/** Maps old free-text expense categories to the new expense accounts. */
export const LEGACY_EXPENSE_CATEGORY: Record<string, string> = {
  Rent: '6000',
  Utilities: '6010',
  Salaries: '6020',
  'Stock transport': '6030',
  Marketing: '6040',
  Repairs: '6050',
  Supplies: '6060',
  Other: '6090',
};
