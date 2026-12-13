/*
 * Pengujian logika inti (tanpa browser):  node tests/run-tests.js
 */
'use strict';
const path = require('path');

// Mock localStorage sederhana agar storage.js dapat diuji di Node.
const memStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => { memStore.set(k, String(v)); },
  removeItem: (k) => { memStore.delete(k); },
};

['data', 'scoring', 'standings', 'storage', 'insights'].forEach((f) => require(path.join(__dirname, '..', 'js', `${f}.js`)));
const { TOURNAMENT, getGroup } = globalThis.BT.data;
const { RULES, checkGameScore, validateMatch } = globalThis.BT.scoring;
const { computeGroupStandings, computeAll } = globalThis.BT.standings;
const { buildGroupInsight, buildPlayoffBracket } = globalThis.BT.insights;
const storage = globalThis.BT.storage;

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) { passed++; } else { failed++; console.error(`GAGAL: ${name}${detail ? ' — ' + detail : ''}`); }
}

// ---------- Struktur jadwal ----------
TOURNAMENT.groups.forEach((g) => {
  check(`${g.name}: 6 tim`, g.teams.length === 6);
  check(`${g.name}: 15 pertandingan`, g.matches.length === 15);
  const pairs = new Set();
  const perTeam = {};
  g.matches.forEach((m) => {
    check(`${m.id}: bukan lawan diri sendiri`, m.homeId !== m.awayId);
    check(`${m.id}: kedua tim dalam grup yang sama`, !!g.teamById[m.homeId] && !!g.teamById[m.awayId]);
    const key = [m.homeId, m.awayId].sort().join('-');
    check(`${g.name}: pasangan ${key} unik`, !pairs.has(key));
    pairs.add(key);
    perTeam[m.homeId] = (perTeam[m.homeId] || 0) + 1;
    perTeam[m.awayId] = (perTeam[m.awayId] || 0) + 1;
  });
  check(`${g.name}: semua 15 pasangan bertemu`, pairs.size === 15);
  g.teams.forEach((t) => check(`${t.code}: main 5 kali`, perTeam[t.id] === 5));
  for (let r = 1; r <= 5; r++) {
    const ids = g.matches.filter((m) => m.round === r).flatMap((m) => [m.homeId, m.awayId]);
    check(`${g.name} Ronde ${r}: tiap tim main sekali`, new Set(ids).size === 6);
  }
});
check('Tidak ada pertandingan antargrup', TOURNAMENT.groups.every((g) => g.matches.every((m) => m.homeId[0] === g.id && m.awayId[0] === g.id)));
check('Nama tim A1', getGroup('A').teamById.A1.name === 'Wilsen & Turas');
check('Nama tim B4', getGroup('B').teamById.B4.name === 'Pak Zeno & Hilmi');
check('Ronde 3 Grup B: B6 vs B2', getGroup('B').matches.some((m) => m.round === 3 && m.homeId === 'B6' && m.awayId === 'B2'));

// ---------- Skor gim BWF 15×3 ----------
const validGames = [
  [15, 0], [15, 13], [13, 15],
  [16, 14], [14, 16], [18, 16],
  [20, 18], [18, 20],
  [21, 19], [19, 21], [21, 20], [20, 21],
];
const invalidGames = [
  [14, 12], [12, 14], // di bawah target 15 poin
  [15, 14], [14, 15], // setelah 14-14 harus unggul 2 poin
  [16, 15], [15, 16], // gim masih harus berlanjut
  [20, 19], [19, 20], // belum unggul 2 poin
  [16, 13], [17, 14], [21, 18], // tidak mungkin terjadi di atas 15
  [22, 20], [22, 21], [30, 29], // melebihi batas tertinggi 21
  [15, 15], [20, 20], [0, 0],   // seri
  [-1, 15], [15.5, 10],         // negatif & desimal
];
validGames.forEach(([a, b]) => check(`Gim ${a}-${b} valid`, checkGameScore(a, b) === null, checkGameScore(a, b)));
invalidGames.forEach(([a, b]) => check(`Gim ${a}-${b} tidak valid`, checkGameScore(a, b) !== null));

