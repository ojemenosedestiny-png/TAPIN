-- New World Emerald Private School's admin becomes its Director (confirmed by the owner, 21 December 2026).
-- Run only once the code that knows the Director role is live. Exactly one login changes; if it isn't there any
-- more, or already is the Director, nothing happens.
do $$
declare
  v_user   constant uuid := '3c96af97-ed4c-42e2-89e4-e57f94663814';
  v_school constant uuid := '16897068-9eb4-4fa5-a05c-742d98517256';
  v_staff  uuid;
begin
  select staff_id into v_staff from public.school_members where user_id = v_user and school_id = v_school and role = 'school_admin';
  if not found then return; end if;
  perform public.member_update(v_user, v_school, 'school_admin', 'director', v_staff);
  insert into public.audit_logs (school_id, actor_id, action, entity, entity_id, details)
  values (v_school, null, 'user.update', 'users', v_user, '{"from": "school_admin", "role": "director"}');
end $$;
