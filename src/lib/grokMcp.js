// MCP (Custom Grok connector) in front of the Budget door.
import { grokSecretOk, widgetKeyOk, runGrokAction } from './grokApi.js'

const str = { type: 'string' }
const num = { type: 'number' }
const integer = { type: 'number' }
const bool = { type: 'boolean' }
const catchUpPlan = {type:['object','null'],properties:{amount:num,first_due:str,count:{type:'integer'},source:str,autopay:bool,regular_minimum_verified_on:{type:['string','null']}},required:['amount','first_due','count','source'],additionalProperties:false}

/** @param {any} value @param {any} schema @returns {boolean} */
export function validToolValue(value,schema) {
  if (!schema) return false
  if (Array.isArray(schema.type)) return schema.type.some((/** @type {string} */ type)=>validToolValue(value,{...schema,type}))
  if (schema.type==='null') return value===null
  if (schema.type==='integer') return Number.isInteger(value)
  if (schema.type==='number') return typeof value==='number' && Number.isFinite(value)
  if (schema.type==='object') return value!=null && typeof value==='object' && !Array.isArray(value) && (schema.required || []).every((/** @type {string} */ k)=>Object.prototype.hasOwnProperty.call(value,k)) && Object.entries(value).every(([k,v])=>validToolValue(v,schema.properties?.[k]))
  return typeof value===schema.type
}

/** @param {string} name @param {string} description @param {Record<string,any>} [properties] @param {string[]} [required] */
function tool(name, description, properties = {}, required = []) {
  return {
    name,
    description,
    annotations: { readOnlyHint: name === 'budget_snapshot', destructiveHint: /^(delete_|remove_)/.test(name), idempotentHint: name !== 'set_account_balance' && name !== 'pay_bill' && /^(budget_snapshot|update_|set_|pause_|unpause_)/.test(name), openWorldHint: false },
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  }
}