// ---------- Validasi pertandingan BO3 (15×3) ----------
const v = (games) => validateMatch(games.map((g) => g.map(String)).concat([['', ''], ['', ''], ['', '']]).slice(0, 3));
check('2-0 valid (15×3)', v([[15, 11], [16, 14]]).ok);
check('2-1 valid (15×3)', v([[15, 13], [18, 20], [21, 20]]).ok);
check('2-0 dengan Gim 3 ditolak', !v([[15, 10], [15, 12], [15, 8]]).ok);
check('1-1 tanpa Gim 3 ditolak', !v([[15, 11], [11, 15]]).ok);
check('Hanya 1 gim ditolak', !v([[15, 10]]).ok);
check('Kosong ditolak', !v([]).ok);
check('Skor huruf ditolak', !validateMatch([['abc', '15'], ['15', '10'], ['', '']]).ok);
check('Skor negatif ditolak', !validateMatch([['-5', '15'], ['15', '10'], ['15', '5']]).ok);
check('Skor desimal ditolak', !validateMatch([['15', '10.5'], ['15', '10'], ['', '']]).ok);
check('Satu sisi kosong ditolak', !validateMatch([['15', ''], ['15', '10'], ['', '']]).ok);
check('Gim seri ditolak', !v([[15, 15], [15, 10]]).ok);
check('Pesan kesalahan berbahasa Indonesia', v([[15, 14], [15, 10]]).errors[0].message.startsWith('Gim 1:'));
check('Pemenang 2-1 tim kanan', v([[15, 12], [14, 16], [19, 21]]).summary.winner === 'away');

// ---------- Klasemen (15×3, poin tetap 3 menang / 0 kalah) ----------
const groupA = getGroup('A');
function setResult(results, x, y, gamesFromX) {
  const m = groupA.matches.find((mm) => (mm.homeId === x && mm.awayId === y) || (mm.homeId === y && mm.awayId === x));
  results[m.id] = { games: m.homeId === x ? gamesFromX : gamesFromX.map(([a, b]) => [b, a]) };
  return m.id;
}
const row = (st, id) => st.rows.find((r) => r.teamId === id);

let results = {};
let st = computeGroupStandings(groupA, results);
check('Awal: 0 pertandingan', st.played === 0 && st.finalist.status === 'none');
check('Awal: semua 0 poin', st.rows.every((r) => r.points === 0 && r.played === 0));
check('Awal: tanpa label seri panitia', st.rows.every((r) => r.status === 'unplayed'));

const m1 = setResult(results, 'A1', 'A6', [[15, 11], [16, 14]]);
st = computeGroupStandings(groupA, results);
let r1 = row(st, 'A1');
let r6 = row(st, 'A6');
check('Insert: A1 3 poin', r1.points === 3 && r1.won === 1 && r1.played === 1);
check('Insert: A6 0 poin', r6.points === 0 && r6.lost === 1);
check('Insert: gim & reli A1', r1.gamesWon === 2 && r1.gamesLost === 0 && r1.pointsFor === 31 && r1.pointsAgainst === 25 && r1.pointDiff === 6);
check('Insert: A1 posisi 1 & calon finalis', st.rows[0].teamId === 'A1' && st.finalist.row.teamId === 'A1' && st.finalist.status === 'leader');
check('Insert: tim belum main tetap 0', ['A2', 'A3', 'A4', 'A5'].every((id) => row(st, id).points === 0 && row(st, id).played === 0));

// Edit: A6 menang
results[m1] = { games: [[11, 15], [15, 13], [19, 21]] };
st = computeGroupStandings(groupA, results);
r1 = row(st, 'A1');
r6 = row(st, 'A6');
check('Edit: A6 sekarang 3 poin', r6.points === 3 && r6.won === 1 && r6.gamesWon === 2 && r6.gamesLost === 1 && r6.pointsFor === 49 && r6.pointsAgainst === 45 && r6.pointDiff === 4);
check('Edit: A1 sekarang 0 poin', r1.points === 0 && r1.lost === 1 && r1.played === 1 && r1.pointDiff === -4);
check('Edit: finalis berganti A6', st.finalist.row.teamId === 'A6');

