-- Additive only: how many paychecks a "Save each paycheck" bill is split across
-- (the last N paydays before its due date). Existing bills get the default of 2;
-- no other values or rows change.
alter table public.recurring_bills
  add column save_checks smallint not null default 2,
  add constraint recurring_bill_save_checks_valid check (save_checks between 1 and 6);
