// Matt's Money for Scriptable: home screen widget + phone app.
// Widget: shows Safe to Spend and what's due before payday.
// App (tap the widget or run the script): full breakdown, bills, mark a bill paid.

const URL_MCP = "https://mattsmoney.vercel.app/mcp"
const KEY_NAME = "mattsmoney_key"
const fm = FileManager.local()
const CACHE = fm.joinPath(fm.documentsDirectory(), "mattsmoney-cache.json")

const RED = Color.dynamic(new Color("#C0392B"), new Color("#FF6B5E"))
const GREEN = Color.dynamic(new Color("#1E8449"), new Color("#58D68D"))
const MUTED = Color.dynamic(new Color("#6B6B6B"), new Color("#A0A0A0"))
const BG = Color.dynamic(new Color("#FFFFFF"), new Color("#1C1C1E"))

function money(n) {
  const v = Number(n || 0)
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (v < 0 ? "-$" : "$") + s
}
function shortDate(iso) {
  if (!iso) return ""
  const d = new Date(iso + "T12:00:00")
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
}
function monthDay(iso) {
  if (!iso) return ""
  const d = new Date(iso + "T12:00:00")
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

async function getKey(force) {
  if (!force && Keychain.contains(KEY_NAME)) return Keychain.get(KEY_NAME)
  if (config.runsInWidget) return null
  const a = new Alert()
  a.title = "Matt's Money key"
  a.message = "In the Matt's Money app, open Settings → Connections and tap Copy widget key, then paste it here. It's saved only in this phone's secure keychain."
  a.addSecureTextField("Key", "")
  a.addAction("Save")
  a.addCancelAction("Cancel")
  if ((await a.presentAlert()) === -1) return null
  const k = a.textFieldValue(0).trim()
  if (!k) return null
  Keychain.set(KEY_NAME, k)
  return k
}

async function call(tool, args) {
  const key = await getKey(false)
  if (!key) throw new Error("No key saved yet. Open the script in Scriptable to add it.")
  const r = new Request(URL_MCP)
  r.method = "POST"
  r.timeoutInterval = 30
  r.headers = { "Content-Type": "application/json", "Accept": "application/json", "Authorization": "Bearer " + key }
  r.body = JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name: tool, arguments: args || {} } })
  const res = await r.loadJSON()
  const status = r.response && r.response.statusCode
  if (status === 401) throw new Error("The app didn't accept your key. Open the script and choose Change key.")
  if (res.error) throw new Error(res.error.message || "Request failed")
  const text = res.result && res.result.content && res.result.content[0] && res.result.content[0].text
  if (res.result && res.result.isError) throw new Error(text || "Request failed")
  return JSON.parse(text)
}

async function loadSnapshot() {
  try {
    const snap = await call("budget_snapshot")
    snap._fetched = new Date().toISOString()
    fm.writeString(CACHE, JSON.stringify(snap))
    return { snap, stale: false }
  } catch (e) {
    if (fm.fileExists(CACHE)) return { snap: JSON.parse(fm.readString(CACHE)), stale: true, error: e.message }
    return { snap: null, stale: true, error: e.message }
  }
}

function untilLine(snap) {
  const p = snap.next_payday
  if (!p) return "No payday on file"
  const days = snap.days_left
  return "Until " + shortDate(p.date) + (days ? " · " + days + (days === 1 ? " day" : " days") : "")
}

