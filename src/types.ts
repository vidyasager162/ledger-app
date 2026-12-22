// Core data types.
// Money is always stored as integer minor units (paise / cents) so totals never
// drift from floating-point rounding.

export type TxnType = 'debit' | 'credit';

export const PAYMENT_METHODS = [
  'upi',
  'debit_card',
  'credit_card',
  'cash',
  'net_banking',
  'wallet',
  'other',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  upi: 'UPI',
  debit_card: 'Debit card',
  credit_card: 'Credit card',
  cash: 'Cash',
  net_banking: 'Net banking',
  wallet: 'Wallet',
  other: 'Other',
};

/** Was this spend essential? Only meaningful for debits. */
export type Necessity = 'need' | 'want';

export type CategoryKind = 'expense' | 'income';

export interface Category {
  id: string;
  name: string;
  kind: CategoryKind;
  /** Monthly budget in minor units; null = no budget set. */
  monthlyBudget: number | null;
  updatedAt: string;
  /** Computed, never stored. */
  transactionCount?: number;
  recurringCount?: number;
}

export type CategoryInput = Pick<Category, 'name' | 'kind' | 'monthlyBudget'>;

/** Someone else's part of a shared transaction. */
export interface SplitPerson {
  /** May be empty: "3 others" is enough to split a bill. */
  name: string;
  /** Minor units. */
  amount: number;
}
export interface Split {
  mode: 'equal' | 'custom';
  /** Everyone except you. */
  people: SplitPerson[];
}

export interface Transaction {
  id: string;
  name: string;
  /** The full amount that moved. Always positive, in minor units. Direction comes from `type`. */
  amount: number;
  type: TxnType;
  categoryId: string;
  /** YYYY-MM-DD, the day the money moved. */
  date: string;
  paymentMethod: PaymentMethod;
  necessity: Necessity | null;
  notes: string;
  tags: string[];
  /** Present only when shared; your share is `amount` minus everyone here. */
  split?: Split;
  createdAt: string;
  updatedAt: string;
}

export type TransactionInput = Omit<Transaction, 'id' | 'createdAt' | 'updatedAt'>;

export const FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  weekly: 'Weekly',
  monthly: 'Monthly',
  quarterly: 'Every 3 months',
  yearly: 'Yearly',
};

/** A template that adds a transaction on a schedule. */
export interface RecurringRule extends Omit<Transaction, 'date'> {
  frequency: Frequency;
  /** Anchor: every occurrence is counted from this date. */
  startDate: string;
  /** Last day an entry may be added; null = no end. */
  endDate: string | null;
  paused: boolean;
  /** Nothing dated before this is ever added automatically. */
  postFrom: string;
}

export type RecurringInput = Omit<RecurringRule, 'id' | 'createdAt' | 'updatedAt' | 'postFrom'>;
/** A rule plus its next date (null when paused or ended). */
export type RecurringItem = RecurringRule & { nextDate: string | null };

/**
 * A deleted record is kept as a small "tombstone" so the deletion reaches every
 * device on sync instead of the record being resurrected from another copy.
 */
export interface TxnTombstone {
  id: string;
  date: string;
  deleted: true;
  updatedAt: string;
}
export interface CategoryTombstone {
  id: string;
  deleted: true;
  updatedAt: string;
}
export type StoredTxn = Transaction | TxnTombstone;
export type StoredCategory = Category | CategoryTombstone;
export type StoredRule = RecurringRule | CategoryTombstone;

export interface Settings {
  currency: string;
}
export type StoredSettings = Settings & { updatedAt: string };

export interface CategorySpend {
  categoryId: string;
  name: string;
  amount: number;
  count: number;
  budget: number | null;
}

/** All amounts are your share only. */
export interface MonthSummary {
  month: string; // YYYY-MM
  totalDebit: number;
  totalCredit: number;
  /** Other people's part of what you paid this month. */
  othersDebit: number;
  net: number;
  transactionCount: number;
  previousMonthDebit: number;
  /** Spending per expense category, largest first. */
  byCategory: CategorySpend[];
  /** Income per income category, largest first. */
  incomeByCategory: CategorySpend[];
  /** One entry per calendar day of the month. */
  daily: { date: string; debit: number; credit: number }[];
  necessity: { need: number; want: number; unmarked: number };
  byPaymentMethod: { method: PaymentMethod; amount: number }[];
}
