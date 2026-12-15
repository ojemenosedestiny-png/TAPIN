-- TapIn for Churches, phase 4: the leader's room page.
--  * room_leaders: which team logins lead which rooms. A leader sees the children and notes of those rooms only.
--  * parent_calls: "please come, your child needs you", with when it was sent and seen.
--  * church_call_parent, church_move_child, church_parent_arrived: the only ways to write them. Each one checks that
--    the child is in a room this person leads, and goes in the church audit.

insert into public.features (key, name, description, package, status, sort, kinds) values
  ('call_parent', 'Call a parent', 'A room leader asks a parent to come, on WhatsApp, and sees when it was read.', 'standard', 'coming_soon', 202, '{church}')
on conflict (key) do nothing;

-- Its own id, not (room_id, user_id), so that looking up a user's church stays unambiguous.
create table if not exists public.room_leaders (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  room_id     uuid not null references public.rooms (id) on delete cascade,
  user_id     uuid not null references public.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  unique (room_id, user_id)
);
create index if not exists room_leaders_user on public.room_leaders (user_id);
create index if not exists room_leaders_school on public.room_leaders (school_id);

create or replace function public.check_room_leader() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.rooms r where r.id = new.room_id and r.school_id = new.school_id)
     or not exists (select 1 from public.users u where u.id = new.user_id and u.school_id = new.school_id) then
    raise exception 'room leader belongs to another church';
  end if;
  return new;
end;
$$;
drop trigger if exists room_leaders_ref on public.room_leaders;
create trigger room_leaders_ref before insert or update on public.room_leaders for each row execute function public.check_room_leader();

create table if not exists public.parent_calls (
  id                    uuid primary key default gen_random_uuid(),
  school_id             uuid not null references public.schools (id) on delete cascade,
  checkin_id            uuid not null references public.church_checkins (id) on delete cascade,
  reason                text not null check (reason in ('crying', 'unwell', 'toilet')),
  called_by             uuid references public.users (id) on delete set null,
  sent_at               timestamptz,  -- the first message that went
  seen_at               timestamptz,  -- the first parent who read it
  failed_at             timestamptz,  -- no message could be sent to any parent
  arrived_at            timestamptz,  -- the leader said the parent has come
  shown_on_hall_screen  boolean not null default false,
  created_at            timestamptz not null default now()
);
create index if not exists parent_calls_checkin on public.parent_calls (checkin_id, created_at desc);
create index if not exists parent_calls_school on public.parent_calls (school_id, created_at desc);

-- ---------------------------------------------------------------------------
-- What a leader can do. p_rooms: the rooms they lead; null for a church admin, who may act in any room.
-- ---------------------------------------------------------------------------
create or replace function public.church_call_parent(p_school uuid, p_checkin uuid, p_reason text, p_user uuid, p_rooms uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v public.church_checkins;
  v_call uuid;
begin
  select * into v from public.church_checkins where id = p_checkin and school_id = p_school for update; -- two taps at once: one call
  if v.id is null or v.released_at is not null or (p_rooms is not null and (v.room_id is null or not (v.room_id = any (p_rooms)))) then
    return jsonb_build_object('result', 'gone');
  end if;
  if exists (select 1 from public.parent_calls c where c.checkin_id = v.id and c.arrived_at is null and c.failed_at is null and c.created_at > now() - interval '2 minutes') then
    return jsonb_build_object('result', 'wait');
  end if;
  insert into public.parent_calls (school_id, checkin_id, reason, called_by) values (p_school, v.id, p_reason, p_user) returning id into v_call;
  insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, actor_id, details)
  values (p_school, 'call.' || p_reason, v.session_id, v.child_id, v.id, p_user, jsonb_build_object('call', v_call, 'room', v.room_id));
  return jsonb_build_object('result', 'ok', 'call', v_call, 'child_id', v.child_id, 'family_id', v.family_id, 'room_id', v.room_id);
end;
$$;

