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

/** What can count towards net worth. `debt` ones are subtracted. */
export const ACCOUNT_KINDS = {
  bank: { label: 'Bank account or cash', debt: false },
  deposit: { label: 'Fixed deposit', debt: false },
  investment: { label: 'Stocks & mutual funds', debt: false },
  retirement: { label: 'EPF, PPF or NPS', debt: false },
  gold: { label: 'Gold', debt: false },
  property: { label: 'Property', debt: false },
  other_asset: { label: 'Something else you own', debt: false },
  loan: { label: 'Loan', debt: true },
  credit_card: { label: 'Credit card dues', debt: true },
  other_debt: { label: 'Something else you owe', debt: true },
} as const;
export type AccountKind = keyof typeof ACCOUNT_KINDS;

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  createdAt: string;
  updatedAt: string;
}
export type AccountInput = Pick<Account, 'name' | 'kind'>;

/** What an account held (or how much was owed) on a day. Entered by hand, never computed. */
export interface Balance {
  /** `${accountId}:${date}` */
  id: string;
  accountId: string;
  date: string;
  /** Minor units, zero or more, also for debts. */
  amount: number;
  updatedAt: string;
}
export type StoredAccount = Account | CategoryTombstone;
export type StoredBalance = Balance | CategoryTombstone;

/** An account with its balances, newest first. */
export type AccountItem = Account & { history: Balance[] };
export interface NetWorthPoint {
  month: string;
  assets: number;
  debts: number;
  total: number;
}
export interface NetWorth {
  accounts: AccountItem[];
  /** One point per month since the first balance; the last one is now. */
  history: NetWorthPoint[];
  lastUpdated: string | null;
}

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
  /** Last month's income: what there is to spend this month. */
  workingAmount: number;
  /** workingAmount minus this month's spending. Not carried into the next month. */
  left: number;
  /** Your share of recurring spending still to come this month (0 for other months). */
  stillDue: number;
  /** Other people's part of what you paid this month. */
  othersDebit: number;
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
