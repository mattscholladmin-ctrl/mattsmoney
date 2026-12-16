import assert from 'node:assert/strict'
import test from 'node:test'
import { computePaycheckPlan } from './paycheck-plan.js'

/** @param {boolean} smooth @param {string} todayIso @returns {any} */
const plan = (smooth, todayIso) => computePaycheckPlan({
  todayIso,
  data: {
    accounts: [], goals: [], debts: [], budgets: [],
    income: [{ id: 'i', name: 'Job', amount: 1691.55, cadence: 'biweekly', anchor_date: '2026-12-17', confirmed: true }],
    bills: [{ id: 'rent', name: 'Rent', amount: 1662, cadence: 'monthly', due_day: 1, smooth, smooth_since: '2026-12-01' }],
    transactions: [
      { id: 'r', txn_date: '2026-12-01', merchant: 'Rent', amount: 1662 },
      { id: 'p0', txn_date: '2026-12-03', merchant: 'Job', amount: -1691.55, income_source: 'Job' },
      { id: 'p1', txn_date: '2026-12-17', merchant: 'Job', amount: -1691.55, income_source: 'Job' },
    ],
  },
})

test('"Save each paycheck" bills build up a hold before the due date', () => {
  assert.equal(plan(false, '2026-12-18').info.billSaving, 0)
  const early = plan(true, '2026-12-05')
  const later = plan(true, '2026-12-18')
  // Rent due Jan 1 is saved from the last 2 paychecks before it (Dec 17, Dec 31),
  // half each. The Dec 3 check isn't one of them, so nothing is held on Dec 5.
  assert.equal(early.info.billSaving, 0)
  assert.equal(later.info.billSaving, 831)
  assert.ok(later.info.billSaving < 1662)
  assert.equal(later.safeToSpend, -later.info.billSaving)
})

test('a saved-for bill due before the next payday is held once, in full', () => {
  const p = plan(true, '2026-12-31')
  assert.equal(p.info.billSaving, 0)
  assert.equal(p.info.billsBeforePay, 1662)
  assert.equal(p.safeToSpend, -1662)
})
