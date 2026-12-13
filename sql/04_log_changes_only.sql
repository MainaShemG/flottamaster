-- Log only changes made through the manager Edit/Delete functions (they always carry a reason)
create or replace function public._log_shift_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_reason text := nullif(current_setting('app.change_reason', true), '');
begin
  if v_reason is null or auth.uid() is null then
    return coalesce(new, old);   -- normal driver start/close: not a manager change
  end if;
  if tg_op = 'UPDATE' then
    insert into public.shift_changes (company_id, shift_id, action, changed_by, changed_by_email, reason, old_data, new_data)
    values (old.company_id, old.id, 'update', auth.uid(),
            (select email from auth.users where id = auth.uid()), v_reason, to_jsonb(old), to_jsonb(new));
    return new;
  else
    insert into public.shift_changes (company_id, shift_id, action, changed_by, changed_by_email, reason, old_data, new_data)
    values (old.company_id, old.id, 'delete', auth.uid(),
            (select email from auth.users where id = auth.uid()), v_reason, to_jsonb(old), null);
    return old;
  end if;
end;
$$;

-- Remove the wrongly logged test row (edits without a reason)
delete from public.shift_changes where reason is null;
