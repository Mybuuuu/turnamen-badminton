const RULE_ID = 'bwf-15x3';
const MATCH_ID = /^(?:[AB]-(?:R[1-5]-M[1-3]|P-[A-Za-z0-9_-]{1,160})|PO-(?:SF[1-8]|F1|3RD|M[1-8]))$/;
const TEAM_ID = /^[A-Za-z0-9_-]{1,32}$/;
const PLAYOFF_SF_ID = /^PO-SF[1-8]$/;
const GROUP_IDS = ['A', 'B'];
const MAX_ROUNDS = 32;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function validGame(pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return false;
  const [a, b] = pair;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 21 || b > 21 || a === b) return false;
  const winner = Math.max(a, b);
  const loser = Math.min(a, b);
  if (winner < 15) return false;
  if (winner === 15) return loser <= 13;
  if (winner === 21) return loser === 19 || loser === 20;
  return winner - loser === 2;
}

function cleanEntry(matchId, entry) {
  if (!MATCH_ID.test(matchId) || !entry || entry.scoring !== RULE_ID) return null;
  const games = entry.games;
  if (!Array.isArray(games) || games.length < 2 || games.length > 3 || !games.every(validGame)) return null;
  let homeWins = 0;
  let awayWins = 0;
  for (let i = 0; i < games.length; i++) {
    if (homeWins === 2 || awayWins === 2) return null;
    if (games[i][0] > games[i][1]) homeWins++; else awayWins++;
  }
  if (homeWins !== 2 && awayWins !== 2) return null;
  return { games, scoring: RULE_ID };
}

function cleanGroups(groups) {
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return null;
  const clean = {};
  for (const groupId of GROUP_IDS) {
    const group = groups[groupId];
    if (!group || typeof group !== 'object' || !Array.isArray(group.teams)) return null;
    if (group.teams.length < 2 || group.teams.length > 16) return null;
    const seenIds = new Set();
    const teams = [];
    for (const team of group.teams) {
      if (!team || typeof team !== 'object') return null;
      const id = String(team.id || '').trim();
      const code = String(team.code || id).trim();
      const name = String(team.name || '').trim();
      if (!TEAM_ID.test(id) || seenIds.has(id) || !code || code.length > 16 || !name || name.length > 48) return null;
      if (!Array.isArray(team.players) || team.players.length !== 2) return null;
      const players = team.players.map((p) => String(p || '').trim());
      if (players.some((p) => !p || p.length > 32)) return null;
      seenIds.add(id);
      teams.push({ id, code, name, players, wo: Boolean(team.wo) });
    }
    const rawSlots = Number(group.qualifyingSlots);
    const qualifyingSlots = Number.isInteger(rawSlots) && rawSlots >= 1 && rawSlots <= teams.length ? rawSlots : 1;
    const roundAssignments = {};
    if (group.roundAssignments && typeof group.roundAssignments === 'object' && !Array.isArray(group.roundAssignments)) {
      for (const [key, value] of Object.entries(group.roundAssignments).slice(0, 240)) {
        const round = Number(value);
        if (key && key.length <= 80 && Number.isInteger(round) && round >= 1 && round <= MAX_ROUNDS) {
          roundAssignments[key] = round;
        }
      }
    }
    clean[groupId] = { qualifyingSlots, roundAssignments, teams };
  }
  const allTeamIds = new Set(GROUP_IDS.flatMap((gid) => clean[gid].teams.map((t) => t.id)));
  const playoffMatchups = {};
  if (groups.playoffMatchups && typeof groups.playoffMatchups === 'object' && !Array.isArray(groups.playoffMatchups)) {
    for (const [matchId, pair] of Object.entries(groups.playoffMatchups).slice(0, 8)) {
      if (!PLAYOFF_SF_ID.test(matchId) || !pair || typeof pair !== 'object') continue;
      const homeId = pair.homeId && allTeamIds.has(String(pair.homeId)) ? String(pair.homeId) : null;
      const awayId = pair.awayId && allTeamIds.has(String(pair.awayId)) ? String(pair.awayId) : null;
      if (homeId && awayId && homeId === awayId) continue;
      if (homeId || awayId) playoffMatchups[matchId] = { homeId, awayId };
    }
  }
  clean.playoffMatchups = playoffMatchups;
  return clean;
}

export { validGame, cleanEntry, cleanGroups };

function requireDatabase(env) {
  return env && env.TOURNAMENT_DB;
}

async function ensureSettingsTable(db) {
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS tournament_settings (id INTEGER PRIMARY KEY CHECK (id = 1), groups_json TEXT NOT NULL, updated_at TEXT NOT NULL)'
  ).run();
}

async function readScores(db) {
  await ensureSettingsTable(db);
  const rows = await db.prepare('SELECT match_id, games_json, scoring, updated_at FROM tournament_scores').all();
  const meta = await db.prepare('SELECT initialized FROM tournament_meta WHERE id = 1').first();
  const settings = await db.prepare('SELECT groups_json, updated_at FROM tournament_settings WHERE id = 1').first();
  const results = {};
  for (const row of (rows.results || [])) {
    try {
      results[row.match_id] = { games: JSON.parse(row.games_json), scoring: row.scoring, updatedAt: row.updated_at };
    } catch (_) { /* lewati entri yang rusak; fungsi tidak mengubah data di luar skema */ }
  }
  let groups = null;
  if (settings && settings.groups_json) {
    try { groups = cleanGroups(JSON.parse(settings.groups_json)); } catch (_) { groups = null; }
  }
  return {
    results,
    initialized: !!(meta && meta.initialized),
    groups,
    groupsUpdatedAt: settings ? settings.updated_at : null,
  };
}

