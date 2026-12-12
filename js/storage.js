/*
 * Penyimpanan hasil pertandingan di localStorage browser.
 * Hanya hasil yang disimpan; tim & jadwal selalu berasal dari data.js.
 *
 * Setiap entri baru diberi penanda `scoring` (mis. 'bwf-15x3'). Entri tanpa penanda
 * yang cocok berasal dari aturan lama (21 poin, batas 30). Entri tersebut TIDAK dihitung
 * dan TIDAK diubah/dihapus otomatis; entri dikembalikan sebagai `legacy` agar panitia
 * dapat meninjau, memasukkan ulang, atau menghapusnya secara eksplisit.
 */
(function (root) {
  'use strict';
  const BT = (root.BT = root.BT || {});

  const STORAGE_KEY = 'turnamen-badminton:hasil:v1';
  const TEAM_STORAGE_KEY = 'turnamen-badminton:teams:v1';
  const FILE_VERSION = 2;

  function getStore() {
    try {
      const store = root.localStorage;
      const probe = '__bt_probe__';
      store.setItem(probe, '1');
      store.removeItem(probe);
      return store;
    } catch (e) {
      return null;
    }
  }

  const store = getStore();

  /** Penjelasan mengapa sebuah entri lama perlu ditinjau. */
  function describeLegacy(entry) {
    const games = entry && entry.games;
    const wellFormed = Array.isArray(games) && games.length >= 1 && games.length <= 3 &&
      games.every((g) => Array.isArray(g) && g.length === 2);
    if (!wellFormed) {
      return { validUnderCurrent: false, reasons: ['Format data hasil tidak dapat dibaca.'] };
    }
    const raw = [0, 1, 2].map((i) => (games[i] ? games[i].map(String) : ['', '']));
    const check = BT.scoring.validateMatch(raw);
    return {
      validUnderCurrent: check.ok,
      reasons: check.ok ? [] : check.errors.map((e) => e.message),
    };
  }

  /**
   * Memuat hasil.
   * @returns {{results:Object, legacy:Object, unknown:Object}}
   *   results: hasil sah sistem skor saat ini (dihitung di klasemen)
   *   legacy:  hasil dari sistem skor lama / tidak sah — perlu ditinjau panitia
   *   unknown: entri untuk pertandingan yang tidak dikenal (dibiarkan apa adanya)
   */
  function loadResults() {
    const empty = { results: {}, legacy: {}, unknown: {} };
    if (!store) return empty;
    let parsed;
    try {
      const raw = store.getItem(STORAGE_KEY);
      if (!raw) return empty;
      parsed = JSON.parse(raw);
    } catch (e) {
      return empty;
    }
    const saved = (parsed && parsed.results) || {};
    const out = { results: {}, legacy: {}, unknown: {} };
    Object.keys(saved).forEach((matchId) => {
      const entry = saved[matchId];
      if (!BT.data.findMatch(matchId)) { out.unknown[matchId] = entry; return; }
      const current = entry && entry.scoring === BT.scoring.RULES.id && BT.scoring.isValidGames(entry.games);
      if (current) {
        out.results[matchId] = { games: entry.games, scoring: entry.scoring, updatedAt: entry.updatedAt || null };
      } else {
        out.legacy[matchId] = Object.assign({}, entry, { review: describeLegacy(entry) });
      }
    });
    return out;
  }

  /** Menyimpan hasil sah + entri lama yang belum ditinjau (tanpa mengubah isinya). */
  function saveResults(results, legacy, unknown) {
    if (!store) return false;
    const merged = {};
    Object.keys(unknown || {}).forEach((id) => { merged[id] = unknown[id]; });
    Object.keys(legacy || {}).forEach((id) => {
      const copy = Object.assign({}, legacy[id]);
      delete copy.review; // keterangan hanya untuk tampilan
      merged[id] = copy;
    });
    Object.keys(results || {}).forEach((id) => {
      merged[id] = Object.assign({}, results[id], { scoring: BT.scoring.RULES.id });
    });
    try {
      store.setItem(STORAGE_KEY, JSON.stringify({
        version: FILE_VERSION,
        scoring: BT.scoring.RULES.id,
        savedAt: new Date().toISOString(),
        results: merged,
      }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function clearResults() {
    if (!store) return false;
    try {
      store.removeItem(STORAGE_KEY);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Tim disimpan terpisah agar reset hasil tidak menghapus nama yang sudah diatur. */
  function loadTeams() {
    if (!store) return {};
    try {
      const parsed = JSON.parse(store.getItem(TEAM_STORAGE_KEY) || '{}');
      const saved = parsed && parsed.teams && typeof parsed.teams === 'object' ? parsed.teams : {};
      const valid = {};
      Object.keys(saved).forEach((id) => {
        if (!BT.data.getTeam(id)) return;
        const item = saved[id];
        if (!item || !Array.isArray(item.players) || item.players.length !== 2) return;
        const players = item.players.map((name) => String(name).trim());
        const name = String(item.name || '').trim();
        if (players.some((player) => !player || player.length > 32) || name.length > 48) return;
        valid[id] = { name, players };
      });
      return valid;
    } catch (e) {
      return {};
    }
  }

  function saveTeams(teams) {
    if (!store) return false;
    const clean = {};
    Object.keys(teams || {}).forEach((id) => {
      if (!BT.data.getTeam(id)) return;
      const item = teams[id];
      if (!item || !Array.isArray(item.players) || item.players.length !== 2) return;
      const players = item.players.map((name) => String(name).trim());
      const name = String(item.name || '').trim();
      if (players.some((player) => !player || player.length > 32) || name.length > 48) return;
      clean[id] = { name, players };
    });
    try {
      store.setItem(TEAM_STORAGE_KEY, JSON.stringify({ version: 1, teams: clean }));
      return true;
    } catch (e) {
      return false;
    }
  }

  BT.storage = { STORAGE_KEY, TEAM_STORAGE_KEY, available: !!store, loadResults, saveResults, clearResults, loadTeams, saveTeams, describeLegacy };
})(typeof globalThis !== 'undefined' ? globalThis : this);
