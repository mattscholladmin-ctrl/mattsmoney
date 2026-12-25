// @ts-nocheck
// Matches posted bank payments to bills without asking, when it is clear which
// bill was paid. Anything unclear stays in the "Match a bank payment" card.
import {
  billOccurrences, extraDues, hasOutstandingBalance, isAppleMerchant,
  isBillOccurrencePaid, merchantMatchesBill, unpaidBills, upcomingBills,
} from './budget.js'
import { paymentMatchOptions, paymentSnapshot, paymentUsed } from './payment-match.js'
import { isoDate } from './format.js'

const DAY = 86400000
const WINDOW_DAYS = 30
const cents = (n) => Math.round(Number(n || 0) * 100)
const dollars = (c) => c / 100
const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / DAY)
const plus = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * DAY).toISOString().slice(0, 10)

export const PAYMENT_STATE_KEYS = ['paid_through', 'partial_paid', 'partial_for', 'outstanding_amount', 'outstanding_note', 'extra_dues']
export const paymentState = (bill) => Object.fromEntries(PAYMENT_STATE_KEYS.map((k) => [k, bill[k] ?? null]))
export const AUTO_OFF = 'auto-match:off'

// Everything owed on one bill, oldest first: a late balance, one-off due dates,
// then regular cycles up to `ahead` days from now.
export function owedItems(bill, transactions, today, ahead = 0) {
  const past = unpaidBills([bill], transactions, today, 0)
    .filter((o) => !o.preStart || o.originalDate <= today)
  const seen = new Set(past.map((o) => `${o.extraDue || ''}@${o.originalDate || o.date}`))
  const next = [
    ...extraDues(bill).map((x) => ({ extraDue: x.id, date: x.due, amount: x.amount })),
    ...upcomingBills([bill], today, ahead)
      .filter((o) => !(bill.paid_through && o.date <= bill.paid_through) && !isBillOccurrencePaid(o, transactions, today)),
  ].filter((o) => o.date <= plus(today, ahead) && !seen.has(`${o.extraDue || ''}@${o.date}`))
  return [...past, ...next].filter((o) => cents(o.amount) > 0).map((o) => ({
    kind: o.outstandingBalance ? 'balance' : o.extraDue ? 'extra' : 'cycle',
    extraDue: o.extraDue || null,
    due: o.originalDate || o.date,
    owed: cents(o.amount),
    partial: cents(o.partialPaid),
  })).sort((a, b) => Number(b.kind === 'balance') - Number(a.kind === 'balance') || a.due.localeCompare(b.due))
}

// Put `amount` toward `items` in order. Returns the bill fields to save, what
// was covered, and anything left over.
export function allocatePayment(bill, items, amount, on = isoDate()) {
  let left = cents(amount)
  const fields = {}
  const parts = []
  let stopped = false
  for (const item of items) {
    if (left <= 0) break
    // Cycles are tracked by "paid through", so they must be filled in order.
    if (item.kind === 'cycle' && stopped) continue
    const used = Math.min(left, item.owed)
    const full = used === item.owed
    left -= used
    parts.push({ kind: item.kind, due: item.due, amount: dollars(used), complete: full })
    if (item.kind === 'balance') {
      fields.outstanding_amount = dollars(item.owed - used)
      fields.outstanding_note = `${bill.outstanding_note || ''}\nPayment of $${dollars(used).toFixed(2)} on ${on}.`.trim().slice(-1500)
    } else if (item.kind === 'extra') {
      const list = fields.extra_dues === undefined ? bill.extra_dues || [] : fields.extra_dues || []
      const rest = list
        .map((x) => (x.id === item.extraDue ? { ...x, amount: dollars(item.owed - used) } : x))
        .filter((x) => cents(x.amount) > 0)
      fields.extra_dues = rest.length ? rest : null
    } else if (full) {
      Object.assign(fields, { paid_through: item.due, partial_paid: null, partial_for: null })
    } else {
      Object.assign(fields, { partial_paid: dollars(item.partial + used), partial_for: item.due })
      stopped = true
    }
  }
  return { fields, parts, leftover: dollars(left) }
}

const isSubscription = (bill) => /subscr|entertain|other/i.test(bill.category || '')

function planFor(bill, txn, transactions, today) {
  const others = transactions.filter((t) => t.id !== txn.id)
  const amount = cents(txn.amount)
  const usual = cents(bill.amount)
  // Already recorded by hand: same amount, right around the last paid date.
  if (bill.paid_through && Math.abs(days(bill.paid_through, txn.txn_date)) <= 10 && Math.abs(amount - usual) <= Math.max(50, usual * 0.02)) return null
  if (hasOutstandingBalance(bill, today) && txn.txn_date <= bill.outstanding_as_of) return null
  if (bill.paid_through && txn.txn_date <= bill.paid_through && !extraDues(bill).length && !hasOutstandingBalance(bill, today)) return null
  const items = owedItems(bill, others, today, bill.cadence === 'monthly' ? 31 : 14)
  if (!items.length) return null
  const late = items.filter((i) => i.due <= txn.txn_date)
  const near = (i) => Math.abs(days(i.due, txn.txn_date)) <= (bill.cadence === 'monthly' ? 15 : 7)
  // 1. Pays one owed amount exactly.
  const cycle = items.find((i) => i.kind === 'cycle')
  const exact = items.find((i) => i.owed === amount && (i.kind !== 'cycle' || i === cycle) && (i.kind === 'balance' || near(i) || i.due <= txn.txn_date))
  if (exact) return allocatePayment(bill, [exact], txn.amount, txn.txn_date)
  // 2. Something is already late: pay it down, oldest first, and carry on.
  if (late.some((i) => i.kind !== 'cycle')) return allocatePayment(bill, items, txn.amount, txn.txn_date)
  if (isSubscription(bill)) {
    // 3. A subscription whose price or tax moved a little still pays the cycle.
    if (cycle && near(cycle) && Math.abs(amount - cycle.owed) <= cycle.owed * 0.15) return allocatePayment(bill, [cycle], dollars(cycle.owed), txn.txn_date)
    return null
  }
  // 4. Rent, utilities, phone, insurance: any payment counts toward the bill.
  return allocatePayment(bill, items, txn.amount, txn.txn_date)
}

