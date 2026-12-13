-- =====================================================================
-- FlottaMaster Pro - Supabase database v1 (multi-company)
-- Run in: Supabase Dashboard > SQL Editor > New query > paste > Run
-- Run ONCE on an empty project. If you already ran the old script, first run:
--   drop table if exists shifts, drivers, vehicles, app_settings cascade;
-- Errors are returned as English CODES (e.g. WRONG_PIN); the web page
-- translates them into Hungarian or English for the user.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. COMPANIES AND COMPANY ADMINS (boss = Supabase Auth user with email)
-- ---------------------------------------------------------------------
create table public.companies (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  join_code   text not null unique,          -- drivers type this code to find their company
  created_at  timestamptz not null default now()
);

create table public.company_admins (
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       text not null default 'owner' check (role in ('owner', 'dispatcher')),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);

-- ---------------------------------------------------------------------
-- 2. DRIVERS (PIN stored only as a hash)
-- ---------------------------------------------------------------------
create table public.drivers (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies(id) on delete cascade,
  name            text not null,
  phone           text,
  license         text,
  gki_expiry      date,
  pin_hash        text not null,
  failed_attempts integer not null default 0,
  locked_until    timestamptz,
  active          boolean not null default true,
  created_at      timestamptz not null default now()
);
create index drivers_company_idx on public.drivers(company_id);

-- ---------------------------------------------------------------------
-- 3. VEHICLES
-- ---------------------------------------------------------------------
create table public.vehicles (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  plate         text not null,
  type          text not null,
  model         text not null,
  odometer      integer not null default 0 check (odometer >= 0),
  fuel_card     text,
  permits       text,
  mot_expiry    date,
  permit_expiry date,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (company_id, plate)
);
create index vehicles_company_idx on public.vehicles(company_id);

-- ---------------------------------------------------------------------
-- 4. SHIFTS / LOGBOOK
-- ---------------------------------------------------------------------
create table public.shifts (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.companies(id) on delete cascade,
  date             date not null default (now() at time zone 'Europe/Budapest')::date,
  driver_id        uuid references public.drivers(id) on delete set null,
  vehicle_id       uuid references public.vehicles(id) on delete set null,
  fuel_card        text,
  permits          text,
  card_taken       boolean not null default false,
  permits_taken    boolean not null default false,
  card_returned    boolean not null default false,
  permits_returned boolean not null default false,
  start_km         integer not null check (start_km >= 0),
  end_km           integer,
  distance         integer generated always as (coalesce(end_km - start_km, 0)) stored,
  status           text not null default 'open' check (status in ('open', 'closed')),
  note             text,
  created_at       timestamptz not null default now(),
  closed_at        timestamptz,
  constraint shifts_end_after_start check (end_km is null or end_km >= start_km),
  constraint shifts_closed_needs_end check (status = 'open' or end_km is not null)
);
create index shifts_company_date_idx on public.shifts(company_id, date);
-- A driver and a vehicle can each have only ONE open shift at a time
create unique index shifts_one_open_per_driver  on public.shifts(driver_id)  where status = 'open';
create unique index shifts_one_open_per_vehicle on public.shifts(vehicle_id) where status = 'open';

