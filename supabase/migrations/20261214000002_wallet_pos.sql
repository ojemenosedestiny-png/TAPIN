-- Wallet phase 3: tuck shop / canteen till and parent controls.
--
-- A vendor's till is a phone or tablet paired like a kiosk (devices.vendor_id set). The vendor taps the items,
-- the child taps their card, and pos_sale decides in one database call: card active, wallet not frozen, no
-- blocked item, under the daily limit, enough money. Prices come from the products table, never the till.
-- Every decision is recorded (approved or declined), and the same till sale sent twice is recorded once.
--
-- Offline: the till keeps selling from its last copy of balances and sends the sales when it's back online.
-- Those can take a balance below zero, but never further than the school's offline limit; anything beyond
-- that is recorded as "unpaid" for the school to follow up, and no money moves.

-- ---------------------------------------------------------------------------------------------------
-- Vendors and their products
-- ---------------------------------------------------------------------------------------------------
create table if not exists public.vendors (
  id                 uuid primary key default gen_random_uuid(),
  school_id          uuid not null references public.schools (id) on delete cascade,
  name               text not null check (length(trim(name)) between 2 and 80),
  kind               text not null default 'tuck_shop' check (kind in ('tuck_shop', 'canteen', 'bookshop', 'other')),
  status             text not null default 'active' check (status in ('active', 'inactive')),
  contact_phone      text check (contact_phone is null or contact_phone ~ '^\+234[0-9]{10}$'),
  payout_schedule    text not null default 'weekly' check (payout_schedule in ('daily', 'weekly')),  -- used by payouts (phase 4)
  commission_percent numeric(5, 2) not null default 0 check (commission_percent between 0 and 50), -- the school's share (phase 4)
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (id, school_id)
);
create index if not exists vendors_school_idx on public.vendors (school_id);

-- Vendor wallets now point at a real vendor (there were none before this migration).
alter table public.wallets drop constraint if exists wallets_vendor_fk;
alter table public.wallets add constraint wallets_vendor_fk foreign key (vendor_id) references public.vendors (id);

-- Categories parents can block: a fixed list so the same word means the same thing in every school.
create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  vendor_id   uuid not null,
  name        text not null check (length(trim(name)) between 1 and 60),
  price_kobo  bigint not null check (price_kobo between 1 and 10000000),
  category    text not null default 'other'
                check (category in ('meals', 'snacks', 'drinks', 'fizzy_drinks', 'sweets', 'stationery', 'other')),
  active      boolean not null default true,
  sort        integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (vendor_id, school_id) references public.vendors (id, school_id) on delete cascade
);
create index if not exists products_vendor_idx on public.products (vendor_id, active, sort);

-- A till: a device paired to one vendor. Gate kiosks have no vendor.
alter table public.devices add column if not exists vendor_id uuid references public.vendors (id) on delete set null;
create or replace function public.check_device_vendor() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.vendor_id is not null and not exists (select 1 from public.vendors v where v.id = new.vendor_id and v.school_id = new.school_id) then
    raise exception 'vendor belongs to another school';
  end if;
  return new;
end;
$$;
drop trigger if exists devices_vendor on public.devices;
create trigger devices_vendor before insert or update of vendor_id, school_id on public.devices
  for each row execute function public.check_device_vendor();

-- ---------------------------------------------------------------------------------------------------
-- School defaults and parent controls
-- ---------------------------------------------------------------------------------------------------
alter table public.wallet_settings
  add column if not exists default_daily_limit_kobo bigint not null default 200000 check (default_daily_limit_kobo between 0 and 10000000), -- ₦2,000
  add column if not exists offline_limit_kobo bigint not null default 50000 check (offline_limit_kobo between 0 and 1000000);             -- ₦500

