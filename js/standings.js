/*
 * Perhitungan klasemen grup dan calon finalis.
 * Kriteria urutan:
 *   1. Poin klasemen  2. Selisih gim  3. Selisih poin reli
 *   4. Hasil pertandingan langsung (head-to-head) antar tim yang masih seri
 *   5. Selain itu: "Seri — perlu keputusan panitia" (tidak pernah diacak)
 */
(function (root) {
  'use strict';
  const BT = (root.BT = root.BT || {});

  const POINTS = { win: 3, loss: 0 };

  function emptyRow(team) {
    return {
      team,
      teamId: team.id,
      seed: team.seed,
      played: 0,
      won: 0,
      lost: 0,
      gamesWon: 0,
      gamesLost: 0,
      gameDiff: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      pointDiff: 0,
      points: 0,
      rank: null,
      // 'clear' | 'h2h' (ditentukan head-to-head) | 'tie' (perlu keputusan panitia) | 'unplayed'
      status: 'clear',
    };
  }

  /** Ringkasan hasil pertandingan, atau null jika belum ada hasil yang sah. */
  function getMatchSummary(match, results) {
    const entry = results && results[match.id];
    if (!entry || !BT.scoring.isValidGames(entry.games)) return null;
    return BT.scoring.summarizeGames(entry.games);
  }

  function applyResult(row, gamesWon, gamesLost, pointsFor, pointsAgainst, isWinner) {
    row.played++;
    row.gamesWon += gamesWon;
    row.gamesLost += gamesLost;
    row.pointsFor += pointsFor;
    row.pointsAgainst += pointsAgainst;
    if (isWinner) { row.won++; row.points += POINTS.win; } else { row.lost++; row.points += POINTS.loss; }
  }

  function compareMain(a, b) {
    return (b.points - a.points) || (b.gameDiff - a.gameDiff) || (b.pointDiff - a.pointDiff);
  }

  /** Menentukan urutan dalam satu kelompok tim yang sama pada kriteria 1–3. */
  function resolveCluster(cluster, group, results, startRank) {
    if (cluster.length === 1) {
      cluster[0].rank = startRank;
      cluster[0].status = 'clear';
      return cluster;
    }

    const ids = new Set(cluster.map((r) => r.teamId));
    const wins = {};
    cluster.forEach((r) => { wins[r.teamId] = 0; });
    let allPlayed = true;
    group.matches
      .filter((m) => ids.has(m.homeId) && ids.has(m.awayId))
      .forEach((m) => {
        const s = getMatchSummary(m, results);
        if (!s) { allPlayed = false; return; }
        wins[s.winner === 'home' ? m.homeId : m.awayId]++;
      });

    const bySeed = (a, b) => a.seed - b.seed; // hanya untuk urutan tampilan, bukan penentu peringkat

    if (!allPlayed) {
      const anyPlayed = cluster.some((r) => r.played > 0);
      cluster.sort(bySeed).forEach((r) => {
        r.rank = startRank;
        r.status = anyPlayed ? 'tie' : 'unplayed';
      });
      return cluster;
    }

    const sorted = cluster.slice().sort((a, b) => (wins[b.teamId] - wins[a.teamId]) || bySeed(a, b));
    let i = 0;
    while (i < sorted.length) {
      let j = i;
      while (j + 1 < sorted.length && wins[sorted[j + 1].teamId] === wins[sorted[i].teamId]) j++;
      const sub = sorted.slice(i, j + 1);
      sub.forEach((r) => {
        r.rank = startRank + i;
        r.status = sub.length > 1 ? 'tie' : 'h2h';
        r.h2hWins = wins[r.teamId];
      });
      i = j + 1;
    }
    return sorted;
  }

  /** Klasemen untuk satu grup. */
  function computeGroupStandings(group, results) {
    const rowById = {};
    group.teams.forEach((t) => { rowById[t.id] = emptyRow(t); });

    let played = 0;
    group.matches.forEach((m) => {
      const s = getMatchSummary(m, results);
      if (!s) return; // pertandingan tanpa hasil tidak dihitung
      played++;
      applyResult(rowById[m.homeId], s.homeGames, s.awayGames, s.homePoints, s.awayPoints, s.winner === 'home');
      applyResult(rowById[m.awayId], s.awayGames, s.homeGames, s.awayPoints, s.homePoints, s.winner === 'away');
    });

    const rows = Object.values(rowById);
    rows.forEach((r) => {
      r.gameDiff = r.gamesWon - r.gamesLost;
      r.pointDiff = r.pointsFor - r.pointsAgainst;
    });

    rows.sort((a, b) => compareMain(a, b) || a.seed - b.seed);
    const ordered = [];
    let i = 0;
    while (i < rows.length) {
      let j = i;
      while (j + 1 < rows.length && compareMain(rows[i], rows[j + 1]) === 0) j++;
      ordered.push(...resolveCluster(rows.slice(i, j + 1), group, results, i + 1));
      i = j + 1;
    }

    const total = group.matches.length;
    const complete = played === total;
    const leaders = ordered.filter((r) => r.rank === 1);

    let finalist;
    if (played === 0) finalist = { status: 'none', rows: [] };
    else if (leaders.length > 1) finalist = { status: 'tie', rows: leaders };
    else finalist = { status: complete ? 'champion' : 'leader', rows: leaders, row: leaders[0] };

    const qualifyingSlots = Math.min(group.qualifyingSlots || 1, ordered.length);
    const qualifiers = ordered.filter((r) => r.rank <= qualifyingSlots);
    const qualificationTie = qualifiers.length !== qualifyingSlots;
    return { group, rows: ordered, played, total, complete, finalist, qualifyingSlots,
      qualifiers: { rows: qualifiers, slots: qualifyingSlots,
        status: played === 0 ? 'none' : qualificationTie ? 'tie' : complete ? 'confirmed' : 'provisional' } };
  }

  function computeAll(tournament, results) {
    return tournament.groups.map((g) => computeGroupStandings(g, results));
  }

  BT.standings = { POINTS, computeGroupStandings, computeAll, getMatchSummary };
})(typeof globalThis !== 'undefined' ? globalThis : this);
