// @ts-nocheck
// Sorts purchases without asking: a clean category for every charge, and a
// Needs / Wants / Savings bucket when it is clear. Stores that sell everything
// (Walmart, Amazon, dollar stores) are left for Review.
import { needsCategory, normalizeMerchant } from './budget.js'

const MIXED = /\b(walmart|wal mart|wm superc|target|amazon|amzn|dollar general|dollar tree|family dollar|family do|costco|big r|ebay|etsy)\b/
const PLACES = [
  ['Transfers', /^(to|from) (checking|savings)\b|\b(venmo|zelle|cash app)\b/],
  ['Debt Payments', /\b(capital one|self lender|credit card payment|loan payment|capitalone)\b/],
  ['Transportation', /\b(shell|chevron|exxon|conoco?|phillips|sinclair|maverik|circle k|valero|texaco|speedway|loaf n jug|stop n save|grab (and )?go|love s|altitude|shavano truck|quick stop|fuel|parking|o reilly|autozone|napa auto|jiffy|car wash|bp)\b/],
  ['Groceries', /\b(safeway|king soopers|city market|wholefds|whole foods|trader joe|natural grocers|sprouts|kroger|aldi|lagrees|grocery|grocer)\b/],
  ['Utilities & Bills', /\b(electric|verizon|starlink|comcast|xfinity|centurylink|internet|water dept|propane|geico|progressive|allstate|state farm)\b/],
  ['Health', /\b(pharmacy|cvs|walgreens|dental|clinic|medical|hospital)\b/],
  ['Pets', /\b(petsmart|petco|chewy|veterin\w*|vet|woofz|club pet)\b/],
  ['Travel', /\b(airlines?|air lines|airbnb|hotel|motel|expedia)\b/],
  ['Subscription', /\b(netflix|spotify|hulu|disney|youtube|icloud|paramount|audible|chatgpt|openai|google|apple com bill|bumble|hinge|netlify|intuit|arlo|prime video|ground news|sundance)\b/],
  ['Fees', /\b(municipal court|overdraft|atm fee|service fee)\b/],
  ['Housing', /\b(storage|rent|mortgage)\b/],
  ['Dining Out', /^tst\b|\b(mcdonald s|starbucks|taco|chipotle|subway|pizz\w*|pies|burger|wendy s|dunkin|domino s|cafe|coffee|coff|chai|restaurant|grill|diner|deli|brew\w*|taver\w*|saloo?n?|sonic|kfc|panera|sushi|bbq|bakery|baking|soupz|szechuan|chicken|liqu\w*|x room|villa grove trade)\b/],
]
// The bank's own label, used only when the store name says nothing.
const BANK = {
  FOOD_AND_DRINK: 'Dining Out', GROCERIES: 'Groceries', TRANSPORTATION: 'Transportation', TRAVEL: 'Travel',
  RENT_AND_UTILITIES: 'Utilities & Bills', MEDICAL: 'Health', PERSONAL_CARE: 'Health', ENTERTAINMENT: 'Entertainment',
  HOME_IMPROVEMENT: 'Shopping', GENERAL_MERCHANDISE: 'Shopping', LOAN_PAYMENTS: 'Debt Payments', BANK_FEES: 'Fees',
  TRANSFER_OUT: 'Transfers', TRANSFER_IN: 'Transfers', INCOME: 'Income', GOVERNMENT_AND_NON_PROFIT: 'Fees',
}
const BUCKET = {
  Housing: 'needs', Transportation: 'needs', Groceries: 'needs', 'Utilities & Bills': 'needs', Health: 'needs', Pets: 'needs',
  'Debt Payments': 'needs', Fees: 'needs', 'Dining Out': 'wants', Entertainment: 'wants', Subscription: 'wants', Travel: 'wants',
  'Savings & Investing': 'savings',
}
const PURPOSE = /purpose:(needs|wants|savings)/i

/** Best category for a charge the person has not categorized, or null. */
export function autoCategoryName(t) {
  const name = normalizeMerchant(t.merchant)
  if (MIXED.test(name) && !/\bprime video\b/.test(name)) return 'Shopping'
  return PLACES.find(([, words]) => words.test(name))?.[0] || BANK[String(t.category || '').toUpperCase()] || null
}

const mostUsed = (counts) => Object.entries(counts || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || null

/** @returns {(t:any)=>{category:string|null,purpose:string|null}} */
export function buildSorter(transactions = []) {
  const categories = {}
  const purposes = {}
  for (const t of transactions) {
    const name = normalizeMerchant(t.merchant)
    if (!name) continue
    if (!needsCategory(t.category)) (categories[name] ||= {})[t.category] = (categories[name]?.[t.category] || 0) + 1
    const chosen = String(t.note || '').match(PURPOSE)?.[1]?.toLowerCase()
    if (chosen) (purposes[name] ||= {})[chosen] = (purposes[name]?.[chosen] || 0) + 1
  }
  return (t) => {
    const name = normalizeMerchant(t.merchant)
    const category = needsCategory(t.category) ? mostUsed(categories[name]) || autoCategoryName(t) : null
    const purpose = mostUsed(purposes[name]) || (MIXED.test(name) ? null : BUCKET[category || ''] || null)
    return { category, purpose }
  }
}
export const bucketFor = (category) => BUCKET[category] || null
