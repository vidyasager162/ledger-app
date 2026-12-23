import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { AccountItem, BillView, Category, RecurringItem, Transaction, TxnType } from './types';
import { api } from './api';
import { currentMonth, money, monthLabel, setCurrency, shiftMonth } from './format';
import { Logo } from './components/Logo';
import { Dashboard } from './components/Dashboard';
import { TransactionList } from './components/TransactionList';
import { TransactionForm } from './components/TransactionForm';
import { CategoriesView } from './components/CategoriesView';
import { Toast, type ToastMsg } from './components/Toast';
import { SyncBadge } from './components/SyncBadge';
import { subscribe } from './data/store';
import { myShare } from './data/split';
import { onAutoPosted } from './data/autopost';
import { RecurringView } from './components/RecurringView';
import { BillForm } from './components/BillForm';
import { RecurringForm } from './components/RecurringForm';
import { NetWorthView } from './components/NetWorthView';
import { AccountForm } from './components/AccountForm';
import { budgetLines, paceText } from './components/Budgets';
import { BalancesForm } from './components/BalancesForm';

type Tab = 'dashboard' | 'transactions' | 'recurring' | 'networth' | 'categories';
const ICONS: Record<Tab, ReactElement> = {
  dashboard: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  transactions: <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />,
  recurring: <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" />,
  networth: <path d="M22 7l-8.5 8.5-5-5L2 17M16 7h6v6" />,
  categories: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
};

const TABS: { id: Tab; label: string; short: string }[] = [
  { id: 'dashboard', label: 'Overview', short: 'Overview' },
  { id: 'transactions', label: 'Transactions', short: 'Transactions' },
  { id: 'recurring', label: 'Recurring', short: 'Recurring' },
  { id: 'networth', label: 'Net worth', short: 'Net worth' },
  { id: 'categories', label: 'Budgets & settings', short: 'Settings' },
];

/** Shows your share: "Rent (₹22,000)", or "3 entries: Rent, Netflix, SIP". */
function describePosted(posted: Transaction[]) {
  if (posted.length === 1) return `${posted[0].name} (${money(myShare(posted[0]))})`;
  const names = [...new Set(posted.map((t) => t.name.replace(/ \d+\/\d+$/, '')))]; // "Phone EMI 3/12" → "Phone EMI"
  return `${posted.length} entries: ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`;
}

