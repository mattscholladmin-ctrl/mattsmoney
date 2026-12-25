-- One-off due dates on top of a bill's schedule, and an end date for
-- subscriptions that were canceled.
alter table public.recurring_bills add column if not exists extra_dues jsonb;
alter table public.recurring_bills add column if not exists end_date date;
alter table public.recurring_bills add constraint recurring_bills_extra_dues_check
  check (extra_dues is null or jsonb_typeof(extra_dues) = 'array');

create function public.auto_payment_state(b public.recurring_bills)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object(
    'paid_through',b.paid_through,'partial_paid',b.partial_paid,'partial_for',b.partial_for,
    'outstanding_amount',b.outstanding_amount,'outstanding_note',b.outstanding_note,'extra_dues',b.extra_dues)
$$;
revoke all on function public.auto_payment_state(public.recurring_bills) from public,anon;
grant execute on function public.auto_payment_state(public.recurring_bills) to authenticated;

-- Records a payment the app matched by itself. The bill and the bank
-- transaction must both be exactly what the app looked at, or nothing is saved.
create function public.apply_auto_payment(
  p_transaction_id uuid, p_expected_transaction jsonb, p_bill_id uuid,
  p_before jsonb, p_after jsonb, p_parts jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  t public.transactions;
  b public.recurring_bills;
  matched jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in before matching'; end if;
  if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_array_length(p_parts)=0
    or jsonb_typeof(p_after) is distinct from 'object' then raise exception 'Invalid match'; end if;
  select * into t from public.transactions where id=p_transaction_id and user_id=auth.uid() for update;
  if not found then raise exception 'Bank transaction unavailable'; end if;
  if t.payment_match is not null or t.pending is distinct from false or t.source is distinct from 'plaid'
    or not coalesce(t.amount>0,false)
    or coalesce(t.note,'') ~ '(^|[[:space:]])(paid:|auto-match:off|payment-review:one-off|apple-(split|paid|reviewed):)' then
    raise exception 'Choose an unmatched, posted bank payment';
  end if;
  if jsonb_build_object('amount',t.amount,'txn_date',t.txn_date,'merchant',t.merchant,'note',t.note)
    is distinct from p_expected_transaction then raise exception 'The bank transaction changed'; end if;
  select * into b from public.recurring_bills where id=p_bill_id and user_id=auth.uid() for update;
  if not found or b.active is false then raise exception 'Bill unavailable'; end if;
  if public.auto_payment_state(b) is distinct from p_before then raise exception 'The bill changed'; end if;
  update public.recurring_bills set
    paid_through=(p_after->>'paid_through')::date,
    partial_paid=(p_after->>'partial_paid')::numeric,
    partial_for=(p_after->>'partial_for')::date,
    outstanding_amount=(p_after->>'outstanding_amount')::numeric,
    outstanding_note=p_after->>'outstanding_note',
    extra_dues=nullif(p_after->'extra_dues','null'::jsonb)
    where id=b.id and user_id=auth.uid() returning * into b;
  if not found then raise exception 'Bill could not be saved'; end if;
  matched := jsonb_build_object('kind','auto','id',b.id,'due',p_parts->0->>'due','amount',t.amount,
    'complete',false,'parts',p_parts,'before',p_before,'after',public.auto_payment_state(b),
    'confirmed_at',clock_timestamp());
  update public.transactions set payment_match=matched where id=t.id and user_id=auth.uid();
  if not found then raise exception 'Bank transaction could not be linked'; end if;
  return matched;
end $$;
revoke all on function public.apply_auto_payment(uuid,jsonb,uuid,jsonb,jsonb,jsonb) from public,anon;
grant execute on function public.apply_auto_payment(uuid,jsonb,uuid,jsonb,jsonb,jsonb) to authenticated;

-- Undo restores the bill and marks the transaction so it is not matched again
-- automatically. It can still be matched by hand.
create function public.undo_auto_payment(p_transaction_id uuid,p_expected_match jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  t public.transactions;
  b public.recurring_bills;
  prior jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in before undoing a match'; end if;
  select * into t from public.transactions where id=p_transaction_id and user_id=auth.uid() for update;
  if not found then raise exception 'Bank transaction unavailable'; end if;
  if t.payment_match is null then return false; end if;
  if t.payment_match is distinct from p_expected_match or t.payment_match->>'kind' is distinct from 'auto' then
    raise exception 'The match changed. Reload before undoing it';
  end if;
  prior := t.payment_match->'before';
  select * into b from public.recurring_bills where id=(t.payment_match->>'id')::uuid and user_id=auth.uid() for update;
  if not found then raise exception 'Bill unavailable'; end if;
  if public.auto_payment_state(b) is distinct from t.payment_match->'after' then
    raise exception 'This bill changed after the match. Undo newer matches first or check the bill in Bills';
  end if;
  update public.recurring_bills set
    paid_through=(prior->>'paid_through')::date,
    partial_paid=(prior->>'partial_paid')::numeric,
    partial_for=(prior->>'partial_for')::date,
    outstanding_amount=(prior->>'outstanding_amount')::numeric,
    outstanding_note=prior->>'outstanding_note',
    extra_dues=nullif(prior->'extra_dues','null'::jsonb)
    where id=b.id and user_id=auth.uid();
  update public.transactions set payment_match=null,
    note=concat_ws(' ',nullif(note,''),'auto-match:off') where id=t.id and user_id=auth.uid();
  return true;
end $$;
revoke all on function public.undo_auto_payment(uuid,jsonb) from public,anon;
grant execute on function public.undo_auto_payment(uuid,jsonb) to authenticated;
