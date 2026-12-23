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
  /** Counts as money set aside rather than spent. Unset = the default; read it with isSaving(). */
  saving?: boolean;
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
  /**
   * The credit card bill this is an item of. `linked` = it was already logged on its own (or by an EMI):
   * it keeps its own date and is counted there, and the bill only refers to it.
   */
  bill?: { id: string; linked?: true };
  createdAt: string;
  updatedAt: string;
}

export type TransactionInput = Omit<Transaction, 'id' | 'bill' | 'createdAt' | 'updatedAt'>;

/** A credit card bill. Its items are ordinary transactions that point to it. */
export interface Bill {
  id: string;
  name: string;
  date: string;
  /** Total on the statement, to check the items against; null = not entered. */
  total: number | null;
  createdAt: string;
  updatedAt: string;
}
export interface BillItemInput {
  /** null = a new item. */
  id: string | null;
  name: string;
  amount: number;
  /** An income category makes it money back (a refund or cashback). */
  categoryId: string;
  necessity: Necessity | null;
}
export interface BillInput {
  name: string;
  date: string;
  total: number | null;
  items: BillItemInput[];
  /** Ids of already logged transactions that are on this bill. */
  linked: string[];
}
export interface BillView extends Bill {
  /** Entered on the bill, in order. Counted on the bill's date. */
  items: Transaction[];
  /** Already logged. Counted on their own dates. */
  linked: Transaction[];
  /** Everything on the bill at full amounts, less money back. */
  sum: number;
}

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
export const EMI_RATE_TYPES = ['reducing', 'flat', 'no_cost'] as const;
export type EmiRateType = (typeof EMI_RATE_TYPES)[number];

/** A credit card purchase paid in monthly instalments. The schedule is worked out from these terms, never stored. */
export interface EmiPlan {
  id: string;
  name: string;
  /** The amount turned into EMIs (for no-cost: the price you pay). Minor units. */
  principal: number;
  rateType: EmiRateType;
  /** Percent a year. */
  annualRate: number;
  months: number;
  /** Percent, charged on interest and on the processing fee. */
  gstRate: number;
  /** One-time processing fee before GST, in minor units. Added with the first EMI. */
  fee: number;
  firstDate: string;
  categoryId: string;
  necessity: Necessity | null;
  /** Nothing dated before this is ever added automatically. */
  postFrom: string;
  /** Closed early on this day; no EMIs are added after it. */
  closedOn: string | null;
  createdAt: string;
  updatedAt: string;
}
export type EmiInput = Omit<EmiPlan, 'id' | 'postFrom' | 'closedOn' | 'createdAt' | 'updatedAt'>;
export type StoredEmi = EmiPlan | CategoryTombstone;
export type StoredBill = Bill | CategoryTombstone;

export interface Instalment {
  /** 1-based. */
  n: number;
  date: string;
  principal: number;
  interest: number;
  gst: number;
  total: number;
  /** Principal still owed after this one. */
  balance: number;
}
export interface EmiSchedule {
  /** Principal + interest per month, before GST. */
  emi: number;
  /** What the bank lends: less than the price for no-cost EMIs. */
  loan: number;
  instalments: Instalment[];
  interest: number;
  interestGst: number;
  fee: number;
  feeGst: number;
  /** Everything you pay, including GST and the fee. */
  total: number;
  /** `total` minus the purchase amount. */
  extra: number;
  /** All costs included, as a reducing rate in percent a year. */
  effectiveRate: number;
  /** For flat rates: the reducing rate that charges the same interest. */
  reducingEquivalent: number | null;
}
export interface EmiItem extends EmiPlan {
  schedule: EmiSchedule;
  paidCount: number;
  next: Instalment | null;
  /** Principal still owed. */
  outstanding: number;
  /** Total of the EMIs still to come, with interest and GST. */
  remaining: number;
}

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

/** Money that changed hands to even out shared transactions. */
export interface Settlement {
  id: string;
  person: string;
  /** in: they paid you. out: you paid them. */
  direction: 'in' | 'out';
  /** Always positive, in minor units. */
  amount: number;
  date: string;
  updatedAt: string;
}
export type SettlementInput = Omit<Settlement, 'id' | 'updatedAt'>;

export interface PersonBalance {
  key: string;
  name: string;
  /** Positive: they owe you. Negative: you owe them. */
  balance: number;
  /** Newest first; amounts are signed the same way as the balance. */
  entries: { id: string; date: string; label: string; amount: number; payment: boolean }[];
}
export interface PeopleSummary {
  people: PersonBalance[];
  /** Total shares of people who weren't given a name, which can't be tracked. */
  unnamed: number;
}

export interface Goal {
  id: string;
  name: string;
  target: number;
  /** Saved before you started tracking it here. */
  startAmount: number;
  deadline: string | null;
  createdAt: string;
  updatedAt: string;
}
export type GoalInput = Pick<Goal, 'name' | 'target' | 'startAmount' | 'deadline'>;

/** Money added to (or, if negative, taken out of) a goal. */
export interface Contribution {
  id: string;
  goalId: string;
  amount: number;
  date: string;
  updatedAt: string;
}
export interface GoalItem extends Goal {
  contributions: Contribution[];
  saved: number;
  remaining: number;
  perMonth: number;
  finishMonth: string | null;
  neededPerMonth: number | null;
}
export type StoredSettlement = Settlement | CategoryTombstone;
export type StoredGoal = Goal | CategoryTombstone;
export type StoredContribution = Contribution | CategoryTombstone;

export interface Settings {
  currency: string;
  /** Minor units to set aside each month; null or unset = no target. */
  savingsTarget?: number | null;
}
export type StoredSettings = Settings & { updatedAt: string };

export interface CategorySpend {
  categoryId: string;
  name: string;
  amount: number;
  count: number;
  budget: number | null;
  /** The part of `amount` that came from recurring entries. */
  fixed: number;
  /** Entries that aren't recurring. */
  variableCount: number;
  /** Recurring entries still to come this month. */
  due: number;
}

/** All amounts are your share only. Spending excludes money put into saving categories. */
export interface MonthSummary {
  month: string; // YYYY-MM
  totalDebit: number;
  totalCredit: number;
  /** Last month's income: what there is to spend this month. */
  workingAmount: number;
  /** Put into saving categories this month. */
  invested: number;
  /** Kept out of `left`: the savings target or what's been invested, whichever is more. Past months: just invested. */
  setAside: number;
  savingsTarget: number | null;
  /** workingAmount minus spending and setAside. Not carried into the next month. */
  left: number;
  /** Your share of recurring spending still to come this month (0 for other months). */
  stillDue: number;
  /** `left` once everything recurring this month has gone out: what's free for day-to-day spending. */
  free: number;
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