create table if not exists public.spending_rules (
  student_id          uuid primary key references public.students (id) on delete cascade,
  school_id           uuid not null references public.schools (id) on delete cascade,
  daily_limit_kobo    bigint check (daily_limit_kobo is null or daily_limit_kobo between 0 and 10000000), -- null = the school's default
  low_balance_kobo    bigint check (low_balance_kobo is null or low_balance_kobo between 0 and 10000000), -- null = no alert
  blocked_categories  text[] not null default '{}'
                        check (blocked_categories <@ array['meals', 'snacks', 'drinks', 'fizzy_drinks', 'sweets', 'stationery', 'other']),
  blocked_products    uuid[] not null default '{}' check (cardinality(blocked_products) <= 100),
  purchase_alerts     text not null default 'each' check (purchase_alerts in ('each', 'daily', 'off')),
  updated_by_guardian uuid references public.guardians (id) on delete set null,
  updated_at          timestamptz not null default now()
);
create or replace function public.check_spending_rules_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.students s where s.id = new.student_id and s.school_id = new.school_id) then
    raise exception 'student belongs to another school';
  end if;
  return new;
end;
$$;
drop trigger if exists spending_rules_refs on public.spending_rules;
create trigger spending_rules_refs before insert or update of student_id, school_id on public.spending_rules
  for each row execute function public.check_spending_rules_refs();

-- ---------------------------------------------------------------------------------------------------
-- Sales
-- ---------------------------------------------------------------------------------------------------
create table if not exists public.sales (
  id                    uuid primary key default gen_random_uuid(),
  school_id             uuid not null references public.schools (id) on delete cascade,
  vendor_id             uuid not null references public.vendors (id),
  device_id             uuid references public.devices (id) on delete set null,
  client_id             text not null check (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  student_id            uuid references public.students (id),
  wallet_id             uuid references public.wallets (id),
  card_uid              text check (card_uid is null or card_uid ~ '^[0-9A-F]{8,20}$'),
  total_kobo            bigint not null check (total_kobo > 0),
  -- approved: paid from the wallet. declined: refused at the till, nothing taken.
  -- unpaid: an offline sale that went beyond the offline limit when it synced; the school follows it up.
  status                text not null check (status in ('approved', 'declined', 'unpaid')),
  reason                text check (reason is null or reason in (
                          'unknown_card', 'card_blocked', 'card_frozen', 'wallet_closed', 'item_blocked', 'daily_limit',
                          'insufficient_funds', 'vendor_inactive', 'wallet_frozen', 'wallet_not_found')),
  blocked_item          text check (blocked_item is null or length(blocked_item) <= 60),
  offline               boolean not null default false,
  sold_at               timestamptz not null,         -- when the till made the sale (may be earlier than created_at when offline)
  sale_date             date not null,                -- school-local date, for the daily limit
  balance_after_kobo    bigint,
  ledger_transaction_id uuid references public.ledger_transactions (id),
  created_at            timestamptz not null default now(),
  check ((status = 'approved') = (ledger_transaction_id is not null)),
  check ((status = 'approved') = (reason is null))
);
create unique index if not exists sales_device_client_uidx on public.sales (device_id, client_id);
create index if not exists sales_school_idx on public.sales (school_id, created_at desc);
create index if not exists sales_vendor_idx on public.sales (vendor_id, created_at desc);
create index if not exists sales_student_day_idx on public.sales (student_id, sale_date) where status = 'approved';
create index if not exists sales_unpaid_idx on public.sales (school_id) where status = 'unpaid';

create table if not exists public.sale_items (
  id               uuid primary key default gen_random_uuid(),
  sale_id          uuid not null references public.sales (id) on delete cascade,
  school_id        uuid not null references public.schools (id) on delete cascade,
  product_id       uuid references public.products (id) on delete set null,
  name             text not null,     -- as sold (the product may be renamed or removed later)
  category         text not null,
  unit_price_kobo  bigint not null check (unit_price_kobo > 0),
  qty              integer not null check (qty between 1 and 20)
);
create index if not exists sale_items_sale_idx on public.sale_items (sale_id);

-- A child's wallet may dip below zero only through an offline till sale, and never past ₦10,000 (the most a
-- school can set as its offline limit). Vendor wallets never go below zero.
alter table public.wallets drop constraint if exists wallets_check2;
alter table public.wallets drop constraint if exists wallets_vendor_floor;
alter table public.wallets drop constraint if exists wallets_student_floor;
alter table public.wallets add constraint wallets_vendor_floor check (kind <> 'vendor' or balance_kobo - held_kobo >= 0);
alter table public.wallets add constraint wallets_student_floor check (kind <> 'student' or balance_kobo - held_kobo >= -1000000);

