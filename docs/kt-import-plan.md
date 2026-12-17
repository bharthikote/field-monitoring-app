# KT App → FieldSight import plan

Status: **draft for approval** (2026-12-17).

## Why

Farmers and demos are created in the KT App (vendor-built, database "BIKAY"). FieldSight
exists to monitor those demos and the field staff who run them. Re-entering KT data in
FieldSight is duplicate work, so FieldSight imports it. This reverses the PRD line "no data
sync or integration to the vendor system".

## Decisions so far (2026-12-17)

- **One-way:** KT → FieldSight. FieldSight never writes to KT. BIKAY is read-only for us.
- **What:** farmers and demos (including adoption plots). Not home gardens, trainings or
  field days for now.
- **Scope for now:** **India**, **ongoing** demos only.
- **KT is the only place to create farmers and demos.** FieldSight's Add farmer is hidden
  (admins excepted) and Add demo is not built. Imported fields are read-only in FieldSight;
  visits, issues and Feed posts stay FieldSight's own.

## Scope, measured on BIKAY (2026-12-17)

Ongoing = `demos.demo_status = 'P'`, in a project whose `status = 'P'` (active), not
deleted, `demos.type = 'C'` (demo; `H` = home garden is left out), country India. This is the
same definition the KT dashboard project uses for "ongoing demo plots".

| | Count |
| --- | ---: |
| Demos | 426 |
| Adoption plots | 46 |
| Crop rows on those demos | 514 (16 demos have 2-9 crops) |
| Farmers | 468 |
| Villages | 220 (6 states, 27 districts) |
| TFOs owning them | 38, all with email and mobile |
| Mobile numbers shared by 2+ of these farmers | 14 |

**Adoption plots in India** have no field of their own in KT: TFOs tag the host farmer's name
with "RP" (repeat farmer), as agreed by the MEL team in Dec 2026. The import uses the same
rule as the KT dashboard: farmer name matches `(^|[^a-z])r\s*[./-]?\s*p([^a-z]|$)`
(case-insensitive) → Demo Type "Adoption Plot"; otherwise "Demo Plot".

## Field mapping

| KT (BIKAY) | FieldSight | Notes |
| --- | --- | --- |
| `countries` → `states` → `districts` → **`village_tracts`** → `villages` | `countries` → `states` → `districts` → **`blocks`** → `villages` | Same five levels. Matched by name under the same parent; created if missing. Each row keeps its KT id. |
| `farmers.farmer_name`, `farmer_mobile_no` | `farmers.name`, `phone` | Phone digits only. KT farmer id stored as `kt_farmer_id`. |
| `farmer_type` K / F / CF / CFT | key_farmer / farmer / core_farmer / community_trainer_farmer | |
| `farmer_gender`, `farmer_age`, `farmer_dob`, `edu_level`, `literacy`, `phone_type`, `email`, `address` | same fields | Codes mapped to FieldSight's choices. No photos for now (KT keeps them as images in the database / S3). |
| `demos` | `demo_plots` | KT demo id stored as `kt_demo_id`. |
| name tag "RP" | `plot_type` adoption / demo | See above. |
| `demo_crop_varieties` → `crops`, `crop_varieties` | `crop_id`, `variety_id` | Matched by name to FieldSight's crop and variety lists; missing ones created and limited to India. |
| `cycle` 1-4 | `cycle` demo_1..4 / adoption_1..4 | |
| `demo_status` P / C / T | ongoing / completed / terminated | |
| `lat`, `lon` | `gps_lat`, `gps_lng` | |
| `user_id` (the TFO) | the TFO's FieldSight account | Matched by email, then mobile. |

## How the sync runs

```
BIKAY Postgres (read-only) --SSH tunnel--> import script (Python, in the KT dashboard project,
                                           reuses its read-only connection)
                                              | HTTPS, JSON batches, secret import key
                                              v
                                   FieldSight backend: POST /admin/kt-import
                                              v
                                   Supabase (FieldSight database)
```

- The script reuses the KT dashboard project's existing SSH tunnel and read-only session
  (`sync/bikay.py`), so nothing new needs access to BIKAY.
- It sends the data to FieldSight over HTTPS. That works on office Wi-Fi (which blocks database
  ports) and means Render never needs to reach BIKAY.
- **Upsert by KT id:** running it twice changes nothing; a changed record in KT updates
  FieldSight on the next run.
- **Leaving scope:** a demo that is completed or terminated in KT is updated to that status in
  FieldSight (its visits and issues stay); it no longer appears as ongoing.
- **Schedule:** nightly from this laptop (Windows Task Scheduler), plus a manual run. Later it
  can move to the Azure VM planned for the KT dashboard.
- **Report:** every run writes a short summary (created / updated / skipped, and anything an
  admin must look at: unmatched TFOs, shared mobile numbers, new villages).

## FieldSight changes

- Migration: `kt_id` on locations, `kt_farmer_id` on farmers, `kt_demo_id` on demo_plots,
  `kt_user_id` on users, a `kt_import_runs` log table.
- `POST /admin/kt-import` (secret key, not a user login), idempotent upserts in one
  transaction per batch.
- Imported farmers and demos read-only in the app and web admin (a "From KT App" label).
- Add farmer hidden for everyone except Admin / Super Admin.

## Decisions on the open points (2026-12-17)

1. **Demos with several crops** (16 of 472): **one FieldSight demo per crop.** A 3-crop KT
   demo becomes 3 demos (same farmer, village and GPS), each monitored on its own; keyed by
   the KT crop row (`demo_crop_varieties.id`) with the KT demo id kept for grouping. 514 demos
   in total.
2. **Farmers sharing a mobile number** (14 numbers): **import every KT farmer.** The
   one-active-farmer-per-phone rule is relaxed for KT farmers only (keyed by `kt_farmer_id`);
   the shared numbers are listed in each import report for MEL to clean up in KT.
3. **Who sees the imported demos:** each TFO is matched to their FieldSight account by email,
   then mobile, and given their KT villages automatically (`user_locations`, marked as from
   KT, refreshed each run). Other users keep their current FieldSight coverage. TFOs with no
   FieldSight account are listed in the report for an admin to create.
