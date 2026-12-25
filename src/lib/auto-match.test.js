// @ts-nocheck
import test from 'node:test'
import assert from 'node:assert/strict'
import { autoPaymentPlans, missedCharges, runAutoMatch } from './auto-match.js'
import { countsAsSpendable, unpaidBills, billOccurrences, applyBillPayment } from './budget.js'
import { billFields } from './bill-write.js'

const today = '2026-06-25'
let n = 0
const txn = (merchant, amount, txn_date, extra = {}) => ({ id: `t${++n}`, merchant, amount, txn_date, pending: false, source: 'plaid', note: null, ...extra })
const phone = { id: 'phone', name: 'Acme Wireless', amount: 200, category: 'Bills', cadence: 'monthly', due_day: 1, active: true,
  outstanding_amount: 400, outstanding_through: '2026-06-01', outstanding_due_date: '2026-05-01', outstanding_as_of: '2026-06-15', outstanding_note: 'statement', outstanding_estimated: false }
const power = { id: 'power', name: 'Mesa Electric', amount: 90, category: 'Bills', cadence: 'biweekly', start_date: '2026-06-03', due_day: 1, paid_through: '2026-06-03', active: true }
const tv = { id: 'tv', name: 'Streamly', amount: 10, category: 'Subscriptions', cadence: 'monthly', due_day: 20, paid_through: '2026-05-20', active: true }

test('two part payments come off a late balance, oldest first', () => {
  const plans = autoPaymentPlans({ bills: [phone], transactions: [txn('Acme Wireless', 107.26, '2026-06-21'), txn('Acme Wireless', 160, '2026-06-21')] }, today)
  assert.deepEqual(plans.map((p) => p.payload.p_after.outstanding_amount), [292.74, 132.74])
  assert.deepEqual(plans[1].payload.p_before, plans[0].payload.p_after)
})
test('a payment already inside the statement balance is left alone', () => {
  assert.equal(autoPaymentPlans({ bills: [phone], transactions: [txn('Acme Wireless', 50, '2026-06-14')] }, today).length, 0)
})
test('prepaid top-ups of any size fill the current cycle then carry to the next', () => {
  const plans = autoPaymentPlans({ bills: [power], transactions: [txn('Mesa Electric Assn', 30, '2026-06-15'), txn('Mesa Electric Assn', 75, '2026-06-20')] }, today)
  assert.equal(plans[0].payload.p_after.partial_paid, 30)
  assert.deepEqual([plans[1].payload.p_after.paid_through, plans[1].payload.p_after.partial_paid, plans[1].payload.p_after.partial_for], ['2026-06-17', 15, '2026-07-01'])
})
test('subscriptions accept a small price change but never an unrelated purchase', () => {
  assert.equal(autoPaymentPlans({ bills: [tv], transactions: [txn('Streamly', 10.8, '2026-06-20')] }, today)[0].payload.p_after.paid_through, '2026-06-20')
  assert.equal(autoPaymentPlans({ bills: [tv], transactions: [txn('Streamly', 3.99, '2026-06-20')] }, today).length, 0)
})
test('pending, one-off, undone and hand-recorded payments are never matched', () => {
  const paid = { ...power, category: 'Bills', cadence: 'monthly', due_day: 18, start_date: null, paid_through: '2026-06-18' }
  const transactions = [txn('Mesa Electric', 20, '2026-06-20', { pending: true }), txn('Mesa Electric', 20, '2026-06-20', { note: 'payment-review:one-off' }),
    txn('Mesa Electric', 20, '2026-06-20', { note: 'auto-match:off' }), txn('Mesa Electric', 90, '2026-06-19')]
  assert.equal(autoPaymentPlans({ bills: [paid], transactions }, today).length, 0)
})
test('two bills from the same place are not guessed between', () => {
  const bills = [power, { ...power, id: 'power2', amount: 40 }]
  assert.equal(autoPaymentPlans({ bills, transactions: [txn('Mesa Electric', 25, '2026-06-20')] }, today).length, 0)
})
test('a failed save stops that bill and keeps the rest', async () => {
  const seen = []
  const api = { applyAutoPayment: async (p) => { seen.push(p.p_bill_id); if (p.p_bill_id === 'phone') throw new Error('changed') } }
  const saved = await runAutoMatch({ bills: [phone, power], transactions: [txn('Acme Wireless', 10, '2026-06-20'), txn('Acme Wireless', 11, '2026-06-21'), txn('Mesa Electric', 12, '2026-06-22')] }, api, today)
  assert.equal(saved, 1)
  assert.deepEqual(seen, ['phone', 'power'])
})
test('extra due dates are owed on their own dates and can be paid exactly', () => {
  const bill = { ...tv, id: 'plan', name: 'Acme Wireless', category: 'Bills', due_day: 1, paid_through: '2026-06-01', extra_dues: [{ id: 'a', due: '2026-06-24', amount: 35 }, { id: 'b', due: '2026-07-14', amount: 260 }] }
  const owed = unpaidBills([bill], [], today, 30)
  assert.deepEqual(owed.map((o) => [o.originalDate || o.date, o.amount]), [['2026-06-24', 35], ['2026-07-01', 10], ['2026-07-14', 260]])
  const [plan] = autoPaymentPlans({ bills: [bill], transactions: [txn('Acme Wireless', 35, '2026-06-24')] }, today)
  assert.deepEqual(plan.payload.p_after.extra_dues, [bill.extra_dues[1]])
  assert.equal(applyBillPayment(bill, [], today).fields.paid_through, '2026-07-01')
})
test('an ended subscription stops after its end date', () => {
  assert.deepEqual(billOccurrences({ ...tv, end_date: '2026-07-20' }, today, 90), ['2026-07-20'])
  assert.equal(unpaidBills([{ ...tv, paid_through: '2026-06-20', end_date: '2026-06-22' }], [], today, 90).length, 0)
})
test('bill fields check end dates and extra due dates', () => {
  assert.equal(billFields({ end_date: '' }).end_date, null)
  assert.throws(() => billFields({ end_date: '2026-02-31' }))
  assert.equal(billFields({ extra_dues: [{ due: '2026-07-01', amount: '12.50' }] }).extra_dues[0].amount, 12.5)
  assert.throws(() => billFields({ extra_dues: [{ due: '2026-07-01', amount: 0 }] }))
  assert.equal(billFields({ extra_dues: [] }).extra_dues, null)
})
test('a charge that never came through is reported after three days', () => {
  const data = { bills: [tv], transactions: [] }
  assert.equal(missedCharges(data, '2026-06-22').length, 0)
  assert.equal(missedCharges(data, today)[0].name, 'Streamly')
  assert.equal(missedCharges({ bills: [tv], transactions: [txn('Streamly', 10, '2026-06-24', { pending: true })] }, today).length, 0)
  assert.equal(missedCharges({ bills: [tv], transactions: [txn('Streamly', 10, '2026-06-20')] }, today).length, 0)
})
test('savings counts unless it is switched off', () => {
  assert.equal(countsAsSpendable({ kind: 'savings' }), true)
  assert.equal(countsAsSpendable({ kind: 'savings', include_in_spendable: false }), false)
})