-- ---------------------------------------------------------------------------------------------------
-- ledger_post gains p_floor_kobo (default 0: unchanged for every existing caller)
-- ---------------------------------------------------------------------------------------------------
drop function if exists public.ledger_post(uuid, text, text, jsonb, text, text, jsonb, uuid);
create or replace function public.ledger_post(
  p_school uuid, p_reference text, p_kind text, p_lines jsonb,
  p_status text default 'completed', p_description text default null,
  p_meta jsonb default '{}'::jsonb, p_actor uuid default null,
  p_floor_kobo bigint default 0
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  existing record;
  total_debit bigint := 0;
  total_credit bigint := 0;
  line jsonb;
  amt bigint;
  w record;
  tid uuid;
begin
  if p_status not in ('completed', 'pending') then raise exception 'status must be completed or pending'; end if;
  -- How far below zero a child's wallet may go: 0 for everything online; an offline till sale up to the
  -- school's offline limit (never more than ₦10,000, the same cap the wallets table enforces).
  if p_floor_kobo is null or p_floor_kobo < 0 or p_floor_kobo > 1000000 then raise exception 'floor must be 0 to 1000000 kobo'; end if;
  if p_reference is null or length(trim(p_reference)) = 0 then raise exception 'reference is required'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'a transaction needs at least two lines';
  end if;

  for line in select * from jsonb_array_elements(p_lines) loop
    if line->>'direction' not in ('debit', 'credit') then raise exception 'direction must be debit or credit'; end if;
    if jsonb_typeof(line->'amount_kobo') <> 'number' or (line->>'amount_kobo') !~ '^[0-9]+$' then
      raise exception 'amount_kobo must be a whole number of kobo';
    end if;
    amt := (line->>'amount_kobo')::bigint;
    if amt <= 0 then raise exception 'amount_kobo must be positive'; end if;
    if line->>'direction' = 'debit' then total_debit := total_debit + amt; else total_credit := total_credit + amt; end if;
  end loop;
  if total_debit <> total_credit then
    raise exception 'debits (%) and credits (%) must be equal', total_debit, total_credit;
  end if;

  -- Same reference already posted: report it, change nothing.
  select id, status into existing from public.ledger_transactions where reference = p_reference;
  if found then
    return jsonb_build_object('ok', true, 'transaction_id', existing.id, 'status', existing.status, 'duplicate', true);
  end if;

  -- Lock every wallet involved, always in the same order so two posts can't deadlock.
  perform 1 from public.wallets
    where id in (select (x->>'wallet_id')::uuid from jsonb_array_elements(p_lines) x)
    order by id for update;

  -- The net per wallet (debits minus credits) decides whether it can afford this.
  for w in
    with l as (
      select (x->>'wallet_id')::uuid as wallet_id,
             sum(case when x->>'direction' = 'debit' then (x->>'amount_kobo')::bigint else 0 end) as debit,
             sum(case when x->>'direction' = 'credit' then (x->>'amount_kobo')::bigint else 0 end) as credit
      from jsonb_array_elements(p_lines) x group by 1
    )
    select l.wallet_id, l.debit, l.credit, wl.id as found_id, wl.school_id, wl.kind, wl.status, wl.balance_kobo, wl.held_kobo
    from l left join public.wallets wl on wl.id = l.wallet_id
    order by l.wallet_id
  loop
    if w.found_id is null then return jsonb_build_object('ok', false, 'reason', 'wallet_not_found'); end if;
    if w.school_id <> p_school then raise exception 'wallet is not in this school'; end if;
    if w.status = 'closed' then return jsonb_build_object('ok', false, 'reason', 'wallet_closed'); end if;
    if w.debit > 0 and w.status = 'frozen' then return jsonb_build_object('ok', false, 'reason', 'wallet_frozen'); end if;
    if w.kind in ('student', 'vendor') and w.debit > 0
       and w.balance_kobo - w.held_kobo - w.debit + (case when p_status = 'completed' then w.credit else 0 end)
           < (case when w.kind = 'student' then -p_floor_kobo else 0 end) then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_funds',
                                'available_kobo', w.balance_kobo - w.held_kobo);
    end if;
  end loop;

  insert into public.ledger_transactions (school_id, reference, kind, status, amount_kobo, description, meta, actor_user_id, completed_at)
  values (p_school, p_reference, p_kind, p_status, total_debit, p_description, coalesce(p_meta, '{}'::jsonb), p_actor,
          case when p_status = 'completed' then now() end)
  on conflict (reference) do nothing
  returning id into tid;
  if tid is null then
    select id, status into existing from public.ledger_transactions where reference = p_reference;
    return jsonb_build_object('ok', true, 'transaction_id', existing.id, 'status', existing.status, 'duplicate', true);
  end if;

  insert into public.ledger_entries (transaction_id, school_id, wallet_id, direction, amount_kobo)
  select tid, p_school, (x->>'wallet_id')::uuid, x->>'direction', (x->>'amount_kobo')::bigint
  from jsonb_array_elements(p_lines) x;

  if p_status = 'completed' then
    update public.wallets wl set balance_kobo = wl.balance_kobo + n.net, updated_at = now()
    from (
      select (x->>'wallet_id')::uuid as wallet_id,
             sum(case when x->>'direction' = 'credit' then (x->>'amount_kobo')::bigint else -(x->>'amount_kobo')::bigint end) as net
      from jsonb_array_elements(p_lines) x group by 1
    ) n where wl.id = n.wallet_id;
  else
    update public.wallets wl set held_kobo = wl.held_kobo + n.debit, updated_at = now()
    from (
      select (x->>'wallet_id')::uuid as wallet_id, sum((x->>'amount_kobo')::bigint) as debit
      from jsonb_array_elements(p_lines) x where x->>'direction' = 'debit' group by 1
    ) n where wl.id = n.wallet_id;
  end if;

  return jsonb_build_object('ok', true, 'transaction_id', tid, 'status', p_status, 'duplicate', false);