// Hapus
delete results[m1];
st = computeGroupStandings(groupA, results);
check('Hapus: kembali kosong', st.played === 0 && st.rows.every((r) => r.points === 0 && r.played === 0));

// Head-to-head dua tim
results = {};
setResult(results, 'A1', 'A2', [[15, 13], [15, 13]]);
setResult(results, 'A1', 'A5', [[15, 13], [13, 15], [15, 13]]);
setResult(results, 'A1', 'A6', [[13, 15], [15, 13], [13, 15]]);
setResult(results, 'A2', 'A3', [[15, 13], [15, 13]]);
setResult(results, 'A2', 'A4', [[15, 13], [15, 13]]);
st = computeGroupStandings(groupA, results);
r1 = row(st, 'A1');
const r2 = row(st, 'A2');
check('H2H: A1 & A2 sama pada kriteria 1-3', r1.points === r2.points && r1.gameDiff === r2.gameDiff && r1.pointDiff === r2.pointDiff,
  JSON.stringify([r1.points, r1.gameDiff, r1.pointDiff, r2.points, r2.gameDiff, r2.pointDiff]));
check('H2H: A1 posisi 1, A2 posisi 2', r1.rank === 1 && r2.rank === 2 && r1.status === 'h2h' && r2.status === 'h2h');
check('H2H: finalis A1', st.finalist.status === 'leader' && st.finalist.row.teamId === 'A1');

// Seri dua tim, belum bertemu
results = {};
setResult(results, 'A1', 'A3', [[15, 8], [15, 8]]);
setResult(results, 'A2', 'A4', [[15, 8], [15, 8]]);
st = computeGroupStandings(groupA, results);
check('Seri 2 tim belum bertemu: keduanya posisi 1 & status tie', row(st, 'A1').rank === 1 && row(st, 'A2').rank === 1 &&
  row(st, 'A1').status === 'tie' && row(st, 'A2').status === 'tie');
check('Seri 2 tim: finalis perlu keputusan panitia', st.finalist.status === 'tie' && st.finalist.rows.length === 2);
check('Seri 2 tim: posisi berikutnya 3', row(st, 'A5').rank === 3);

// Seri tiga tim melingkar
results = {};
setResult(results, 'A1', 'A2', [[15, 13], [15, 13]]);
setResult(results, 'A2', 'A3', [[15, 13], [15, 13]]);
setResult(results, 'A3', 'A1', [[15, 13], [15, 13]]);
st = computeGroupStandings(groupA, results);
check('Seri 3 tim melingkar: semua tie posisi 1', ['A1', 'A2', 'A3'].every((id) => row(st, id).rank === 1 && row(st, id).status === 'tie'));
check('Seri 3 tim: tim belum main posisi 4', ['A4', 'A5', 'A6'].every((id) => row(st, id).rank === 4 && row(st, id).points === 0));

// Grup lengkap -> juara
results = {};
groupA.matches.forEach((m) => {
  const homeSeed = +m.homeId.slice(1);
  const awaySeed = +m.awayId.slice(1);
  // tim dengan nomor lebih kecil selalu menang 2-0
  results[m.id] = { games: homeSeed < awaySeed ? [[15, 10], [15, 10]] : [[10, 15], [10, 15]] };
});
st = computeGroupStandings(groupA, results);
check('Lengkap: 15/15', st.complete && st.played === 15);
check('Lengkap: A1 juara 15 poin', st.finalist.status === 'champion' && st.finalist.row.teamId === 'A1' && row(st, 'A1').points === 15);
check('Lengkap: urutan A1..A6', st.rows.map((r) => r.teamId).join(',') === 'A1,A2,A3,A4,A5,A6');
check('Lengkap: total poin = 15 x 3', st.rows.reduce((n, r) => n + r.points, 0) === 45);
check('Hasil tidak valid diabaikan', computeGroupStandings(groupA, { [groupA.matches[0].id]: { games: [[15, 14], [15, 10]] } }).played === 0);
check('Hasil 21 poin lama tidak valid diabaikan', computeGroupStandings(groupA, { [groupA.matches[0].id]: { games: [[21, 15], [21, 18]] } }).played === 0);