/** Payments the app can record by itself, in the order to record them. */
export function autoPaymentPlans(data, today = isoDate()) {
  const transactions = data.transactions || []
  const working = new Map((data.bills || []).filter((b) => b.active !== false).map((b) => [b.id, b]))
  const plans = []
  const posted = transactions
    .filter((t) => t.source === 'plaid' && t.pending === false && Number(t.amount) > 0 && t.txn_date <= today && days(today, t.txn_date) <= WINDOW_DAYS)
    .filter((t) => !paymentUsed(t) && !isAppleMerchant(t.merchant) && !String(t.note || '').includes(AUTO_OFF) && !t.goal_id)
    .sort((a, b) => a.txn_date.localeCompare(b.txn_date) || String(a.id).localeCompare(String(b.id)))
  for (const txn of posted) {
    let bills = [...working.values()].filter((b) => merchantMatchesBill(b.name, txn.merchant) && !String(txn.note || '').includes(`reject:${b.id}`))
    if (bills.length > 1) bills = bills.filter((b) => cents(b.amount) === cents(txn.amount))
    if (bills.length === 1) {
      const bill = working.get(bills[0].id)
      // An exact, on-time payment is already recognised without saving anything.
      const recognised = !hasOutstandingBalance(bill, today) && billOccurrences(bill, plus(txn.txn_date, -21), 50)
        .some((due) => isBillOccurrencePaid({ billId: bill.id, name: bill.name, cadence: bill.cadence, date: due, amount: Number(bill.amount), paid_through: null }, [txn], today))
      if (recognised) continue
      const plan = planFor(bill, txn, transactions, today)
      if (!plan || !plan.parts.length || plan.leftover > 0) continue
      const next = { ...bill, ...plan.fields }
      const before = paymentState(bill)
      const after = paymentState(next)
      plans.push({
        type: 'bill', txn, bill, parts: plan.parts,
        payload: {
          p_transaction_id: txn.id, p_expected_transaction: paymentSnapshot(txn),
          p_bill_id: bill.id, p_before: before, p_after: after, p_parts: plan.parts,
        },
      })
      working.set(bill.id, next)
      continue
    }
    if (bills.length) continue
    const cards = paymentMatchOptions({ ...data, bills: [] }, txn, today).filter((o) => o.kind === 'card' && cents(o.remaining) === cents(txn.amount))
    if (cards.length === 1 && !plans.some((p) => p.type === 'card' && p.option.id === cards[0].id)) {
      const o = cards[0]
      plans.push({ type: 'card', txn, option: o, payload: {
        p_transaction_id: txn.id, p_expected_transaction: paymentSnapshot(txn),
        p_target: { kind: o.kind, id: o.id, due: o.due, remaining: o.remaining, as_of: null },
      } })
    }
  }
  return plans
}

/** Record every clear match. A plan that no longer fits is skipped, never forced. */
export async function runAutoMatch(data, api, today = isoDate(), failed = new Set()) {
  let saved = 0
  const stopped = new Set()
  for (const plan of autoPaymentPlans(data, today)) {
    const key = plan.type === 'bill' ? plan.bill.id : plan.option.id
    if (stopped.has(key) || failed.has(plan.txn.id)) continue
    try {
      if (plan.type === 'bill') await api.applyAutoPayment(plan.payload)
      else await api.confirmPaymentMatch(plan.payload)
      saved++
    } catch (error) {
      stopped.add(key)
      failed.add(plan.txn.id)
      // The database does not have this yet, so nothing else will save either.
      if (error?.code === 'PGRST202') break
    }
  }
  return saved
}

/** Bills the app expected to see paid by now and has not. */
export function missedCharges(data, today = isoDate(), graceDays = 3) {
  return unpaidBills(data.bills || [], data.transactions || [], today, 0, data.goals || [])
    .filter((o) => !o.outstandingBalance && !o.extraDue && !o.preStart && !(o.partialPaid > 0))
    .filter((o) => o.originalDate && days(today, o.originalDate) >= graceDays && days(today, o.originalDate) <= 35)
    .filter((o) => {
      // A pending charge from the same place is on its way.
      const since = plus(o.originalDate, -7)
      return !(data.transactions || []).some((t) => t.pending && t.txn_date >= since && merchantMatchesBill(o.name, t.merchant))
    })
    .map((o) => ({ billId: o.billId, name: o.name, due: o.originalDate, amount: o.amount, key: `${o.billId}@${o.originalDate}` }))
}

