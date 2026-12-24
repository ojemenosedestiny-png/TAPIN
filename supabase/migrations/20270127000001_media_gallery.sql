-- School OS step 8, part G: the media gallery (module media_gallery; feature "gallery"). Moments stay as they are.
--  * gallery_albums: an album of event photos and videos ("Inter-house Sports 2026"), shared with the whole school, one
--    class, or only the parents of the children tagged in it (they see only the photos their own child is in).
--    Downloads are allowed or not, per album. Kept until the school's limit (6, 12 or 24 months) or until deleted.
--  * gallery_items: one photo or video. Photos are made upright and stripped of location data by the server; videos
--    (MP4, WebM or MOV, at most 50 MB) go straight to the private bucket through a one-time upload link.
--  * gallery_tags: which children are in an item. Uses the same photo consent as Moments: a child can only be tagged
--    with a yes from a parent and no "no" (the database checks). A "no" later removes the child's tags.
--  * Whole-school and class albums: the person publishing confirms that none of the children whose parents said no
--    appear (they see that list while publishing). Recorded with who and when.
--  * gallery_team: staff who may make albums (directors and school admins always may).
--  * gallery_reports: a parent reports an item; it is hidden at once until a school admin reviews it.
--  * Files: the private "gallery" bucket. Parents see items through 5-minute links; with downloads off, photos carry
--    the parent's first name and the date.
--  * Nothing here is readable or writable through the API: only the server reads it, for the right people.
-- Changes to existing tables: none.

-- ---------------------------------------------------------------------------
-- The feature, in its module (already built: Moments)
-- ---------------------------------------------------------------------------
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('gallery', 'Media gallery', 'Albums of event photos and videos for the whole school, one class, or the parents of the children in them.',
   'premium', 'live', 171, '{school}', 'media_gallery')
