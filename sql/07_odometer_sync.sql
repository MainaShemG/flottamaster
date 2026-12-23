-- =====================================================================
-- 07_odometer_sync.sql
-- FlottaMaster Pro - keep the vehicle odometer in step with the logbook
-- Added: December 2026
--
-- What it does:
--   * Whenever a shift is started, closed, edited or deleted, the vehicle's odometer is
--     set to the reading of that vehicle's MOST RECENT shift (end km if closed, else start km).
--   * Because it follows the latest entry (not the highest number ever), a manager's
--     correction of a wrongly read km also corrects the vehicle odometer.
--   * The driver's suggested start km now uses this odometer value.
--   * Recalculates all vehicles once at the end.
--
-- Run ONCE, after files 01-06. It does not delete any data.
-- =====================================================================

-- 1. Recalculate one vehicle from its latest shift (vehicles without shifts keep their value)
create or replace function public._sync_vehicle_odometer(p_vehicle_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_km integer;
begin
  if p_vehicle_id is null then
    return;
  end if;
  select coalesce(end_km, start_km) into v_km
    from public.shifts
   where vehicle_id = p_vehicle_id
   order by created_at desc
   limit 1;
  if v_km is not null then
    update public.vehicles set odometer = v_km where id = p_vehicle_id;
  end if;
end;
$$;

-- 2. Trigger: runs after every change to shifts
create or replace function public._shift_odometer_trigger()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if tg_op in ('INSERT', 'UPDATE') then
    perform public._sync_vehicle_odometer(new.vehicle_id);
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.vehicle_id is distinct from coalesce(new.vehicle_id, '00000000-0000-0000-0000-000000000000'::uuid) then
    perform public._sync_vehicle_odometer(old.vehicle_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_shift_odometer on public.shifts;
create trigger trg_shift_odometer
  after insert or update or delete on public.shifts
  for each row execute function public._shift_odometer_trigger();

-- 3. Driver screen data: suggested start km = vehicle odometer (follows the latest entry)
create or replace function public.driver_state(p_token text)
returns json
language plpgsql stable security definer
set search_path = public
as $$
declare
  d public.drivers;
  v json;
begin
  d := public._session_driver(p_token);
  select json_build_object(
    'driver', json_build_object('id', d.id, 'name', d.name, 'phone', d.phone, 'license', d.license),
    'open_shift', (
      select row_to_json(o) from (
        select sh.id, sh.date, sh.vehicle_id, sh.start_km, sh.fuel_card, sh.permits, sh.note,
               ve.plate, ve.model, ve.type
          from public.shifts sh
          left join public.vehicles ve on ve.id = sh.vehicle_id
         where sh.driver_id = d.id and sh.status = 'open'
      ) o),
    'available_vehicles', coalesce((
      select json_agg(x order by x.plate) from (
        select ve.id, ve.plate, ve.type, ve.model, ve.fuel_card, ve.permits,
               ve.odometer as suggested_km
          from public.vehicles ve
         where ve.company_id = d.company_id and ve.active
           and not exists (select 1 from public.shifts s3 where s3.vehicle_id = ve.id and s3.status = 'open')
      ) x), '[]'::json),
    'history', coalesce((
      select json_agg(h) from (
        select sh.date, ve.plate, sh.start_km, sh.end_km, sh.distance, sh.status
          from public.shifts sh
          left join public.vehicles ve on ve.id = sh.vehicle_id
         where sh.driver_id = d.id
         order by sh.date desc, sh.created_at desc
         limit 5
      ) h), '[]'::json)
  ) into v;
  return v;
end;
$$;

-- 4. Permissions
revoke execute on function public._sync_vehicle_odometer(uuid) from public, anon, authenticated;
revoke execute on function public._shift_odometer_trigger() from public, anon, authenticated;
grant  execute on function public.driver_state(text) to anon, authenticated;

-- 5. Fix all existing vehicles now
select public._sync_vehicle_odometer(id) from public.vehicles;
