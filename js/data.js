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

    const group = { id: def.id, name: def.name, teams, teamById, matches: [], qualifyingSlots: def.id === 'A' ? 1 : 3 };
    rebuildSchedule(group);
    return group;
  }

  function rebuildSchedule(group) {
    const teams = group.teams;
    group.teamById = Object.fromEntries(teams.map((team) => [team.id, team]));
    const isOriginalRoster = teams.length === 6 && teams.every((team, index) => team.id === `${group.id}${index + 1}`);
    if (isOriginalRoster) {
      group.matches = ROUND_TEMPLATE.flatMap((round, roundIndex) => round.map(([home, away], matchIndex) => ({
        id: `${group.id}-R${roundIndex + 1}-M${matchIndex + 1}`, groupId: group.id,
        round: roundIndex + 1, number: roundIndex * round.length + matchIndex + 1,
        homeId: `${group.id}${home}`, awayId: `${group.id}${away}`,
      })));
      group.teams.forEach((team, index) => { team.seed = index + 1; team.code = team.code || team.id; });
      return;
    }
    const rotation = teams.map((team) => team.id);
    const rounds = [];
    if (rotation.length > 1) {
      if (rotation.length % 2) rotation.push(null);
      const count = rotation.length - 1;
      for (let r = 0; r < count; r++) {
        const fixtures = [];
        for (let i = 0; i < rotation.length / 2; i++) {
          const homeId = rotation[i], awayId = rotation[rotation.length - 1 - i];
          if (homeId && awayId) fixtures.push({ homeId, awayId });
        }
        rounds.push(fixtures);
        rotation.splice(1, 0, rotation.pop());
      }
    }
    let number = 0;
    group.matches = rounds.flatMap((fixtures, index) => fixtures.map(({ homeId, awayId }) => ({
      id: `${group.id}-P-${[homeId, awayId].sort().join('-')}`,
      groupId: group.id, round: index + 1, number: ++number, homeId, awayId,
    })));
    group.teams.forEach((team, index) => { team.seed = index + 1; team.code = team.code || team.id; });
  }

  function setTeams(groupId, teams, qualifyingSlots) {
    const group = getGroup(groupId);
    if (!group || !Array.isArray(teams) || teams.length < 2 || teams.length > 16 || teams.some((item) => !item || !Array.isArray(item.players) || item.players.length !== 2)) return false;
    group.teams = teams.map((item, index) => ({
      id: String(item.id), code: String(item.code || item.id), seed: index + 1, groupId,
      name: String(item.name || '').trim(), players: item.players.map((p) => String(p).trim()),
    }));
    if (new Set(group.teams.map((t) => t.id)).size !== group.teams.length || group.teams.some((t) => !t.id || !t.name || t.players.some((p) => !p))) return false;
    group.qualifyingSlots = Math.max(1, Math.min(group.teams.length, Number(qualifyingSlots) || 1));
    rebuildSchedule(group);
    return true;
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

  function legacyMatchId(matchId) {
    const match = /^([AB])-R([1-5])-M([1-3])$/.exec(matchId);
    if (!match) return null;
    const round = ROUND_TEMPLATE[Number(match[2]) - 1];
    const pair = round && round[Number(match[3]) - 1];
    if (!pair) return null;
    return `${match[1]}-P-${[`${match[1]}${pair[0]}`, `${match[1]}${pair[1]}`].sort().join('-')}`;
  }

  function getTeam(teamId) {
    for (const group of TOURNAMENT.groups) {
      if (group.teamById[teamId]) return group.teamById[teamId];
    }
    return null;
  }

  BT.data = { TOURNAMENT, ROUND_TEMPLATE, getGroup, findMatch, getTeam, setTeams, rebuildSchedule, legacyMatchId };
})(typeof globalThis !== 'undefined' ? globalThis : this);