-- Another room, for this service only. A child with no room yet can be brought into a room by its leader.
create or replace function public.church_move_child(p_school uuid, p_checkin uuid, p_room uuid, p_user uuid, p_rooms uuid[])
returns text language plpgsql security definer set search_path = '' as $$
declare v public.church_checkins;
begin
  select * into v from public.church_checkins where id = p_checkin and school_id = p_school for update;
  if v.id is null or v.released_at is not null or not exists (select 1 from public.rooms where id = p_room and school_id = p_school) then return 'gone'; end if;
  if p_rooms is not null and not (coalesce(v.room_id, p_room) = any (p_rooms)) then return 'gone'; end if;
  if v.room_id is not distinct from p_room then return 'ok'; end if;
  update public.church_checkins set room_id = p_room where id = v.id;
  insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, actor_id, details)
  values (p_school, 'room.move', v.session_id, v.child_id, v.id, p_user, jsonb_build_object('from', v.room_id, 'to', p_room));
  return 'ok';
end;
$$;

create or replace function public.church_parent_arrived(p_school uuid, p_call uuid, p_user uuid, p_rooms uuid[])
returns text language plpgsql security definer set search_path = '' as $$
declare v public.church_checkins;
begin
  select k.* into v from public.parent_calls c join public.church_checkins k on k.id = c.checkin_id where c.id = p_call and c.school_id = p_school;
  if v.id is null or (p_rooms is not null and (v.room_id is null or not (v.room_id = any (p_rooms)))) then return 'gone'; end if;
  -- An earlier call for the same child is answered too.
  update public.parent_calls set arrived_at = now() where checkin_id = v.id and arrived_at is null;
  if found then
    insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, actor_id, details)
    values (p_school, 'call.arrived', v.session_id, v.child_id, v.id, p_user, jsonb_build_object('call', p_call));
  end if;
  return 'ok';
end;
$$;

-- ---------------------------------------------------------------------------
-- Sent and Seen. A call goes to every parent of the child; the message carries the call's id in vars.call.
-- ---------------------------------------------------------------------------
create index if not exists sms_logs_church_call on public.sms_logs ((vars ->> 'call')) where vars ? 'call';
create index if not exists sms_logs_call_message on public.sms_logs (provider_message_id) where vars ? 'call' and provider_message_id is not null;

create or replace function public.church_call_sent() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_call text := new.vars ->> 'call';
begin
  if exists (select 1 from public.sms_logs where vars ? 'call' and vars ->> 'call' = v_call and status = 'sent') then
    update public.parent_calls set sent_at = coalesce(sent_at, now()), failed_at = null where id::text = v_call and (sent_at is null or failed_at is not null);
  elsif not exists (select 1 from public.sms_logs where vars ? 'call' and vars ->> 'call' = v_call and status in ('queued', 'sending')) then
    update public.parent_calls set sent_at = null, failed_at = now() where id::text = v_call and failed_at is null;
  end if;
  return null;
end;
$$;
drop trigger if exists sms_logs_church_call_sent on public.sms_logs;
create trigger sms_logs_church_call_sent after update of status on public.sms_logs
  for each row when (new.vars ? 'call' and new.status is distinct from old.status) execute function public.church_call_sent();

-- WhatsApp's receipts: which messages were read, and which it could not deliver after all.
create or replace function public.church_call_receipts(p_read text[], p_failed text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.sms_logs set status = 'failed', last_error = 'WhatsApp could not deliver it'
   where vars ? 'call' and provider_message_id = any (p_failed) and status = 'sent';
  update public.parent_calls c set seen_at = now()
    from public.sms_logs m where m.vars ? 'call' and m.provider_message_id = any (p_read) and c.id::text = m.vars ->> 'call' and c.seen_at is null;
end;
$$;

revoke execute on function public.check_room_leader(), public.church_call_sent(),
  public.church_call_parent(uuid, uuid, text, uuid, uuid[]), public.church_move_child(uuid, uuid, uuid, uuid, uuid[]),
  public.church_parent_arrived(uuid, uuid, uuid, uuid[]), public.church_call_receipts(text[], text[]) from public, anon, authenticated;
grant execute on function public.church_call_parent(uuid, uuid, text, uuid, uuid[]), public.church_move_child(uuid, uuid, uuid, uuid, uuid[]),
  public.church_parent_arrived(uuid, uuid, uuid, uuid[]), public.church_call_receipts(text[], text[]) to service_role;

-- ---------------------------------------------------------------------------
-- Access: a church admin reads their own church; leaders see their rooms through the server; only the server writes
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['room_leaders', 'parent_calls'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_school_admin(school_id))', t || '_read', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
