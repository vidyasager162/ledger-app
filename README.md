# Ledger

A phone-first, manual-entry expense tracker. You log every debit and credit yourself, so you see your spending as it happens, not after a bank SMS parser gets around to it.

**No server, no cost.** The app is a static web app. Your data lives on your device and syncs to a **private GitHub repository** as plain JSON files, which you own and can read, diff and back up.

```
Phone / laptop browser
  └─ Ledger web app (GitHub Pages)  ── on-device storage (IndexedDB): instant, works offline
        │  GitHub REST API, your fine-grained token
        ▼
  Private repo "ledger-data"
    ├─ categories.json
    ├─ settings.json
    ├─ recurring.json               ← schedules for rent, subscriptions, salary
    ├─ accounts.json                ← what you own and owe, for net worth
    ├─ balances.json                ← the balances you record for them
    ├─ settlements.json             ← payments that settle shared transactions
    ├─ goals.json, contributions.json  ← savings goals and money added to them
    ├─ emis.json                    ← credit card EMI plans
    ├─ bills.json                   ← credit card bills (their items are transactions)
    └─ transactions/2026-12.json   ← one file per month, one transaction per line
```

## Develop

```powershell
npm install
npm run dev        # http://localhost:5173 (also on your LAN IP)
npm test           # sync engine tests (two simulated devices against a fake GitHub)
npm run build      # production build in dist/
```

## Deploy (free, GitHub Pages)

1. Push this code to a GitHub repository (it has no secrets, so it can be public).
2. In that repo: **Settings → Pages → Source: GitHub Actions**.
3. Every push to `main` deploys via `.github/workflows/deploy.yml` to `https://<you>.github.io/<repo>/`.
4. Open that URL on your phone and use **Add to Home Screen**.

GitHub Pages for a *private* code repo needs a paid plan. If you want the code private too, Cloudflare Pages or Netlify host it free (build command `npm run build`, output `dist`).

## Turn on sync (once per device)

1. Create a **private** repository, e.g. `ledger-data`. It can be empty.
2. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new):
   - Repository access: **Only select repositories** → `ledger-data`
   - Permissions → Repository → **Contents: Read and write**
   - An expiry date (e.g. 1 year)
3. In the app: **Settings → Sync & back up to GitHub**, enter `yourname/ledger-data` and the token.

The app refuses public repositories. The token is stored only on that device; revoke it on GitHub anytime.

## How sync works

- Every change saves on the device first, so the app is instant and works with no signal.
- Sync runs shortly after each change, when the app opens or regains focus, when the network comes back, and every 2 minutes while open.
- A round: read the branch head; download only files that changed; merge per record (**the newer edit wins**); write all changed files as **one commit**, and move the branch only if nobody else moved it meanwhile (otherwise retry). An idle check costs one API request.
- Deletions are kept as small tombstones for 180 days so they reach every device.
- A repo file that isn't valid JSON is left untouched and reported in the app.

See [src/data/files.ts](src/data/files.ts) for the file format and [src/data/sync.ts](src/data/sync.ts) for the engine.

## How recurring transactions work

- A rule repeats weekly, monthly, every 3 months or yearly from a first date, with an optional end date and a pause switch. Dates like the 31st fall on the last day of shorter months.
- There is no server, so due entries are added when the app is open, dated on the day they were due. With sync on, this happens after a sync attempt so changes from other devices are seen first.
- Each entry's id is `rec:<rule>:<period>`, identical on every device, so a rule adds at most one entry per week, month or year.
- Automatic entries carry a 1970 `updatedAt`, so any edit or delete made by a person always wins.
- Deletion markers for these entries are never cleaned up; they stop the rule adding the entry again.
- Rule changes affect future entries only, and rescheduling or resuming never fills in past dates.

## How credit card bills work

- A bill is a name, a date and an optional statement total. Each item on it is an ordinary transaction with a `bill` link, so categories, budgets, charts, splits and search treat it like any other.
- Items count on the bill's date and move with it. The transaction list shows them as one expandable row; searching or filtering lists matching items on their own.
- A card transaction or EMI that's already logged can be ticked onto a bill (`linked`). It counts once, on its own date. Deleting the bill leaves it in place.
- An item in an income category (refund, cashback) is money back and reduces the bill's sum.
- If the statement total differs from the items, the row says so. The difference isn't counted as spending.
- Budget pace and the month-end forecast treat bill items as one-offs, not as a daily habit.