export async function onRequestGet({ env }) {
  const db = requireDatabase(env);
  if (!db) return json({ error: 'Penyimpanan skor bersama belum dikonfigurasi.' }, 503);
  try { return json(await readScores(db)); }
  catch (_) { return json({ error: 'Skor bersama sementara tidak dapat dimuat.' }, 503); }
}

export async function onRequestPost({ request, env }) {
  const db = requireDatabase(env);
  if (!db) return json({ error: 'Penyimpanan skor bersama belum dikonfigurasi.' }, 503);
  let body;
  try { body = await request.json(); }
  catch (_) { return json({ error: 'Data permintaan tidak valid.' }, 400); }

  if (body.action === 'initializeGroups') {
    const clean = cleanGroups(body.groups);
    if (!clean) return json({ error: 'Pengaturan grup tidak valid.' }, 400);
    try {
      await ensureSettingsTable(db);
      await db.prepare(
        'INSERT OR IGNORE INTO tournament_settings (id, groups_json, updated_at) VALUES (1, ?, ?)'
      ).bind(JSON.stringify(clean), new Date().toISOString()).run();
      return json(await readScores(db));
    } catch (_) { return json({ error: 'Pengaturan grup bersama sementara tidak dapat disimpan.' }, 503); }
  }

  if (body.action !== 'initialize' || !body.results || typeof body.results !== 'object' || Array.isArray(body.results)) {
    return json({ error: 'Tindakan tidak dikenal.' }, 400);
  }
  try {
    const existing = await readScores(db);
    if (existing.initialized) return json(existing);
  } catch (_) { return json({ error: 'Skor bersama sementara tidak dapat dimuat.' }, 503); }
  const entries = Object.entries(body.results).slice(0, 240);
  const statements = [];
  for (const [matchId, entry] of entries) {
    const clean = cleanEntry(matchId, entry);
    if (!clean) continue;
    statements.push(db.prepare(
      'INSERT OR IGNORE INTO tournament_scores (match_id, games_json, scoring, updated_at) VALUES (?, ?, ?, ?)'
    ).bind(matchId, JSON.stringify(clean.games), RULE_ID, new Date().toISOString()));
  }
  statements.push(db.prepare('UPDATE tournament_meta SET initialized = 1 WHERE id = 1 AND initialized = 0'));
  try {
    await db.batch(statements);
    return json(await readScores(db));
  } catch (_) { return json({ error: 'Skor bersama sementara tidak dapat disimpan.' }, 503); }
}

export async function onRequestPut({ request, env }) {
  const db = requireDatabase(env);
  if (!db) return json({ error: 'Penyimpanan skor bersama belum dikonfigurasi.' }, 503);
  let body;
  try { body = await request.json(); }
  catch (_) { return json({ error: 'Data permintaan tidak valid.' }, 400); }
  if (body.action === 'saveGroups') {
    const clean = cleanGroups(body.groups);
    if (!clean) return json({ error: 'Pengaturan grup tidak valid.' }, 400);
    const updatedAt = new Date().toISOString();
    try {
      await ensureSettingsTable(db);
      await db.prepare(
        'INSERT INTO tournament_settings (id, groups_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET groups_json = excluded.groups_json, updated_at = excluded.updated_at'
      ).bind(JSON.stringify(clean), updatedAt).run();
      return json({ ok: true, groups: clean, updatedAt });
    } catch (_) { return json({ error: 'Pengaturan grup bersama sementara tidak dapat disimpan.' }, 503); }
  }
  const clean = cleanEntry(body.matchId, body.entry);
  if (!clean) return json({ error: 'Skor pertandingan tidak valid.' }, 400);
  const updatedAt = new Date().toISOString();
  try {
    await db.batch([
      db.prepare('INSERT INTO tournament_scores (match_id, games_json, scoring, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(match_id) DO UPDATE SET games_json = excluded.games_json, scoring = excluded.scoring, updated_at = excluded.updated_at')
        .bind(body.matchId, JSON.stringify(clean.games), RULE_ID, updatedAt),
      db.prepare('UPDATE tournament_meta SET initialized = 1 WHERE id = 1'),
    ]);
    return json({ ok: true, updatedAt });
  } catch (_) { return json({ error: 'Skor bersama sementara tidak dapat disimpan.' }, 503); }
}

export async function onRequestDelete({ request, env }) {
  const db = requireDatabase(env);
  if (!db) return json({ error: 'Penyimpanan skor bersama belum dikonfigurasi.' }, 503);
  const url = new URL(request.url);
  try {
    if (url.searchParams.get('all') === '1') {
      await db.batch([
        db.prepare('DELETE FROM tournament_scores'),
        db.prepare('UPDATE tournament_meta SET initialized = 1 WHERE id = 1'),
      ]);
      return json({ ok: true, all: true });
    }
    const matchId = url.searchParams.get('matchId') || '';
    if (!MATCH_ID.test(matchId)) return json({ error: 'Pertandingan tidak dikenal.' }, 400);
    await db.prepare('DELETE FROM tournament_scores WHERE match_id = ?').bind(matchId).run();
    return json({ ok: true, matchId });
  } catch (_) { return json({ error: 'Perubahan skor bersama sementara gagal.' }, 503); }
}