// ---------- Penyimpanan & penanganan hasil lama 21×3 ----------
memStore.clear();
localStorage.setItem(storage.STORAGE_KEY, JSON.stringify({
  version: 1,
  results: {
    'A-R1-M1': { games: [[21, 15], [21, 18]] },        // skor lama tidak sah di 15×3
    'A-R1-M2': { games: [[21, 19], [19, 21], [21, 19]] }, // angka sah, tapi tanpa penanda bwf-15x3
    'A-R1-M3': { games: [[15, 11], [16, 14]], scoring: RULES.id }, // skor baru sah
  },
}));
const loaded = storage.loadResults();
check('Storage: hasil baru masuk results', !!loaded.results['A-R1-M3'] && Object.keys(loaded.results).length === 1);
check('Storage: hasil lama 21-15 masuk legacy & ada alasan', !!loaded.legacy['A-R1-M1'] && !loaded.legacy['A-R1-M1'].review.validUnderCurrent && loaded.legacy['A-R1-M1'].review.reasons.length > 0);
check('Storage: hasil tanpa penanda bwf-15x3 tidak ditafsirkan diam-diam', !!loaded.legacy['A-R1-M2'] && loaded.legacy['A-R1-M2'].review.validUnderCurrent);
check('Storage: saveResults menjaga entri legacy tetap utuh', (() => {
  storage.saveResults(loaded.results, loaded.legacy, loaded.unknown);
  const reloaded = storage.loadResults();
  return !!reloaded.legacy['A-R1-M1'] && !!reloaded.legacy['A-R1-M2'] && !!reloaded.results['A-R1-M3'];
})());

// ---------- Insight Klasemen & Bracket Playoff Final ----------
function setGroupResult(res, group, x, y, gamesFromX) {
  const m = group.matches.find((mm) => (mm.homeId === x && mm.awayId === y) || (mm.homeId === y && mm.awayId === x));
  res[m.id] = { games: m.homeId === x ? gamesFromX : gamesFromX.map(([a, b]) => [b, a]) };
}

// 1. Keadaan kosong
let allSt = computeAll(TOURNAMENT, {});
let insA = buildGroupInsight(allSt[0]);
let br = buildPlayoffBracket(allSt);
check('Insight kosong: progres 0/15', insA.played === 0 && insA.progressText === '0 dari 15 pertandingan selesai');
check('Insight kosong: leader/gap/pointDiff berstatus empty', insA.leader.status === 'empty' && insA.pointGap.status === 'empty' && insA.bestPointDiff.status === 'empty');
check('Insight kosong: semua batang 0%', insA.bars.every((b) => b.widthPct === 0 && b.row.points === 0));
check('Bracket kosong: kedua grup none, 2 semifinal kosong, tanpa konflik',
  br.groupA.status === 'none' && br.groupB.status === 'none' && br.games.length === 2 &&
  br.games.every((g) => !g.left && !g.right && g.conflict.severity === 'none') && br.crossConflict.severity === 'none');

