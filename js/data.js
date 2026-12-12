/*
 * Data bawaan turnamen: tim dan jadwal round-robin.
 * Data ini statis dan TIDAK pernah dihapus oleh "Reset semua hasil".
 */
(function (root) {
  'use strict';
  const BT = (root.BT = root.BT || {});

  // Pola ronde berdasarkan nomor urut tim di dalam grup (sama untuk Grup A dan B).
  const ROUND_TEMPLATE = [
    [[1, 6], [2, 5], [3, 4]],
    [[1, 5], [6, 4], [2, 3]],
    [[1, 4], [5, 3], [6, 2]],
    [[1, 3], [4, 2], [5, 6]],
    [[1, 2], [3, 6], [4, 5]],
  ];

  const GROUP_DEFINITIONS = [
    {
      id: 'A',
      name: 'Grup A',
      players: [
        ['Wilsen', 'Turas'],
        ['Alex', 'Leo'],
        ['Vilyandi', 'Denny'],
        ['Uncle', 'Bang Dimas'],
        ['Akbar', 'Nazieh'],
        ['Martin', 'Rivaldo'],
      ],
    },
    {
      id: 'B',
      name: 'Grup B',
      players: [
        ['Gracella', 'Delia'],
        ['Putri', 'Sriyani'],
        ['Irfan', 'Bela'],
        ['Pak Zeno', 'Hilmi'],
        ['Alex', 'Chyntia'],
        ['Wina', 'Britney'],
      ],
    },
  ];

  function buildGroup(def) {
    const teams = def.players.map((players, index) => ({
      id: def.id + (index + 1),
      code: def.id + (index + 1),
      seed: index + 1,
      groupId: def.id,
      players: players.slice(),
      name: players.join(' & '),
    }));

    const teamById = {};
    teams.forEach((team) => { teamById[team.id] = team; });

    const matches = [];
    ROUND_TEMPLATE.forEach((round, roundIndex) => {
      round.forEach(([home, away], matchIndex) => {
        matches.push({
          id: `${def.id}-R${roundIndex + 1}-M${matchIndex + 1}`,
          groupId: def.id,
          round: roundIndex + 1,
          number: roundIndex * round.length + matchIndex + 1, // Partai 1..15
          homeId: def.id + home,
          awayId: def.id + away,
        });
      });
    });

    return { id: def.id, name: def.name, teams, teamById, matches };
  }

  const TOURNAMENT = {
    name: 'Turnamen Badminton',
    format: 'Ganda · Fase grup round-robin · BO3 · Skor BWF 15×3',
    groups: GROUP_DEFINITIONS.map(buildGroup),
  };

  function getGroup(groupId) {
    return TOURNAMENT.groups.find((g) => g.id === groupId) || null;
  }

  function findMatch(matchId) {
    for (const group of TOURNAMENT.groups) {
      const match = group.matches.find((m) => m.id === matchId);
      if (match) return match;
    }
    return null;
  }

  function getTeam(teamId) {
    for (const group of TOURNAMENT.groups) {
      if (group.teamById[teamId]) return group.teamById[teamId];
    }
    return null;
  }

  BT.data = { TOURNAMENT, ROUND_TEMPLATE, getGroup, findMatch, getTeam };
})(typeof globalThis !== 'undefined' ? globalThis : this);
