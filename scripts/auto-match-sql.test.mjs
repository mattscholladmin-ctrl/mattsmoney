import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {autoPaymentPlans} from '../src/lib/auto-match.js'

test('auto payment RPC is atomic, owner-scoped and undoable',async () => {
  const db=new PGlite()
  const [owner,other,bill,t1,t2,foreign]=Array.from({length:6},()=>randomUUID())
  try {
    await db.exec(`
      create role authenticated; create role anon; create role service_role;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated;
      create table public.transactions(id uuid primary key,user_id uuid,merchant text,amount numeric,txn_date date,pending boolean,note text,source text,payment_match jsonb);
      create table public.recurring_bills(id uuid primary key,user_id uuid,name text,amount numeric,category text,due_day integer,active boolean,paid_through date,partial_paid numeric,partial_for date,cadence text,start_date date,
        outstanding_amount numeric,outstanding_through date,outstanding_as_of date,outstanding_due_date date,outstanding_note text,outstanding_estimated boolean);
      alter table public.transactions enable row level security;
      alter table public.recurring_bills enable row level security;
      create policy own on public.transactions to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
      create policy own on public.recurring_bills to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
      grant select,update on public.transactions,public.recurring_bills to authenticated;
    `)
    await db.exec(await readFile(new URL('../supabase/migrations/20261225180000_auto_match_and_bill_dates.sql',import.meta.url),'utf8'))
    await db.query(`insert into public.recurring_bills(id,user_id,name,amount,category,due_day,active,cadence,outstanding_amount,outstanding_through,outstanding_as_of,outstanding_due_date,outstanding_note,extra_dues)
      values($1,$2,'Acme Wireless',200,'Bills',1,true,'monthly',100,'2026-06-01','2026-06-15','2026-06-01','statement','[{"id":"a","due":"2026-07-14","amount":60.5,"note":""}]')`,[bill,owner])
    for (const [id,uid,amount,date] of [[t1,owner,40,'2026-06-20'],[t2,owner,80,'2026-06-22'],[foreign,other,40,'2026-06-20']])
      await db.query("insert into public.transactions values($1,$2,'Acme Wireless',$3,$4,false,null,'plaid',null)",[id,uid,amount,date])
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${owner}',false);`)
    const rows=async()=>({
      transactions:(await db.query("select id,merchant,amount::float8 amount,txn_date::text,pending,note,source,payment_match from public.transactions")).rows,
      bills:(await db.query('select to_jsonb(b) j from public.recurring_bills b')).rows.map(r=>r.j),
    })
    const start=await rows()
    const plans=autoPaymentPlans(start,'2026-06-25')
    assert.equal(plans.length,2)
    const apply=p=>db.query('select public.apply_auto_payment($1,$2,$3,$4,$5,$6)',[p.p_transaction_id,...[p.p_expected_transaction].map(x=>JSON.stringify(x)),p.p_bill_id,JSON.stringify(p.p_before),JSON.stringify(p.p_after),JSON.stringify(p.p_parts)])
    await assert.rejects(apply(plans[1].payload),/bill changed/)
    await assert.rejects(apply({...plans[0].payload,p_transaction_id:foreign}),/unavailable/)
    await apply(plans[0].payload)
    await assert.rejects(apply(plans[0].payload),/unmatched/)
    await apply(plans[1].payload)
    let now=await rows()
    assert.equal(now.bills[0].outstanding_amount,0)
    assert.equal(now.bills[0].partial_paid,20)
    assert.equal(now.bills[0].partial_for,'2026-07-01')
    assert.equal(now.bills[0].extra_dues[0].amount,60.5)
    assert.equal(autoPaymentPlans(now,'2026-06-25').length,0)
    const undo=async id=>db.query('select public.undo_auto_payment($1,$2)',[id,JSON.stringify((await rows()).transactions.find(t=>t.id===id).payment_match)])
    await assert.rejects(undo(t1),/Undo newer/)
    await undo(t2); await undo(t1)
    now=await rows()
    assert.deepEqual(now.bills,start.bills)
    assert.equal(autoPaymentPlans(now,'2026-06-25').length,0)
  } finally { await db.close() }
})