end;
$$;
-- ---------------------------------------------------------------------------------------------------
-- Freeze, unfreeze or close a wallet. Closing needs an empty wallet (refund first); a closed wallet stays closed.
-- ---------------------------------------------------------------------------------------------------
create or replace function public.wallet_set_status(p_wallet uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record;
begin
  if p_status not in ('active', 'frozen', 'closed') then raise exception 'status must be active, frozen or closed'; end if;
  select id, status, balance_kobo, held_kobo into w from public.wallets where id = p_wallet for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if w.status = 'closed' then return jsonb_build_object('ok', false, 'reason', 'wallet_closed'); end if;
  if p_status = 'closed' and (w.balance_kobo <> 0 or w.held_kobo <> 0) then
    return jsonb_build_object('ok', false, 'reason', 'balance_not_zero', 'balance_kobo', w.balance_kobo);
  end if;
  update public.wallets set status = p_status, updated_at = now() where id = p_wallet;
  return jsonb_build_object('ok', true, 'status', p_status, 'previous', w.status);
end;
$$;

-- ---------------------------------------------------------------------------------------------------
-- One till sale, decided in one call.
--   p_items: [{"product_id": uuid, "qty": 1..20}, ...]  (prices are taken from products, never from the till)
--   p_offline: the till sold it while offline and is sending it now (the goods are already handed over)
-- Returns {"ok": approved?, "status", "reason", "sale_id", "total_kobo", "balance_kobo", "student": {...},
--          "blocked_item", "daily_left_kobo", "low_balance_crossed", "purchase_alerts", "duplicate"}
-- ---------------------------------------------------------------------------------------------------
create or replace function public.pos_sale(
  p_device uuid, p_card_uid text, p_items jsonb, p_client_id text, p_sold_at timestamptz, p_offline boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d record; v record; c record; st record; w record; r record; s record; ex record; it jsonb; p record;
  wid uuid; vwid uuid; sid uuid := gen_random_uuid(); posted jsonb;
  tz text; day date; total bigint := 0; spent bigint := 0; lim bigint; floor_k bigint := 0;
  v_status text := 'approved'; v_reason text; v_blocked text; low_crossed boolean := false; v_alerts text := 'each';
  items jsonb := '[]'::jsonb; v_uid text := upper(coalesce(p_card_uid, '')); before_k bigint; after_k bigint;
begin
  select null::uuid as id, null::text as first_name, null::text as last_name, null::text as photo_url, null::text as status into st;
  if p_client_id is null or p_client_id !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'bad client id'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 30 then raise exception 'one to 30 items'; end if;
  if p_sold_at is null or p_sold_at > now() + interval '5 minutes' or p_sold_at < now() - interval '7 days' then raise exception 'bad sale time'; end if;

  -- The till and its vendor.
  select dv.id, dv.school_id, dv.vendor_id, dv.revoked_at into d from public.devices dv where dv.id = p_device;
  if not found or d.revoked_at is not null or d.vendor_id is null then raise exception 'this device is not a till'; end if;

  -- Sent before (a retry, or the offline queue sending twice): the first answer stands.
  select * into ex from public.sales where device_id = p_device and client_id = p_client_id;
  if found then
    return jsonb_build_object('ok', ex.status = 'approved', 'status', ex.status, 'reason', ex.reason, 'sale_id', ex.id,
      'total_kobo', ex.total_kobo, 'balance_kobo', ex.balance_after_kobo, 'blocked_item', ex.blocked_item, 'duplicate', true);
  end if;

  select vn.id, vn.status, vn.name into v from public.vendors vn where vn.id = d.vendor_id;
  select coalesce(sc.timezone, 'Africa/Lagos') into tz from public.schools sc where sc.id = d.school_id;
  day := (p_sold_at at time zone tz)::date;

  -- The items, at today's prices from the database.
  for it in select * from jsonb_array_elements(p_items) loop
    if (it->>'qty') !~ '^[0-9]+$' or (it->>'qty')::int not between 1 and 20 then raise exception 'quantity must be 1 to 20'; end if;
    select pr.id, pr.name, pr.category, pr.price_kobo, pr.active into p from public.products pr
      where pr.id = (it->>'product_id')::uuid and pr.vendor_id = d.vendor_id;
    if not found then raise exception 'product is not sold here'; end if;
    if not p.active and not p_offline then raise exception 'product is not on sale'; end if;
    total := total + p.price_kobo * (it->>'qty')::int;
    items := items || jsonb_build_object('product_id', p.id, 'name', p.name, 'category', p.category, 'price', p.price_kobo, 'qty', (it->>'qty')::int);
  end loop;

  -- The card and the child.
  select cd.id, cd.status, cd.holder_id into c from public.cards cd
    where cd.uid = v_uid and cd.school_id = d.school_id and cd.holder_type = 'student';
  if not found then
    v_status := 'declined'; v_reason := 'unknown_card';
  else
    select sd.id, sd.first_name, sd.last_name, sd.photo_url, sd.status into st from public.students sd where sd.id = c.holder_id;
    if c.status <> 'active' or st.status <> 'active' then v_status := 'declined'; v_reason := 'card_blocked'; end if;
  end if;
  if v_status = 'approved' and v.status <> 'active' and not p_offline then v_status := 'declined'; v_reason := 'vendor_inactive'; end if;

  if v_status = 'approved' then
    wid := public.ensure_wallet(d.school_id, 'student', st.id, null);
    vwid := public.ensure_wallet(d.school_id, 'vendor', null, d.vendor_id);
    -- Lock both wallets (same order as ledger_post), so two taps at once are decided one after the other.
    perform 1 from public.wallets where id in (wid, vwid) order by id for update;
    select id, status, balance_kobo, held_kobo into w from public.wallets where id = wid;
    select * into r from public.spending_rules where student_id = st.id;
    v_alerts := coalesce(r.purchase_alerts, 'each');
    select * into s from public.wallet_settings where school_id = d.school_id;
    before_k := w.balance_kobo - w.held_kobo;
    lim := coalesce(r.daily_limit_kobo, s.default_daily_limit_kobo, 200000);
    select coalesce(sum(sl.total_kobo), 0) into spent from public.sales sl
      where sl.student_id = st.id and sl.sale_date = day and sl.status = 'approved';

    if p_offline then
      -- Already handed over: take the money if the wallet can go that far, otherwise record it as unpaid.
      floor_k := coalesce(s.offline_limit_kobo, 50000);
    elsif w.status = 'frozen' then v_status := 'declined'; v_reason := 'card_frozen';
    elsif w.status = 'closed' then v_status := 'declined'; v_reason := 'wallet_closed';
    else
      select x->>'name' into v_blocked from jsonb_array_elements(items) x
        where (x->>'category') = any(coalesce(r.blocked_categories, '{}'))
           or (x->>'product_id')::uuid = any(coalesce(r.blocked_products, '{}'))
        limit 1;
      if v_blocked is not null then v_status := 'declined'; v_reason := 'item_blocked';
      elsif spent + total > lim then v_status := 'declined'; v_reason := 'daily_limit';
      end if;
    end if;

    if v_status = 'approved' then
      posted := public.ledger_post(d.school_id, 'sale:' || p_device || ':' || p_client_id, 'purchase',
        jsonb_build_array(
          jsonb_build_object('wallet_id', wid, 'direction', 'debit', 'amount_kobo', total),
          jsonb_build_object('wallet_id', vwid, 'direction', 'credit', 'amount_kobo', total)),
        'completed', left(v.name || ': ' || st.first_name || ' ' || st.last_name, 300),
        jsonb_build_object('sale_id', sid, 'offline', p_offline), null, floor_k);
      if not (posted->>'ok')::boolean then
        v_status := case when p_offline then 'unpaid' else 'declined' end;
        v_reason := posted->>'reason';
      end if;
    end if;
    select balance_kobo - held_kobo into after_k from public.wallets where id = wid;
    low_crossed := v_status = 'approved' and r.low_balance_kobo is not null and before_k >= r.low_balance_kobo and after_k < r.low_balance_kobo;
  end if;

  insert into public.sales (id, school_id, vendor_id, device_id, client_id, student_id, wallet_id, card_uid, total_kobo, status, reason,
                            blocked_item, offline, sold_at, sale_date, balance_after_kobo, ledger_transaction_id)
  values (sid, d.school_id, d.vendor_id, p_device, p_client_id, st.id, wid, nullif(v_uid, ''), total, v_status, v_reason,
          v_blocked, p_offline, p_sold_at, day, after_k, case when v_status = 'approved' then (posted->>'transaction_id')::uuid end)
  on conflict (device_id, client_id) do nothing;
  if not found then
    -- The same sale arrived twice at the same moment: the other one was recorded (the ledger reference is shared, so no double charge).
    select * into ex from public.sales where device_id = p_device and client_id = p_client_id;
    return jsonb_build_object('ok', ex.status = 'approved', 'status', ex.status, 'reason', ex.reason, 'sale_id', ex.id,
      'total_kobo', ex.total_kobo, 'balance_kobo', ex.balance_after_kobo, 'blocked_item', ex.blocked_item, 'duplicate', true);
  end if;
  insert into public.sale_items (sale_id, school_id, product_id, name, category, unit_price_kobo, qty)
  select sid, d.school_id, (x->>'product_id')::uuid, x->>'name', x->>'category', (x->>'price')::bigint, (x->>'qty')::int
  from jsonb_array_elements(items) x;

  return jsonb_build_object(
    'ok', v_status = 'approved', 'status', v_status, 'reason', v_reason, 'sale_id', sid, 'total_kobo', total,
    'balance_kobo', after_k, 'blocked_item', v_blocked, 'duplicate', false,
    'daily_left_kobo', case when st.id is not null and lim is not null then greatest(lim - spent - case when v_status = 'approved' then total else 0 end, 0) end,
    'low_balance_crossed', low_crossed, 'purchase_alerts', v_alerts,
    'student', case when st.id is not null then jsonb_build_object('id', st.id, 'first_name', st.first_name, 'last_name', st.last_name, 'photo_url', st.photo_url) end);
end;
$$;

revoke execute on function
  public.ledger_post(uuid, text, text, jsonb, text, text, jsonb, uuid, bigint),
  public.wallet_set_status(uuid, text),
  public.pos_sale(uuid, text, jsonb, text, timestamptz, boolean),
  public.check_device_vendor(), public.check_spending_rules_refs()
from public, anon, authenticated;
grant execute on function
  public.ledger_post(uuid, text, text, jsonb, text, text, jsonb, uuid, bigint),
  public.wallet_set_status(uuid, text),
  public.pos_sale(uuid, text, jsonb, text, timestamptz, boolean)
to service_role;

-- ---------------------------------------------------------------------------------------------------
-- Access: people read; only the server writes (vendors and products through the dashboard's server actions,
-- sales only through pos_sale).
-- ---------------------------------------------------------------------------------------------------
alter table public.vendors enable row level security;
alter table public.products enable row level security;
alter table public.spending_rules enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
revoke all on public.vendors, public.products, public.spending_rules, public.sales, public.sale_items from anon;
revoke insert, update, delete, truncate on public.vendors, public.products, public.spending_rules, public.sales, public.sale_items from authenticated;

drop policy if exists vendors_read on public.vendors;
create policy vendors_read on public.vendors for select to authenticated using (public.is_school_member(school_id));
drop policy if exists products_read on public.products;
create policy products_read on public.products for select to authenticated using (public.is_school_member(school_id));
drop policy if exists spending_rules_read on public.spending_rules;
create policy spending_rules_read on public.spending_rules for select to authenticated
  using (public.is_school_admin(school_id) or public.is_parent_of(student_id));
drop policy if exists sales_read on public.sales;
create policy sales_read on public.sales for select to authenticated
  using (public.is_school_admin(school_id) or (student_id is not null and public.is_parent_of(student_id)));
drop policy if exists sale_items_read on public.sale_items;
create policy sale_items_read on public.sale_items for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id
                 and (public.is_school_admin(s.school_id) or (s.student_id is not null and public.is_parent_of(s.student_id)))));

do $$
declare t text;
begin
  foreach t in array array['vendors', 'products', 'spending_rules', 'sales', 'sale_items'] loop
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;

-- The WhatsApp assistant's "Which child?" for LOST (freeze the card) and FOUND (unfreeze it).
alter table public.whatsapp_pending drop constraint if exists whatsapp_pending_intent_check;
alter table public.whatsapp_pending add constraint whatsapp_pending_intent_check
  check (intent in ('code', 'absent', 'early', 'early_time', 'topup', 'topup_amount', 'lost', 'found'));
