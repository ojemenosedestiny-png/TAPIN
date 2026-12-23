-- School website (module school_website; feature "website").
--  * website_settings: one row per school. The words, photos and contact details the school writes for its own public
--    website at its TapIn address (emerald.tapinsafe.app), which sections are shown, and whether it is published.
--    Until it is published, the address keeps showing the sign-in page.
--  * website_posts: notices and events the school writes for the website. Only those marked "on the website" are shown.
--  * The "website" bucket: the photos the school uploads for the website. Private, like every other bucket: the server
--    passes a photo on (app/api/site-photo) only while the website is published, the module is on, and the photo is
--    one the school chose for it. Never children's photos from Moments or the register.
-- Written and read by the Director and school admins, through the server. The public site is read by the server only.
-- Nothing in an existing table or flow changes.

-- ---------------------------------------------------------------------------
-- The module and its feature
-- ---------------------------------------------------------------------------
insert into public.modules (key, name, description, package, addon_in, built, sort) values
  ('school_website', 'School website', 'The school''s own website at its TapIn address: about, programmes, notices, events and photos.',
   'standard', '{basic}', true, 175)
on conflict (key) do nothing;
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('website', 'School website', 'The school''s own public website at its TapIn address, written and published from the dashboard.',
   'standard', 'live', 170, '{school}', 'school_website')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.website_settings (
  school_id    uuid primary key references public.schools (id) on delete cascade,
  published    boolean not null default false,
  published_at timestamptz,
  hero_title   text check (hero_title is null or length(trim(hero_title)) between 1 and 80),
  hero_text    text check (hero_text is null or length(trim(hero_text)) between 1 and 300),
  hero_photo   text,
  video_url    text check (video_url is null or (length(video_url) <= 500 and video_url ~ '^https://[^[:space:]]+$')),
  highlights   jsonb not null default '[]' check (jsonb_typeof(highlights) = 'array' and jsonb_array_length(highlights) <= 4),
  about_title  text check (about_title is null or length(trim(about_title)) between 1 and 80),
  about_text   text check (about_text is null or length(trim(about_text)) between 1 and 2000),
  about_photo  text,
  figures      jsonb not null default '[]' check (jsonb_typeof(figures) = 'array' and jsonb_array_length(figures) <= 4),
  programmes   jsonb not null default '[]' check (jsonb_typeof(programmes) = 'array' and jsonb_array_length(programmes) <= 6),
  gallery      jsonb not null default '[]' check (jsonb_typeof(gallery) = 'array' and jsonb_array_length(gallery) <= 12),
  address      text check (address is null or length(trim(address)) between 1 and 300),
  phone        text check (phone is null or phone ~ '^\+234[0-9]{10}$'),
  email        text check (email is null or (length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  hours        text check (hours is null or length(trim(hours)) between 1 and 120),
  map_url      text check (map_url is null or (length(map_url) <= 500 and map_url ~ '^https://[^[:space:]]+$')),
  sections     text[] not null default array['highlights', 'about', 'programmes', 'news', 'gallery', 'contact']
               check (sections <@ array['highlights', 'about', 'programmes', 'news', 'gallery', 'contact']),
  updated_by   uuid references public.users (id) on delete set null,
  updated_at   timestamptz not null default now(),
  -- A photo is always a file in the school's own folder of the website bucket.
  check (hero_photo is null or hero_photo ~ ('^' || school_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$')),
  check (about_photo is null or about_photo ~ ('^' || school_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$')),
  check (not published or hero_title is not null),
  check (published = (published_at is not null))
);
create index if not exists website_settings_updated_by on public.website_settings (updated_by);

create table if not exists public.website_posts (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references public.schools (id) on delete cascade,
  kind       text not null check (kind in ('notice', 'event')),
  title      text not null check (length(trim(title)) between 1 and 120),
  body       text check (body is null or length(trim(body)) between 1 and 1500),
  event_on   date,
  event_time text check (event_time is null or event_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  place      text check (place is null or length(trim(place)) between 1 and 120),
  on_website boolean not null default true,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'event') = (event_on is not null)),
  check (kind = 'event' or (event_time is null and place is null))
);
create index if not exists website_posts_school on public.website_posts (school_id, on_website, kind, event_on);
create index if not exists website_posts_created_by on public.website_posts (created_by);

-- ---------------------------------------------------------------------------
-- Gallery photos stay in the school's own folder; times kept
-- ---------------------------------------------------------------------------
create or replace function public.check_website_settings()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  g jsonb;
begin
  for g in select * from jsonb_array_elements(new.gallery) loop
    if jsonb_typeof(g) <> 'object' or coalesce(g ->> 'path', '') !~ ('^' || new.school_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$')
       or length(coalesce(g ->> 'caption', '')) > 120 then
      raise exception 'website_gallery';
    end if;
  end loop;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists website_settings_check on public.website_settings;
create trigger website_settings_check before insert or update on public.website_settings for each row execute function public.check_website_settings();

create or replace function public.touch_website_post()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists website_posts_touch on public.website_posts;
create trigger website_posts_touch before update on public.website_posts for each row execute function public.touch_website_post();

-- ---------------------------------------------------------------------------
-- Who reads the website's content in the dashboard: the Director and school admins
-- ---------------------------------------------------------------------------
create or replace function public.website_reader(p_school uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.has_role(p_school, 'director', 'school_admin')
$$;
revoke execute on function public.website_reader(uuid) from public, anon;
grant execute on function public.website_reader(uuid) to authenticated, service_role;

do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''website''])) or (select public.is_super_admin())';
begin
  foreach t in array array['website_settings', 'website_posts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.website_reader(school_id))', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Photos: a private bucket of their own (4 MB, photos only). Only the server reads and writes it.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('website', 'website', false, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
