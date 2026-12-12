/*
 * Aturan skor badminton dan validasi hasil pertandingan BO3.
 * Fungsi di sini murni (tanpa DOM) agar mudah diuji dan dipakai ulang.
 */
(function (root) {
  'use strict';
  const BT = (root.BT = root.BT || {});

  // Format BWF 15×3 (rally point), berlaku mulai 4 Januari 2027.
  const RULES = {
    id: 'bwf-15x3',  // penanda sistem skor pada data tersimpan
    name: 'BWF 15×3',
    target: 15,      // poin untuk memenangkan gim normal
    minLead: 2,      // setelah 14–14, gim berlanjut sampai unggul 2 poin
    cap: 21,         // pada 20–20, poin ke-21 langsung menang
    gamesToWin: 2,   // BO3
    maxGames: 3,
  };

  const RULES_TEXT =
    `Skor gim 15×3: menang pada ${RULES.target} poin. Pada ${RULES.target - 1}–${RULES.target - 1}, berlanjut hingga unggul 2 poin; ` +
    `pada ${RULES.cap - 1}–${RULES.cap - 1}, poin ke-${RULES.cap} menang (maksimal ${RULES.cap}). BO3: menang 2 gim.`;

  /** Mengubah input mentah menjadi angka. */
  function parseScoreInput(raw) {
    const text = raw === null || raw === undefined ? '' : String(raw).trim();
    if (text === '') return { empty: true };
    if (!/^\d+$/.test(text)) return { error: true };
    return { value: parseInt(text, 10) };
  }

  /** Mengembalikan pesan kesalahan (tanpa label gim) atau null jika skor gim valid. */
  function checkGameScore(a, b) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) {
      return 'skor harus berupa bilangan bulat tidak negatif.';
    }
    const shown = `${a}–${b}`;
    if (a === b) {
      return `skor ${shown} seri. Setiap gim harus dimenangkan oleh tepat satu tim.`;
    }
    const w = Math.max(a, b);
    const l = Math.min(a, b);
    const T = RULES.target;
    const C = RULES.cap;
    if (w > C) {
      return `skor ${shown} melebihi batas. Skor tertinggi ${C} poin (pada ${C - 1}–${C - 1}, poin ke-${C} memenangkan gim).`;
    }
    if (w < T) {
      return `skor ${shown} belum menyelesaikan gim. Pemenang gim harus mencapai minimal ${T} poin.`;
    }
    if (w === T) {
      if (l <= T - RULES.minLead) return null;
      return `skor ${shown} belum menyelesaikan gim. Setelah ${T - 1}–${T - 1}, gim berlanjut sampai unggul 2 poin (contoh: ${T + 1}–${T - 1}).`;
    }
    if (w === C) {
      if (l === C - 2 || l === C - 1) return null; // 21–19 atau 21–20 (poin ke-21 pada 20–20)
      return `skor ${shown} tidak mungkin. Skor ${C} hanya terjadi pada hasil ${C}–${C - 2} atau ${C}–${C - 1}.`;
    }
    // 16..20: gim berlanjut setelah 14–14, sehingga selisih akhir harus tepat 2.
    if (l === w - RULES.minLead) return null;
    if (l === w - 1) {
      return `skor ${shown} belum menyelesaikan gim. Gim berlanjut sampai salah satu tim unggul 2 poin.`;
    }
    return `skor ${shown} tidak mungkin. Di atas ${T} poin, gim berakhir saat selisih tepat 2 poin (contoh: ${T + 1}–${T - 1}, ${T + 3}–${T + 1}).`;
  }

  /**
   * Memvalidasi seluruh pertandingan.
   * @param {Array<[any, any]>} rawGames hingga 3 pasang [skor tim kiri, skor tim kanan] (string/angka)
   * @returns {{ok:boolean, games:Array<[number,number]>, errors:Array<{game:number|null,message:string}>, summary:object|null}}
   */
  function validateMatch(rawGames) {
    const errors = [];
    const games = [];
    let homeWins = 0;
    let awayWins = 0;

    for (let i = 0; i < RULES.maxGames; i++) {
      const pair = (rawGames && rawGames[i]) || ['', ''];
      const label = `Gim ${i + 1}`;
      const home = parseScoreInput(pair[0]);
      const away = parseScoreInput(pair[1]);
      const bothEmpty = home.empty && away.empty;
      // Jika gim sebelumnya tidak valid, kebutuhan gim berikutnya belum bisa dipastikan.
      const unknown = errors.length > 0;
      const decided = !unknown && (homeWins === RULES.gamesToWin || awayWins === RULES.gamesToWin);

      if (bothEmpty) {
        if (unknown || decided) continue;
        errors.push({
          game: i,
          message: i < 2
            ? `${label}: skor wajib diisi untuk kedua tim.`
            : 'Gim 3: skor wajib diisi karena kedudukan gim 1–1.',
        });
        continue;
      }
      if (decided) {
        errors.push({
          game: i,
          message: `${label} harus dikosongkan karena pertandingan sudah selesai ${homeWins}–${awayWins} dalam gim.`,
        });
        continue;
      }
      if (home.error || away.error) {
        errors.push({ game: i, message: `${label}: skor harus berupa bilangan bulat tidak negatif (contoh: 15).` });
        continue;
      }
      if (home.empty || away.empty) {
        errors.push({ game: i, message: `${label}: skor kedua tim harus diisi.` });
        continue;
      }
      const problem = checkGameScore(home.value, away.value);
      if (problem) {
        errors.push({ game: i, message: `${label}: ${problem}` });
        continue;
      }
      if (unknown) continue; // format dicek, tetapi tidak dihitung
      games.push([home.value, away.value]);
      if (home.value > away.value) homeWins++; else awayWins++;
    }

    const ok = errors.length === 0;
    return { ok, games: ok ? games : [], errors, summary: ok ? summarizeGames(games) : null };
  }

  /** Ringkasan dari daftar gim yang sudah valid. */
  function summarizeGames(games) {
    const s = { homeGames: 0, awayGames: 0, homePoints: 0, awayPoints: 0, winner: null };
    games.forEach(([h, a]) => {
      s.homePoints += h;
      s.awayPoints += a;
      if (h > a) s.homeGames++; else s.awayGames++;
    });
    if (s.homeGames === RULES.gamesToWin) s.winner = 'home';
    else if (s.awayGames === RULES.gamesToWin) s.winner = 'away';
    return s;
  }

  /** True jika daftar gim (angka) membentuk hasil pertandingan lengkap dan sah. */
  function isValidGames(games) {
    if (!Array.isArray(games) || games.length < 2 || games.length > 3) return false;
    if (!games.every((g) => Array.isArray(g) && g.length === 2 && g.every(Number.isInteger))) return false;
    return validateMatch(games).ok;
  }

  /** Format skor ringkas, mis. "2–1 (15–12, 13–15, 16–14)". */
  function formatResult(games) {
    const s = summarizeGames(games);
    const detail = games.map(([h, a]) => `${h}–${a}`).join(', ');
    return `${s.homeGames}–${s.awayGames} (${detail})`;
  }

  BT.scoring = { RULES, RULES_TEXT, parseScoreInput, checkGameScore, validateMatch, summarizeGames, isValidGames, formatResult };
})(typeof globalThis !== 'undefined' ? globalThis : this);
