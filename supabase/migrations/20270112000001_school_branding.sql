-- School OS part 3: each school's own web address (<slug>.tapinsafe.app) and look.
-- Every column is optional: a school without them keeps TapIn's address and colours.
alter table public.schools
  add column if not exists slug text,
  add column if not exists primary_color text,
  add column if not exists accent_color text,
  add column if not exists motto text,
  add column if not exists address text,
  add column if not exists phone text,
  add column if not exists email text;

-- Lower-case letters, numbers and single dashes, 3 to 32 characters. The reserved words are TapIn's own addresses
-- (the same list is in lib/school-site.ts).
alter table public.schools drop constraint if exists schools_slug_ok;
alter table public.schools add constraint schools_slug_ok check (
  slug is null or (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 3 and 32
    and slug <> all (array['www','app','api','admin','super','platform','portal','login','auth','mail','email','smtp','ftp','help','support','status','blog','docs','dev','test','staging','preview','cdn','static','assets','tapin','tapinsafe','kiosk','till','pay','billing'])
  )
);
create unique index if not exists schools_slug_key on public.schools (slug);

alter table public.schools drop constraint if exists schools_branding_ok;
alter table public.schools add constraint schools_branding_ok check (
  (primary_color is null or primary_color ~ '^#[0-9a-f]{6}$')
  and (accent_color is null or accent_color ~ '^#[0-9a-f]{6}$')
  and length(coalesce(motto, '')) <= 120
  and length(coalesce(address, '')) <= 200
  and length(coalesce(phone, '')) <= 20
  and length(coalesce(email, '')) <= 200
);

-- "Is there a school at this address?" is asked before anyone signs in, so it answers yes or no and nothing else.
create or replace function public.school_slug_exists(p_slug text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.schools where slug = p_slug)
$$;
revoke all on function public.school_slug_exists(text) from public;
grant execute on function public.school_slug_exists(text) to anon, authenticated, service_role;

-- TapIn sets these on the platform page (service role). Schools' own logins can read them but have no update right:
-- updates on schools are granted column by column.

update public.schools set slug = 'emerald'
where id = '16897068-9eb4-4fa5-a05c-742d98517256' and slug is null;
