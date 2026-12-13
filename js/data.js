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
  const MAX_ROUNDS = 32;

  function pairKey(homeId, awayId) {
    return [String(homeId), String(awayId)].sort().join('::');
  }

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
      wo: false,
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
        pairKey: pairKey(`${group.id}${home}`, `${group.id}${away}`),
      })));
      group.teams.forEach((team, index) => { team.seed = index + 1; team.code = team.code || team.id; });
      group.roundAssignments = Object.fromEntries(group.matches.map((match) => [match.pairKey, match.round]));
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
      pairKey: pairKey(homeId, awayId),
    })));
    group.teams.forEach((team, index) => { team.seed = index + 1; team.code = team.code || team.id; });
    group.roundAssignments = Object.fromEntries(group.matches.map((match) => [match.pairKey, match.round]));
  }

  function setTeams(groupId, teams, qualifyingSlots, roundAssignments) {
    const group = getGroup(groupId);
    if (!group || !Array.isArray(teams) || teams.length < 2 || teams.length > 16 || teams.some((item) => !item || !Array.isArray(item.players) || item.players.length !== 2)) return false;
    const savedRounds = roundAssignments || group.roundAssignments || {};
    group.teams = teams.map((item, index) => ({
      id: String(item.id), code: String(item.code || item.id), seed: index + 1, groupId,
      name: String(item.name || '').trim(), players: item.players.map((p) => String(p).trim()),
      wo: Boolean(item.wo),
    }));
    if (new Set(group.teams.map((t) => t.id)).size !== group.teams.length || group.teams.some((t) => !t.id || !t.name || t.players.some((p) => !p))) return false;
    group.qualifyingSlots = Math.max(1, Math.min(group.teams.length, Number(qualifyingSlots) || 1));
    rebuildSchedule(group);
    applyRoundAssignments(group, savedRounds);
    return true;
  }

  function applyRoundAssignments(group, assignments) {
    const saved = assignments || {};
    group.matches.forEach((match) => {
      const round = Number(saved[match.pairKey]);
      if (Number.isInteger(round) && round >= 1 && round <= MAX_ROUNDS) match.round = round;
    });
    group.roundAssignments = Object.fromEntries(group.matches.map((match) => [match.pairKey, match.round]));
  }

  function getRoundConflicts(tournament, assignments, playersByTeam) {
    const byRound = new Map();
    tournament.groups.forEach((group) => group.matches.forEach((match) => {
      const roundMap = assignments && assignments[group.id] || group.roundAssignments || {};
      const round = Number(roundMap[match.pairKey] || match.round);
      const bucket = byRound.get(round) || new Map();
      [match.homeId, match.awayId].forEach((teamId) => {
        const team = group.teamById[teamId];
        if (!team) return;
        const overrides = playersByTeam && playersByTeam[group.id];
        if (overrides && !Object.prototype.hasOwnProperty.call(overrides, teamId)) return;
        const players = overrides ? overrides[teamId] : team.players;
        players.forEach((rawName) => {
          const key = String(rawName).trim().toLocaleLowerCase();
          if (!key) return;
          const occurrences = bucket.get(key) || { playerName: String(rawName).trim(), entries: [] };
          occurrences.entries.push({ match, team, group });
          bucket.set(key, occurrences);
        });
      });
      byRound.set(round, bucket);
    }));

    const conflicts = [];
    byRound.forEach((players, round) => players.forEach((item) => {
      const distinctTeams = new Set(item.entries.map((entry) => entry.team.id));
      const distinctMatches = new Set(item.entries.map((entry) => entry.match.id));
      if (distinctTeams.size < 2 && distinctMatches.size < 2) return;
      const matches = Array.from(new Map(item.entries.map((entry) => [entry.match.id, entry])).values());
      conflicts.push({ round, playerName: item.playerName, matches });
    }));
    return conflicts.sort((a, b) => a.round - b.round || a.playerName.localeCompare(b.playerName));
  }

  function autoAssignRounds(tournament, assignments, playersByTeam) {
    const matches = [];
    const byResource = new Map();
    tournament.groups.forEach((group) => group.matches.forEach((match) => {
      const roundMap = assignments && assignments[group.id] || group.roundAssignments || {};
      const preferredRound = Number(roundMap[match.pairKey] || match.round);
      const resources = new Set();
      [match.homeId, match.awayId].forEach((teamId) => {
        const team = group.teamById[teamId];
        if (!team) return;
        resources.add(`team:${group.id}:${teamId}`);
        const overrides = playersByTeam && playersByTeam[group.id];
        if (overrides && !Object.prototype.hasOwnProperty.call(overrides, teamId)) return;
        (overrides ? overrides[teamId] : team.players).forEach((rawName) => {
          const player = String(rawName).trim().toLocaleLowerCase();
          if (player) resources.add(`player:${player}`);
        });
      });
      const item = { group, match, preferredRound, resources, neighbors: new Set(), round: null };
      const index = matches.push(item) - 1;
      resources.forEach((resource) => {
        const owners = byResource.get(resource) || [];
        owners.forEach((owner) => {
          item.neighbors.add(owner);
          matches[owner].neighbors.add(index);
        });
        owners.push(index);
        byResource.set(resource, owners);
      });
    }));

    const maxExistingRound = Math.max(1, ...matches.map((item) => item.preferredRound));
    const ordered = matches.slice().sort((a, b) =>
      b.neighbors.size - a.neighbors.size || a.preferredRound - b.preferredRound ||
      a.group.id.localeCompare(b.group.id) || a.match.number - b.match.number);
    const occupants = new Map();
    ordered.forEach((item) => {
      const isAvailable = (round) => Array.from(item.neighbors).every((index) => matches[index].round !== round);
      let selected = isAvailable(item.preferredRound) ? item.preferredRound : null;
      if (selected === null) {
        const candidates = Array.from({ length: MAX_ROUNDS }, (_, index) => index + 1)
          .filter(isAvailable)
          .sort((a, b) => {
            const aNew = a > maxExistingRound ? 1 : 0;
            const bNew = b > maxExistingRound ? 1 : 0;
            const aLoad = occupants.get(a) || 0, bLoad = occupants.get(b) || 0;
            return aNew - bNew || aLoad - bLoad || Math.abs(a - item.preferredRound) - Math.abs(b - item.preferredRound) || a - b;
          });
        selected = candidates[0] || item.preferredRound;
      }
      item.round = selected;
      occupants.set(selected, (occupants.get(selected) || 0) + 1);
    });

    const result = {};
    const changes = [];
    matches.forEach(({ group, match, preferredRound, round }) => {
      if (!result[group.id]) result[group.id] = {};
      result[group.id][match.pairKey] = round;
      if (round !== preferredRound) changes.push({ group, match, from: preferredRound, to: round });
    });
    return { assignments: result, changes, conflicts: getRoundConflicts(tournament, result, playersByTeam) };
  }

  const TOURNAMENT = {
    name: 'Turnamen Badminton',
    format: 'Ganda · Fase grup round-robin · BO3 · Skor BWF 15×3',
    groups: GROUP_DEFINITIONS.map(buildGroup),
    playoffMatchups: {},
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

  const PLAYOFF_MATCH_ID = /^PO-(?:SF[1-8]|F1|3RD|M[1-8])$/;
  const PLAYOFF_SF_ID = /^PO-SF[1-8]$/;

  function isPlayoffMatchId(matchId) {
    return PLAYOFF_MATCH_ID.test(String(matchId || ''));
  }

  function getTeam(teamId) {
    for (const group of TOURNAMENT.groups) {
      if (group.teamById[teamId]) return group.teamById[teamId];
    }
    return null;
  }

  function cleanPlayoffMatchups(matchups) {
    const clean = {};
    if (!matchups || typeof matchups !== 'object' || Array.isArray(matchups)) return clean;
    Object.keys(matchups).forEach((matchId) => {
      if (!PLAYOFF_SF_ID.test(matchId)) return;
      const pair = matchups[matchId];
      if (!pair || typeof pair !== 'object') return;
      const homeId = pair.homeId && getTeam(String(pair.homeId)) ? String(pair.homeId) : null;
      const awayId = pair.awayId && getTeam(String(pair.awayId)) ? String(pair.awayId) : null;
      if (homeId && awayId && homeId === awayId) return;
      if (homeId || awayId) clean[matchId] = { homeId, awayId };
    });
    return clean;
  }

  function setPlayoffMatchups(matchups) {
    TOURNAMENT.playoffMatchups = cleanPlayoffMatchups(matchups);
    return TOURNAMENT.playoffMatchups;
  }

  BT.data = { TOURNAMENT, ROUND_TEMPLATE, MAX_ROUNDS, getGroup, findMatch, isPlayoffMatchId, getTeam, setTeams, setPlayoffMatchups, cleanPlayoffMatchups, rebuildSchedule, legacyMatchId, applyRoundAssignments, getRoundConflicts, autoAssignRounds };
})(typeof globalThis !== 'undefined' ? globalThis : this);
