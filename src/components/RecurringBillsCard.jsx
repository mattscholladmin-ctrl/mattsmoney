// @ts-nocheck
import { useEffect, useMemo, useRef, useState } from 'react'
import { billFields, billSnapshot } from '../lib/bill-write.js'
import { money, isoDate } from '../lib/format'
import { addBill, updateBill, deleteBill } from '../lib/api'
import { detectRecurring, billSavePlan, billOccurrences, saveChecksFor, MAX_SAVE_CHECKS } from '../lib/budget'
import BillBalanceFields, {initialBalance} from './BillBalanceFields.jsx'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const scheduleLabel = (b) =>
  b.cadence === 'biweekly' ? `every 2 weeks · from ${b.start_date || '—'}` : b.cadence === 'weekly' ? `weekly · ${WEEKDAYS[Number(b.due_day)] || '—'}` : `monthly · day ${b.due_day}`

// The full recurring-bills hub (lives on Insights): every tracked bill, editable
// in place, plus charges the app has spotted that you can confirm or dismiss.
// `embedded` drops the card chrome + duplicate heading when this is rendered
// inside a modal (the Dashboard's bills tile opens it that way), so it doesn't
// read as a card floating inside another card.
export default function RecurringBillsCard({ bills = [], transactions = [], incomes = null, ppy = 26, onChanged, embedded = false, board = false }) {
  const [showAdd, setShowAdd] = useState(false)
  const [addingKey, setAddingKey] = useState(null)
  const detectedWrite = useRef(false)
  const [hubError,setHubError]=useState('')
  const [dismissed, setDismissed] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('budget.dismissedRecurring') || '[]')
    } catch {
      return []
    }
  })

  const detected = useMemo(
    () =>
      detectRecurring(transactions, bills).filter(
        (d) => !(dismissed.includes(d.key) || dismissed.includes(d.merchant))
      ),
    [transactions, bills, dismissed]
  )
  const sorted = useMemo(
    () => [...bills].sort((a, b) => Number(a.active === false) - Number(b.active === false) || Number(b.amount || 0) - Number(a.amount || 0)),
    [bills]
  )

  function dismissDetected(key) {
    setDismissed((x) => {
      const next = [...x, key]
      try {
        localStorage.setItem('budget.dismissedRecurring', JSON.stringify(next))
      } catch {
        /* private mode — session only */
      }
      return next
    })
  }
  async function addDetectedAsBill(d) {
    if (detectedWrite.current) return
    detectedWrite.current = true
    setAddingKey(d.merchant);setHubError('')
    try {
      await addBill({ name: d.merchant, amount: d.amount, category: d.category || 'Bills', cadence: d.cadence, due_day: d.due_day })
      await onChanged()
    } catch (err) {
      setHubError(err.message || 'Could not add this bill. Try again.')
    } finally {
      detectedWrite.current = false
      setAddingKey(null)
    }
  }

  return (
    <section className={embedded ? '' : 'rounded-2xl bg-white p-5 shadow'}>
      <div className="flex items-center justify-between mb-1">
        {embedded ? <span /> : <h2 className="font-semibold text-slate-800">Recurring bills</h2>}
        <button onClick={() => setShowAdd((s) => !s)} className="text-sm text-emerald-700 font-medium">
          {showAdd ? 'Close' : '+ Add'}
        </button>
      </div>
      <p className="text-xs text-slate-400 mb-3">
        Every bill you track — edit the amount, change the schedule, or delete. These are what reduce
        your Safe to Spend.
      </p>

      {hubError && <p role="alert" className="text-sm text-red-600">{hubError}</p>}
      {showAdd && <AddBillForm onChanged={onChanged} onDone={() => setShowAdd(false)} />}

      {sorted.length === 0 ? (
        <p className="text-sm text-slate-400">No bills yet — tap + Add to track one.</p>
      ) : (
        <ul className={board ? 'dw-bill-board' : 'divide-y divide-slate-100'}>
          {sorted.map((b) => (
            <BillRow key={b.id} bill={b} ppy={ppy} incomes={incomes} transactions={transactions} onChanged={onChanged} />
          ))}
        </ul>
      )}

      {detected.length > 0 && (
        <>
          <p className="mt-5 mb-1 text-[0.7rem] font-semibold tracking-wide text-slate-500">
            SPOTTED — NOT TRACKED YET
          </p>
          <p className="text-xs text-slate-400 mb-2">
            Charges the app noticed repeating. Confirm the real ones, dismiss the rest.
          </p>
          <ul className="rounded-xl bg-amber-50 border border-amber-200 divide-y divide-amber-100">
            {detected.map((d) => (
              <li key={d.merchant} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm text-slate-700 truncate">{d.merchant}</p>
                  <p className="text-xs text-slate-400">
                    {money(d.amount)} · {d.cadence === 'weekly' ? 'weekly' : 'monthly'} · seen {d.count}×
                  </p>
                </div>
                <span className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => addDetectedAsBill(d)}
                    disabled={addingKey === d.merchant}
                    className="text-xs bg-emerald-700 text-white font-medium rounded-md px-2.5 py-1 disabled:opacity-50"
                  >
                    {addingKey === d.merchant ? 'Adding…' : 'Add as bill'}
                  </button>
                  <button
                    onClick={() => dismissDetected(d.key || d.merchant)}
                    className="text-slate-400 hover:text-red-500 px-1"
                    aria-label="Dismiss"
                  >
                    ✕
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

// Shared field styles — every flex child gets min-w-0 so nothing overflows.
const inputCls = 'min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-base'

function ScheduleFields({ cadence, setCadence, dueDay, setDueDay }) {
  return (
    <div className="flex gap-2">
      <select
        aria-label="Bill schedule"
        value={cadence}
        onChange={(e) => {
          setCadence(e.target.value)
          setDueDay(e.target.value === 'weekly' ? '4' : '1')
        }}
        className={`${inputCls} bg-white`}
      >
        <option value="monthly">Monthly</option>
        <option value="weekly">Weekly</option>
        <option value="biweekly">Every two weeks</option>
      </select>
      {cadence === 'biweekly' ? null : cadence === 'monthly' ? (
        <select value={dueDay} onChange={(e) => setDueDay(e.target.value)} className={`${inputCls} bg-white`}>
          {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
            <option key={d} value={d}>Day {d}</option>
          ))}
        </select>
      ) : (
        <select value={dueDay} onChange={(e) => setDueDay(e.target.value)} className={`${inputCls} bg-white`}>
          {WEEKDAYS.map((d, i) => (
            <option key={i} value={i}>{d}</option>
          ))}
        </select>
      )}
    </div>
  )
}

function AddBillForm({ onChanged, onDone }) {
  const inFlight = useRef(false)
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [category, setCategory] = useState('Bills')
  const [cadence, setCadence] = useState('monthly')
  const [dueDay, setDueDay] = useState('1')
  const [startDate, setStartDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function add(e) {
    e.preventDefault()
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await addBill({ name: name.trim(), amount: billFields({amount}).amount, category: category.trim() || 'Bills', cadence, due_day: Number(dueDay), start_date: startDate || null })
      await onChanged()
      onDone()
    } catch (err) {
      setError(err.message)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <form onSubmit={add} className="space-y-2 mb-4 rounded-xl bg-slate-50 border border-slate-200 p-3">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Bill name (e.g. Verizon)"
        required
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base"
      />
      <div className="flex gap-2">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" type="number" step="0.01" inputMode="decimal" required className={inputCls} />
        <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Category" className={inputCls} />
      </div>
      <ScheduleFields cadence={cadence} setCadence={setCadence} dueDay={dueDay} setDueDay={setDueDay} />
      <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputCls} title="First due date" aria-label="First due date" required={cadence === 'biweekly'} />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button type="submit" disabled={busy} className="w-full bg-emerald-700 text-white font-semibold rounded-lg px-4 py-2">
        {busy ? 'Saving…' : 'Add bill'}
      </button>
    </form>
  )
}

function BillRow({ bill, ppy = 26, incomes = null, transactions = [], onChanged }) {
  const [balanceEnabled,setBalanceEnabled]=useState(bill.outstanding_amount != null)
  const [balance,setBalance]=useState(()=>initialBalance(bill))
  const [editing, setEditing] = useState(false)
  // What a "Save each paycheck" bill really takes from each check: an even share
  // from the last N paychecks before its next due date (same math as Safe to Spend).
  const savePlan = useMemo(() => {
    if (!bill.smooth || !Array.isArray(incomes)) return null
    const today = isoDate()
    const dueIso = billOccurrences(bill, today, 400)[0]
    if (!dueIso) return null
    const plan = billSavePlan(bill, incomes, { dueIso, cap: Number(bill.amount || 0), today, transactions })
    return plan.paydays.length ? { ...plan, dueIso } : null
  }, [bill, incomes, transactions])
  const perPaycheck = savePlan ? savePlan.slice : ((Number(bill.amount) || 0) * (bill.cadence === 'weekly' ? 52 : bill.cadence === 'biweekly' ? 26 : 12)) / ppy
  const shortDate = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const smoothLabel = savePlan
    ? `Saving ${money(perPaycheck)} from each of ${savePlan.paydays.length === 1 ? 'the paycheck' : `the ${savePlan.paydays.length} paychecks`} before ${shortDate(savePlan.dueIso)}`
    : `Saving ${money(perPaycheck)} from each paycheck`
  const [name, setName] = useState(bill.name)
  const [category, setCategory] = useState(bill.category || 'Bills')
  const [cadence, setCadence] = useState(bill.cadence)
  const [dueDay, setDueDay] = useState(String(bill.due_day))
  const [startDate, setStartDate] = useState(bill.start_date || '')
  const [endDate, setEndDate] = useState(bill.end_date || '')
  const [dues, setDues] = useState(() => bill.extra_dues || [])
  const [busy, setBusy] = useState(false)
  const [amtDraft, setAmtDraft] = useState(String(bill.amount))

  const [error, setError] = useState('')
  const base = useRef(billSnapshot(bill))
  const dirty = useRef(false)
  const inFlight = useRef(false)
  useEffect(() => {
    if (dirty.current || editing || inFlight.current) return
    base.current = billSnapshot(bill)
    setAmtDraft(String(bill.amount))
    setName(bill.name); setCategory(bill.category || 'Bills')
    setCadence(bill.cadence); setDueDay(String(bill.due_day)); setStartDate(bill.start_date || '')
  }, [bill, editing])
  async function perform(write, after) {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError('')
    try {
      await write()
      dirty.current = false
      after?.()
      await onChanged()
    } catch (err) {
      setError(err.message || 'Could not save. Your edit is still here. Try again.')
    } finally { inFlight.current = false; setBusy(false) }
  }
  function setSaveChecks(n) {
    return perform(() => updateBill(bill.id, billFields({ save_checks: n }), billSnapshot(bill)))
  }
  function toggleSmooth() {
    return perform(() => updateBill(bill.id, {smooth: !bill.smooth, smooth_since: !bill.smooth ? isoDate() : null}, billSnapshot(bill)))
  }
  function toggleActive() {
    return perform(() => updateBill(bill.id, {active: bill.active === false}, billSnapshot(bill)))
  }
  function saveAmount(v) {
    return perform(() => updateBill(bill.id, billFields({amount:v}), base.current))
  }
  function saveEdit(e) {
    e.preventDefault()
    return perform(() => updateBill(bill.id, {name:name.trim(), category:category.trim() || 'Bills', cadence, due_day:Number(dueDay), start_date:startDate || null, ...('end_date' in bill ? {end_date:endDate || null, extra_dues:dues} : {}), ...(balanceEnabled ? balance : {})}, base.current), () => setEditing(false))
  }
  function remove() {
    if (!window.confirm(`Delete ${bill.name}? This removes the tracked bill.`)) return
    return perform(() => deleteBill(bill.id, billSnapshot(bill)))
  }
  function beginEdit() { base.current=billSnapshot(bill); setName(bill.name);setCategory(bill.category || 'Bills');setCadence(bill.cadence);setDueDay(String(bill.due_day));setStartDate(bill.start_date || '');setEndDate(bill.end_date || '');setDues(bill.extra_dues || []);setBalance(initialBalance(bill));setBalanceEnabled(bill.outstanding_amount!=null);setError(''); setEditing(true) }
  function cancelEdit() { dirty.current=false; setError(''); setEditing(false) }

  if (editing) {
    return (
      <li className="py-3">
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <form onSubmit={saveEdit} className="space-y-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Bill name" required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base" />
          <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Category" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base" />
          <ScheduleFields cadence={cadence} setCadence={setCadence} dueDay={dueDay} setDueDay={setDueDay} />
          <label className="block"><input type="checkbox" checked={balanceEnabled} disabled={bill.outstanding_amount != null} onChange={e=>setBalanceEnabled(e.target.checked)}/> Track an outstanding balance separately</label>
          {balanceEnabled && <BillBalanceFields value={balance} onChange={setBalance}/>}
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base" title="First due date" aria-label="First due date" required={cadence === 'biweekly'} />
          {'end_date' in bill && <>
            <label className="block text-sm">Ends on, if canceled
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base" />
            </label>
            <fieldset className="dw-extra-dues">
              <legend className="text-sm">Extra due dates, on top of the schedule</legend>
              {dues.map((d, i) => (
                <div key={d.id || i} className="flex gap-2">
                  <input type="date" aria-label={`Extra due date ${i + 1}`} required value={d.due} onChange={(e) => setDues(dues.map((x, n) => (n === i ? { ...x, due: e.target.value } : x)))} className={inputCls} />
                  <input type="number" step="0.01" min="0.01" inputMode="decimal" placeholder="Amount" aria-label={`Extra amount ${i + 1}`} required value={d.amount} onChange={(e) => setDues(dues.map((x, n) => (n === i ? { ...x, amount: e.target.value } : x)))} className={inputCls} />
                  <button type="button" aria-label={`Remove extra due date ${i + 1}`} onClick={() => setDues(dues.filter((_, n) => n !== i))}>✕</button>
                </div>
              ))}
              <button type="button" className="dw-link" onClick={() => setDues([...dues, { id: crypto.randomUUID().slice(0, 8), due: '', amount: '' }])}>+ Add a due date</button>
            </fieldset>
          </>}
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="flex-1 bg-emerald-700 text-white font-semibold rounded-lg px-4 py-2">
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button type="button" onClick={cancelEdit} disabled={busy} className="flex-1 border border-slate-300 text-slate-600 rounded-lg px-4 py-2">
              Cancel
            </button>
          </div>
        </form>
      </li>
    )
  }

  return (
    <li className={bill.active === false ? 'dw-bill-row dw-bill-off' : 'dw-bill-row'}>
      {error && <p role="alert" className="dw-bill-error">{error} <button type="button" onClick={() => {dirty.current=false; setEditing(false); setError(''); onChanged()}}>Reload latest bill and discard this edit</button></p>}
      <div className="dw-bill-copy">
        <b>{bill.name}</b>
        <span>{scheduleLabel(bill)}</span>
        {bill.active === false && <span className="dw-bill-off-note">Off · not counted in Safe to Spend</span>}
        {bill.end_date && <span>{bill.end_date < isoDate() ? 'Ended' : 'Ends'} {shortDate(bill.end_date)}</span>}
        {(bill.extra_dues || []).map((d) => <span key={d.id}>{money(d.amount)} also due {shortDate(d.due)}</span>)}
        {bill.outstanding_amount != null && <span>{money(bill.outstanding_amount)} outstanding · {bill.outstanding_estimated ? 'calculated' : 'confirmed'} as of {bill.outstanding_as_of}</span>}
        <button
          type="button"
          onClick={toggleSmooth}
          disabled={busy}
          aria-label={`Set aside each paycheck for ${bill.name}`}
          aria-pressed={!!bill.smooth}
          className={bill.smooth ? 'on' : ''}
          title="Set aside a share of this out of every paycheck instead of it hitting all at once"
        >
          {bill.smooth ? smoothLabel : 'Save each paycheck'}
        </button>
        {bill.smooth && 'save_checks' in bill && (
          <label className="dw-bill-checks">
            <span>Split across</span>
            <select
              value={saveChecksFor(bill)}
              disabled={busy}
              aria-label={`Paychecks to save ${bill.name} from`}
              onChange={(e) => setSaveChecks(Number(e.target.value))}
            >
              {Array.from({ length: MAX_SAVE_CHECKS }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>{n === 1 ? '1 paycheck' : `${n} paychecks`}</option>
              ))}
            </select>
            <span>before it's due</span>
          </label>
        )}
      </div>
      <div className="dw-bill-side">
        <span className="dw-bill-amt">
          <span>$</span>
          <input
            type="number"
            step="0.01"
            inputMode="decimal"
            value={amtDraft}
            onChange={(e) => { if (!dirty.current) base.current=billSnapshot(bill); dirty.current=true; setAmtDraft(e.target.value) }}
            disabled={busy}
            title="Change the amount, then Save"
          />
          {Number(amtDraft) !== Number(bill.amount) && (
            <button type="button" disabled={busy} onClick={() => saveAmount(amtDraft)}>Save</button>
          )}
        </span>
        <button type="button" disabled={busy} onClick={toggleActive} aria-label={`${bill.active === false ? 'Turn on' : 'Turn off'} ${bill.name}`}>{bill.active === false ? 'Turn on' : 'Turn off'}</button>
        <button type="button" disabled={busy} onClick={beginEdit}>Edit</button>
        <button type="button" className="danger" disabled={busy} onClick={remove}>Delete</button>
      </div>
    </li>
  )
}
