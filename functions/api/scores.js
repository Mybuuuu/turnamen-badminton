const RULE_ID = 'bwf-15x3';
const MATCH_ID = /^[AB]-(?:R[1-5]-M[1-3]|P-[A-Za-z0-9_-]{1,160})$/;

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

export { validGame, cleanEntry };

function requireDatabase(env) {
  return env && env.TOURNAMENT_DB;
}

async function readScores(db) {
  const rows = await db.prepare('SELECT match_id, games_json, scoring, updated_at FROM tournament_scores').all();
  const meta = await db.prepare('SELECT initialized FROM tournament_meta WHERE id = 1').first();
  const results = {};
  for (const row of (rows.results || [])) {
    try {
      results[row.match_id] = { games: JSON.parse(row.games_json), scoring: row.scoring, updatedAt: row.updated_at };
    } catch (_) { /* lewati entri yang rusak; fungsi tidak mengubah data di luar skema */ }
  }
  return { results, initialized: !!(meta && meta.initialized) };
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