// ---------- Widget ----------
function buildWidget(state) {
  const w = new ListWidget()
  w.backgroundColor = BG
  w.url = URLScheme.forRunningScript()
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000)
  const family = config.widgetFamily || "medium"
  const { snap } = state
  if (!snap) {
    const t = w.addText("Matt's Money")
    t.font = Font.boldSystemFont(14)
    w.addSpacer(6)
    const e = w.addText(state.error || "Tap to set up")
    e.font = Font.systemFont(12)
    e.textColor = MUTED
    return w
  }
  if (family === "accessoryRectangular" || family === "accessoryInline" || family === "accessoryCircular") {
    const t = w.addText(money(snap.spendable))
    t.font = Font.boldSystemFont(16)
    const u = w.addText("Safe to Spend")
    u.font = Font.systemFont(11)
    return w
  }
  const head = w.addText("SAFE TO SPEND")
  head.font = Font.semiboldSystemFont(10)
  head.textColor = MUTED
  const amt = w.addText(money(snap.spendable))
  amt.font = Font.boldRoundedSystemFont(family === "small" ? 24 : 28)
  amt.textColor = Number(snap.spendable) < 0 ? RED : GREEN
  amt.minimumScaleFactor = 0.5
  amt.lineLimit = 1
  const u = w.addText(untilLine(snap))
  u.font = Font.systemFont(11)
  u.textColor = MUTED
  u.lineLimit = 1

  const items = (snap.before_payday || []).slice().sort((a, b) => (a.due || "").localeCompare(b.due || ""))
  if (family !== "small" && items.length) {
    w.addSpacer(6)
    const h = w.addText("DUE BEFORE PAYDAY · " + money(items.reduce((s, i) => s + i.amount, 0)))
    h.font = Font.semiboldSystemFont(10)
    h.textColor = MUTED
    const max = family === "large" ? 12 : 3
    for (const it of items.slice(0, max)) {
      const row = w.addStack()
      const n = row.addText((it.late ? "⚠︎ " : "") + it.name)
      n.font = Font.systemFont(12)
      n.lineLimit = 1
      if (it.late) n.textColor = RED
      row.addSpacer()
      const a = row.addText(money(it.amount))
      a.font = Font.mediumSystemFont(12)
    }
    if (items.length > max) {
      const more = w.addText("+" + (items.length - max) + " more")
      more.font = Font.systemFont(10)
      more.textColor = MUTED
    }
  }
  w.addSpacer()
  const foot = w.addText((state.stale ? "Offline · " : "Updated ") + new Date(snap._fetched || Date.now()).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))
  foot.font = Font.systemFont(9)
  foot.textColor = MUTED
  return w
}

// ---------- App ----------
function headerRow(text) {
  const r = new UITableRow()
  r.isHeader = true
  r.height = 34
  const c = r.addText(text)
  c.titleFont = Font.semiboldSystemFont(13)
  c.titleColor = MUTED
  return r
}
function lineRow(left, right, opts) {
  const r = new UITableRow()
  r.height = opts && opts.sub ? 56 : 44
  const l = r.addText(left, opts && opts.sub ? opts.sub : null)
  l.widthWeight = 70
  l.titleFont = Font.systemFont(16)
  if (opts && opts.sub) { l.subtitleFont = Font.systemFont(12); l.subtitleColor = MUTED }
  if (opts && opts.color) l.titleColor = opts.color
  const rr = r.addText(right)
  rr.widthWeight = 30
  rr.rightAligned()
  rr.titleFont = Font.mediumSystemFont(16)
  if (opts && opts.color) rr.titleColor = opts.color
  if (opts && opts.onSelect) { r.onSelect = opts.onSelect; r.dismissOnSelect = false }
  return r
}

async function payBill(table, bill, item) {
  const a = new Alert()
  a.title = "Mark " + bill.name + " paid?"
  a.message = "Due " + monthDay(item.due) + " · " + money(item.amount)
  a.addAction("Paid in full")
  a.addAction("Paid part of it")
  a.addCancelAction("Cancel")
  const pick = await a.presentAlert()
  if (pick === -1) return
  const args = { id: bill.id }
  if (pick === 1) {
    const p = new Alert()
    p.title = "How much did you pay?"
    p.addTextField("Amount", "")
    p.addAction("Save")
    p.addCancelAction("Cancel")
    if ((await p.presentAlert()) === -1) return
    const amt = Number(p.textFieldValue(0).replace(/[$,\s]/g, ""))
    if (!(amt > 0)) { await say("That amount didn't look right. Nothing was changed."); return }
    args.amount = amt
  }
  try {
    await call("pay_bill", args)
    await render(table)
  } catch (e) {
    await say("Couldn't mark it paid: " + e.message)
  }
}