on conflict (key) do nothing;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('gallery', 'gallery', false, 52428800, array['image/jpeg', 'video/mp4', 'video/webm', 'video/quicktime'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.gallery_settings (
  school_id    uuid primary key references public.schools (id) on delete cascade,
  keep_months  integer not null default 12 check (keep_months in (6, 12, 24)),
  updated_by   uuid references public.users (id) on delete set null,
  updated_at   timestamptz not null default now()
);

create table if not exists public.gallery_team (
  school_id  uuid not null references public.schools (id) on delete cascade,
  user_id    uuid not null references public.users (id) on delete cascade,
  added_by   uuid references public.users (id) on delete set null,
  added_at   timestamptz not null default now(),
  primary key (school_id, user_id)
);
create index if not exists gallery_team_user on public.gallery_team (user_id);

create table if not exists public.gallery_albums (
  id                    uuid primary key default gen_random_uuid(),
  school_id             uuid not null references public.schools (id) on delete cascade,
  title                 text not null check (length(trim(title)) between 2 and 80),
  note                  text check (note is null or length(trim(note)) between 1 and 300),
  event_date            date not null,
  audience              text not null check (audience in ('school', 'class', 'tagged')),
  class_id              uuid references public.classes (id) on delete set null,
  allow_download        boolean not null default false,
  status                text not null default 'draft' check (status in ('draft', 'published')),
  cover_item_id         uuid,
  consent_confirmed_by  uuid references public.users (id) on delete set null,
  consent_confirmed_at  timestamptz,
  published_at          timestamptz,
  expires_at            timestamptz,
  created_by            uuid references public.users (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (audience = 'class' or class_id is null),
  check ((status = 'draft') = (published_at is null)),
  check (status = 'draft' or expires_at is not null),
  -- A whole-school or class album is published only after the "no photos" list was checked.
  check (status = 'draft' or audience = 'tagged' or consent_confirmed_at is not null)
);
create index if not exists gallery_albums_school on public.gallery_albums (school_id, status, event_date desc);
create index if not exists gallery_albums_class on public.gallery_albums (class_id) where class_id is not null;
create index if not exists gallery_albums_expiry on public.gallery_albums (expires_at) where status = 'published';

create table if not exists public.gallery_items (
  id          uuid primary key default gen_random_uuid(),
  album_id    uuid not null references public.gallery_albums (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  kind        text not null check (kind in ('photo', 'video')),
  path        text not null unique,
  thumb_path  text,
  mime        text not null check (mime in ('image/jpeg', 'video/mp4', 'video/webm', 'video/quicktime')),
  bytes       bigint not null check (bytes between 1 and 52428800),
  width       integer check (width is null or width between 16 and 8000),
  height      integer check (height is null or height between 16 and 8000),
  caption     text check (caption is null or length(trim(caption)) between 1 and 140),
  sort        integer not null default 0,
  hidden_at   timestamptz,       -- reported by a parent and waiting for the school
  created_by  uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  check ((kind = 'photo') = (mime = 'image/jpeg')),
  check (kind = 'video' or (thumb_path is not null and width is not null and height is not null))
);
create index if not exists gallery_items_album on public.gallery_items (album_id, sort, created_at);
create index if not exists gallery_items_school on public.gallery_items (school_id);

-- The cover is a plain reference (no foreign key), so a backup restores albums before their items. The trigger
-- below checks it whenever it's changed, and deleting the cover item clears it.

create table if not exists public.gallery_tags (
  item_id     uuid not null references public.gallery_items (id) on delete cascade,
  student_id  uuid not null references public.students (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  tagged_by   uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (item_id, student_id)
);
create index if not exists gallery_tags_student on public.gallery_tags (student_id);
create index if not exists gallery_tags_school on public.gallery_tags (school_id);

create table if not exists public.gallery_reports (
  id           uuid primary key default gen_random_uuid(),
  item_id      uuid not null references public.gallery_items (id) on delete cascade,
  school_id    uuid not null references public.schools (id) on delete cascade,
  guardian_id  uuid references public.guardians (id) on delete set null,
  reason       text not null check (length(trim(reason)) between 2 and 300),
  created_at   timestamptz not null default now(),
  reviewed_by  uuid references public.users (id) on delete set null,
  reviewed_at  timestamptz,
  decision     text check (decision is null or decision in ('restore', 'delete')),
  check ((decision is null) = (reviewed_at is null))
);
create index if not exists gallery_reports_open on public.gallery_reports (school_id) where reviewed_at is null;
create index if not exists gallery_reports_item on public.gallery_reports (item_id);

-- ---------------------------------------------------------------------------
-- The walls between schools, checked by the database
-- ---------------------------------------------------------------------------
create or replace function public.check_gallery_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'gallery_team' then
    if not exists (select 1 from public.users u where u.id = new.user_id and u.school_id = new.school_id and u.role <> 'super_admin') then
      raise exception 'gallery_team_not_staff';
    end if;
  elsif tg_table_name = 'gallery_albums' then
    if new.class_id is not null and not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
      raise exception 'gallery_class_other_school';
    end if;
    if new.audience = 'class' and new.class_id is null and new.status = 'published' then
      raise exception 'gallery_class_missing';
    end if;
    if tg_op = 'UPDATE' and new.cover_item_id is distinct from old.cover_item_id and new.cover_item_id is not null
       and not exists (select 1 from public.gallery_items i where i.id = new.cover_item_id and i.album_id = new.id) then
      raise exception 'gallery_cover_other_album';
    end if;
    new.updated_at := now();
  elsif tg_table_name = 'gallery_items' then
    if not exists (select 1 from public.gallery_albums a where a.id = new.album_id and a.school_id = new.school_id) then
      raise exception 'gallery_item_other_school';
    end if;
  elsif tg_table_name = 'gallery_tags' then
    if not exists (select 1 from public.gallery_items i join public.students s on s.school_id = i.school_id
                   where i.id = new.item_id and s.id = new.student_id and i.school_id = new.school_id) then
      raise exception 'gallery_tag_other_school';
    end if;
    if not public.media_consent_ok(new.student_id) then
      raise exception 'no photo consent for this child';
    end if;
  elsif tg_table_name = 'gallery_reports' then
    if not exists (select 1 from public.gallery_items i where i.id = new.item_id and i.school_id = new.school_id) then
      raise exception 'gallery_report_other_school';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.check_gallery_refs() from public, anon, authenticated;

drop trigger if exists gallery_team_refs on public.gallery_team;
create trigger gallery_team_refs before insert or update on public.gallery_team for each row execute function public.check_gallery_refs();
drop trigger if exists gallery_albums_refs on public.gallery_albums;
create trigger gallery_albums_refs before insert or update on public.gallery_albums for each row execute function public.check_gallery_refs();
drop trigger if exists gallery_items_refs on public.gallery_items;
create trigger gallery_items_refs before insert or update of album_id, school_id on public.gallery_items for each row execute function public.check_gallery_refs();
drop trigger if exists gallery_tags_refs on public.gallery_tags;
create trigger gallery_tags_refs before insert or update on public.gallery_tags for each row execute function public.check_gallery_refs();
drop trigger if exists gallery_reports_refs on public.gallery_reports;
create trigger gallery_reports_refs before insert or update of item_id, school_id on public.gallery_reports for each row execute function public.check_gallery_refs();

create or replace function public.clear_gallery_cover() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.gallery_albums set cover_item_id = null where id = old.album_id and cover_item_id = old.id;
  return old;
end;
$$;
revoke execute on function public.clear_gallery_cover() from public, anon, authenticated;
drop trigger if exists gallery_items_cover on public.gallery_items;
create trigger gallery_items_cover after delete on public.gallery_items for each row execute function public.clear_gallery_cover();

-- ---------------------------------------------------------------------------
-- Only the server reads and writes. For signed-in people the database also refuses a school without the gallery.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''gallery''])) or (select public.is_super_admin())';
begin
  foreach t in array array['gallery_settings', 'gallery_team', 'gallery_albums', 'gallery_items', 'gallery_tags', 'gallery_reports'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;