const TOOLS = [
  tool('budget_snapshot', 'Full read of Matt’s Money: cash, cards, debts (start_date, next_due, status pre_start|due|late), bills, goals, income, set-asides, recent transactions, budgets, credit scores, phases, buffer, Safe to Spend.'),
  tool('log_purchase', 'Log a purchase or other transaction.', { txn_date: str, merchant: str, amount: num, category: str, note: str, account_id: str, goal_id: str, income_source: str }, ['merchant', 'amount']),
  tool('update_transaction', 'Edit a transaction. Requires id from budget_snapshot.', { id: str, txn_date: str, merchant: str, amount: num, category: str, note: str, account_id: str, goal_id: str, income_source: str }, ['id']),
  tool('delete_transaction', 'Delete a transaction.', { id: str }, ['id']),
  tool('add_bill', 'Add a recurring bill. cadence: monthly, weekly, or biweekly. Biweekly requires start_date as the first payment date.', { name: str, amount: num, category: str, cadence: str, due_day: integer, start_date: str }, ['name', 'amount']),
  tool('update_bill', 'Edit a bill. smooth turns on "Save each paycheck"; save_checks (1-6, default 2) is how many paychecks before the due date it is saved from. Biweekly requires start_date. end_date is the last date a canceled subscription can charge (empty string clears it). extra_dues is the full list of one-off amounts owed on top of the schedule, each {due, amount, note}; sending it replaces the list. An outstanding balance must include all six outstanding_* fields together: total owed, included due-date cutoff, oldest due date, balance check date, source note, calculated-estimate flag. It replaces included cycles, never the recurring amount. Use zero when settled. Require owner approval of exact changes.', { id: str, name: str, amount: num, category: str, cadence: str, due_day: integer, active: bool, start_date: str, smooth: bool, save_checks: integer, end_date: str, extra_dues: { type: 'array', items: { type: 'object', properties: { id: str, due: str, amount: num, note: str }, required: ['due', 'amount'] } }, outstanding_amount: num, outstanding_through: str, outstanding_as_of: str, outstanding_due_date: str, outstanding_note: str, outstanding_estimated: bool }, ['id']),
  tool('pay_bill', 'Record a payment on a bill, like Mark paid or Partial in the app. Leave amount out to pay the oldest unpaid cycle in full; with an amount, it clears the oldest unpaid cycles first and carries any extra forward. For a bill with an outstanding (late) balance, the payment reduces that balance; leaving amount out pays it in full. Require owner approval.', { id: str, amount: num }, ['id']),
  tool('delete_bill', 'Delete a bill.', { id: str }, ['id']),
  tool('add_income', 'Add an income source.', { name: str, amount: num, cadence: str, due_day: integer, anchor_date: str, confirmed: bool }, ['name']),
  tool('update_income', 'Edit income. Requires id.', { id: str, name: str, amount: num, cadence: str, due_day: integer, anchor_date: str, confirmed: bool, active: bool }, ['id']),
  tool('delete_income', 'Delete an income source.', { id: str }, ['id']),
  tool('add_account', 'Add a bank/cash account.', { name: str, kind: str, include_in_spendable: bool }, ['name']),
  tool('update_account', 'Edit an account. Requires id.', { id: str, name: str, kind: str, include_in_spendable: bool, hidden: bool }, ['id']),
  tool('delete_account', 'Delete an account.', { id: str }, ['id']),
  tool('set_account_balance', 'Set an account cash balance.', { account_id: str, balance: num, as_of: str, note: str }, ['account_id', 'balance']),
  tool('add_goal', 'Create a savings goal.', { name: str, target: num, current: num, monthly_contribution: num, note: str, target_date: str, status: str }, ['name', 'target']),
  tool('update_goal', 'Edit a goal (name, target, saved, status, reserved). Requires id.', { id: str, name: str, target: num, current: num, monthly_contribution: num, note: str, target_date: str, status: str, reserved: bool }, ['id']),
  tool('delete_goal', 'Delete a goal.', { id: str }, ['id']),
  tool('pause_goal', 'Pause a goal (not reserved). Requires id.', { id: str }, ['id']),
  tool('unpause_goal', 'Unpause a goal (reserved again). Requires id.', { id: str }, ['id']),
  tool('add_card', 'Add a credit card. An optional finite monthly catch_up_plan overrides the normal minimum on its agreed dates; retain the full card balance and normal APR.', { name: str, balance: num, credit_limit: num, min_payment: num, plan_payment: num, due_day: integer, apr: num, catch_up_plan: catchUpPlan }, ['name']),
  tool('add_debt', 'Add a loan or other debt. start_date is first payment (YYYY-MM-DD).', { name: str, kind: str, balance: num, min_payment: num, plan_payment: num, due_day: integer, apr: num, start_date: str }, ['name']),
  tool('update_card', 'Update a credit card. Requires id. A catch_up_plan is temporary; ending it does not pay off the card. Confirm the next regular statement minimum.', { id: str, name: str, balance: num, credit_limit: num, min_payment: num, plan_payment: num, due_day: integer, apr: num, autopay: bool, active: bool, catch_up_plan: catchUpPlan }, ['id']),
  tool('update_debt', 'Update a loan/debt. Requires id. start_date is first payment (YYYY-MM-DD); other fields only change if sent.', { id: str, name: str, kind: str, balance: num, min_payment: num, plan_payment: num, due_day: integer, apr: num, active: bool, start_date: str }, ['id']),
  tool('delete_card', 'Delete a credit card.', { id: str }, ['id']),
  tool('delete_debt', 'Delete a loan/debt.', { id: str }, ['id']),
  tool('add_set_aside', 'Hold money aside for a date.', { name: str, amount: num, due_date: str }, ['name', 'amount']),
  tool('remove_set_aside', 'Remove a set-aside.', { id: str }, ['id']),
  tool('set_buffer', 'Set the buffer floor.', { buffer_floor: num }, ['buffer_floor']),
  tool('set_budget', 'Set a monthly category budget.', { category: str, monthly_limit: num }, ['category', 'monthly_limit']),
  tool('delete_budget', 'Delete a category budget.', { id: str }, ['id']),
  tool('add_credit_score', 'Log a credit score.', { bureau: str, score: integer, model: str, source: str, checked_on: str, note: str }, ['bureau', 'score']),
  tool('delete_credit_score', 'Delete a credit score log.', { id: str }, ['id']),
]

/** @param {Record<string,string>} [extra] @returns {Record<string,string>} */
function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Authorization, Content-Type, x-grok-secret, mcp-protocol-version, mcp-session-id, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
    ...extra,
  }
}

/** @param {any} id @param {any} result */
function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

/** @param {any} id @param {number} code @param {string} message */
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

/** @param {any} payload @param {{sse?:boolean,status?:number,sessionId?:string}} [options] */
function respond(payload, { sse, status = 200, sessionId } = {}) {
  const headers = corsHeaders({
    'MCP-Protocol-Version': '2025-03-26',
  })
  if (sessionId) headers['Mcp-Session-Id'] = sessionId
  if (sse) {
    headers['Content-Type'] = 'text/event-stream; charset=utf-8'
    headers['Cache-Control'] = 'no-cache'
    const body = `event: message\ndata: ${JSON.stringify(payload)}\n\n`
    return new Response(body, { status, headers })
  }
  headers['Content-Type'] = 'application/json'
  return new Response(JSON.stringify(payload), { status, headers })
}

