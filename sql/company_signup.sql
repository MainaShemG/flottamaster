-- =====================================================================
-- 05_company_signup.sql
-- FlottaMaster Pro - company self-service sign-up
-- Added: December 2026
--
-- What it does:
--   Updates create_company so that one manager account can own only ONE company.
--   This stops duplicate companies (e.g. from double-clicking "Create company")
--   now that new managers can register themselves on the web page.
--
-- Run ONCE, after files 01-04. It does not delete or change any existing data.
-- =====================================================================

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
  if exists (select 1 from public.company_admins where user_id = auth.uid()) then
    raise exception 'ALREADY_HAS_COMPANY';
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

revoke execute on function public.create_company(text) from public, anon;
grant  execute on function public.create_company(text) to authenticated;