// 2. Klasemen sementara dengan 1 pemimpin jelas di A & 2 tim seri di B
const groupB = getGroup('B');
let mix = {};
setGroupResult(mix, groupA, 'A1', 'A6', [[15, 10], [15, 12]]); // A1 +8
setGroupResult(mix, groupA, 'A2', 'A5', [[15, 5], [15, 5]]);   // A2 +20 (pemimpin)
setGroupResult(mix, groupB, 'B1', 'B6', [[15, 10], [15, 10]]); // B1 +10
setGroupResult(mix, groupB, 'B2', 'B5', [[15, 10], [15, 10]]); // B2 +10 (seri di posisi 1!)
allSt = computeAll(TOURNAMENT, mix);
insA = buildGroupInsight(allSt[0]);
let insB = buildGroupInsight(allSt[1]);
br = buildPlayoffBracket(allSt);
check('Insight sementara A: pemimpin A2 dengan jarak 0 poin terhadap posisi 2', insA.leader.status === 'leader' && insA.leader.row.teamId === 'A2' && insA.pointGap.gap === 0 && insA.pointGap.nextTeams[0].teamId === 'A1');
check('Insight sementara A: selisih poin reli tertinggi A2 (+20)', insA.bestPointDiff.rows.length === 1 && insA.bestPointDiff.rows[0].teamId === 'A2' && insA.bestPointDiff.maxDiff === 20);
check('Insight seri B: tidak menyebut satu tim unggul', insB.leader.status === 'tie' && insB.leader.rows.length === 2 && insB.pointGap.status === 'tie');
check('Insight seri B: selisih poin reli tertinggi mencantumkan kedua tim', insB.bestPointDiff.rows.length === 2 && insB.bestPointDiff.maxDiff === 10);
check('Bracket sementara + batas lolos B seri: status menunggu keputusan panitia',
  br.groupA.status === 'provisional' && br.groupB.status === 'tie' && br.playoffStatus.includes('keputusan panitia'));

// 3. Kedua grup selesai penuh -> default 1+3 semifinal (SF1: A1 vs B3, SF2: B1 vs B2) tanpa konflik
let fullOk = {};
TOURNAMENT.groups.forEach((g) => {
  g.matches.forEach((m) => {
    const hs = +m.homeId.slice(1);
    const as = +m.awayId.slice(1);
    fullOk[m.id] = { games: hs < as ? [[15, 10], [15, 10]] : [[10, 15], [10, 15]] };
  });
});
allSt = computeAll(TOURNAMENT, fullOk);
insA = buildGroupInsight(allSt[0]);
br = buildPlayoffBracket(allSt);
check('Insight final A: unggul 3 poin dari posisi 2 (A2)', insA.leader.status === 'champion' && insA.pointGap.status === 'clear' && insA.pointGap.gap === 3 && insA.pointGap.nextTeams[0].teamId === 'A2');
check('Bracket default 1+3: SF1 A1 vs B3, SF2 B1 vs B2, confirmed & tanpa konflik',
  br.groupA.status === 'confirmed' && br.groupB.status === 'confirmed' &&
  br.games[0].left.teamId === 'A1' && br.games[0].right.teamId === 'B3' &&
  br.games[1].left.teamId === 'B1' && br.games[1].right.teamId === 'B2' &&
  br.crossConflict.severity === 'none');

// 3b. Konfigurasi 2+2 semifinal (SF1: A1 vs B2, SF2: B1 vs A2) dan 1+1 final (A1 vs B1)
const origSlotsA = groupA.qualifyingSlots;
const origSlotsB = groupB.qualifyingSlots;
groupA.qualifyingSlots = 2;
groupB.qualifyingSlots = 2;
br = buildPlayoffBracket(computeAll(TOURNAMENT, fullOk));
check('Bracket 2+2: SF1 A1 vs B2 dan SF2 B1 vs A2',
  br.games.length === 2 && br.games[0].left.teamId === 'A1' && br.games[0].right.teamId === 'B2' &&
  br.games[1].left.teamId === 'B1' && br.games[1].right.teamId === 'A2');
groupA.qualifyingSlots = 1;
groupB.qualifyingSlots = 1;
br = buildPlayoffBracket(computeAll(TOURNAMENT, fullOk));
check('Bracket 1+1: 1 partai Final A1 vs B1',
  br.games.length === 1 && br.games[0].label === 'Final' && br.games[0].left.teamId === 'A1' && br.games[0].right.teamId === 'B1');
groupA.qualifyingSlots = origSlotsA;
groupB.qualifyingSlots = origSlotsB;

