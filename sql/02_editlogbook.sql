-- =====================================================================
-- FlottaMaster Pro - Supabase update v2: logbook editing + change log
-- Run in: Supabase Dashboard > SQL Editor > + (new query) > paste > Run
-- Run ONCE, after schema v1. It does not delete any existing data.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. CHANGE LOG TABLE (who changed / deleted what, when, why)
-- ---------------------------------------------------------------------
create table if not exists public.shift_changes (
  id               bigint generated always as identity primary key,
  company_id       uuid not null references public.companies(id) on delete cascade,
  shift_id         uuid,                 -- kept even if the shift is deleted
  action           text not null check (action in ('update', 'delete')),
  changed_by       uuid,
  changed_by_email text,
  reason           text,
  old_data         jsonb,
  new_data         jsonb,
  changed_at       timestamptz not null default now()
);
create index if not exists shift_changes_company_idx on public.shift_changes(company_id, changed_at desc);
create index if not exists shift_changes_shift_idx   on public.shift_changes(shift_id);

alter table public.shift_changes enable row level security;

drop policy if exists shift_changes_select on public.shift_changes;
create policy shift_changes_select on public.shift_changes
  for select to authenticated using (public.is_company_admin(company_id));
-- No insert/update/delete policies: nobody can edit or remove the log from the web page.

-- Mark shifts that have been edited by an admin
alter table public.shifts add column if not exists edited_at timestamptz;

-- ---------------------------------------------------------------------
-- 2. TRIGGER: every admin change or deletion of a shift is logged automatically
--    (normal driver start/close actions are not logged here - they ARE the record)
-- ---------------------------------------------------------------------
create or replace function public._log_shift_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_reason text := nullif(current_setting('app.change_reason', true), '');
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE' then
    insert into public.shift_changes (company_id, shift_id, action, changed_by, changed_by_email, reason, old_data, new_data)
    values (old.company_id, old.id, 'update', auth.uid(),
            (select email from auth.users where id = auth.uid()), v_reason,
            to_jsonb(old), to_jsonb(new));
    return new;
  else
    insert into public.shift_changes (company_id, shift_id, action, changed_by, changed_by_email, reason, old_data, new_data)
    values (old.company_id, old.id, 'delete', auth.uid(),
            (select email from auth.users where id = auth.uid()), v_reason,
            to_jsonb(old), null);
    return old;
  end if;
end;
$$;

drop trigger if exists trg_log_shift_change on public.shifts;
create trigger trg_log_shift_change
  after update or delete on public.shifts
  for each row execute function public._log_shift_change();

-- ---------------------------------------------------------------------
-- 3. Admins may only READ shifts directly; edits/deletes must go through
--    the functions below (which require a reason)
-- ---------------------------------------------------------------------
drop policy if exists shifts_admin_all on public.shifts;
drop policy if exists shifts_admin_select on public.shifts;
create policy shifts_admin_select on public.shifts
  for select to authenticated using (public.is_company_admin(company_id));

-- ---------------------------------------------------------------------
-- 4. ADMIN: edit a shift (reason required)
-- ---------------------------------------------------------------------
create or replace function public.admin_update_shift(
  p_shift_id uuid, p_date date, p_driver_id uuid, p_vehicle_id uuid,
  p_start_km integer, p_end_km integer,
  p_card_taken boolean, p_permits_taken boolean,
  p_card_returned boolean, p_permits_returned boolean,
  p_note text, p_reason text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  sh public.shifts;
begin
  select * into sh from public.shifts where id = p_shift_id for update;
  if not found or not public.is_company_admin(sh.company_id) then
    raise exception 'NOT_ALLOWED';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'REASON_REQUIRED';
  end if;
  if p_date is null or p_start_km is null or p_start_km < 0 then
    raise exception 'INVALID_START_KM';
  end if;
  if p_end_km is not null and p_end_km < p_start_km then
    raise exception 'END_KM_LOWER_THAN_START';
  end if;
  if p_driver_id is not null and not exists
     (select 1 from public.drivers where id = p_driver_id and company_id = sh.company_id) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_vehicle_id is not null and not exists
     (select 1 from public.vehicles where id = p_vehicle_id and company_id = sh.company_id) then
    raise exception 'VEHICLE_NOT_FOUND';
  end if;
  if p_end_km is null then
    if p_driver_id is not null and exists (select 1 from public.shifts
        where driver_id = p_driver_id and status = 'open' and id <> sh.id) then
      raise exception 'DRIVER_HAS_OPEN_SHIFT';
    end if;
    if p_vehicle_id is not null and exists (select 1 from public.shifts
        where vehicle_id = p_vehicle_id and status = 'open' and id <> sh.id) then
      raise exception 'VEHICLE_IN_USE';
    end if;
  end if;

  perform set_config('app.change_reason', trim(p_reason), true);

  update public.shifts set
    date             = p_date,
    driver_id        = p_driver_id,
    vehicle_id       = p_vehicle_id,
    start_km         = p_start_km,
    end_km           = p_end_km,
    status           = case when p_end_km is null then 'open' else 'closed' end,
    closed_at        = case when p_end_km is null then null else coalesce(sh.closed_at, now()) end,
    card_taken       = coalesce(p_card_taken, false),
    permits_taken    = coalesce(p_permits_taken, false),
    card_returned    = coalesce(p_card_returned, false),
    permits_returned = coalesce(p_permits_returned, false),
    note             = nullif(trim(p_note), ''),
    edited_at        = now()
  where id = sh.id;

  if p_vehicle_id is not null then
    update public.vehicles
       set odometer = greatest(odometer, p_start_km, coalesce(p_end_km, 0))
     where id = p_vehicle_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. ADMIN: delete a shift (reason required, copy kept in the change log)
-- ---------------------------------------------------------------------
create or replace function public.admin_delete_shift(p_shift_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_company uuid;
begin
  select company_id into v_company from public.shifts where id = p_shift_id;
  if v_company is null or not public.is_company_admin(v_company) then
    raise exception 'NOT_ALLOWED';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'REASON_REQUIRED';
  end if;
  perform set_config('app.change_reason', trim(p_reason), true);
  delete from public.shifts where id = p_shift_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. PERMISSIONS
-- ---------------------------------------------------------------------
revoke execute on function public._log_shift_change() from public, anon, authenticated;
revoke execute on function public.admin_update_shift(uuid, date, uuid, uuid, integer, integer, boolean, boolean, boolean, boolean, text, text) from public, anon;
revoke execute on function public.admin_delete_shift(uuid, text) from public, anon;
grant  execute on function public.admin_update_shift(uuid, date, uuid, uuid, integer, integer, boolean, boolean, boolean, boolean, text, text) to authenticated;
grant  execute on function public.admin_delete_shift(uuid, text) to authenticated;
