// @ts-nocheck
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unpaidBills } from './budget.js'
import { catchUpSchedule, validateCatchUpPlan, validatePlanPayment } from './card-catch-up.js'

const bill = (extra = {}) => ({ id: 'b1', name: 'Starlink', amount: 127.3, cadence: 'monthly', due_day: 28, category: 'Bills', active: true, ...extra })

test('every missed cycle after paid_through stays owed', () => {
  const items = unpaidBills([bill({ paid_through: '2026-09-28' })], [], '2026-12-16', 30)
  const overdue = items.filter((i) => i.overdue).map((i) => i.originalDate)
  assert.deepEqual(overdue, ['2026-10-28', '2026-11-28'])
  assert.equal(items.filter((i) => i.overdue).reduce((n, i) => n + i.amount, 0), 254.6)
})

test('a paid cycle (matching transaction) is not counted', () => {
  const tx = [{ txn_date: '2026-10-28', amount: 127.3, merchant: 'Starlink' }]
  const items = unpaidBills([bill({ paid_through: '2026-09-28' })], tx, '2026-12-16', 30)
  assert.deepEqual(items.filter((i) => i.overdue).map((i) => i.originalDate), ['2026-11-28'])
})

test('bills with no paid_through or start date keep only the latest cycle', () => {
  const items = unpaidBills([bill()], [], '2026-12-16', 30)
  assert.deepEqual(items.filter((i) => i.overdue).map((i) => i.originalDate), ['2026-11-28'])
})

test('missed cycles do not fall off after 40 days', () => {
  const items = unpaidBills([bill({ paid_through: '2026-08-28' })], [], '2026-12-16', 30)
  assert.equal(items.filter((i) => i.overdue).length, 3)
})

const card = (plan) => ({ id: 'd1', name: 'QuicksilverOne', kind: 'card', min_payment: 25, due_day: 1, catch_up_plan: plan })

test('uneven catch-up amounts are used per payment', () => {
  const plan = { amount: 110, first_due: '2026-12-01', count: 3, source: 'email', amounts: [110, 143, 110] }
  const s = catchUpSchedule(card(plan), '2026-12-16', [], 60)
  assert.deepEqual(s.installments.map((i) => i.amount), [110, 143, 110])
  const owedByJan1 = s.items.filter((i) => i.temporary && i.originalDate <= '2027-01-01').reduce((n, i) => n + i.amount, 0)
  assert.equal(owedByJan1, 253)
  assert.throws(() => validateCatchUpPlan({ ...plan, amounts: [110, 143] }))
  assert.throws(() => validatePlanPayment(card(plan), '2027-01-01', 150, []))
  validatePlanPayment(card(plan), '2027-01-01', 143, [])
})

test('missed regular card payments after a plan all stay owed', () => {
  const plan = { amount: 89, first_due: '2026-09-16', count: 1, source: 'email' }
  const s = catchUpSchedule({ ...card(plan), due_day: 16 }, '2026-12-20', [{ debt_id: 'd1', paid_on: '2026-09-16', amount: 89, note: 'catch-up:2026-09-16' }], 10)
  const regular = s.items.filter((i) => !i.temporary).map((i) => i.originalDate)
  assert.deepEqual(regular, ['2026-10-16', '2026-11-16', '2026-12-16'])
})

import { applyBillPayment } from './budget.js'

test('a payment goes to the oldest missed cycle first, extra carries forward', () => {
  const b = bill({ paid_through: '2026-09-28' }) // Oct 28 + Nov 28 owed
  assert.deepEqual(applyBillPayment(b, [], '2026-12-16', 200).fields, { paid_through: '2026-10-28', partial_paid: 72.7, partial_for: '2026-11-28' })
})

test('paying the full past due clears every missed cycle', () => {
  const b = bill({ paid_through: '2026-09-28' })
  const r = applyBillPayment(b, [], '2026-12-16', 254.6)
  assert.deepEqual(r.fields, { paid_through: '2026-11-28', partial_paid: null, partial_for: null })
  assert.equal(r.leftover, 0)
})

test('half a payment is kept as a partial on that cycle', () => {
  const b = bill({ paid_through: '2026-10-28' })
  assert.deepEqual(applyBillPayment(b, [], '2026-12-16', 50).fields, { partial_paid: 50, partial_for: '2026-11-28' })
  const after = { ...b, partial_paid: 50, partial_for: '2026-11-28' }
  const owed = unpaidBills([after], [], '2026-12-16', 0).filter((i) => i.overdue)
  assert.equal(owed[0].amount, 77.3)
  assert.deepEqual(applyBillPayment(after, [], '2026-12-16', 77.3).fields, { paid_through: '2026-11-28', partial_paid: null, partial_for: null })
})

test('Mark paid with no amount pays the oldest cycle only', () => {
  const b = bill({ paid_through: '2026-09-28' })
  assert.deepEqual(applyBillPayment(b, [], '2026-12-16').fields, { paid_through: '2026-10-28', partial_paid: null, partial_for: null })
})

import { debtPaidThrough } from './budget.js'
test('a recorded loan payment covers that month', () => {
  const loan = { id: 'L', name: 'Personal Loan', kind: 'loan', min_payment: 750, pay_frequency: 'monthly', next_payment_date: '2026-11-01', start_date: '2026-11-01' }
  assert.equal(debtPaidThrough(loan, [{ debt_id: 'L', paid_on: '2026-12-09', amount: 750 }], '2026-12-16'), '2026-12-01')
  assert.equal(debtPaidThrough(loan, [], '2026-12-16'), null)
})
