/*
 * Pengolahan data untuk "Insight Klasemen" dan bracket "Playoff Final".
 * Seluruh angka dan status berasal langsung dari hasil BT.standings.computeAll
 * (sumber data tunggal — tidak pernah menghitung ulang klasemen dengan aturan berbeda).
 */
(function (root) {
  'use strict';
  const BT = (root.BT = root.BT || {});

  function tieBreakReason(leader, challenger) {
    if (leader.gameDiff > challenger.gameDiff) return 'selisih gim';
    if (leader.pointDiff > challenger.pointDiff) return 'selisih poin reli';
    return 'hasil pertandingan langsung';
  }

  function buildPointGap(standing) {
    if (standing.played === 0) {
      return { status: 'empty', text: 'Belum tersedia (belum ada pertandingan selesai).' };
    }
    if (standing.finalist.status === 'tie') {
      return {
        status: 'tie',
        text: 'Belum dapat ditentukan karena posisi pertama seri.',
      };
    }

    const leader = standing.finalist.row;
    const nextTeams = standing.rows.filter((r) => r.rank === leader.rank + 1);
    if (!nextTeams.length) {
      return { status: 'empty', text: 'Belum tersedia.' };
    }

    // Semua tim pada peringkat yang sama selalu memiliki jumlah poin yang sama.
    const gap = leader.points - nextTeams[0].points;
    if (nextTeams.length === 1) {
      const next = nextTeams[0];
      const text = gap > 0
        ? `Unggul ${gap} poin atas posisi 2 (${next.team.name}).`
        : `Sama ${leader.points} poin dengan posisi 2 (${next.team.name}), unggul ${tieBreakReason(leader, next)}.`;
      return { status: 'clear', gap, nextTeams, text };
    }

    const hasUnplayed = nextTeams.some((r) => r.status === 'unplayed');
    const note = hasUnplayed
      ? `${nextTeams.length} tim belum bertanding`
      : `posisi 2 masih seri ${nextTeams.length} tim`;
    const text = gap > 0
      ? `Unggul ${gap} poin atas posisi 2 saat ini (${note}).`
      : `Sama ${leader.points} poin dengan ${nextTeams.length} tim di posisi 2, unggul ${tieBreakReason(leader, nextTeams[0])}.`;
    return { status: 'next_undetermined', gap, nextTeams, text };
  }

  function buildBestPointDiff(standing) {
    if (standing.played === 0) {
      return { status: 'empty', text: 'Belum tersedia (belum ada hasil pertandingan).' };
    }
    // Hanya perhitungkan tim yang sudah bertanding agar tim dengan 0–0 tidak dianggap tertinggi saat selisih maksimal = 0.
    const playedRows = standing.rows.filter((r) => !r.wo && r.played > 0);
    if (!playedRows.length) return { status: 'empty', text: 'Belum tersedia.' };
    const maxDiff = Math.max(...playedRows.map((r) => r.pointDiff));
    const bestRows = playedRows.filter((r) => r.pointDiff === maxDiff);
    return { status: 'ready', maxDiff, rows: bestRows };
  }

  function buildLeaderSummary(standing) {
    if (standing.played === 0) {
      return {
        status: 'empty',
        text: 'Belum ada hasil pertandingan.',
      };
    }
    if (standing.finalist.status === 'tie') {
      return {
        status: 'tie',
        rows: standing.finalist.rows,
        text: 'Seri — perlu keputusan panitia:',
      };
    }
    return {
      status: standing.finalist.status, // 'leader' | 'champion'
      row: standing.finalist.row,
    };
  }

  function buildGroupInsight(standing) {
    const scaleMax = Math.max(...standing.rows.filter((r) => !r.wo).map((r) => r.points), 0);
    const bars = standing.rows.map((row) => ({
      row,
      rankLabel: row.wo ? 'WO' : (row.status === 'tie' || row.status === 'unplayed') ? `${row.rank}=` : String(row.rank),
      widthPct: row.wo ? 0 : (scaleMax > 0 ? Math.round((row.points / scaleMax) * 100) : 0),
      isLeader: !row.wo && row.rank === 1 && row.status !== 'tie' && row.status !== 'unplayed',
      isTiedTop: !row.wo && row.rank === 1 && row.status === 'tie',
      isWo: Boolean(row.wo),
    }));

    return {
      group: standing.group,
      played: standing.played,
      total: standing.total,
      complete: standing.complete,
      progressPct: standing.total > 0 ? Math.round((standing.played / standing.total) * 100) : 0,
      progressText: `${standing.played} dari ${standing.total} pertandingan selesai`,
      leader: buildLeaderSummary(standing),
      pointGap: buildPointGap(standing),
      bestPointDiff: buildBestPointDiff(standing),
      bars,
    };
  }

  // ---------- Playoff Final & Deteksi Konflik Pemain ----------
  function buildFinalSlot(standing) {
    const { group, played, total, finalist } = standing;
    let status;
    let badge;
    if (finalist.status === 'none') {
      status = 'empty';
      badge = 'Belum ada hasil';
    } else if (finalist.status === 'tie') {
      status = 'tie';
      badge = 'Seri — perlu keputusan panitia';
    } else if (finalist.status === 'champion') {
      status = 'confirmed';
      badge = 'Juara grup · Finalis';
    } else {
      status = 'provisional';
      badge = 'Calon finalis (sementara)';
    }
    return {
      group,
      played,
      total,
      status,
      badge,
      rows: finalist.rows,
      row: finalist.row || null,
    };
  }

  /**
   * Memeriksa apakah terdapat nama pemain yang sama pada calon finalis Grup A dan Grup B
   * (contoh: "Alex" di A2 Alex & Leo serta B5 Alex & Chyntia).
   */
  function detectPlayerConflict(slotA, slotB) {
    if (!slotA.rows.length || !slotB.rows.length) {
      return { severity: 'none', conflicts: [] };
    }

    const indexSide = (rows) => {
      const map = {};
      rows.forEach((r) => {
        r.team.players.forEach((rawName) => {
          const key = String(rawName).trim().toLowerCase();
          if (!key) return;
          if (!map[key]) map[key] = { displayName: String(rawName).trim(), teams: [] };
          if (!map[key].teams.some((t) => t.id === r.team.id)) map[key].teams.push(r.team);
        });
      });
      return map;
    };

    const mapA = indexSide(slotA.rows);
    const mapB = indexSide(slotB.rows);
    const conflicts = [];
    Object.keys(mapA).forEach((key) => {
      if (mapB[key]) {
        conflicts.push({
          playerName: mapA[key].displayName,
          teamsA: mapA[key].teams,
          teamsB: mapB[key].teams,
        });
      }
    });

    if (!conflicts.length) return { severity: 'none', conflicts: [] };

    const bothSingle = slotA.rows.length === 1 && slotB.rows.length === 1;
    const allHaveConflict = conflicts.some(
      (c) => c.teamsA.length === slotA.rows.length && c.teamsB.length === slotB.rows.length
    );
    return {
      severity: bothSingle || allHaveConflict ? 'direct' : 'potential',
      conflicts,
    };
  }

  function resolvePlayoffGameResult(matchId, left, right, conflict, results) {
    const canScore = Boolean(left && right && (!conflict || conflict.severity !== 'direct'));
    const entry = results && results[matchId];
    if (!canScore || !entry || !BT.scoring.isValidGames(entry.games)) {
      return { canScore, result: null };
    }
    const summary = BT.scoring.summarizeGames(entry.games);
    const winner = summary.winner === 'home' ? left : right;
    const loser = summary.winner === 'home' ? right : left;
    return { canScore, result: { games: entry.games, summary, winner, loser } };
  }

  function buildPlayoffBracket(standings, results, customMatchups) {
    const [a, b] = standings;
    const scoreMap = results || {};
    const overrides = customMatchups && typeof customMatchups === 'object' ? customMatchups : {};
    const activeRowById = {};
    standings.forEach((s) => s.rows.forEach((r) => {
      if (!r.wo) activeRowById[r.team.id] = r;
    }));
    const toCandidates = (standing) => ({ group: standing.group, played: standing.played,
      total: standing.total, slots: standing.qualifiers.slots, status: standing.qualifiers.status,
      rows: standing.qualifiers.rows });
    const groupA = toCandidates(a), groupB = toCandidates(b);
    const ranked = (standing, rank) => {
      if (standing.qualifiers.status === 'none') return null;
      const rows = standing.rows.filter((r) => r.rank === rank);
      return rows.length === 1 && standing.qualifiers.rows.includes(rows[0]) ? rows[0] : null;
    };

    const aSlots = groupA.slots;
    const bSlots = groupB.slots;
    let rawGames;
    let format = 'Semifinal & Final · BO3';
    let championNote = 'Pemenang kedua semifinal bertemu di final.';
    if (aSlots === 1 && bSlots === 1) {
      rawGames = [{ id: 'F1', matchId: 'PO-F1', label: 'Final', left: ranked(a, 1), right: ranked(b, 1) }];
      format = 'Final · BO3';
      championNote = 'Pemenang partai final menjadi Juara Turnamen.';
    } else if (aSlots === 1 && bSlots === 3) {
      rawGames = [
        { id: 'SF1', matchId: 'PO-SF1', label: 'Semifinal 1', left: ranked(a, 1), right: ranked(b, 3) },
        { id: 'SF2', matchId: 'PO-SF2', label: 'Semifinal 2', left: ranked(b, 1), right: ranked(b, 2) },
      ];
    } else if (aSlots === 3 && bSlots === 1) {
      rawGames = [
        { id: 'SF1', matchId: 'PO-SF1', label: 'Semifinal 1', left: ranked(b, 1), right: ranked(a, 3) },
        { id: 'SF2', matchId: 'PO-SF2', label: 'Semifinal 2', left: ranked(a, 1), right: ranked(a, 2) },
      ];
    } else if (aSlots === 2 && bSlots === 2) {
      rawGames = [
        { id: 'SF1', matchId: 'PO-SF1', label: 'Semifinal 1', left: ranked(a, 1), right: ranked(b, 2) },
        { id: 'SF2', matchId: 'PO-SF2', label: 'Semifinal 2', left: ranked(b, 1), right: ranked(a, 2) },
      ];
    } else {
      const pool = [];
      for (let i = 1; i <= aSlots; i++) pool.push(ranked(a, i));
      for (let i = 1; i <= bSlots; i++) pool.push(ranked(b, i));
      const matchCount = Math.max(1, Math.floor(pool.length / 2));
      rawGames = [];
      for (let i = 0; i < matchCount; i++) {
        rawGames.push({
          id: matchCount === 1 ? 'F1' : `SF${i + 1}`,
          matchId: matchCount === 1 ? 'PO-F1' : `PO-SF${i + 1}`,
          label: matchCount === 1 ? 'Final' : `Semifinal ${i + 1}`,
          left: pool[i] || null,
          right: pool[pool.length - 1 - i] || null,
        });
      }
      if (matchCount === 1) {
        format = 'Final · BO3';
        championNote = 'Pemenang partai final menjadi Juara Turnamen.';
      }
    }

    const games = rawGames.map((game) => {
      let left = game.left;
      let right = game.right;
      let leftCustom = false;
      let rightCustom = false;
      if (rawGames.length > 1 && overrides[game.matchId]) {
        const ov = overrides[game.matchId];
        const ovLeft = ov.homeId && activeRowById[ov.homeId] ? activeRowById[ov.homeId] : null;
        const ovRight = ov.awayId && activeRowById[ov.awayId] ? activeRowById[ov.awayId] : null;
        if (!(ovLeft && ovRight && ovLeft.team.id === ovRight.team.id)) {
          if (ovLeft) { left = ovLeft; leftCustom = true; }
          if (ovRight) { right = ovRight; rightCustom = true; }
          if (left && right && left.team.id === right.team.id) {
            if (leftCustom && !rightCustom) right = null;
            else if (rightCustom && !leftCustom) left = null;
          }
        }
      }
      const isCustom = leftCustom || rightCustom;
      const conflict = left && right
        ? detectPlayerConflict({ rows: [left] }, { rows: [right] })
        : { severity: 'none', conflicts: [] };
      const resolved = resolvePlayoffGameResult(game.matchId, left, right, conflict, scoreMap);
      return Object.assign({}, game, { left, right, leftCustom, rightCustom, isCustom, conflict, canScore: resolved.canScore, result: resolved.result });
    });

    // Final: jika 1+1, game pertama adalah Final; jika Semifinal, pemenang SF1 vs pemenang SF2,
    // dan tim yang kalah di SF1 vs tim yang kalah di SF2 memperebutkan Juara 3 (PO-3RD).
    let finalGame;
    let thirdPlaceGame = null;
    if (games.length === 1) {
      finalGame = games[0];
    } else {
      const fLeft = games[0] && games[0].result ? games[0].result.winner : null;
      const fRight = games[1] && games[1].result ? games[1].result.winner : null;
      const fConflict = fLeft && fRight
        ? detectPlayerConflict({ rows: [fLeft] }, { rows: [fRight] })
        : { severity: 'none', conflicts: [] };
      const fResolved = resolvePlayoffGameResult('PO-F1', fLeft, fRight, fConflict, scoreMap);
      finalGame = {
        id: 'F1',
        matchId: 'PO-F1',
        label: 'Final Turnamen',
        left: fLeft,
        right: fRight,
        conflict: fConflict,
        canScore: fResolved.canScore,
        result: fResolved.result,
      };

      const tLeft = games[0] && games[0].result ? games[0].result.loser : null;
      const tRight = games[1] && games[1].result ? games[1].result.loser : null;
      const tConflict = tLeft && tRight
        ? detectPlayerConflict({ rows: [tLeft] }, { rows: [tRight] })
        : { severity: 'none', conflicts: [] };
      const tResolved = resolvePlayoffGameResult('PO-3RD', tLeft, tRight, tConflict, scoreMap);
      thirdPlaceGame = {
        id: '3RD',
        matchId: 'PO-3RD',
        label: 'Perebutan Juara 3',
        left: tLeft,
        right: tRight,
        conflict: tConflict,
        canScore: tResolved.canScore,
        result: tResolved.result,
      };
    }

    const champion = finalGame && finalGame.result ? finalGame.result.winner : null;
    const runnerUp = finalGame && finalGame.result ? finalGame.result.loser : null;
    const thirdPlace = thirdPlaceGame && thirdPlaceGame.result ? thirdPlaceGame.result.winner : null;
    const fourthPlace = thirdPlaceGame && thirdPlaceGame.result ? thirdPlaceGame.result.loser : null;

    const crossConflict = groupA.status !== 'none' && groupB.status !== 'none'
      ? detectPlayerConflict(groupA, groupB)
      : { severity: 'none', conflicts: [] };
    const hasConflict = games.some((g) => g.conflict.severity !== 'none')
      || (finalGame && finalGame.conflict.severity !== 'none')
      || (thirdPlaceGame && thirdPlaceGame.conflict.severity !== 'none')
      || crossConflict.severity !== 'none';
    const hasCustomSemifinals = games.some((g) => g.isCustom);
    const allSemisReady = games.length > 1 && games.every((g) => g.left && g.right);
    const statuses = [groupA.status, groupB.status];
    const playoffStatus = champion && (!thirdPlaceGame || thirdPlace)
      ? `Podium Lengkap · Juara 1: ${champion.team.code} ${champion.team.name}`
      : champion
        ? `Juara 1: ${champion.team.code} ${champion.team.name} · Menunggu Juara 3`
        : hasConflict ? 'Perlu keputusan panitia (konflik pemain)'
          : finalGame && finalGame.left && finalGame.right ? 'Finalis siap — masukkan skor Final & Juara 3'
            : hasCustomSemifinals && allSemisReady ? 'Pasangan semifinal diatur panitia'
              : statuses.includes('tie') ? 'Menunggu keputusan panitia untuk posisi lolos'
                : statuses.includes('none') ? 'Menunggu hasil fase grup'
                  : statuses.includes('provisional') ? 'Peserta sementara — fase grup berjalan'
                    : rawGames.length === 1 ? 'Finalis ditetapkan' : 'Peserta semifinal ditetapkan';

    return {
      groupA, groupB, games, finalGame, thirdPlaceGame,
      champion, runnerUp, thirdPlace, fourthPlace,
      crossConflict, format, playoffStatus, championNote, hasCustomSemifinals,
    };
  }

  BT.insights = {
    buildGroupInsight,
    buildPlayoffBracket,
    detectPlayerConflict,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