// 4. Konflik pemain lintas semifinal: Alex & Leo (A2) juara A, Alex & Chyntia (B5) juara B
let conflictRes = {};
groupA.matches.forEach((m) => {
  const aWins = m.homeId === 'A2' || (m.awayId !== 'A2' && +m.homeId.slice(1) < +m.awayId.slice(1));
  conflictRes[m.id] = { games: aWins ? [[15, 9], [15, 9]] : [[9, 15], [9, 15]] };
});
groupB.matches.forEach((m) => {
  const aWins = m.homeId === 'B5' || (m.awayId !== 'B5' && +m.homeId.slice(1) < +m.awayId.slice(1));
  conflictRes[m.id] = { games: aWins ? [[15, 9], [15, 9]] : [[9, 15], [9, 15]] };
});
allSt = computeAll(TOURNAMENT, conflictRes);
br = buildPlayoffBracket(allSt);
check('Konflik pemain Alex (A2 lolos A & B5 lolos B) terdeteksi pada bracket',
  br.crossConflict.severity !== 'none' && br.crossConflict.conflicts[0].playerName === 'Alex' &&
  br.playoffStatus.includes('konflik pemain'));

// 5. Uji API backend Cloudflare Pages Functions (functions/api/scores.js)
(async () => {
  const { pathToFileURL } = require('url');
  const api = await import(pathToFileURL(path.join(__dirname, '..', 'functions', 'api', 'scores.js')).href);
  check('API cleanEntry: 2-0 valid', !!api.cleanEntry('A-R1-M1', { games: [[15, 11], [16, 14]], scoring: RULES.id }));
  check('API cleanEntry: 0-2 valid', !!api.cleanEntry('A-R1-M1', { games: [[11, 15], [14, 16]], scoring: RULES.id }));
  check('API cleanEntry: 2-1 (3 gim) valid', !!api.cleanEntry('A-R1-M1', { games: [[15, 11], [11, 15], [15, 12]], scoring: RULES.id }));
  check('API cleanEntry: 1-2 (3 gim) valid', !!api.cleanEntry('B-R3-M2', { games: [[15, 13], [18, 20], [20, 21]], scoring: RULES.id }));
  check('API cleanEntry: 2-0 dengan Gim 3 tambahan ditolak', !api.cleanEntry('A-R1-M1', { games: [[15, 10], [15, 12], [10, 15]], scoring: RULES.id }));
  check('API cleanEntry: 1-1 tanpa Gim 3 ditolak', !api.cleanEntry('A-R1-M1', { games: [[15, 10], [10, 15]], scoring: RULES.id }));
  check('API cleanEntry: skor 15-14 tidak sah ditolak', !api.cleanEntry('A-R1-M1', { games: [[15, 14], [15, 10]], scoring: RULES.id }));
  check('API cleanEntry: matchId tidak valid ditolak', !api.cleanEntry('C-R1-M1', { games: [[15, 10], [15, 10]], scoring: RULES.id }));
  const sampleGroups = {
    A: {
      qualifyingSlots: 1,
      roundAssignments: { 'A1::A5': 1 },
      teams: [
        { id: 'A1', code: 'A1', name: 'Wilsen & Turas', players: ['Wilsen', 'Turas'] },
        { id: 'A5', code: 'A5', name: 'Akbar & Nazieh', players: ['Akbar', 'Nazieh'] },
      ],
    },
    B: {
      qualifyingSlots: 2,
      roundAssignments: { 'B1::B2': 1 },
      teams: [
        { id: 'B1', code: 'B1', name: 'Gracella & Delia', players: ['Gracella', 'Delia'] },
        { id: 'B2', code: 'B2', name: 'Putri & Sriyani', players: ['Putri', 'Sriyani'] },
      ],
    },
  };
  check('API cleanGroups: pengaturan 2 grup valid diterima', !!api.cleanGroups(sampleGroups));
  check('API cleanGroups: grup dengan kurang dari 2 tim ditolak', !api.cleanGroups({ A: { qualifyingSlots: 1, teams: [sampleGroups.A.teams[0]] }, B: sampleGroups.B }));
  check('API cleanGroups: ID tim duplikat ditolak', !api.cleanGroups({ A: { qualifyingSlots: 1, teams: [sampleGroups.A.teams[0], sampleGroups.A.teams[0]] }, B: sampleGroups.B }));
  check('API cleanEntry: skor playoff PO-SF1 2-1 diterima', !!api.cleanEntry('PO-SF1', { games: [[15, 12], [13, 15], [15, 10]], scoring: RULES.id }));
  check('API cleanEntry: skor playoff PO-F1 2-0 diterima', !!api.cleanEntry('PO-F1', { games: [[15, 11], [16, 14]], scoring: RULES.id }));

  // 6. Uji alur skor Playoff: Semifinal -> Final -> Juara Turnamen (tidak mengubah klasemen grup)
  const poRes = Object.assign({}, fullOk, {
    'PO-SF1': { games: [[15, 11], [15, 10]], scoring: RULES.id }, // A1 menang atas B3
    'PO-SF2': { games: [[12, 15], [15, 13], [15, 12]], scoring: RULES.id }, // B1 menang 2-1 atas B2
    'PO-F1': { games: [[15, 13], [16, 14]], scoring: RULES.id }, // A1 menang Final atas B1
  });
  const stWithPo = computeAll(TOURNAMENT, poRes);
  const brChamp = buildPlayoffBracket(stWithPo, poRes);
  check('Playoff skor tidak mengubah jumlah pertandingan klasemen grup', stWithPo[0].played === 15 && stWithPo[1].played === 15);
  check('Playoff Semifinal menentukan finalis A1 vs B1',
    brChamp.finalGame.left.teamId === 'A1' && brChamp.finalGame.right.teamId === 'B1' && brChamp.finalGame.canScore);
  check('Playoff Final menentukan Juara Turnamen A1 dan Runner-up B1',
    brChamp.champion && brChamp.champion.teamId === 'A1' && brChamp.runnerUp && brChamp.runnerUp.teamId === 'B1');

  // 7. Uji sistem tim WO / gugur otomatis
  groupA.teamById.A1.wo = true; // A1 dinyatakan WO meski sebelumnya unggul 15 poin!
  const stWithWo = computeAll(TOURNAMENT, fullOk);
  const aWoRow = stWithWo[0].rows.find((r) => r.teamId === 'A1');
  const aNextLeader = stWithWo[0].rows[0];
  check('Tim WO ditempatkan di bawah, status wo, rank null', aWoRow.wo === true && aWoRow.status === 'wo' && aWoRow.rank === null);
  check('Tim WO gugur & tidak lolos playoff meski punya poin tinggi',
    aNextLeader.teamId === 'A2' && !stWithWo[0].qualifiers.rows.some((r) => r.teamId === 'A1'));
  // Uji partai belum dimainkan melawan tim WO otomatis menjadi Menang WO 2-0 (3 poin)
  const stEmptyWithWo = computeGroupStandings(groupA, {});
  const a2AgainstWo = stEmptyWithWo.rows.find((r) => r.teamId === 'A2');
  check('Lawan tim WO pada partai belum dimainkan otomatis menang WO (3 poin, 2-0 gim)',
    stEmptyWithWo.played === 5 && a2AgainstWo.points === 3 && a2AgainstWo.gamesWon === 2 && a2AgainstWo.gamesLost === 0);
  // Uji API cleanGroups menjaga status wo
  const woSample = JSON.parse(JSON.stringify(sampleGroups));
  woSample.A.teams[0].wo = true;
  const cleanedWo = api.cleanGroups(woSample);
  check('API cleanGroups menyimpan flag wo=true dengan benar', cleanedWo && cleanedWo.A.teams[0].wo === true && cleanedWo.A.teams[1].wo === false);
  groupA.teamById.A1.wo = false; // pulihkan

  // =========================================================================
  // 8. Pengaturan pasangan semifinal kustom pada Playoff
  // =========================================================================
  const prevSlotsA = groupA.qualifyingSlots;
  const prevSlotsB = groupB.qualifyingSlots;
  groupA.qualifyingSlots = 2;
  groupB.qualifyingSlots = 2;
  const customStandings = computeAll(TOURNAMENT, {});
  const customMatchups = {
    'PO-SF1': { homeId: 'A1', awayId: 'A3' },
    'PO-SF2': { homeId: 'B2', awayId: 'B4' },
  };
  const customResults = {
    'PO-SF1': { games: [[15, 10], [15, 11]], scoring: 'bwf-15x3' },
    'PO-SF2': { games: [[12, 15], [15, 9], [15, 13]], scoring: 'bwf-15x3' },
    'PO-F1': { games: [[15, 12], [15, 13]], scoring: 'bwf-15x3' },
    'PO-3RD': { games: [[15, 13], [15, 11]], scoring: 'bwf-15x3' },
  };
  const customBracket = buildPlayoffBracket(customStandings, customResults, customMatchups);
  check('Pasangan semifinal kustom menimpa peserta SF1 dan SF2', customBracket.hasCustomSemifinals === true
    && customBracket.games[0].left.team.id === 'A1' && customBracket.games[0].right.team.id === 'A3'
    && customBracket.games[1].left.team.id === 'B2' && customBracket.games[1].right.team.id === 'B4');
  check('Pemenang semifinal kustom otomatis maju ke Final dan Juara', customBracket.finalGame.left.team.id === 'A1'
    && customBracket.finalGame.right.team.id === 'B2'
    && customBracket.champion && customBracket.champion.team.id === 'A1'
    && customBracket.runnerUp && customBracket.runnerUp.team.id === 'B2');
  check('Tim kalah semifinal otomatis masuk Perebutan Juara 3 (PO-3RD) dan menentukan Juara 3',
    customBracket.thirdPlaceGame
    && customBracket.thirdPlaceGame.left.team.id === 'A3'
    && customBracket.thirdPlaceGame.right.team.id === 'B4'
    && customBracket.thirdPlace && customBracket.thirdPlace.team.id === 'A3'
    && customBracket.fourthPlace && customBracket.fourthPlace.team.id === 'B4');
  check('API cleanEntry menerima skor Perebutan Juara 3 (PO-3RD)', !!api.cleanEntry('PO-3RD', { games: [[15, 13], [15, 11]], scoring: RULES.id }));

  // Tim WO tidak boleh masuk meski tercantum di customMatchups
  groupA.teamById.A3.wo = true;
  const woCustomStandings = computeAll(TOURNAMENT, {});
  const woCustomBracket = buildPlayoffBracket(woCustomStandings, {}, customMatchups);
  check('Tim WO diabaikan jika tercantum di pasangan semifinal kustom', woCustomBracket.games[0].left.team.id === 'A1'
    && (!woCustomBracket.games[0].right || woCustomBracket.games[0].right.team.id !== 'A3'));
  groupA.teamById.A3.wo = false;
  groupA.qualifyingSlots = prevSlotsA;
  groupB.qualifyingSlots = prevSlotsB;

  // API cleanGroups menyimpan playoffMatchups valid dan menolak pasangan tidak sah
  const pmSample = JSON.parse(JSON.stringify(sampleGroups));
  pmSample.playoffMatchups = {
    'PO-SF1': { homeId: 'A1', awayId: 'B2' },
    'PO-SF2': { homeId: 'A1', awayId: 'A1' }, // tidak sah: tim sama
    'PO-F1': { homeId: 'A1', awayId: 'B1' },  // diabaikan: bukan SF
  };
  const cleanedPm = api.cleanGroups(pmSample);
  check('API cleanGroups menyimpan playoffMatchups valid & membuang entri tidak sah', cleanedPm
    && cleanedPm.playoffMatchups
    && cleanedPm.playoffMatchups['PO-SF1'] && cleanedPm.playoffMatchups['PO-SF1'].homeId === 'A1' && cleanedPm.playoffMatchups['PO-SF1'].awayId === 'B2'
    && !cleanedPm.playoffMatchups['PO-SF2'] && !cleanedPm.playoffMatchups['PO-F1']);

  console.log(`\n${passed} lulus, ${failed} gagal`);
  process.exit(failed ? 1 : 0);
})();
