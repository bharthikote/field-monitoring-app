-- KT App import (docs/kt-import-plan.md). Farmers, demos, users and their
-- villages come one-way from the KT App's database (BIKAY). Every imported
-- row keeps its KT id so a nightly re-run updates instead of duplicating.
-- All columns are nullable: rows created in FieldSight have no KT id.

-- Locations: KT's country > state > district > village_tract > village is
-- FieldSight's country > state > district > block > village.
alter table countries add column if not exists kt_id integer unique;
alter table states add column if not exists kt_id integer unique;
alter table districts add column if not exists kt_id integer unique;
alter table blocks add column if not exists kt_id integer unique;
alter table villages add column if not exists kt_id integer unique;

alter table crops add column if not exists kt_id integer unique;
alter table varieties add column if not exists kt_id integer unique;

-- KT keys users by integer id; imported users must set their own password at first login.
alter table users add column if not exists kt_user_id integer unique;
alter table users add column if not exists must_change_password boolean not null default false;

-- Farmers: KT is the master. KT allows two farmer profiles on one mobile
-- (duplicates or a family phone, decision 2026-12-17: import them all and
-- report them), so the one-active-farmer-per-phone rule now applies only to
-- farmers created in FieldSight.
alter table farmers add column if not exists kt_farmer_id uuid unique;
drop index if exists farmers_phone_active_key;
create unique index if not exists farmers_phone_active_key on farmers (phone)
  where status = 'active' and kt_farmer_id is null;

-- KT farmers also list WhatsApp and YouTube.
alter table farmers drop constraint if exists farmers_social_media_check;
alter table farmers add constraint farmers_social_media_check
  check (social_media is null or social_media <@ array['facebook', 'instagram', 'snapchat', 'telegram', 'tiktok', 'twitter', 'whatsapp', 'youtube']::text[]);

-- Demos: one FieldSight demo per KT crop row (decision 2026-12-17), so a
-- 3-crop KT demo is 3 demos. kt_demo_id groups them back to the KT demo.
alter table demo_plots add column if not exists kt_demo_id uuid;
alter table demo_plots add column if not exists kt_crop_row_id uuid unique;
create index if not exists demo_plots_kt_demo_idx on demo_plots (kt_demo_id);

-- Coverage given by the import is marked, so each run can refresh it without
-- touching coverage an admin set by hand.
alter table user_locations add column if not exists source text not null default 'manual'
  check (source in ('manual', 'kt'));

-- Who created a row is required; rows whose KT owner has no FieldSight
-- account are attributed to this system account, which can never log in
-- (deactivated, and its password hash matches no password).
insert into users (name, email, password_hash, role, status, user_code)
values ('KT App import', 'kt-import@fieldsight.invalid', '!', 'admin', 'deactivated', 'KTIMP')
on conflict do nothing;

create table if not exists kt_import_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  scope text not null default '',
  stats jsonb not null default '{}',
  report jsonb not null default '{}',
  error text
);