/** @param {any} msg */
async function dispatch(msg) {
  const { id, method, params } = msg || {}
  if (method === 'initialize') {
    const version = params?.protocolVersion || '2025-03-26'
    return rpcResult(id, {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: 'matts-money', title: "Matt's Money", version: '2.0.0' },
      instructions:
        'Read Matt’s Money and carry out only the user’s approved budget edits. Always budget_snapshot first. Before each write, summarize the exact record and fields being changed and obtain user approval. Never change bank balances unless specifically requested. These tools record budget data; they do not move money.',
    })
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null
  }
  if (method === 'ping') return rpcResult(id, {})
  if (method === 'tools/list') return rpcResult(id, { tools: TOOLS })
  if (method === 'resources/list') return rpcResult(id, { resources: [] })
  if (method === 'prompts/list') return rpcResult(id, { prompts: [] })
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments || {}
    const known = TOOLS.some((t) => t.name === name)
    if (!known) {
      return rpcResult(id, {
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        isError: true,
      })
    }
    const definition = TOOLS.find(t => t.name === name)
    if (!args || Array.isArray(args) || typeof args !== 'object' || definition?.inputSchema.required.some(key => !Object.prototype.hasOwnProperty.call(args,key))) {
      return rpcResult(id,{content:[{type:'text',text:'Missing required tool arguments.'}],isError:true})
    }
    for (const [key,value] of Object.entries(args)) {
      const schema = definition?.inputSchema.properties[key]
      if (!validToolValue(value,schema)) {
        return rpcResult(id,{content:[{type:'text',text:`Invalid argument: ${key}`}],isError:true})
      }
    }
    const action = name === 'budget_snapshot' ? 'snapshot' : name
    // The tool definition, never a caller-supplied argument, selects the action.
    const result = await runGrokAction({ ...args, action })
    if (!result.ok) {
      return rpcResult(id, {
        content: [{ type: 'text', text: result.error || 'failed' }],
        isError: true,
      })
    }
    return rpcResult(id, {
      content: [{ type: 'text', text: JSON.stringify(result.data, null, 2) }],
    })
  }
  if (id == null) return null
  return rpcError(id, -32601, `Method not found: ${method}`)
}

/** @param {string} accept */
function clientWantsStream(accept) {
  return (accept || '').includes('text/event-stream')
}

/** @param {any} payload */
function isOpenCall(payload) {
  const msgs = Array.isArray(payload) ? payload : [payload]
  return msgs.every((msg) => {
    const method = msg?.method || ''
    return (
      method === 'initialize' ||
      method === 'tools/list' ||
      method === 'ping' ||
      method === 'resources/list' ||
      method === 'prompts/list' ||
      method.startsWith('notifications/')
    )
  })
}

// The phone widget key may only read the snapshot and record bill payments.
const WIDGET_TOOLS = new Set(['budget_snapshot', 'pay_bill'])
/** @param {any} payload */
function isWidgetCall(payload) {
  const msgs = Array.isArray(payload) ? payload : [payload]
  return msgs.every((msg) => msg?.method === 'tools/call' && WIDGET_TOOLS.has(msg?.params?.name))
}

/** @param {Request} request */
export async function handleMcpRequest(request) {
  const method = (request.method || 'GET').toUpperCase()
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() })
  }
  if (method === 'GET') {
    return new Response(null, { status: 405, headers: corsHeaders({ Allow: 'POST, OPTIONS' }) })
  }
  if (method === 'DELETE') {
    return new Response(null, { status: 204, headers: corsHeaders() })
  }
  if (method !== 'POST') {
    return new Response(null, { status: 405, headers: corsHeaders({ Allow: 'POST, OPTIONS' }) })
  }

  const accept = request.headers.get('accept') || ''

  let payload
  try {
    payload = await request.json()
  } catch {
    return respond(rpcError(null, -32700, 'Parse error'), { sse: clientWantsStream(accept) })
  }

  if (!isOpenCall(payload)) {
    if (!process.env.GROK_SECRET) {
      return new Response(JSON.stringify({ error: 'grok is not connected yet' }), {
        status: 503,
        headers: corsHeaders({ 'Content-Type': 'application/json' }),
      })
    }
    if (!grokSecretOk(request) && !(widgetKeyOk(request) && isWidgetCall(payload))) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: corsHeaders({ 'Content-Type': 'application/json' }),
      })
    }
  }

  const useSse = clientWantsStream(accept)

  try {
    if (Array.isArray(payload)) {
      const out = []
      for (const msg of payload) {
        const r = await dispatch(msg)
        if (r) out.push(r)
      }
      if (!out.length) return new Response(null, { status: 202, headers: corsHeaders() })
      return respond(out, { sse: useSse })
    }
    const r = await dispatch(payload)
    if (!r) return new Response(null, { status: 202, headers: corsHeaders() })
    return respond(r, { sse: useSse })
  } catch (e) {
    return respond(rpcError(payload?.id ?? null, -32603, e instanceof Error ? e.message : 'failed'), { sse: useSse })
  }
}
