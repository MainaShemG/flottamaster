-- =====================================================================
-- 06_photos.sql
-- FlottaMaster Pro - odometer photos stored as evidence
-- Added: December 2026
--
-- What it does:
--   * Creates a PRIVATE storage bucket "odometer-photos" (JPEG only, max 3 MB per file).
--   * Adds start_photo / end_photo columns to shifts.
--   * Drivers (who have no Supabase login) get a one-time "photo ticket" from their PIN
--     session. They may only upload to that exact, unguessable file path, within 15 minutes.
--   * New driver functions driver_start_shift_v2 / driver_close_shift_v2 REQUIRE a photo.
--     The old functions without a photo are switched off for drivers.
--   * Managers can view photos of their own company only.
--
-- Run ONCE, after files 01-05. It does not delete or change existing data.
-- =====================================================================

-- 1. Photo columns on shifts (file path inside the bucket)
alter table public.shifts add column if not exists start_photo text;
alter table public.shifts add column if not exists end_photo text;

-- 2. Private bucket
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('odometer-photos', 'odometer-photos', false, 3145728, array['image/jpeg'])
on conflict (id) do nothing;

-- 3. One-time upload tickets
create table if not exists public.photo_tickets (
  path       text primary key,                       -- e.g. <company_id>/<random>.jpg
  company_id uuid not null references public.companies(id) on delete cascade,
  driver_id  uuid not null references public.drivers(id) on delete cascade,
  used       boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '15 minutes'
);
alter table public.photo_tickets enable row level security;   -- no policies = not readable from the web page

-- Driver asks for a ticket (max 20 per hour, against misuse)
create or replace function public.driver_photo_ticket(p_token text)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  d      public.drivers;
  v_path text;
begin
  d := public._session_driver(p_token);
  if (select count(*) from public.photo_tickets
       where driver_id = d.id and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'TOO_MANY_PHOTOS';
  end if;
  delete from public.photo_tickets where not used and expires_at < now() - interval '1 day';
  v_path := d.company_id::text || '/' || gen_random_uuid()::text || '.jpg';
  insert into public.photo_tickets (path, company_id, driver_id) values (v_path, d.company_id, d.id);
  return v_path;
end;
$$;

-- Used by the storage upload rule: is this a valid, unused, unexpired ticket?
create or replace function public._photo_ticket_ok(p_name text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.photo_tickets
                 where path = p_name and not used and expires_at > now());
$$;

-- Marks a ticket as used after checking the file really was uploaded
create or replace function public._use_photo_ticket(p_driver_id uuid, p_path text)
returns void
language plpgsql security definer
set search_path = public, storage
as $$
begin
  if coalesce(p_path, '') = '' then
    raise exception 'PHOTO_REQUIRED';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'odometer-photos' and name = p_path) then
    raise exception 'INVALID_PHOTO';
  end if;
  update public.photo_tickets set used = true
   where path = p_path and driver_id = p_driver_id and not used;
  if not found then
    raise exception 'INVALID_PHOTO';
  end if;
end;
$$;

-- 4. Storage rules
drop policy if exists odometer_photos_upload on storage.objects;
create policy odometer_photos_upload on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'odometer-photos' and public._photo_ticket_ok(name));

drop policy if exists odometer_photos_read on storage.objects;
create policy odometer_photos_read on storage.objects
  for select to authenticated
  using (bucket_id = 'odometer-photos'
         and public.is_company_admin(((storage.foldername(name))[1])::uuid));

-- 5. Start shift WITH photo
create or replace function public.driver_start_shift_v2(
  p_token text, p_vehicle_id uuid, p_start_km integer, p_photo_path text, p_note text default null)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  d    public.drivers;
  ve   public.vehicles;
  v_id uuid;
begin
  d := public._session_driver(p_token);
  select * into ve from public.vehicles
   where id = p_vehicle_id and company_id = d.company_id and active;
  if not found then
    raise exception 'VEHICLE_NOT_FOUND';
  end if;
  if p_start_km is null or p_start_km < 0 then
    raise exception 'INVALID_START_KM';
  end if;
  if exists (select 1 from public.shifts where driver_id = d.id and status = 'open') then
    raise exception 'DRIVER_HAS_OPEN_SHIFT';
  end if;
  if exists (select 1 from public.shifts where vehicle_id = ve.id and status = 'open') then
    raise exception 'VEHICLE_IN_USE';
  end if;
  perform public._use_photo_ticket(d.id, p_photo_path);
  insert into public.shifts (company_id, date, driver_id, vehicle_id, fuel_card, permits,
                             card_taken, permits_taken, start_km, note, start_photo)
  values (d.company_id, (now() at time zone 'Europe/Budapest')::date, d.id, ve.id,
          ve.fuel_card, ve.permits, true, true, p_start_km, nullif(trim(p_note), ''), p_photo_path)
  returning id into v_id;
  update public.vehicles set odometer = greatest(odometer, p_start_km) where id = ve.id;
  return v_id;
end;
$$;

-- 6. Close shift WITH photo
create or replace function public.driver_close_shift_v2(
  p_token text, p_end_km integer, p_photo_path text, p_note text default null)
returns json
language plpgsql security definer
set search_path = public
as $$
declare
  d  public.drivers;
  sh public.shifts;
begin
  d := public._session_driver(p_token);
  select * into sh from public.shifts
   where driver_id = d.id and status = 'open'
   for update;
  if not found then
    raise exception 'NO_OPEN_SHIFT';
  end if;
  if p_end_km is null or p_end_km < sh.start_km then
    raise exception 'END_KM_LOWER_THAN_START';
  end if;
  perform public._use_photo_ticket(d.id, p_photo_path);
  update public.shifts
     set end_km = p_end_km, status = 'closed', card_returned = true, permits_returned = true,
         note = coalesce(nullif(trim(p_note), ''), note), closed_at = now(), end_photo = p_photo_path
   where id = sh.id;
  update public.vehicles set odometer = greatest(odometer, p_end_km) where id = sh.vehicle_id;
  return json_build_object('shift_id', sh.id, 'distance', p_end_km - sh.start_km);
end;
$$;

-- 7. Permissions
revoke execute on function public._use_photo_ticket(uuid, text) from public, anon, authenticated;
revoke execute on function public._photo_ticket_ok(text) from public;
grant  execute on function public._photo_ticket_ok(text) to anon, authenticated;
grant  execute on function public.driver_photo_ticket(text) to anon, authenticated;
grant  execute on function public.driver_start_shift_v2(text, uuid, integer, text, text) to anon, authenticated;
grant  execute on function public.driver_close_shift_v2(text, integer, text, text) to anon, authenticated;

-- Old functions without a photo: no longer usable by drivers (photo is now required)
revoke execute on function public.driver_start_shift(text, uuid, integer, text) from public, anon, authenticated;
revoke execute on function public.driver_close_shift(text, integer, text) from public, anon, authenticated;