-- ---------------------------------------------------------------------
-- 5. DRIVER SESSIONS ("remember me" token; the PIN is never stored in the browser)
-- ---------------------------------------------------------------------
create table public.driver_sessions (
  token      text primary key default encode(extensions.gen_random_bytes(32), 'hex'),
  driver_id  uuid not null references public.drivers(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '30 days',
  created_at timestamptz not null default now()
);

-- =====================================================================
-- 6. SECURITY: ROW LEVEL SECURITY (each company sees only its own data)
-- =====================================================================
create or replace function public.is_company_admin(p_company_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.company_admins
    where company_id = p_company_id and user_id = auth.uid()
  );
$$;

alter table public.companies       enable row level security;
alter table public.company_admins  enable row level security;
alter table public.drivers         enable row level security;
alter table public.vehicles        enable row level security;
alter table public.shifts          enable row level security;
alter table public.driver_sessions enable row level security;  -- no policy = nobody can read it directly

create policy companies_select on public.companies
  for select to authenticated using (public.is_company_admin(id));
create policy companies_update on public.companies
  for update to authenticated using (public.is_company_admin(id)) with check (public.is_company_admin(id));

create policy company_admins_select on public.company_admins
  for select to authenticated using (user_id = auth.uid() or public.is_company_admin(company_id));

create policy drivers_admin_all on public.drivers
  for all to authenticated
  using (public.is_company_admin(company_id)) with check (public.is_company_admin(company_id));

create policy vehicles_admin_all on public.vehicles
  for all to authenticated
  using (public.is_company_admin(company_id)) with check (public.is_company_admin(company_id));

create policy shifts_admin_all on public.shifts
  for all to authenticated
  using (public.is_company_admin(company_id)) with check (public.is_company_admin(company_id));

-- =====================================================================
-- 7. BOSS FUNCTIONS (called by a logged-in admin)
-- =====================================================================

-- Create a new company; the caller becomes its 'owner'
create or replace function public.create_company(p_name text)
returns uuid
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id   uuid;
  v_code text;
begin
  if auth.uid() is null then
    raise exception 'LOGIN_REQUIRED';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'COMPANY_NAME_REQUIRED';
  end if;
  loop
    v_code := upper(encode(gen_random_bytes(3), 'hex'));   -- e.g. 'A3F09C'
    exit when not exists (select 1 from public.companies where join_code = v_code);
  end loop;
  insert into public.companies (name, join_code) values (trim(p_name), v_code)
  returning id into v_id;
  insert into public.company_admins (company_id, user_id, role) values (v_id, auth.uid(), 'owner');
  return v_id;
end;
$$;

-- Add a driver with a PIN (PIN is hashed before saving)
create or replace function public.admin_add_driver(
  p_company_id uuid, p_name text, p_phone text, p_pin text,
  p_license text default null, p_gki_expiry date default null)
returns uuid
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  if not public.is_company_admin(p_company_id) then
    raise exception 'NOT_ALLOWED';
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    raise exception 'PIN_MUST_BE_4_DIGITS';
  end if;
  insert into public.drivers (company_id, name, phone, license, gki_expiry, pin_hash)
  values (p_company_id, trim(p_name), p_phone, p_license, p_gki_expiry, crypt(p_pin, gen_salt('bf')))
  returning id into v_id;
  return v_id;
end;
$$;

-- Reset a driver's PIN (logs the driver out on all devices)
create or replace function public.admin_set_driver_pin(p_driver_id uuid, p_pin text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_company uuid;
begin
  select company_id into v_company from public.drivers where id = p_driver_id;
  if v_company is null or not public.is_company_admin(v_company) then
    raise exception 'NOT_ALLOWED';
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    raise exception 'PIN_MUST_BE_4_DIGITS';
  end if;
  update public.drivers
     set pin_hash = crypt(p_pin, gen_salt('bf')), failed_attempts = 0, locked_until = null
   where id = p_driver_id;
  delete from public.driver_sessions where driver_id = p_driver_id;
end;
$$;

-- =====================================================================
-- 8. DRIVER TERMINAL FUNCTIONS (no email login; company code + PIN)
-- =====================================================================

-- Internal helper: token -> driver (cannot be called from the web page)
create or replace function public._session_driver(p_token text)
returns public.drivers
language plpgsql stable security definer
set search_path = public
as $$
declare
  d public.drivers;
begin
  select dr.* into d
    from public.driver_sessions s
    join public.drivers dr on dr.id = s.driver_id
   where s.token = p_token and s.expires_at > now() and dr.active;
  if not found then
    raise exception 'SESSION_EXPIRED';
  end if;
  return d;
end;
$$;

-- Step 1: list of drivers for a company code
create or replace function public.driver_list(p_join_code text)
returns table (id uuid, name text, has_open_shift boolean)
language sql stable security definer
set search_path = public
as $$
  select d.id, d.name,
         exists (select 1 from public.shifts s where s.driver_id = d.id and s.status = 'open')
    from public.drivers d
    join public.companies c on c.id = d.company_id
   where c.join_code = upper(trim(p_join_code)) and d.active
   order by d.name;
$$;

-- Step 2: check PIN -> token (5 wrong tries = 15 min lock)
create or replace function public.driver_login(p_join_code text, p_driver_id uuid, p_pin text)
returns json
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  d       public.drivers;
  v_token text;
begin
  select dr.* into d
    from public.drivers dr
    join public.companies c on c.id = dr.company_id
   where dr.id = p_driver_id and c.join_code = upper(trim(p_join_code)) and dr.active;
  if not found then
    return json_build_object('ok', false, 'error', 'UNKNOWN_DRIVER_OR_CODE');
  end if;
  if d.locked_until is not null and d.locked_until > now() then
    return json_build_object('ok', false, 'error', 'TOO_MANY_ATTEMPTS');
  end if;
  if d.pin_hash <> crypt(coalesce(p_pin, ''), d.pin_hash) then
    update public.drivers
       set failed_attempts = failed_attempts + 1,
           locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else null end
     where id = d.id;
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  update public.drivers set failed_attempts = 0, locked_until = null where id = d.id;
  delete from public.driver_sessions where expires_at < now();
  insert into public.driver_sessions (driver_id, company_id) values (d.id, d.company_id)
  returning token into v_token;
  return json_build_object('ok', true, 'token', v_token, 'driver_id', d.id, 'name', d.name);
end;
$$;

-- Step 3 data: open shift, free vehicles (with suggested km), last 5 entries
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
               greatest(ve.odometer,
                        coalesce((select max(s2.end_km) from public.shifts s2 where s2.vehicle_id = ve.id), 0)
               ) as suggested_km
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

-- Start a shift
create or replace function public.driver_start_shift(
  p_token text, p_vehicle_id uuid, p_start_km integer, p_note text default null)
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
  insert into public.shifts (company_id, date, driver_id, vehicle_id, fuel_card, permits,
                             card_taken, permits_taken, start_km, note)
  values (d.company_id, (now() at time zone 'Europe/Budapest')::date, d.id, ve.id,
          ve.fuel_card, ve.permits, true, true, p_start_km, nullif(trim(p_note), ''))
  returning id into v_id;
  update public.vehicles set odometer = greatest(odometer, p_start_km) where id = ve.id;
  return v_id;
end;
$$;

-- Close a shift
create or replace function public.driver_close_shift(
  p_token text, p_end_km integer, p_note text default null)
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
  update public.shifts
     set end_km = p_end_km, status = 'closed', card_returned = true, permits_returned = true,
         note = coalesce(nullif(trim(p_note), ''), note), closed_at = now()
   where id = sh.id;
  update public.vehicles set odometer = greatest(odometer, p_end_km) where id = sh.vehicle_id;
  return json_build_object('shift_id', sh.id, 'distance', p_end_km - sh.start_km);
end;
$$;

-- Log out / lock button
create or replace function public.driver_logout(p_token text)
returns void
language sql security definer
set search_path = public
as $$
  delete from public.driver_sessions where token = p_token;
$$;

-- =====================================================================
-- 9. PERMISSIONS: who may call which function
-- =====================================================================
revoke execute on function public._session_driver(text) from public, anon, authenticated;

revoke execute on function public.create_company(text) from public, anon;
revoke execute on function public.admin_add_driver(uuid, text, text, text, text, date) from public, anon;
revoke execute on function public.admin_set_driver_pin(uuid, text) from public, anon;
grant  execute on function public.create_company(text) to authenticated;
grant  execute on function public.admin_add_driver(uuid, text, text, text, text, date) to authenticated;
grant  execute on function public.admin_set_driver_pin(uuid, text) to authenticated;

grant execute on function public.driver_list(text) to anon, authenticated;
grant execute on function public.driver_login(text, uuid, text) to anon, authenticated;
grant execute on function public.driver_state(text) to anon, authenticated;
grant execute on function public.driver_start_shift(text, uuid, integer, text) to anon, authenticated;
grant execute on function public.driver_close_shift(text, integer, text) to anon, authenticated;
grant execute on function public.driver_logout(text) to anon, authenticated;