export function App() {
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const saved = localStorage.getItem('ledger.tab') as Tab | null;
      return saved && TABS.some((t) => t.id === saved) ? saved : 'dashboard';
    } catch {
      return 'dashboard';
    }
  });
  const [month, setMonth] = useState(currentMonth);
  const [categories, setCategories] = useState<Category[]>([]);
  const [currency, setCur] = useState('INR');
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);
  const [editingRule, setEditingRule] = useState<RecurringItem | 'new' | null>(null);
  const [preset, setPreset] = useState<{ type: TxnType; date: string; categoryId: string } | null>(null);
  const [editingAccount, setEditingAccount] = useState<AccountItem | 'new' | null>(null);
  const [editingBill, setEditingBill] = useState<BillView | 'new' | null>(null);
  const [updatingBalances, setUpdatingBalances] = useState(false);
  const [version, setVersion] = useState(0); // bump to make views refetch
  const [toast, setToast] = useState<ToastMsg | null>(null);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  const loadCategories = useCallback(() => api.categories().then(setCategories), []);

  const loadSettings = useCallback(
    () =>
      api.settings().then((s) => {
        setCurrency(s.currency);
        setCur(s.currency);
      }),
    [],
  );

  // Any change to the data (a local edit, or one pulled in by sync) refreshes every view.
  useEffect(() => {
    loadCategories();
    loadSettings();
    return subscribe(() => {
      loadCategories();
      loadSettings();
      refresh();
    });
  }, [loadCategories, loadSettings, refresh]);

  useEffect(() => {
    window.scrollTo(0, 0);
    try {
      localStorage.setItem('ledger.tab', tab);
    } catch {
      /* storage unavailable */
    }
  }, [tab]);

  useEffect(() => onAutoPosted((posted) => setToast({ text: `Added ${describePosted(posted)}` })), []);

  // The add button does the obvious thing for the tab you're on.
  const add = useCallback(() => {
    if (tab === 'recurring') setEditingRule('new');
    else if (tab === 'networth') setEditingAccount('new');
    else setEditing('new');
  }, [tab]);
  const addNoun = tab === 'recurring' ? 'recurring' : tab === 'networth' ? 'account' : 'transaction';
  const addLabel = tab === 'recurring' ? 'Add recurring transaction' : `Add ${addNoun}`;

  // "n" anywhere (outside inputs) opens a new entry — the fastest path to logging a spend.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (editing || editingRule || editingAccount || updatingBalances || document.querySelector('.modal') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
      if (e.key === 'n') {
        e.preventDefault();
        add();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, editingRule, editingAccount, updatingBalances, add]);

  /** After logging a spend, say so straight away if its budget needs attention. */
  const budgetWarning = async (t: Transaction) => {
    const now = currentMonth();
    if (t.type !== 'debit' || !t.date.startsWith(now)) return '';
    const s = await api.summary(now);
    const line = budgetLines(s.byCategory, new Date().getDate(), s.daily.length).find((l) => l.key === t.categoryId);
    return line && line.pace.status !== 'good' ? `. ${line.name}: ${paceText(line.pace, line.c.budget - line.c.amount)}` : '';
  };

  const onSaved = async (t: Transaction, isNew: boolean) => {
    setToast({ text: `${isNew ? 'Added' : 'Updated'} “${t.name}”${await budgetWarning(t)}` });
  };

  const onQuickAdded = async (t: Transaction) => {
    setToast({
      text: `Added “${t.name}”${await budgetWarning(t)}`,
      action: { label: 'Undo', run: () => api.deleteTransaction(t.id) },
    });
  };

  /** After saving a recurring item or EMI, which may have added entries straight away. */
  const savedOnSchedule = (name: string, isNew: boolean, posted: Transaction[]) =>
    setToast({ text: posted.length ? `Saved. Added ${describePosted(posted)}` : `${isNew ? 'Added' : 'Updated'} “${name}”` });

  const onDeleted = async (t: Transaction) => {
    await api.deleteTransaction(t.id);
    setToast({
      text: `Deleted “${t.name}”`,
      action: {
        label: 'Undo',
        run: () => api.restoreTransaction(t),
      },
    });
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <Logo />
          </span>
          Ledger
        </div>
        <SyncBadge onOpen={() => setTab('categories')} />

        {(tab === 'dashboard' || tab === 'transactions') && (
          <div className="month-switch" role="group" aria-label="Month">
            <button className="icon-btn" onClick={() => setMonth((m) => shiftMonth(m, -1))} aria-label="Previous month">
              ‹
            </button>
            <button
              className="month-label"
              onClick={() => setMonth(currentMonth())}
              title="Jump to this month"
            >
              {monthLabel(month)}
            </button>
            <button
              className="icon-btn"
              onClick={() => setMonth((m) => shiftMonth(m, 1))}
              disabled={month >= currentMonth()}
              aria-label="Next month"
            >
              ›
            </button>
          </div>
        )}

        <button className="btn primary add-btn" onClick={add} title={`${addLabel} (N)`}>
          <span aria-hidden>＋</span> Add <span className="hide-sm">{addNoun}</span>
        </button>
      </header>

      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'tab active' : 'tab'}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main className="content">
        {tab === 'dashboard' && (
          <Dashboard
            month={month}
            version={version}
            onAdd={() => setEditing('new')}
            onSeeCategory={() => setTab('transactions')}
            onManageBudgets={() => setTab('categories')}
            onManageRecurring={() => setTab('recurring')}
            onNetWorth={() => setTab('networth')}
            onQuickAdded={onQuickAdded}
            notify={setToast}
            onAddIncome={(m) => {
              const [y, mo] = m.split('-').map(Number);
              const salary = categories.some((c) => c.id === 'inc-salary') ? 'inc-salary' : '';
              setPreset({ type: 'credit', date: `${m}-${new Date(y, mo, 0).getDate()}`, categoryId: salary });
              setEditing('new');
            }}
          />
        )}
        {tab === 'transactions' && (
          <TransactionList
            month={month}
            version={version}
            categories={categories}
            onEdit={(t) => setEditing(t)}
            onDelete={onDeleted}
            onAdd={() => setEditing('new')}
            onEditBill={setEditingBill}
          />
        )}
        {tab === 'recurring' && (
          <RecurringView version={version} categories={categories} onEdit={setEditingRule} onAdd={add} notify={setToast} onEmiSaved={savedOnSchedule} />
        )}
        {tab === 'networth' && (
          <NetWorthView
            version={version}
            onAddAccount={() => setEditingAccount('new')}
            onEditAccount={setEditingAccount}
            onUpdateBalances={() => setUpdatingBalances(true)}
            notify={setToast}
          />
        )}
        {tab === 'categories' && (
          <CategoriesView
            categories={categories}
            currency={currency}
            onChanged={() => {
              loadCategories();
              refresh();
            }}
            onCurrencyChange={async (c) => {
              await api.updateSettings({ currency: c });
              setCurrency(c);
              setCur(c);
              refresh();
            }}
            notify={(text) => setToast({ text })}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="Sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={tab === t.id ? 'bn-item active' : 'bn-item'}
            aria-current={tab === t.id ? 'page' : undefined}
            onClick={() => setTab(t.id)}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              {ICONS[t.id]}
            </svg>
            <span>{t.short}</span>
          </button>
        ))}
      </nav>

      <button className="fab" onClick={add} aria-label={addLabel}>
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden>
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>

      {editing && (
        <TransactionForm
          initial={editing === 'new' ? null : editing}
          preset={preset}
          categories={categories}
          onClose={() => {
            setEditing(null);
            setPreset(null);
          }}
          onSaved={onSaved}
          onAddBill={() => {
            setEditing(null);
            setEditingBill('new');
          }}
          onDelete={(t) => {
            setEditing(null);
            onDeleted(t);
          }}
        />
      )}

      {editingBill && (
        <BillForm
          initial={editingBill === 'new' ? null : editingBill}
          categories={categories}
          onClose={() => setEditingBill(null)}
          onSaved={(name, isNew) => setToast({ text: `${isNew ? 'Added' : 'Updated'} “${name}” bill` })}
          onDelete={async (b) => {
            setEditingBill(null);
            const undo = await api.deleteBill(b.id);
            setToast({ text: `Deleted “${b.name}” bill and its items`, action: { label: 'Undo', run: undo } });
          }}
        />
      )}

      {editingRule && (
        <RecurringForm
          initial={editingRule === 'new' ? null : editingRule}
          categories={categories}
          onClose={() => setEditingRule(null)}
          onSaved={savedOnSchedule}
          onDelete={async (r) => {
            setEditingRule(null);
            await api.deleteRecurring(r.id);
            const { nextDate: _next, ...rule } = r;
            setToast({
              text: `Stopped “${r.name}”. Past entries stay.`,
              action: { label: 'Undo', run: () => api.restoreRecurring(rule) },
            });
          }}
        />
      )}

      {editingAccount && (
        <AccountForm
          initial={editingAccount === 'new' ? null : editingAccount}
          onClose={() => setEditingAccount(null)}
          onSaved={(name, isNew) => setToast({ text: `${isNew ? 'Added' : 'Updated'} “${name}”` })}
          onDelete={async (a) => {
            setEditingAccount(null);
            await api.deleteAccount(a.id);
            setToast({ text: `Deleted “${a.name}”`, action: { label: 'Undo', run: () => api.restoreAccount(a) } });
          }}
        />
      )}
      {updatingBalances && (
        <BalancesForm
          onClose={() => setUpdatingBalances(false)}
          onSaved={(n) => setToast({ text: `Updated ${n} balance${n === 1 ? '' : 's'}` })}
        />
      )}

      {toast && <Toast msg={toast} onDone={() => setToast(null)} />}
    </div>
  );
}
