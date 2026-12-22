import { useState } from 'react';
import type { Category, CategoryKind } from '../types';
import { api } from '../api';
import { getCurrency, money, parseAmount } from '../format';
import { exportCsv } from '../download';
import { isSaving } from '../data/budget';
import { SyncCard } from './SyncCard';

interface Props {
  categories: Category[];
  currency: string;
  onChanged: () => void;
  onCurrencyChange: (c: string) => Promise<void>;
  notify: (text: string) => void;
}

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'CAD', 'AUD', 'JPY'];

export function CategoriesView({ categories, currency, onChanged, onCurrencyChange, notify }: Props) {
  return (
    <div className="cats">
      <SyncCard notify={notify} />
      <CategoryGroup
        title="Expense categories"
        hint="Set a monthly budget on any category to track it live on the Overview. Leave blank for no budget."
        kind="expense"
        categories={categories}
        onChanged={onChanged}
        notify={notify}
      />
      <CategoryGroup title="Income categories" kind="income" categories={categories} onChanged={onChanged} notify={notify} />

      <SavingCategories categories={categories} />

      <div className="card">
        <h3>Settings</h3>
        <label className="field inline">
          <span>Currency</span>
          <select value={currency} onChange={(e) => onCurrencyChange(e.target.value).then(() => notify('Currency updated'))}>
            {[...new Set([currency, ...CURRENCIES])].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <p className="muted small">Only changes how amounts are displayed — no conversion is applied.</p>
        <button type="button" className="btn ghost" onClick={exportCsv}>
          Export all transactions (CSV)
        </button>
      </div>
    </div>
  );
}

/** Which expense categories are really saving, so they don't count as spending. */
function SavingCategories({ categories }: { categories: Category[] }) {
  return (
    <div className="card">
      <h3>Counts as saving</h3>
      <p className="muted small">
        Money in these categories shows as invested, not spent. They have no budget; use a savings target on the Overview instead.
      </p>
      <div className="chips">
        {categories
          .filter((c) => c.kind === 'expense')
          .map((c) => {
            const on = isSaving(c);
            return (
              <button key={c.id} type="button" className={on ? 'chip active' : 'chip'} aria-pressed={on} onClick={() => api.setCategorySaving(c.id, !on)}>
                {c.name}
              </button>
            );
          })}
      </div>
    </div>
  );
}

function CategoryGroup({
  title,
  hint,
  kind,
  categories,
  onChanged,
  notify,
}: {
  title: string;
  hint?: string;
  kind: CategoryKind;
  categories: Category[];
  onChanged: () => void;
  notify: (t: string) => void;
}) {
  const list = categories.filter((c) => c.kind === kind);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const totalBudget = list.reduce((a, c) => a + (isSaving(c) ? 0 : (c.monthlyBudget ?? 0)), 0);

  const add = async () => {
    if (!newName.trim()) return;
    try {
      await api.createCategory({ name: newName.trim(), kind, monthlyBudget: null });
      setNewName('');
      setError(null);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className={`card cat-group ${kind}`}>
      <div className="card-head">
        <h3>{title}</h3>
        {kind === 'expense' && totalBudget > 0 && (
          <span className="muted small">Total budget {money(totalBudget, { short: true })}/mo</span>
        )}
      </div>
      {hint && <p className="muted small">{hint}</p>}
      <ul className="cat-list">
        {list.map((c) => (
          <CategoryRow key={c.id} cat={c} siblings={list} onChanged={onChanged} notify={notify} />
        ))}
      </ul>
      <form
        className="add-cat"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input placeholder={`New ${kind} category`} value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={40} />
        <button className="btn" type="submit" disabled={!newName.trim()}>
          Add
        </button>
      </form>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

function CategoryRow({
  cat,
  siblings,
  onChanged,
  notify,
}: {
  cat: Category;
  siblings: Category[];
  onChanged: () => void;
  notify: (t: string) => void;
}) {
  const [name, setName] = useState(cat.name);
  const [budgetText, setBudgetText] = useState(cat.monthlyBudget ? String(cat.monthlyBudget / 100) : '');
  const [deleting, setDeleting] = useState(false);
  const [moveTo, setMoveTo] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  const save = async (patch: Partial<Category>) => {
    try {
      await api.updateCategory(cat.id, { name: cat.name, kind: cat.kind, monthlyBudget: cat.monthlyBudget, ...patch });
      setError(null);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      setName(cat.name);
    }
  };

  const commitName = () => {
    if (name.trim() && name.trim() !== cat.name) save({ name: name.trim() });
    else setName(cat.name);
  };

  const commitBudget = () => {
    const parsed = budgetText.trim() === '' ? null : parseAmount(budgetText);
    if (budgetText.trim() !== '' && parsed === null) {
      setError('Budget must be a positive number');
      return;
    }
    if (parsed !== cat.monthlyBudget) {
      save({ monthlyBudget: parsed }).then(() => notify(parsed ? `Budget for ${cat.name} set to ${money(parsed, { short: true })}` : `Budget removed for ${cat.name}`));
    }
  };

  const remove = async () => {
    try {
      await api.deleteCategory(cat.id, moveTo || undefined);
      notify(`Deleted ${cat.name}`);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const count = cat.transactionCount ?? 0;
  const recurring = cat.recurringCount ?? 0;
  const inUse = count + recurring > 0;
  const uses = [
    count && `${count} transaction${count === 1 ? '' : 's'}`,
    recurring && `${recurring} recurring`,
  ].filter(Boolean).join(' and ');
  const symbol = new Intl.NumberFormat(undefined, { style: 'currency', currency: getCurrency() })
    .formatToParts(0)
    .find((p) => p.type === 'currency')?.value;

  return (
    <li className="cat-row">
      <input
        className="cat-name"
        value={name}
        aria-label="Category name"
        onChange={(e) => setName(e.target.value)}
        onBlur={commitName}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      />
      <span className="muted small cat-count">{count} txn</span>
      {isSaving(cat) && <span className="pill">Saving</span>}
      {cat.kind === 'expense' && !isSaving(cat) && (
        <label className="budget-input" title="Monthly budget">
          <span className="muted">{symbol}</span>
          <input
            inputMode="decimal"
            placeholder="Budget"
            value={budgetText}
            aria-label={`Monthly budget for ${cat.name}`}
            onChange={(e) => setBudgetText(e.target.value)}
            onBlur={commitBudget}
            onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
          />
          <span className="muted small per-month">/mo</span>
        </label>
      )}
      <button className="icon-btn danger" aria-label={`Delete ${cat.name}`} onClick={() => setDeleting((d) => !d)}>
        🗑
      </button>
      {deleting && (
        <div className="cat-delete">
          {inUse ? (
            <>
              <span>
                Move its {uses} to
              </span>
              <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                <option value="">Choose…</option>
                {siblings
                  .filter((s) => s.id !== cat.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </>
          ) : (
            <span>Delete “{cat.name}”?</span>
          )}
          <button className="btn danger" disabled={inUse && !moveTo} onClick={remove}>
            Delete
          </button>
          <button className="btn ghost" onClick={() => setDeleting(false)}>
            Cancel
          </button>
        </div>
      )}
      {error && <p className="form-error cat-error">{error}</p>}
    </li>
  );
}