async function say(msg) {
  const a = new Alert()
  a.message = msg
  a.addAction("OK")
  await a.presentAlert()
}

async function render(table) {
  const state = await loadSnapshot()
  table.removeAllRows()
  const { snap } = state
  if (!snap) {
    table.addRow(lineRow("Couldn't load", "", { sub: state.error, color: RED }))
    table.addRow(lineRow("Change key", "", { onSelect: async () => { await getKey(true); await render(table) } }))
    table.reload()
    return
  }
  if (state.stale) table.addRow(lineRow("Offline: showing saved data", "", { sub: state.error, color: RED }))

  const top = new UITableRow()
  top.height = 96
  const t = top.addText(money(snap.spendable), "Safe to Spend · " + untilLine(snap))
  t.titleFont = Font.boldRoundedSystemFont(34)
  t.titleColor = Number(snap.spendable) < 0 ? RED : GREEN
  t.subtitleFont = Font.systemFont(13)
  t.subtitleColor = MUTED
  table.addRow(top)

  const b = snap.spendable_breakdown || {}
  table.addRow(headerRow("HOW IT'S FIGURED"))
  table.addRow(lineRow("Cash available", money(b.available_cash)))
  const minus = [
    ["Due before payday", b.bills_due], ["Saving for bills", b.bill_saving], ["Saving for later bills", b.later_bills],
    ["Goals", b.goals], ["Debts", b.debts], ["Buffer", b.buffer], ["Set asides", b.set_asides],
    ["Saved goals", b.saved_goals], ["Everyday", b.everyday],
  ]
  for (const [name, v] of minus) if (Number(v) > 0) table.addRow(lineRow("− " + name, money(v)))

  const bills = Object.fromEntries((snap.bills || []).map((x) => [x.id, x]))
  const items = (snap.before_payday || []).slice().sort((a, b) => (a.due || "").localeCompare(b.due || ""))
  table.addRow(headerRow("DUE BEFORE PAYDAY · TAP TO MARK PAID"))
  if (!items.length) table.addRow(lineRow("Nothing due", ""))
  for (const it of items) {
    const bill = bills[it.id]
    table.addRow(lineRow(it.name, money(it.amount), {
      sub: (it.late ? "Late · was due " : "Due ") + monthDay(it.due),
      color: it.late ? RED : null,
      onSelect: bill ? () => payBill(table, bill, it) : null,
    }))
  }

  const saving = snap.saving_now || []
  if (saving.length) {
    table.addRow(headerRow("SAVING FROM THIS PAYCHECK"))
    for (const s of saving) table.addRow(lineRow(s.name, money(s.amount), { sub: s.due ? "Due " + monthDay(s.due) : (s.kind === "goal" ? "Goal" : s.kind === "debt" ? "Debt" : "Bill") }))
  }

  const pay = snap.next_payday
  if (pay) {
    table.addRow(headerRow("NEXT PAYCHECK"))
    table.addRow(lineRow(pay.name || "Paycheck", money(pay.amount), { sub: shortDate(pay.date) }))
  }

  const cash = (snap.cash || []).filter((c) => c.include_in_spendable)
  if (cash.length) {
    table.addRow(headerRow("ACCOUNTS"))
    for (const c of cash) table.addRow(lineRow(c.name, money(c.balance)))
  }

  table.addRow(headerRow(""))
  table.addRow(lineRow("Refresh", "", { onSelect: () => render(table) }))
  table.addRow(lineRow("Open full app", "", { onSelect: () => Safari.open("https://mattsmoney.vercel.app") }))
  table.addRow(lineRow("Change key", "", { onSelect: async () => { await getKey(true); await render(table) } }))
  table.reload()
}

if (config.runsInWidget) {
  const state = await loadSnapshot()
  Script.setWidget(buildWidget(state))
} else {
  if (!Keychain.contains(KEY_NAME)) await getKey(true)
  const table = new UITable()
  table.showSeparators = true
  await render(table)
  await table.present(false)
  // Refresh the home screen widget after changes in the app.
  Script.complete()
}
