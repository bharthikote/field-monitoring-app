import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool } from '../db/pool.js';

// One-way import from the KT App (docs/kt-import-plan.md). The import script
// (in the KT dashboard project, which alone can reach the KT database) sends
// one JSON document per run; this endpoint upserts it by KT id in a single
// transaction, so a run either fully applies or changes nothing, and running
// the same data twice changes nothing.
//
// Everything is done in a few set-based statements (read a table once, match
// in memory, write each kind of row in one batch): row-by-row queries took
// minutes over a slow link to the database.
//
// It is called by a script, not a person: it authenticates with the secret
// KT_IMPORT_KEY (X-Import-Key header), not a user login.
export const ktImportRouter = Router();

const ROLES = ['tfo', 'supervisor', 'team_lead', 'country_manager', 'admin', 'leadership'];
const DEMO_STATUS = { P: 'ongoing', C: 'completed', T: 'terminated' };
// Roles whose coverage is the whole country rather than their KT villages.
const COUNTRY_WIDE = ['country_manager', 'admin'];
// More leavers than this in one run looks like a fault in KT's data, so
// nobody is locked out and the report says so.
const MAX_DEACTIVATIONS = 10;

function keyOk(req) {
  const expected = process.env.KT_IMPORT_KEY;
  const given = req.get('X-Import-Key') || '';
  if (!expected || expected.length < 24) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const digits = (s) => String(s ?? '').replace(/\D/g, '');
const clean = (s) => (typeof s === 'string' ? s.trim() : s) || null;

// The farmers table checks these values; anything else from KT is dropped
// rather than failing the whole run.
const ALLOWED = {
  farmerType: ['key_farmer', 'core_farmer', 'farmer', 'community_trainer_farmer'],
  gender: ['male', 'female', 'others'],
  education: ['primary', 'secondary', 'higher', 'adult', 'no_school'],
  literacy: ['yes', 'no'],
  phoneType: ['smartphone', 'cellphone', 'no_phone'],
  social: ['facebook', 'instagram', 'snapchat', 'telegram', 'tiktok', 'twitter', 'whatsapp', 'youtube'],
};
const pick = (list, v) => (list.includes(v) ? v : null);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // same alphabet as db/userCode.js

function tempPassword() {
  // 10 characters, no look-alikes (0/O, 1/l/I), easy to read out over the phone.
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(randomBytes(10), (b) => chars[b % chars.length]).join('');
}

/**
 * Matches one level of KT rows (locations, crops, varieties) to a FieldSight
 * table: by KT id, else by name under the same parent (case-insensitive),
 * else creates it. KT sometimes has two entries with the same name under one
 * parent; FieldSight keeps names unique, so both KT ids map to one row.
 * items: [{ ktId, parentId (FieldSight id or null), name }]. Returns Map ktId -> id.
 */
async function syncLevel(client, table, parentCol, items, onCreated) {
  const rows = (await client.query(`select id, name, kt_id, ${parentCol || 'null'} as parent from ${table}`)).rows;
  const byKt = new Map(rows.filter((r) => r.kt_id != null).map((r) => [r.kt_id, r.id]));
  const byName = new Map(rows.map((r) => [`${r.parent}|${r.name.toLowerCase()}`, r]));
  const map = new Map();
  const link = [];
  const create = new Map();
  for (const it of items) {
    if (byKt.has(it.ktId)) { map.set(it.ktId, byKt.get(it.ktId)); continue; }
    const key = `${it.parentId}|${it.name.toLowerCase()}`;
    const existing = byName.get(key);
    if (existing) {
      map.set(it.ktId, existing.id);
      if (existing.kt_id == null) { existing.kt_id = it.ktId; link.push([existing.id, it.ktId]); }
      continue;
    }
    if (create.has(key)) create.get(key).more.push(it.ktId);
    else create.set(key, { ...it, more: [] });
  }
  if (link.length) {
    await client.query(
      `update ${table} t set kt_id = x.kt from unnest($1::uuid[], $2::int[]) as x(id, kt) where t.id = x.id`,
      [link.map((l) => l[0]), link.map((l) => l[1])],
    );
  }
  const news = [...create.values()];
  if (news.length) {
    const inserted = parentCol
      ? await client.query(
        `insert into ${table} (name, ${parentCol}, kt_id) select n, p, k from unnest($1::text[], $2::uuid[], $3::int[]) as x(n, p, k) returning id, kt_id`,
        [news.map((n) => n.name), news.map((n) => n.parentId), news.map((n) => n.ktId)],
      )
      : await client.query(
        `insert into ${table} (name, kt_id) select n, k from unnest($1::text[], $2::int[]) as x(n, k) returning id, kt_id`,
        [news.map((n) => n.name), news.map((n) => n.ktId)],
      );
    const idByKt = new Map(inserted.rows.map((r) => [r.kt_id, r.id]));
    for (const n of news) {
      const id = idByKt.get(n.ktId);
      map.set(n.ktId, id);
      n.more.forEach((k) => map.set(k, id));
    }
    if (onCreated) await onCreated(inserted.rows.map((r) => r.id));
  }
  return { map, created: news.length };
}

// Mounted at /admin/kt-import (src/index.js), with its own body-size limit.
ktImportRouter.post('/', async (req, res) => {
  if (!keyOk(req)) return res.status(401).json({ error: 'Invalid import key' });
  const d = req.body || {};
  if (!d.country?.ktId || !d.country?.name) return res.status(400).json({ error: 'country is required' });
  const dryRun = req.query.dryRun === '1';

  const stats = {};
  const report = { unmatchedOwners: [], sharedPhones: [], skipped: [], newUsers: [], deactivatedUsers: [] };
  const run = await pool.query('insert into kt_import_runs (scope) values ($1) returning id', [`${d.country.name}${dryRun ? ' (dry run)' : ''}`]);
  const runId = run.rows[0].id;

  const client = await pool.connect();
  try {
    await client.query('begin');
    const system = (await client.query(`select id from users where email = 'kt-import@fieldsight.invalid'`)).rows[0]?.id;
    if (!system) throw new Error('Migration 052 has not been applied (no KT import account)');

    // --- Locations, top-down ---
    const country = (await syncLevel(client, 'countries', null, [{ ktId: d.country.ktId, parentId: null, name: d.country.name.trim() }])).map.get(d.country.ktId);
    const states = await syncLevel(client, 'states', 'country_id', (d.states || []).map((s) => ({ ktId: s.ktId, parentId: country, name: s.name.trim() })));
    stats.statesCreated = states.created;
    const withParent = (list, parentMap, parentKey, what) => list.filter((x) => {
      const ok = parentMap.has(x[parentKey]);
      if (!ok) report.skipped.push({ [what]: x.ktId, why: 'unknown parent location' });
      return ok;
    });
    const districts = await syncLevel(client, 'districts', 'state_id',
      withParent(d.districts || [], states.map, 'stateKtId', 'district').map((x) => ({ ktId: x.ktId, parentId: states.map.get(x.stateKtId), name: x.name.trim() })));
    stats.districtsCreated = districts.created;
    const blocks = await syncLevel(client, 'blocks', 'district_id',
      withParent(d.blocks || [], districts.map, 'districtKtId', 'block').map((x) => ({ ktId: x.ktId, parentId: districts.map.get(x.districtKtId), name: x.name.trim() })));
    stats.blocksCreated = blocks.created;
    const villages = await syncLevel(client, 'villages', 'block_id',
      withParent(d.villages || [], blocks.map, 'blockKtId', 'village').map((x) => ({ ktId: x.ktId, parentId: blocks.map.get(x.blockKtId), name: x.name.trim() })));
    stats.villagesCreated = villages.created;
    const village = villages.map;

    // --- Crops and varieties (new ones are limited to this country) ---
    const limitTo = (joinTable) => async (ids) => {
      await client.query(`insert into ${joinTable} (item_id, country_id) select unnest($1::uuid[]), $2 on conflict do nothing`, [ids, country]);
    };
    const crops = await syncLevel(client, 'crops', null, (d.crops || []).map((c) => ({ ktId: c.ktId, parentId: null, name: c.name.trim() })), limitTo('crops_countries'));
    stats.cropsCreated = crops.created;
    const varieties = await syncLevel(client, 'varieties', 'crop_id',
      (d.varieties || []).filter((v) => crops.map.has(v.cropKtId)).map((v) => ({ ktId: v.ktId, parentId: crops.map.get(v.cropKtId), name: v.name.trim() })),
      limitTo('varieties_countries'));
    stats.varietiesCreated = varieties.created;

    // --- Users: match by KT id, then email, then mobile; otherwise create with a temporary password ---
    const existing = (await client.query('select id, role, lower(email) as email, mobile_number, kt_user_id, user_code from users')).rows;
    const byKt = new Map(existing.filter((u) => u.kt_user_id != null).map((u) => [u.kt_user_id, u]));
    const byEmail = new Map(existing.filter((u) => u.email).map((u) => [u.email, u]));
    const byMobile = new Map(existing.filter((u) => u.mobile_number).map((u) => [digits(u.mobile_number), u]));
    const codes = new Set(existing.map((u) => u.user_code));
    const user = new Map(); const userRole = new Map(); const link = []; const create = [];
    for (const u of d.users || []) {
      if (!ROLES.includes(u.role)) { report.skipped.push({ user: u.ktId, why: `unknown role ${u.role}` }); continue; }
      const email = clean(u.email)?.toLowerCase() || null;
      const mobile = digits(u.mobile) || null;
      let found = byKt.get(u.ktId);
      if (!found && email && byEmail.get(email)?.kt_user_id == null) found = byEmail.get(email);
      if (!found && mobile && byMobile.get(mobile)?.kt_user_id == null) found = byMobile.get(mobile);
      if (found) {
        // Existing FieldSight accounts keep their role and password; they are only linked.
        if (found.kt_user_id == null) { found.kt_user_id = u.ktId; link.push([found.id, u.ktId]); }
        user.set(u.ktId, found.id); userRole.set(u.ktId, found.role);
        continue;
      }
      const emailFree = email && EMAIL.test(email) && !byEmail.has(email) ? email : null;
      const mobileFree = mobile && !byMobile.has(mobile) ? mobile : null;
      if (!emailFree && !mobileFree) { report.skipped.push({ user: u.ktId, why: 'no free email or mobile (already used by another account)' }); continue; }
      let code;
      do { code = Array.from(randomBytes(5), (b) => CODE_CHARS[b % CODE_CHARS.length]).join(''); } while (codes.has(code));
      codes.add(code);
      const placeholder = { kt_user_id: u.ktId };
      if (emailFree) byEmail.set(emailFree, placeholder);
      if (mobileFree) byMobile.set(mobileFree, placeholder);
      create.push({ ktId: u.ktId, name: clean(u.name) || emailFree || mobileFree, email: emailFree, mobile: mobileFree, role: u.role, code, password: tempPassword() });
    }
    if (link.length) {
      await client.query('update users t set kt_user_id = x.kt from unnest($1::uuid[], $2::int[]) as x(id, kt) where t.id = x.id',
        [link.map((l) => l[0]), link.map((l) => l[1])]);
    }
    stats.usersMatched = link.length + (d.users || []).filter((u) => byKt.has(u.ktId)).length;
    if (create.length) {
      const hashes = await Promise.all(create.map((c) => bcrypt.hash(c.password, 10)));
      const inserted = await client.query(
        `insert into users (name, email, mobile_number, password_hash, role, status, user_code, kt_user_id, must_change_password, reviewed_by, reviewed_at)
         select n, e, m, h, r, 'approved', c, k, true, $8, now()
         from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[]) as x(n, e, m, h, r, c, k)
         returning id, kt_user_id`,
        [create.map((c) => c.name), create.map((c) => c.email), create.map((c) => c.mobile), hashes, create.map((c) => c.role),
          create.map((c) => c.code), create.map((c) => c.ktId), system],
      );
      const idByKt = new Map(inserted.rows.map((r) => [r.kt_user_id, r.id]));
      for (const c of create) {
        user.set(c.ktId, idByKt.get(c.ktId)); userRole.set(c.ktId, c.role);
        report.newUsers.push({ ktId: c.ktId, name: c.name, login: c.email || c.mobile, role: c.role, userCode: c.code, temporaryPassword: c.password });
      }
    }
    stats.usersCreated = create.length;

    // --- Leavers: people KT marks inactive or deleted lose access (decision
    // 2026-12-26). Only accounts this import created (reviewed_by = system):
    // one made by hand in FieldSight stays an admin's call. Being absent from
    // d.users is not enough - KT has to say so in d.inactiveUsers.
    const current = new Set((d.users || []).map((u) => u.ktId));
    const gone = (d.inactiveUsers || []).filter((id) => Number.isInteger(id) && !current.has(id));
    const leavers = gone.length
      ? (await client.query(
        `select id, user_code, role from users
         where kt_user_id = any($1::int[]) and reviewed_by = $2 and status = 'approved'`,
        [gone, system],
      )).rows
      : [];
    stats.usersDeactivated = 0;
    if (leavers.length > MAX_DEACTIVATIONS) {
      report.skipped.push({ why: `${leavers.length} accounts are inactive in KT, more than ${MAX_DEACTIVATIONS} in one run; none were deactivated - check KT` });
    } else if (leavers.length) {
      await client.query(`update users set status = 'deactivated', updated_at = now() where id = any($1::uuid[])`, [leavers.map((u) => u.id)]);
      stats.usersDeactivated = leavers.length;
      report.deactivatedUsers = leavers.map((u) => ({ userCode: u.user_code, role: u.role }));
    }

    // --- Coverage from KT: replace this import's rows, never touch manual ones ---
    const villagesByUser = new Map();
    for (const uv of d.userVillages || []) {
      const v = village.get(uv.villageKtId);
      if (!v || !user.has(uv.userKtId)) continue;
      if (!villagesByUser.has(uv.userKtId)) villagesByUser.set(uv.userKtId, new Set());
      villagesByUser.get(uv.userKtId).add(v);
    }
    const cov = { user: [], level: [], loc: [] };
    for (const [ktId, userId] of user) {
      const role = userRole.get(ktId);
      if (COUNTRY_WIDE.includes(role)) { cov.user.push(userId); cov.level.push('country'); cov.loc.push(country); continue; }
      if (role === 'leadership') continue; // Leadership already covers every village
      for (const v of villagesByUser.get(ktId) || []) { cov.user.push(userId); cov.level.push('village'); cov.loc.push(v); }
    }
    await client.query(`delete from user_locations where source = 'kt' and user_id = any($1::uuid[])`, [[...user.values()]]);
    if (cov.user.length) {
      await client.query(
        `insert into user_locations (user_id, level, location_id, created_by, source)
         select u, l, loc, $4, 'kt' from unnest($1::uuid[], $2::text[], $3::uuid[]) as x(u, l, loc)
         on conflict (user_id, level, location_id) do nothing`,
        [cov.user, cov.level, cov.loc, system],
      );
    }
    stats.coverageRows = cov.user.length;

    // --- Farmers: one upsert for all, by KT id ---
    const phones = new Map();
    const farmerRows = [];
    for (const f of d.farmers || []) {
      const v = village.get(f.villageKtId);
      if (!v) { report.skipped.push({ farmer: f.ktId, why: 'unknown village' }); continue; }
      const phone = digits(f.phone);
      if (!phone) { report.skipped.push({ farmer: f.ktId, why: 'no mobile number' }); continue; }
      if (phones.has(phone)) report.sharedPhones.push({ phone: `***${phone.slice(-4)}`, farmers: `${phones.get(phone)}, ${f.ktId}` });
      else phones.set(phone, f.ktId);
      const social = [...new Set((f.socialMedia || []).filter((s) => ALLOWED.social.includes(s)))];
      const email = clean(f.email);
      farmerRows.push({
        name: clean(f.name) || 'Unnamed farmer', phone, village_id: v, created_by: user.get(f.ownerKtId) || system,
        farmer_type: pick(ALLOWED.farmerType, f.farmerType), gender: pick(ALLOWED.gender, f.gender),
        age: Number.isInteger(f.age) && f.age > 14 && f.age < 120 ? f.age : null, // table requires age > 14
        birth_date: DATE.test(f.birthDate || '') ? f.birthDate : null, address: clean(f.address),
        education_level: pick(ALLOWED.education, f.education), literacy: pick(ALLOWED.literacy, f.literacy),
        phone_type: pick(ALLOWED.phoneType, f.phoneType), social_media: social.length ? social : null,
        email: email && EMAIL.test(email) ? email : null, kt_farmer_id: f.ktId,
      });
    }
    const farmerResult = await client.query(
      `insert into farmers (name, phone, village_id, created_by, farmer_type, gender, age, birth_date, address,
         education_level, literacy, phone_type, social_media, email, kt_farmer_id)
       select name, phone, village_id, created_by, farmer_type, gender, age, birth_date, address,
         education_level, literacy, phone_type, social_media, email, kt_farmer_id
       from json_to_recordset($1::json) as x(name text, phone text, village_id uuid, created_by uuid, farmer_type text,
         gender text, age int, birth_date date, address text, education_level text, literacy text, phone_type text,
         social_media text[], email text, kt_farmer_id uuid)
       on conflict (kt_farmer_id) do update set name = excluded.name, phone = excluded.phone, village_id = excluded.village_id,
         farmer_type = excluded.farmer_type, gender = excluded.gender, age = excluded.age, birth_date = excluded.birth_date,
         address = excluded.address, education_level = excluded.education_level, literacy = excluded.literacy,
         phone_type = excluded.phone_type, social_media = excluded.social_media, email = excluded.email, status = 'active'
       returning id, kt_farmer_id, name, phone, (xmax = 0) as inserted`,
      [JSON.stringify(farmerRows)],
    );
    const farmer = new Map(farmerResult.rows.map((r) => [r.kt_farmer_id, r]));
    stats.farmersCreated = farmerResult.rows.filter((r) => r.inserted).length;
    stats.farmersUpdated = farmerResult.rows.length - stats.farmersCreated;

    // --- Demos: one per KT crop row, one upsert for all ---
    const demoRows = [];
    for (const x of d.demos || []) {
      const f = farmer.get(x.farmerKtId); const v = village.get(x.villageKtId);
      const cropId = crops.map.get(x.cropKtId); const varietyId = varieties.map.get(x.varietyKtId);
      if (!f || !v || !cropId || !varietyId) {
        report.skipped.push({ demo: x.ktDemoId, row: x.ktRowId, why: !f ? 'farmer not imported' : !v ? 'unknown village' : 'unknown crop or variety' });
        continue;
      }
      if (!user.has(x.ownerKtId)) report.unmatchedOwners.push(x.ownerKtId);
      const plotType = x.plotType === 'adoption' ? 'adoption' : 'demo';
      const num = (s) => (s !== null && s !== '' && Number.isFinite(Number(s)) ? Number(s) : null);
      demoRows.push({
        farmer_id: f.id, farmer_name: f.name, farmer_phone: f.phone, crop_id: cropId, variety_id: varietyId, village_id: v,
        demo_status: DEMO_STATUS[x.status] || 'ongoing', plot_type: plotType,
        cycle: Number.isInteger(x.cycle) && x.cycle >= 1 && x.cycle <= 4 ? `${plotType}_${x.cycle}` : null,
        gps_lat: num(x.lat), gps_lng: num(x.lng), created_by: user.get(x.ownerKtId) || system,
        created_at: clean(x.createdAt), kt_demo_id: x.ktDemoId, kt_crop_row_id: x.ktRowId,
      });
    }
    const demoResult = await client.query(
      `insert into demo_plots (farmer_id, farmer_name, farmer_phone, crop_id, variety_id, village_id, demo_status,
         plot_type, cycle, gps_lat, gps_lng, created_by, created_at, kt_demo_id, kt_crop_row_id)
       select farmer_id, farmer_name, farmer_phone, crop_id, variety_id, village_id, demo_status,
         plot_type, cycle, gps_lat, gps_lng, created_by, coalesce(created_at, now()), kt_demo_id, kt_crop_row_id
       from json_to_recordset($1::json) as x(farmer_id uuid, farmer_name text, farmer_phone text, crop_id uuid, variety_id uuid,
         village_id uuid, demo_status text, plot_type text, cycle text, gps_lat numeric, gps_lng numeric, created_by uuid,
         created_at timestamptz, kt_demo_id uuid, kt_crop_row_id uuid)
       on conflict (kt_crop_row_id) do update set farmer_id = excluded.farmer_id, farmer_name = excluded.farmer_name,
         farmer_phone = excluded.farmer_phone, crop_id = excluded.crop_id, variety_id = excluded.variety_id,
         village_id = excluded.village_id, demo_status = excluded.demo_status, plot_type = excluded.plot_type,
         cycle = excluded.cycle, gps_lat = excluded.gps_lat, gps_lng = excluded.gps_lng, updated_at = now()
       returning (xmax = 0) as inserted`,
      [JSON.stringify(demoRows)],
    );
    stats.demosCreated = demoResult.rows.filter((r) => r.inserted).length;
    stats.demosUpdated = demoResult.rows.length - stats.demosCreated;

    // Demos imported earlier that KT no longer lists as ongoing: KT says how they ended.
    const updates = (d.statusUpdates || []).filter((s) => DEMO_STATUS[s.status]);
    if (updates.length) {
      const r = await client.query(
        `update demo_plots dp set demo_status = x.st, updated_at = now()
         from unnest($1::uuid[], $2::text[]) as x(id, st) where dp.kt_demo_id = x.id and dp.demo_status <> x.st`,
        [updates.map((s) => s.ktDemoId), updates.map((s) => DEMO_STATUS[s.status])],
      );
      stats.demosStatusChanged = r.rowCount;
    }

    report.unmatchedOwners = [...new Set(report.unmatchedOwners)];
    if (dryRun) await client.query('rollback'); else await client.query('commit');
    // Temporary passwords are returned once, to the script, and never stored.
    const savedReport = { ...report, newUsers: report.newUsers.map(({ temporaryPassword, ...rest }) => rest) };
    await pool.query('update kt_import_runs set finished_at = now(), stats = $2, report = $3 where id = $1', [runId, stats, savedReport]);
    res.json({ runId, dryRun, stats, report });
  } catch (err) {
    await client.query('rollback').catch(() => {});
    await pool.query('update kt_import_runs set finished_at = now(), error = $2 where id = $1', [runId, err.message]);
    res.status(500).json({ runId, error: err.message });
  } finally {
    client.release();
  }
});