## How credit card EMIs work

- A plan stores only its terms (amount, rate, months, GST, fee, first date). The schedule is worked out from them in `emi.ts`.
- **Reducing:** interest each month on the principal still owed. **Flat:** interest on the full amount for the whole period, spread evenly; the app shows the equivalent reducing rate. **No-cost:** the EMIs add up to the price, and the interest hidden inside them still attracts GST.
- Each instalment is one transaction (principal + interest + GST, with the breakdown in its notes), id `emi:<plan>:<number>`. The processing fee plus its GST is a separate entry, `emi:<plan>:fee`, dated with the first EMI.
- They're added like recurring entries: when the app is open, at most once on any device, and never again once edited or deleted.
- Editing a plan changes only EMIs not added yet. Closing early stops the rest and can log the closing payment.
- Amounts are rounded to the paisa each month. Banks round slightly differently, so an entry may be off by a little; edit it to match the statement.
- What's still owed isn't added to net worth, which comes only from balances you enter.

## How sharing works

- Every total, chart and budget counts only your share. The full amount stays on the transaction.
- In an equal split, any leftover paise go to you, so the shares always add up exactly.
- A recurring rule's split is copied onto each entry it adds.
- Balances with each person are worked out from shared transactions plus recorded payments (`settlements.json`), never stored. Names match regardless of capitals.
- Settling up isn't income or spending. People without a name can't be tracked.

## How the working amount works

- A month runs on the **previous calendar month's income**: everything received in November is what there is to spend in December.
- Categories marked **Counts as saving** (Savings & Investments by default) are *invested*, not spent.
- Left to spend = that income − spending (your share only) − set aside. Whatever is left at month end is not carried over.
- Set aside = the savings target or what's been invested, whichever is more. The target only applies from the current month on.
- The daily figure also sets aside recurring spending still due this month.

## Budget warnings, repeats and goals

- A budget is flagged when it's over, when recurring entries still due will take it over, when the current pace ends more than 5% over, or at 80% used. Pace needs day 5 and 3 non-recurring entries, and never projects recurring ones.
- **Log again today** offers entries logged 3+ times in 60 days with the same name and amount.
- A goal's finish date uses its average over up to six calendar months, leaving out what was saved beforehand. Money added can also be logged as saving; the two are linked and removed together.

## How net worth works

- Net worth = balances of what you own minus what you owe. You enter the balances; transactions never change them.
- An account keeps its last balance until you record a newer one. There is one balance per account per day.
- The trend shows each month end, using the latest balance on or before it.
- When the app starts syncing a new kind of file, raise `CACHE_VERSION` in `sync.ts` so updated devices look for it.

## Transaction model

| Field | Notes |
|---|---|
| `id` | Random UUID |
| `name` | What it was: "Swiggy dinner", "December salary" |
| `amount` | The full amount, in integer minor units (paise), always positive |
| `split` | Only on shared transactions: `mode` (`equal` / `custom`) and the other `people` with their amounts. Your share is `amount` minus theirs |
| `bill` | Only on items of a credit card bill: the bill's `id`, plus `linked` if it was logged separately |
| `type` | `debit` (money out) or `credit` (money in) |
| `categoryId` | Expense categories for debits, income categories for credits |
| `date` | Day the money moved (`YYYY-MM-DD`); decides which month file it lives in |
| `paymentMethod` | UPI, debit/credit card, cash, net banking, wallet, other |
| `necessity` | `need` / `want` / null, for debits only. Powers the needs-vs-wants split |
| `tags` | Free-form, e.g. `goa-trip` |
| `notes` | Anything else |
| `createdAt` / `updatedAt` | Timestamps; `updatedAt` resolves sync conflicts |

## Layout

```
src/data/     store.ts (on-device data + all queries), recurrence.ts (schedule maths), autopost.ts,
              networth.ts, split.ts, budget.ts, people.ts, goals.ts, emi.ts,
              sync.ts, files.ts, github.ts, idb.ts
src/          React UI (Vite)
public/       icons, manifest, service worker (offline)
```

## Roadmap ideas

- Accounts and balances, transfers
- Month-over-month trends
- AI monthly report: a GitHub Actions workflow in the data repo sends the month to Claude and commits `reports/YYYY-MM.md`
