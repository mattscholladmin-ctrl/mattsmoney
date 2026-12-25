// @ts-nocheck
import test from 'node:test'
import assert from 'node:assert/strict'
import { autoCategoryName, buildSorter } from './auto-sort.js'
import { decorateTxns } from './dw-product.js'

test('store names beat the bank label', () => {
  const cases = { 'TST THE GOLD PAN SALOO': 'Dining Out', 'STOP N SAVE 17 LEADVILLE': 'Transportation', 'WHOLEFDS FCO #10470': 'Groceries', 'CAPITAL ONE ONLINE PMT': 'Debt Payments', "McDonald's": 'Dining Out', 'To Checking • 2418': 'Transfers', 'Frontier Airlines': 'Travel' }
  for (const [merchant, want] of Object.entries(cases)) assert.equal(autoCategoryName({ merchant, category: 'Other' }), want, merchant)
  assert.equal(autoCategoryName({ merchant: 'Copper Cafe', category: 'TRANSPORTATION' }), 'Dining Out')
  assert.equal(autoCategoryName({ merchant: 'Zzyzx', category: 'Other' }), null)
})
test('mixed stores wait for review until a choice was made there', () => {
  const walmart = { id: '1', merchant: 'Walmart', amount: 60, txn_date: '2026-06-01', category: 'GENERAL_MERCHANDISE' }
  assert.equal(buildSorter([])(walmart).purpose, null)
  assert.equal(buildSorter([{ merchant: 'Walmart', note: 'purpose:needs' }])(walmart).purpose, 'needs')
})
test('a choice the person made always wins', () => {
  const rows = decorateTxns([
    { id: '1', merchant: 'Safeway', amount: 5, category: 'Pets', note: 'purpose:wants' },
    { id: '2', merchant: 'Blue Cafe', amount: 5, category: 'FOOD_AND_DRINK' },
    { id: '3', merchant: 'Blue Cafe', amount: 5, category: 'FOOD_AND_DRINK', note: 'purpose:unreviewed' },
  ], {})
  assert.deepEqual(rows.map((r) => [r.category, r.purpose, !!r.autoSorted]), [['Pets', 'wants', false], ['Dining Out', 'wants', true], ['Dining Out', 'unreviewed', false]])
})
