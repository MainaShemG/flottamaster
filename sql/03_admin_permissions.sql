-- Let logged-in bosses use the tables.
-- The row-level rules still limit each boss to their own company's data.
grant usage on schema public to authenticated;

grant select, update                 on public.companies      to authenticated;
grant select                         on public.company_admins to authenticated;
grant select, insert, update, delete on public.drivers        to authenticated;
grant select, insert, update, delete on public.vehicles       to authenticated;
grant select                         on public.shifts         to authenticated;
grant select                         on public.shift_changes  to authenticated;
