/*
 * Antarmuka dashboard: ringkasan, Playoff Final, Insight Klasemen, tab grup (klasemen + jadwal),
 * serta form skor dan dialog konfirmasi.
 */
(function (root) {
  'use strict';
  const BT = root.BT;
  const { TOURNAMENT } = BT.data;
  const { validateMatch, checkGameScore, parseScoreInput, summarizeGames } = BT.scoring;

  const savedTeams = BT.storage.loadTeams();
  const hasLocalTeamConfig = Boolean(savedTeams && (savedTeams.A || savedTeams.B || savedTeams.teams));
  TOURNAMENT.groups.forEach((group) => {
    const savedGroup = savedTeams && savedTeams[group.id];
    if (savedGroup && Array.isArray(savedGroup.teams) && savedGroup.teams.length >= 2) {
      BT.data.setTeams(group.id, savedGroup.teams, savedGroup.qualifyingSlots, savedGroup.roundAssignments);
    } else if (savedTeams && savedTeams.teams) {
      // Migrasi nama tim versi penyimpanan lama.
      group.teams.forEach((team) => {
        const saved = savedTeams.teams[team.id];
        if (saved) { team.players = saved.players.slice(); team.name = saved.name || team.players.join(' & '); }
      });
    }
  });
  if (savedTeams && savedTeams.playoffMatchups) BT.data.setPlayoffMatchups(savedTeams.playoffMatchups);
  const loaded = BT.storage.loadResults();
  const MAIN_TABS = ['input', 'klasemen', 'playoff'];
  const state = {
    results: loaded.results, // hasil sah 15×3 — dihitung di klasemen
    legacy: loaded.legacy,   // hasil lama/tidak sah — tidak dihitung, menunggu tinjauan panitia
    unknown: loaded.unknown, // entri tak dikenal — dibiarkan apa adanya
    activeTab: 'input',
    activeGroupId: TOURNAMENT.groups[0].id,
    editingMatchId: null,
    submitted: false,
    computed: [],
  };
  const pendingRemoteMatches = new Map();
  let pendingRemoteGroups = null;
  let liveScoresReady = false;
  let livePollTimer = null;
  let liveSyncInFlight = false;
  let remoteFlushPromise = null;

  const $ = (sel, el) => (el || document).querySelector(sel);
  const $$ = (sel, el) => Array.from((el || document).querySelectorAll(sel));

  function esc(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function signed(n) {
    if (n > 0) return `+${n}`;
    if (n < 0) return `−${Math.abs(n)}`;
    return '0';
  }

  function teamHtml(team, extraClass) {
    const players = team.players.map(esc).join(' &amp; ');
    const customName = team.name && team.name !== team.players.join(' & ');
    return `<span class="team ${extraClass || ''}">` +
      `<span class="team-code">${esc(team.code)}</span>` +
      `<span class="team-label-wrap"><span class="team-name">${esc(team.name || team.players.join(' & '))}</span>` +
      `${customName ? `<span class="team-players">${players}</span>` : ''}</span>` +
      `</span>`;
  }

  function roundAssignmentsFromEditor() {
    const assignments = {};
    TOURNAMENT.groups.forEach((group) => {
      assignments[group.id] = {};
      $$(`[data-match-round-group="${group.id}"]`, teamForm).forEach((input) => {
        const round = Number(input.value);
        if (Number.isInteger(round) && round >= 1 && round <= BT.data.MAX_ROUNDS) {
          assignments[group.id][input.dataset.matchPair] = round;
        }
      });
    });
    return assignments;
  }

  function playerNamesFromEditor() {
    const players = {};
    TOURNAMENT.groups.forEach((group) => {
      const fieldset = $(`[data-qualifying-slots="${group.id}"]`, teamForm).closest('fieldset');
      players[group.id] = {};
      $$('.team-editor-row', fieldset).forEach((row) => {
        const teamId = row.dataset.teamId;
        players[group.id][teamId] = [0, 1].map((i) => {
          const input = $(`[data-team-field="player-${i}"]`, row);
          return input ? input.value.trim() : '';
        }).filter(Boolean);
      });
    });
    return players;
  }

  function renderRoundConflictStatus() {
    const conflicts = BT.data.getRoundConflicts(TOURNAMENT, roundAssignmentsFromEditor(), playerNamesFromEditor());
    const target = $('#team-round-status');
    if (!target) return;
    if (!conflicts.length) {
      target.innerHTML = '<p class="notice notice-clear" role="status">Tidak ada pemain yang dijadwalkan pada dua pertandingan di ronde yang sama.</p>';
      return;
    }
    target.innerHTML = `<div class="notice notice-warning" role="status"><strong>${conflicts.length} bentrok jadwal terdeteksi.</strong><ul class="round-conflict-list">${conflicts.map((item) => {
      const fixtures = item.matches.map(({ match, team, group }) => `${esc(group.name)} · Partai ${match.number} (${esc(team.code)} ${esc(team.name)})`).join(' dan ');
      return `<li>Ronde ${item.round}: ${esc(item.playerName)} — ${fixtures}</li>`;
    }).join('')}</ul><span>Ubah nomor ronde pada salah satu partai yang bertabrakan.</span></div>`;
  }

  function hasPendingScheduleRosterChanges() {
    return TOURNAMENT.groups.some((group) => {
      const fieldset = $(`[data-qualifying-slots="${group.id}"]`, teamForm).closest('fieldset');
      const rows = $$('.team-editor-row', fieldset);
      return rows.length !== group.teams.length || rows.some((row) => !group.teamById[row.dataset.teamId]);
    });
  }

  function autoArrangeEditorRounds() {
    if (hasPendingScheduleRosterChanges()) {
      showStatus('Simpan dulu perubahan jumlah tim, lalu buka kembali pengaturan untuk merapikan jadwal baru.');
      return;
    }
    const invalidRound = $$('[data-match-round-group]', teamForm).find((input) => {
      const round = Number(input.value);
      return !Number.isInteger(round) || round < 1 || round > BT.data.MAX_ROUNDS;
    });
    if (invalidRound) {
      invalidRound.setCustomValidity(`Masukkan ronde 1 sampai ${BT.data.MAX_ROUNDS}.`);
      invalidRound.reportValidity();
      invalidRound.focus();
      return;
    }

    const result = BT.data.autoAssignRounds(TOURNAMENT, roundAssignmentsFromEditor(), playerNamesFromEditor());
    if (result.conflicts.length) {
      renderRoundConflictStatus();
      showStatus('Ada pemain yang tercatat dua kali dalam satu partai. Periksa nama pemain sebelum merapikan ronde.');
      return;
    }

    result.changes.forEach(({ group, match, from, to }) => {
      const input = $$('[data-match-round-group]', teamForm).find((item) =>
        item.dataset.matchRoundGroup === group.id && item.dataset.matchPair === match.pairKey);
      if (input) input.value = String(to);
    });
    renderRoundConflictStatus();
    const target = $('#team-round-status');
    if (!result.changes.length) {
      target.insertAdjacentHTML('beforeend', '<p class="round-auto-summary">Jadwal sudah rapi; tidak ada ronde yang perlu diubah.</p>');
      return;
    }
    const changeList = result.changes.map(({ group, match, from, to }) => {
      const home = group.teamById[match.homeId], away = group.teamById[match.awayId];
      return `<li>${esc(group.name)} · Partai ${match.number}: ${esc(home.code)} vs ${esc(away.code)} · Ronde ${from} → ${to}</li>`;
    }).join('');
    target.insertAdjacentHTML('beforeend', `<div class="round-auto-summary"><strong>${result.changes.length} partai dipindahkan.</strong><p>Usulan ronde otomatis diterapkan pada formulir dan belum tersimpan.</p><ul>${changeList}</ul></div>`);
  }

  function renderTeamEditor() {
    $('#team-editor-list').innerHTML = TOURNAMENT.groups.map((group) => `
      <fieldset class="team-editor-group">
        <legend>${esc(group.name)} · ${group.teams.length} tim</legend>
        <div class="team-editor-controls">
          <label>Slot lolos ke semifinal
            <select class="team-editor-input" data-qualifying-slots="${esc(group.id)}">${group.teams.map((_, i) => `<option value="${i + 1}" ${group.qualifyingSlots === i + 1 ? 'selected' : ''}>${i + 1} tim</option>`).join('')}</select>
          </label>
          <button type="button" class="btn btn-secondary btn-small" data-add-team="${esc(group.id)}">Tambah tim</button>
        </div>
        ${group.teams.map((team) => `
          <div class="team-editor-row ${team.wo ? 'is-wo' : ''}" data-team-id="${esc(team.id)}" data-team-wo="${team.wo ? '1' : '0'}">
            <div class="team-editor-code">${esc(team.code)}</div>
            <label>Nama tim <span>(opsional)</span>
              <input class="team-editor-input" name="team-name-${esc(team.id)}" data-team-field="name" data-team="${esc(team.id)}" maxlength="48" value="${esc(team.name !== team.players.join(' & ') ? team.name : '')}" placeholder="${esc(team.players.join(' & '))}">
            </label>
            <label>Pemain 1
              <input class="team-editor-input" name="player-1-${esc(team.id)}" data-team-field="player-0" data-team="${esc(team.id)}" maxlength="32" required value="${esc(team.players[0])}">
            </label>
            <label>Pemain 2
              <input class="team-editor-input" name="player-2-${esc(team.id)}" data-team-field="player-1" data-team="${esc(team.id)}" maxlength="32" required value="${esc(team.players[1])}">
            </label>
            <div class="team-editor-row-actions">
              <button type="button" class="btn btn-small ${team.wo ? 'btn-wo-active' : 'btn-secondary'}" data-toggle-wo="${esc(team.id)}" aria-pressed="${Boolean(team.wo)}">${team.wo ? 'WO · Gugur' : 'Tandai WO'}</button>
              <button type="button" class="btn btn-secondary btn-small" data-remove-team="${esc(team.id)}" aria-label="Hapus tim ${esc(team.name)}">Hapus</button>
            </div>
          </div>`).join('')}
        <details class="team-editor-rounds">
          <summary>Atur ronde pertandingan (${group.matches.length} partai)</summary>
          <p class="round-editor-hint">Gunakan ronde berbeda jika pemain yang sama terdaftar di beberapa tim. Maksimal ${BT.data.MAX_ROUNDS} ronde.</p>
          <div class="team-round-list">${group.matches.map((match) => {
            const home = group.teamById[match.homeId], away = group.teamById[match.awayId];
            return `<label class="team-round-row"><span class="team-round-match">Partai ${match.number} · ${esc(home.code)} vs ${esc(away.code)}</span><span>Ronde</span><input class="team-editor-input team-round-input" type="number" min="1" max="${BT.data.MAX_ROUNDS}" step="1" required data-match-round-group="${esc(group.id)}" data-match-pair="${esc(match.pairKey)}" value="${match.round}" aria-label="Ronde partai ${match.number} ${esc(home.name)} melawan ${esc(away.name)}"></label>`;
          }).join('')}</div>
        </details>
      </fieldset>`).join('');
    renderRoundConflictStatus();
  }

  // ---------- Ringkasan ----------
  function renderSummary() {
    const teamCount = TOURNAMENT.groups.reduce((n, g) => n + g.teams.length, 0);
    const total = state.computed.reduce((n, s) => n + s.total, 0);
    const played = state.computed.reduce((n, s) => n + s.played, 0);
    const items = [
      ['Grup', TOURNAMENT.groups.length],
      ['Tim', teamCount],
      ['Pertandingan selesai', `${played} <small>/ ${total}</small>`],
      ['Belum dimainkan', total - played],
    ];
    $('#summary').innerHTML = items.map(([label, value]) =>
      `<div class="summary-card"><span class="summary-value">${value}</span><span class="summary-label">${label}</span></div>`
    ).join('');
  }

  // ---------- Playoff Final (Bracket) ----------
  function bracketSlotHtml(slot, hasDirectConflict) {
    const statusClass = slot.status === 'confirmed'
      ? 'is-confirmed'
      : slot.status === 'tie'
        ? 'is-tie'
        : slot.status === 'provisional'
          ? 'is-provisional'
          : 'is-empty';
    const conflictClass = hasDirectConflict ? 'is-conflict' : '';

    let body;
    if (slot.status === 'empty') {
      body = '<p class="bracket-empty">Pemimpin grup muncul setelah ada hasil pertandingan.</p>';
    } else if (slot.status === 'tie') {
      body = '<p class="bracket-note">Posisi pertama masih seri antara:</p>' +
        `<ul class="bracket-tie-list">${slot.rows.map((r) => `<li>${teamHtml(r.team)}</li>`).join('')}</ul>`;
    } else {
      const r = slot.row;
      body = `<div class="bracket-team">${teamHtml(r.team)}</div>` +
        `<p class="bracket-stats">${r.points} poin · ${r.won}M–${r.lost}K · Selisih gim ${signed(r.gameDiff)}</p>`;
    }

    return `<article class="bracket-card bracket-slot ${statusClass} ${conflictClass}">
      <div class="bracket-card-head">
        <span class="bracket-origin">${esc(slot.group.name)}</span>
        <span class="bracket-progress">${slot.played}/${slot.total} selesai</span>
      </div>
      <div class="bracket-badges">
        <span class="badge ${slot.status === 'confirmed' ? 'badge-leader' : slot.status === 'tie' ? 'badge-tie' : slot.status === 'provisional' ? 'badge-provisional' : 'badge-muted'}">${esc(slot.badge)}</span>
        ${hasDirectConflict ? '<span class="badge badge-conflict">Konflik pemain — perlu penetapan panitia</span>' : ''}
      </div>
      ${body}
    </article>`;
  }

  function conflictAlertHtml(conflict) {
    if (conflict.severity === 'none') return '';
    const details = conflict.conflicts.map((c) => {
      const namesA = c.teamsA.map((t) => `${t.code} ${t.name}`).join(', ');
      const namesB = c.teamsB.map((t) => `${t.code} ${t.name}`).join(', ');
      return `Nama <strong>${esc(c.playerName)}</strong> tercantum di ${esc(namesA)} (Grup A) dan ${esc(namesB)} (Grup B).`;
    }).join(' ');

    const title = conflict.severity === 'direct'
      ? 'Konflik pemain'
      : 'Potensi konflik pemain';
    const guidance = conflict.severity === 'direct'
      ? 'Jika orangnya sama, panitia harus menetapkan finalis yang sah agar satu pemain tidak bertanding melawan dirinya sendiri.'
      : 'Jika orangnya sama, pastikan finalis yang ditetapkan tidak mempertemukan pemain yang sama di kedua sisi.';

    return `<div class="notice notice-conflict" role="alert">
      <strong>${title}:</strong> ${details} ${guidance}
    </div>`;
  }

  function playoffBracketHtml() {
    const bracket = BT.insights.buildPlayoffBracket(state.computed, state.results, TOURNAMENT.playoffMatchups);
    const conflicts = bracket.games.map((g) => g.conflict).filter((c) => c.severity !== 'none');
    if (bracket.finalGame && bracket.games.length > 1 && bracket.finalGame.conflict.severity !== 'none') {
      conflicts.push(bracket.finalGame.conflict);
    }
    if (bracket.thirdPlaceGame && bracket.thirdPlaceGame.conflict.severity !== 'none') {
      conflicts.push(bracket.thirdPlaceGame.conflict);
    }
    if (!conflicts.length && bracket.crossConflict && bracket.crossConflict.severity !== 'none') {
      conflicts.push(bracket.crossConflict);
    }

    const editIcon = '<svg class="inline-icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M15.5127 2.92663C16.1961 2.24321 17.3039 2.24321 17.9873 2.92663L21.0732 6.01256C21.7565 6.69599 21.7566 7.80382 21.0732 8.48717L8.78027 20.7801C8.63963 20.9207 8.44886 20.9999 8.25 20.9999H3.75C3.33586 20.9999 3.00012 20.664 3 20.2499V15.7499C3 15.551 3.07914 15.3602 3.21973 15.2196L15.5127 2.92663ZM4.5 16.0604V19.4999H7.93945L17.0645 10.3749L13.625 6.93542L4.5 16.0604ZM16.9268 3.98717C16.8291 3.88954 16.6709 3.88954 16.5732 3.98717L14.6855 5.87487L18.125 9.31432L20.0127 7.42663C20.1102 7.32905 20.1101 7.17075 20.0127 7.07311L16.9268 3.98717Z"/></svg>';

    const slotSeedRow = (row, fallbackLabel, groupHint, sideIndex, gameResult) => {
      if (!row) {
        return `<div class="tree-slot is-tbd">
          <span class="tree-seed">${esc(groupHint)}</span>
          <div class="tree-team-info">
            <span class="tree-team-name">${esc(fallbackLabel)}</span>
            <span class="tree-team-meta">Menunggu pemenang sebelumnya</span>
          </div>
        </div>`;
      }
      const gLabel = groupHint || `Grup ${row.team.groupId} #${row.rank}`;
      const subPlayers = row.team.name !== row.team.players.join(' & ') ? ` · ${row.team.players.join(' & ')}` : '';
      const isWinner = gameResult && ((sideIndex === 0 && gameResult.summary.winner === 'home') || (sideIndex === 1 && gameResult.summary.winner === 'away'));
      const isLoser = gameResult && !isWinner;
      const scoresHtml = gameResult
        ? `<span class="match-scores tree-scores">${gameResult.games.map((g) => `<span class="game-score ${g[sideIndex] > g[1 - sideIndex] ? 'won' : ''}">${g[sideIndex]}</span>`).join('')}<span class="games-total ${isWinner ? 'won' : ''}">${sideIndex === 0 ? gameResult.summary.homeGames : gameResult.summary.awayGames}</span></span>`
        : '';
      return `<div class="tree-slot is-filled ${isWinner ? 'is-winner' : ''} ${isLoser ? 'is-loser' : ''}">
        <span class="tree-seed">${esc(gLabel)}</span>
        <div class="tree-team-info">
          <span class="tree-team-name"><span class="team-code">${esc(row.team.code)}</span> ${esc(row.team.name)}</span>
          <span class="tree-team-meta">${row.points} poin · ${row.won}M–${row.lost}K · gim ${signed(row.gameDiff)}${esc(subPlayers)}</span>
        </div>
        ${scoresHtml}
      </div>`;
    };

    const matchActionHtml = (game, labelText) => {
      if (!game.canScore) return '';
      const hasScore = Boolean(game.result);
      return `<div class="tree-match-foot">
        <button type="button" class="btn ${hasScore ? 'btn-secondary' : 'btn-primary'} btn-small" data-action="edit-score" data-match="${esc(game.matchId)}">
          ${hasScore ? editIcon : ''}<span>${hasScore ? 'Edit skor' : labelText}</span>
        </button>
      </div>`;
    };

    const matchBoxHtml = (game, boxType) => {
      const isFinalBox = boxType === 'final';
      const isThirdBox = boxType === 'third';
      const hasConflict = game.conflict.severity === 'direct';
      const hasResult = Boolean(game.result);
      const tone = hasConflict ? 'is-conflict' : hasResult ? 'is-finished' : (game.left && game.right ? 'is-ready' : 'is-waiting');
      const leftHint = isFinalBox || isThirdBox ? 'SF 1' : (game.left ? `Grup ${game.left.team.groupId} #${game.left.rank}` : 'Slot 1');
      const rightHint = isFinalBox || isThirdBox ? 'SF 2' : (game.right ? `Grup ${game.right.team.groupId} #${game.right.rank}` : 'Slot 2');
      const leftFallback = isFinalBox ? 'Pemenang Semifinal 1' : isThirdBox ? 'Kalah Semifinal 1' : 'Peserta 1';
      const rightFallback = isFinalBox ? 'Pemenang Semifinal 2' : isThirdBox ? 'Kalah Semifinal 2' : 'Peserta 2';
      const pillText = hasResult
        ? `Skor ${game.result.summary.homeGames}–${game.result.summary.awayGames}`
        : isFinalBox ? 'Final · BO3' : isThirdBox ? 'Juara 3 · BO3' : 'BO3';
      const actionLabel = isFinalBox ? 'Masukkan skor Final' : isThirdBox ? 'Masukkan skor Juara 3' : 'Masukkan skor';
      return `<article class="tree-match ${isFinalBox ? 'tree-final-box' : ''} ${isThirdBox ? 'tree-third-box' : ''} ${tone}">
        <div class="tree-match-head">
          <span class="tree-match-label">${esc(game.label)}</span>
          <span class="tree-format-pill ${hasResult || isFinalBox ? 'is-accent' : ''}">${esc(pillText)}</span>
        </div>
        <div class="tree-match-body">
          ${slotSeedRow(game.left, leftFallback, leftHint, 0, game.result)}
          <div class="tree-vs-divider" aria-hidden="true"><span>VS</span></div>
          ${slotSeedRow(game.right, rightFallback, rightHint, 1, game.result)}
        </div>
        ${hasConflict ? '<p class="tree-conflict-flag">Konflik pemain — perlu keputusan panitia</p>' : matchActionHtml(game, actionLabel)}
      </article>`;
    };

    const isDirectFinal = bracket.games.length === 1;
    const semiConnectorSvg = `
      <svg class="tree-svg" viewBox="0 0 64 200" preserveAspectRatio="none" role="img" aria-labelledby="tree-semi-title">
        <title id="tree-semi-title">Jalur bracket Semifinal menuju Final BO3</title>
        <path d="M 0 48 H 28 Q 34 48 34 54 V 146 Q 34 152 28 152 H 0 M 34 100 H 64" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
        <circle cx="34" cy="100" r="3.5" fill="var(--accent)" />
      </svg>`;

    const finalConnectorSvg = `
      <svg class="tree-svg" viewBox="0 0 48 200" preserveAspectRatio="none" role="img" aria-labelledby="tree-final-title">
        <title id="tree-final-title">Jalur Final BO3 menuju Juara Turnamen</title>
        <path d="M 0 100 H 48" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
        <circle cx="44" cy="100" r="3.5" fill="var(--accent)" />
      </svg>`;

    const finalStageHtml = isDirectFinal ? '' : `
      <div class="tree-connector">${semiConnectorSvg}</div>
      <div class="tree-mobile-step" aria-hidden="true"><span>↓</span></div>
      <div class="tree-col tree-col-final">
        <p class="tree-col-title">Final &amp; Juara 3</p>
        <div class="tree-match-stack">
          ${matchBoxHtml(bracket.finalGame, 'final')}
          ${bracket.thirdPlaceGame ? matchBoxHtml(bracket.thirdPlaceGame, 'third') : ''}
        </div>
      </div>`;

    const champ = bracket.champion;
    const runner = bracket.runnerUp;
    const third = bracket.thirdPlace;
    const finalScoreDetail = bracket.finalGame && bracket.finalGame.result
      ? BT.scoring.formatResult(bracket.finalGame.result.games)
      : '';
    const thirdScoreDetail = bracket.thirdPlaceGame && bracket.thirdPlaceGame.result
      ? BT.scoring.formatResult(bracket.thirdPlaceGame.result.games)
      : '';
    const championColHtml = `
      <div class="tree-connector tree-connector-out">${finalConnectorSvg}</div>
      <div class="tree-mobile-step" aria-hidden="true"><span>↓</span></div>
      <div class="tree-col tree-col-champion">
        <p class="tree-col-title">Juara</p>
        <article class="tree-champion-card ${champ ? 'has-champion' : ''}">
          <div class="tree-champion-icon" aria-hidden="true">
            <lord-icon
              src="assets/lordicon/lordicon-podium.json"
              trigger="loop"
              delay="3000"
              target=".tree-champion-card"
              colors="primary:#f3f5ef,secondary:#d4f55d"
              style="width:52px;height:52px">
            </lord-icon>
          </div>
          <span class="tree-champion-label">Juara 1 · Turnamen</span>
          ${champ
            ? `<strong class="tree-champion-winner"><span class="team-code">${esc(champ.team.code)}</span> ${esc(champ.team.name)}</strong>
               <p class="tree-champion-score">Skor Final: ${esc(finalScoreDetail)}</p>
               ${runner ? `<p class="tree-champion-note">Juara 2: ${esc(runner.team.code)} ${esc(runner.team.name)}</p>` : ''}
               ${third ? `<p class="tree-champion-note">Juara 3: ${esc(third.team.code)} ${esc(third.team.name)}</p>` : ''}`
            : `<strong class="tree-champion-title">Menunggu Hasil Final</strong>
               <p class="tree-champion-note">${esc(bracket.championNote)}</p>`}
        </article>
      </div>`;

    const podiumCardHtml = ({ rank, medal, title, row, lottieSrc, scoreText, waitingText }) => {
      const hasWinner = Boolean(row);
      const characterHtml = hasWinner
        ? `<div class="podium-character" aria-hidden="true">
            <dotlottie-wc src="${esc(lottieSrc)}" autoplay loop style="width:120px;height:120px"></dotlottie-wc>
           </div>`
        : `<div class="podium-character is-waiting" aria-hidden="true">
            ${rank === 1
              ? '<dotlottie-wc src="assets/lottie/prize-podium.lottie" autoplay loop style="width:96px;height:96px"></dotlottie-wc>'
              : `<span class="podium-waiting-rank">#${rank}</span>`}
           </div>`;
      return `<article class="podium-card podium-rank-${rank} ${hasWinner ? 'has-winner' : 'is-waiting'}">
        <div class="podium-top">
          <span class="podium-medal-badge">${esc(medal)}</span>
          ${characterHtml}
          ${hasWinner
            ? `<strong class="podium-team-name"><span class="team-code">${esc(row.team.code)}</span> ${esc(row.team.name)}</strong>
               ${scoreText ? `<p class="podium-score">${esc(scoreText)}</p>` : ''}`
            : `<strong class="podium-team-waiting">${esc(waitingText)}</strong>`}
        </div>
        <div class="podium-pedestal" aria-label="${esc(title)}">
          <span class="podium-number">${rank}</span>
          <span class="podium-title">${esc(title)}</span>
        </div>
      </article>`;
    };

    const podiumShowcaseHtml = `
      <section class="podium-showcase" aria-label="Podium Juara 1, 2, dan 3">
        <div class="podium-showcase-head">
          <div>
            <h3>Podium Juara Turnamen</h3>
            <p class="muted">Karakter 3D selebrasi tampil otomatis saat Juara 1, Juara 2, dan Juara 3 telah ditentukan.</p>
          </div>
          <span class="podium-credit">Animasi: LottieFiles</span>
        </div>
        <div class="podium-stage ${isDirectFinal ? 'is-two-step' : ''}">
          ${podiumCardHtml({
            rank: 2,
            medal: 'PERAK · JUARA 2',
            title: 'Juara 2',
            row: runner,
            lottieSrc: 'assets/lottie/runnerup-astronaut.lottie',
            scoreText: finalScoreDetail ? `Final: ${finalScoreDetail}` : '',
            waitingText: 'Menunggu Hasil Final',
          })}
          ${podiumCardHtml({
            rank: 1,
            medal: 'EMAS · JUARA 1',
            title: 'Juara 1',
            row: champ,
            lottieSrc: 'assets/lottie/champion.lottie',
            scoreText: finalScoreDetail ? `Final: ${finalScoreDetail}` : '',
            waitingText: 'Menunggu Juara 1',
          })}
          ${isDirectFinal ? '' : podiumCardHtml({
            rank: 3,
            medal: 'PERUNGGU · JUARA 3',
            title: 'Juara 3',
            row: third,
            lottieSrc: 'assets/lottie/third-mascot.lottie',
            scoreText: thirdScoreDetail ? `Juara 3: ${thirdScoreDetail}` : '',
            waitingText: 'Menunggu Perebutan Juara 3',
          })}
        </div>
      </section>`;

    const qualifierSummaryCard = (group) => {
      const badgeCls = group.status === 'confirmed' ? 'badge-leader' : group.status === 'tie' ? 'badge-tie' : group.status === 'none' ? 'badge-muted' : 'badge-provisional';
      const statusText = group.status === 'confirmed' ? 'Ditetapkan' : group.status === 'tie' ? 'Seri di batas lolos' : group.status === 'none' ? 'Belum ada hasil' : 'Sementara';
      const list = group.status === 'none'
        ? '<p class="bracket-empty">Belum ada hasil grup.</p>'
        : `<ul class="qual-list">${group.rows.map((r) => `
          <li class="qual-item">
            <span class="qual-rank">#${r.rank}</span>
            <div class="qual-team">${teamHtml(r.team)}</div>
            <span class="qual-stat">${r.points} poin · gim ${signed(r.gameDiff)}</span>
          </li>`).join('')}</ul>`;
      return `<article class="qual-card is-${esc(group.status)}">
        <div class="qual-card-head">
          <span class="bracket-origin">${esc(group.group.name)}</span>
          <span class="bracket-progress">${group.played}/${group.total} partai · ${group.slots} slot</span>
        </div>
        <div class="bracket-badges"><span class="badge ${badgeCls}">${esc(statusText)}</span></div>
        ${list}
      </article>`;
    };

    const statusTone = champ ? 'is-ready' : conflicts.length ? 'is-conflict' : (bracket.groupA.status === 'tie' || bracket.groupB.status === 'tie') ? 'is-tie' : (bracket.groupA.status === 'confirmed' && bracket.groupB.status === 'confirmed') ? 'is-ready' : 'is-provisional';

    return `
      ${conflicts.map(conflictAlertHtml).join('')}
      <div class="playoff-status-bar ${statusTone}">
        <span class="playoff-status-dot" aria-hidden="true"></span>
        <span class="playoff-status-text">${esc(bracket.playoffStatus)}</span>
        <span class="playoff-format-tag">${esc(bracket.format)}</span>
        ${isDirectFinal ? '' : '<button type="button" class="btn btn-secondary btn-small playoff-config-btn" data-action="edit-playoff-matchups">Atur semifinal</button>'}
      </div>
      <section class="playoff-stage ${isDirectFinal ? 'is-direct-final' : ''}" aria-label="Bagan visual babak Playoff">
        <div class="tree-grid ${isDirectFinal ? 'is-direct-final' : ''}">
          <div class="tree-col tree-col-matches">
            <p class="tree-col-title">${isDirectFinal ? 'Final' : 'Semifinal'}</p>
            <div class="tree-match-stack">${bracket.games.map((g) => matchBoxHtml(g, isDirectFinal ? 'final' : 'semi')).join('')}</div>
          </div>
          ${finalStageHtml}
          ${championColHtml}
        </div>
      </section>
      ${podiumShowcaseHtml}
      <div class="qual-strip">
        ${qualifierSummaryCard(bracket.groupA)}
        ${qualifierSummaryCard(bracket.groupB)}
      </div>`;
  }
  // ---------- Insight Klasemen ----------
  function insightLeaderHtml(insight) {
    const l = insight.leader;
    if (l.status === 'empty') {
      return `<p class="insight-value muted">${esc(l.text)}</p>`;
    }
    if (l.status === 'tie') {
      const first = l.rows[0];
      return `<p class="insight-value is-tie">${esc(l.text)}</p>
        <ul class="insight-tie-list">${l.rows.map((r) => `<li>${teamHtml(r.team)}</li>`).join('')}</ul>
        <p class="insight-sub">Statistik bersama: ${first.points} poin · ${first.won} menang · selisih gim ${signed(first.gameDiff)}</p>`;
    }
    const r = l.row;
    const tag = l.status === 'champion' ? 'Juara grup' : 'Sementara';
    return `<div class="insight-leader-row">${teamHtml(r.team)}<span class="badge ${l.status === 'champion' ? 'badge-leader' : 'badge-provisional'}">${tag}</span></div>
      <p class="insight-sub">${r.points} poin klasemen · ${r.won} menang · selisih gim ${signed(r.gameDiff)}</p>`;
  }

  function insightPointDiffHtml(insight) {
    const pd = insight.bestPointDiff;
    if (pd.status === 'empty') {
      return `<p class="insight-value muted">${esc(pd.text)}</p>`;
    }
    if (pd.rows.length === 1) {
      const r = pd.rows[0];
      return `<div class="insight-leader-row">${teamHtml(r.team)}<span class="insight-metric">${signed(pd.maxDiff)}</span></div>
        <p class="insight-sub">Poin reli ${r.pointsFor}–${r.pointsAgainst} (${r.played} pertandingan)</p>`;
    }
    return `<p class="insight-value">Seri pada selisih ${signed(pd.maxDiff)} poin reli:</p>
      <ul class="insight-tie-list">${pd.rows.map((r) => `<li>${teamHtml(r.team)} <span class="insight-inline-stat">(${r.pointsFor}–${r.pointsAgainst})</span></li>`).join('')}</ul>`;
  }

  function insightBarsHtml(insight) {
    const items = insight.bars.map((b) => {
      const r = b.row;
      const barCls = b.isLeader ? 'is-leader' : b.isTiedTop ? 'is-tie' : '';
      const ptsLabel = b.isWo ? 'WO · Gugur' : `${r.points} poin`;
      const aria = b.isWo
        ? `${r.team.code} ${r.team.name}: kalah WO dan gugur`
        : `Posisi ${b.rankLabel}, ${r.team.code} ${r.team.name}: ${r.points} poin klasemen`;
      return `<li class="bar-row ${b.isWo ? 'is-wo' : ''}" aria-label="${esc(aria)}">
        <div class="bar-meta">
          <span class="bar-rank">${esc(b.rankLabel)}</span>
          ${teamHtml(r.team)}
          <span class="bar-points ${b.isWo ? 'is-wo' : ''}">${ptsLabel}</span>
        </div>
        <div class="bar-track" aria-hidden="true">
          <div class="bar-fill ${barCls}" style="width: ${b.widthPct}%"></div>
        </div>
      </li>`;
    }).join('');
    return `<ol class="bar-chart" aria-label="Diagram batang perolehan poin ${esc(insight.group.name)}">${items}</ol>`;
  }

  function insightStatsHtml(insight) {
    if (insight.played === 0) {
      return `<div class="insight-stats">
        <p class="insight-value muted">Belum ada hasil pertandingan. Pemimpin, jarak poin, dan selisih poin reli dihitung setelah hasil pertama disimpan.</p>
      </div>`;
    }
    return `<div class="insight-stats">
      <div class="insight-stat">
        <span class="insight-label">Pemimpin klasemen</span>
        ${insightLeaderHtml(insight)}
      </div>
      <div class="insight-stat">
        <span class="insight-label">Jarak poin dari posisi berikutnya</span>
        <p class="insight-value ${insight.pointGap.status === 'tie' ? 'is-tie' : ''}">${esc(insight.pointGap.text)}</p>
      </div>
      <div class="insight-stat">
        <span class="insight-label">Selisih poin reli tertinggi</span>
        ${insightPointDiffHtml(insight)}
      </div>
    </div>`;
  }

  function insightCardHtml(standing) {
    const insight = BT.insights.buildGroupInsight(standing);
    return `<article class="card insight-card">
      <div class="card-head">
        <h3>${esc(insight.group.name)}</h3>
        <span class="pill ${insight.complete ? 'pill-done' : ''}">${insight.complete ? 'Final' : `${insight.played}/${insight.total} partai`}</span>
      </div>

      <div class="progress-block">
        <div class="progress-head">
          <span>Progres pertandingan</span>
          <strong>${esc(insight.progressText)}</strong>
        </div>
        <div class="progress-track" role="progressbar" aria-label="Progres pertandingan ${esc(insight.group.name)}"
          aria-valuemin="0" aria-valuemax="${insight.total}" aria-valuenow="${insight.played}">
          <div class="progress-fill" style="width: ${insight.progressPct}%"></div>
        </div>
      </div>

      ${insightStatsHtml(insight)}

      <div class="insight-chart-block">
        <h4 class="insight-chart-title">Perolehan poin klasemen</h4>
        ${insightBarsHtml(insight)}
      </div>
    </article>`;
  }

  // ---------- Pilihan grup di dalam tab Input Poin & Klasemen ----------
  function groupSwitchHtml(ariaLabel) {
    const buttons = TOURNAMENT.groups.map((g) => {
      const active = g.id === state.activeGroupId;
      return `<button type="button" class="group-btn" data-action="select-group" data-group="${g.id}" aria-pressed="${active}">${esc(g.name)}</button>`;
    }).join('');
    return `<div class="group-toolbar"><div class="group-switch" role="group" aria-label="${esc(ariaLabel)}">${buttons}</div></div>`;
  }

  function renderInputTab() {
    const group = BT.data.getGroup(state.activeGroupId) || TOURNAMENT.groups[0];
    $('#main-panel-input').innerHTML = `
      ${groupSwitchHtml('Pilih grup untuk input skor')}
      ${scheduleHtml(group)}`;
  }

  function renderKlasemenTab() {
    const standing = state.computed.find((s) => s.group.id === state.activeGroupId) || state.computed[0];
    $('#main-panel-klasemen').innerHTML = `
      ${groupSwitchHtml('Pilih grup untuk klasemen')}
      ${insightCardHtml(standing)}
      ${standingsTableHtml(standing)}`;
  }

  function renderPlayoffTab() {
    const aSlots = state.computed[0] ? state.computed[0].qualifyingSlots : 1;
    const bSlots = state.computed[1] ? state.computed[1].qualifyingSlots : 1;
    const labelOf = (n, name) => (n === 1 ? `Juara ${name}` : `${n} tim terbaik ${name}`);
    const note = aSlots === 1 && bSlots === 1
      ? `${labelOf(aSlots, 'Grup A')} melawan ${labelOf(bSlots, 'Grup B')} di Final BO3.`
      : `${labelOf(aSlots, 'Grup A')} dan ${labelOf(bSlots, 'Grup B')} bertemu di babak semifinal BO3; pemenangnya lanjut ke final.`;
    $('#main-panel-playoff').innerHTML = `
      <div class="playoff-header">
        <h2 class="section-title">Playoff Final</h2>
        <p class="section-note">${esc(note)}</p>
      </div>
      ${playoffBracketHtml()}`;
  }

  function statusBadges(row, standing) {
    const badges = [];
    if (row.wo) {
      badges.push('<span class="badge badge-conflict">WO — Gugur</span>');
      return `<div class="badges">${badges.join('')}</div>`;
    }
    if (row.rank === 1 && row.status !== 'tie' && row.status !== 'unplayed') {
      badges.push(`<span class="badge badge-leader">Calon juara grup / calon finalis${standing.complete ? '' : ' (sementara)'}</span>`);
    }
    if (row.status === 'tie') badges.push('<span class="badge badge-tie">Seri — perlu keputusan panitia</span>');
    if (row.status === 'h2h') badges.push('<span class="badge badge-muted">Ditentukan pertandingan langsung</span>');
    return badges.length ? `<div class="badges">${badges.join('')}</div>` : '';
  }

  function standingsTableHtml(standing) {
    const head = ['Posisi', 'Tim', 'Main', 'Menang', 'Kalah', 'Gim menang', 'Gim kalah', 'Selisih gim',
      'Poin reli didapat', 'Poin reli kebobolan', 'Selisih poin reli', 'Poin klasemen'];
    const rows = standing.rows.map((r) => {
      const leader = !r.wo && r.rank === 1 && r.status !== 'tie' && r.status !== 'unplayed';
      const posCell = r.wo
        ? '<span class="pos-wo">WO</span>'
        : `${r.rank}${r.status === 'tie' || r.status === 'unplayed' ? '<span class="pos-shared" title="Posisi sama">=</span>' : ''}`;
      return `<tr class="${leader ? 'row-leader' : r.wo ? 'row-wo' : ''}">
        <td class="col-pos">${posCell}</td>
        <td class="col-team">${teamHtml(r.team)}${statusBadges(r, standing)}</td>
        <td>${r.played}</td><td>${r.won}</td><td>${r.lost}</td>
        <td>${r.gamesWon}</td><td>${r.gamesLost}</td><td>${signed(r.gameDiff)}</td>
        <td>${r.pointsFor}</td><td>${r.pointsAgainst}</td><td>${signed(r.pointDiff)}</td>
        <td class="col-points">${r.points}</td>
      </tr>`;
    }).join('');

    const note = standing.played === 0
      ? 'Belum ada pertandingan yang dimainkan. Semua tim masih 0 poin.'
      : standing.complete
        ? 'Semua pertandingan grup sudah selesai. Klasemen final grup.'
        : `Klasemen sementara — ${standing.played} dari ${standing.total} pertandingan selesai.`;

    return `<div class="card">
      <div class="card-head"><h3>Klasemen ${esc(standing.group.name)}</h3>
        <span class="pill ${standing.complete ? 'pill-done' : ''}">${standing.complete ? 'Final' : 'Sementara'}</span></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="Tabel klasemen ${esc(standing.group.name)}">
        <table class="standings">
          <thead><tr>${head.map((h, i) => `<th scope="col" class="${i === 0 ? 'col-pos' : i === 1 ? 'col-team' : ''}">${h}</th>`).join('')}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="table-note">${note}</p>
      <details class="criteria"><summary>Aturan poin &amp; urutan klasemen</summary>
        <p>Menang = 3 poin klasemen, kalah = 0. Poin reli hanya dipakai untuk selisih poin.</p>
        <ol><li>Poin klasemen tertinggi</li><li>Selisih gim tertinggi</li><li>Selisih poin reli tertinggi</li>
        <li>Hasil pertandingan langsung antar tim yang masih seri</li>
        <li>Jika masih seri: “Seri — perlu keputusan panitia” (tidak diacak)</li></ol>
      </details>
    </div>`;
  }

  function matchCardHtml(match, group) {
    const home = group.teamById[match.homeId];
    const away = group.teamById[match.awayId];
    const entry = state.results[match.id];
    const eff = BT.standings.getEffectiveMatchResult(match, group, state.results);
    const s = entry ? summarizeGames(entry.games) : null;
    const isWo = Boolean(eff && eff.wo);

    const sideRow = (team, sideIndex) => {
      const isWinner = eff && ((sideIndex === 0 && eff.winner === 'home') || (sideIndex === 1 && eff.winner === 'away'));
      const gameCells = s
        ? entry.games.map((g) => {
          const won = g[sideIndex] > g[1 - sideIndex];
          return `<span class="game-score ${won ? 'won' : ''}">${g[sideIndex]}</span>`;
        }).join('')
        : (isWo && team.wo ? '<span class="wo-side-tag">Kalah WO</span>' : '');
      const total = eff && !eff.doubleWo
        ? `<span class="games-total ${isWinner ? 'won' : ''}">${sideIndex === 0 ? eff.homeGames : eff.awayGames}</span>`
        : '';
      return `<div class="match-side ${isWinner ? 'is-winner' : ''} ${team.wo ? 'is-wo-team' : ''}">${teamHtml(team)}<span class="match-scores">${gameCells}${total}</span></div>`;
    };

    const legacy = !s && !isWo && state.legacy[match.id];
    const status = s
      ? `<span class="match-status done">Skor akhir ${s.homeGames}–${s.awayGames}</span>`
      : isWo
        ? (eff.doubleWo
          ? '<span class="match-status wo">Kedua tim WO</span>'
          : `<span class="match-status done">Menang WO ${eff.homeGames}–${eff.awayGames}</span>`)
        : legacy
          ? '<span class="match-status legacy">Hasil lama perlu ditinjau</span>'
          : '<span class="match-status">Belum dimainkan</span>';
    const legacyNote = legacy
      ? `<p class="match-legacy-note">Skor tersimpan (aturan lama): ${esc(formatRawGames(legacy.games))}. Tidak dihitung di klasemen.</p>`
      : '';
    const editIcon = s
      ? '<svg class="inline-icon" viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M15.5127 2.92663C16.1961 2.24321 17.3039 2.24321 17.9873 2.92663L21.0732 6.01256C21.7565 6.69599 21.7566 7.80382 21.0732 8.48717L8.78027 20.7801C8.63963 20.9207 8.44886 20.9999 8.25 20.9999H3.75C3.33586 20.9999 3.00012 20.664 3 20.2499V15.7499C3 15.551 3.07914 15.3602 3.21973 15.2196L15.5127 2.92663ZM4.5 16.0604V19.4999H7.93945L17.0645 10.3749L13.625 6.93542L4.5 16.0604ZM16.9268 3.98717C16.8291 3.88954 16.6709 3.88954 16.5732 3.98717L14.6855 5.87487L18.125 9.31432L20.0127 7.42663C20.1102 7.32905 20.1101 7.17075 20.0127 7.07311L16.9268 3.98717Z"/></svg>'
      : '';
    const buttonLabel = s ? 'Edit skor' : legacy ? 'Masukkan ulang skor' : 'Masukkan skor';
    const actionHtml = isWo
      ? '<span class="match-wo-note">Otomatis WO (tim gugur)</span>'
      : `<button type="button" class="btn ${s ? 'btn-secondary' : 'btn-primary'} btn-small" data-action="edit-score" data-match="${match.id}">
          ${editIcon}<span>${buttonLabel}</span></button>`;

    return `<article class="match ${s || isWo ? 'is-done' : ''} ${isWo ? 'is-wo' : ''} ${legacy ? 'is-legacy' : ''}">
      <div class="match-meta"><span>Partai ${match.number}</span>${status}</div>
      ${sideRow(home, 0)}
      ${sideRow(away, 1)}
      ${legacyNote}
      <div class="match-actions">${actionHtml}</div>
    </article>`;
  }

  function scheduleHtml(group) {
    const rounds = {};
    group.matches.forEach((m) => { (rounds[m.round] = rounds[m.round] || []).push(m); });
    return `<div class="card">
      <div class="card-head"><h3>Jadwal ${esc(group.name)}</h3></div>
      ${Object.keys(rounds).map((round) => `
        <section class="round">
          <h4>Ronde ${round}</h4>
          <div class="match-grid">${rounds[round].map((m) => matchCardHtml(m, group)).join('')}</div>
        </section>`).join('')}
    </div>`;
  }

  function renderMainTabsState() {
    $$('#main-tabs .main-tab').forEach((tab) => {
      const active = tab.dataset.tab === state.activeTab;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    MAIN_TABS.forEach((id) => {
      $(`#main-panel-${id}`).hidden = id !== state.activeTab;
    });
  }

  function render() {
    state.computed = BT.standings.computeAll(TOURNAMENT, state.results);
    renderLegacy();
    renderSummary();
    renderMainTabsState();
    renderInputTab();
    renderKlasemenTab();
    renderPlayoffTab();
  }

  function syncUrlHash() {
    const hash = state.activeTab === 'playoff'
      ? '#playoff'
      : `#${state.activeTab}-grup-${state.activeGroupId.toLowerCase()}`;
    try { history.replaceState(null, '', hash); } catch (e) { /* abaikan */ }
  }

  function setActiveTab(tabId, focusTab) {
    if (!MAIN_TABS.includes(tabId)) return;
    state.activeTab = tabId;
    renderMainTabsState();
    if (focusTab) {
      const activeBtn = $(`#main-tab-${tabId}`);
      if (activeBtn) activeBtn.focus();
    }
    syncUrlHash();
  }

  function setActiveGroup(groupId) {
    if (!BT.data.getGroup(groupId)) return;
    state.activeGroupId = groupId;
    renderInputTab();
    renderKlasemenTab();
    syncUrlHash();
  }

  // ---------- Hasil lama (aturan 21 poin) ----------
  function formatRawGames(games) {
    if (!Array.isArray(games) || !games.every((g) => Array.isArray(g) && g.length === 2)) return '(data tidak terbaca)';
    return games.map((g) => `${g[0]}–${g[1]}`).join(', ');
  }

  function legacyItemHtml(matchId) {
    const entry = state.legacy[matchId];
    const match = BT.data.findMatch(matchId);
    const group = BT.data.getGroup(match.groupId);
    const review = entry.review || { validUnderCurrent: false, reasons: [] };
    const explanation = review.validUnderCurrent
      ? '<p class="legacy-reason">Angka skor ini juga sah menurut 15×3, tetapi dicatat dengan aturan lama sehingga tidak dihitung otomatis. Buka dan simpan ulang jika skor ini memang hasil format 15×3.</p>'
      : `<p class="legacy-reason">Tidak sah menurut aturan 15×3:</p><ul class="legacy-reasons">${
        review.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
    return `<li class="legacy-item">
      <div class="legacy-match"><strong>${esc(group.name)} · Ronde ${match.round} · Partai ${match.number}</strong>:
        ${teamHtml(group.teamById[match.homeId])} <span class="legacy-vs">vs</span> ${teamHtml(group.teamById[match.awayId])}</div>
      <p class="legacy-score">Skor tersimpan: <strong>${esc(formatRawGames(entry.games))}</strong></p>
      ${explanation}
      <div class="legacy-actions">
        <button type="button" class="btn btn-primary btn-small" data-action="edit-score" data-match="${matchId}">Masukkan ulang skor</button>
        <button type="button" class="btn btn-danger-outline btn-small" data-action="legacy-delete" data-match="${matchId}">Hapus hasil lama</button>
      </div>
    </li>`;
  }

  function renderLegacy() {
    const ids = Object.keys(state.legacy);
    const box = $('#legacy-review');
    box.hidden = ids.length === 0;
    if (!ids.length) { box.innerHTML = ''; return; }
    const order = (id) => { const m = BT.data.findMatch(id); return m.groupId + String(m.number).padStart(2, '0'); };
    ids.sort((a, b) => order(a).localeCompare(order(b)));
    box.innerHTML = `
      <h2 class="legacy-title">${ids.length} hasil lama perlu ditinjau panitia</h2>
      <p>Sistem skor kini memakai format <strong>BWF 15×3</strong>. Hasil berikut tersimpan dengan aturan lama (21 poin, batas 30)
        sehingga <strong>tidak dihitung</strong> di klasemen. Data asli tidak diubah atau ditafsirkan otomatis.
        Pilih “Masukkan ulang skor” untuk mencatat skor 15×3 yang benar, atau “Hapus hasil lama”.</p>
      <ul class="legacy-list">${ids.map(legacyItemHtml).join('')}</ul>
      <button type="button" class="btn btn-danger-outline btn-small" data-action="legacy-delete-all">Hapus semua hasil lama</button>`;
  }

  // ---------- Pesan status ----------
  let statusTimer = null;
  function showStatus(message) {
    const el = $('#status-message');
    el.textContent = message;
    el.classList.add('visible');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { el.classList.remove('visible'); el.textContent = ''; }, 4000);
  }

  function persist() {
    if (!BT.storage.saveResults(state.results, state.legacy, state.unknown) && BT.storage.available) {
      showStatus('Gagal menyimpan ke penyimpanan lokal browser.');
    }
  }

  function setSyncStatus(kind, message) {
    const status = $('#sync-status');
    if (!status) return;
    status.dataset.state = kind;
    status.textContent = message;
  }

  function writeRemote(path, options) {
    return fetch(`/api/scores${path || ''}`, Object.assign({
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
    }, options || {})).then(async (response) => {
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Papan skor bersama tidak tersedia.');
      return body;
    });
  }

  function serializeCurrentGroups() {
    const out = Object.fromEntries(TOURNAMENT.groups.map((g) => [g.id, {
      qualifyingSlots: g.qualifyingSlots,
      roundAssignments: g.roundAssignments || {},
      teams: g.teams.map((t) => ({ id: t.id, code: t.code || t.id, name: t.name, players: t.players.slice(), wo: Boolean(t.wo) })),
    }]));
    out.playoffMatchups = BT.data.cleanPlayoffMatchups(TOURNAMENT.playoffMatchups);
    return out;
  }

  function applyRemoteGroups(remoteGroups) {
    if (!remoteGroups || typeof remoteGroups !== 'object') return false;
    const before = JSON.stringify(serializeCurrentGroups());
    let appliedAny = false;
    TOURNAMENT.groups.forEach((group) => {
      const incoming = remoteGroups[group.id];
      if (!incoming || !Array.isArray(incoming.teams) || incoming.teams.length < 2) return;
      if (BT.data.setTeams(group.id, incoming.teams, incoming.qualifyingSlots, incoming.roundAssignments)) {
        appliedAny = true;
      }
    });
    if (!appliedAny) return false;
    if (Object.prototype.hasOwnProperty.call(remoteGroups, 'playoffMatchups')) {
      BT.data.setPlayoffMatchups(remoteGroups.playoffMatchups);
    } else {
      BT.data.setPlayoffMatchups(TOURNAMENT.playoffMatchups);
    }
    const afterObj = serializeCurrentGroups();
    const changed = JSON.stringify(afterObj) !== before;
    if (changed) BT.storage.saveTeams(afterObj);
    return changed;
  }

  function publishRemoteGroups(groups) {
    pendingRemoteGroups = groups;
    flushPendingRemote();
  }

  function publishRemoteMatch(matchId) {
    if (!state.results[matchId]) return;
    const entry = state.results[matchId];
    pendingRemoteMatches.set(matchId, entry);
    flushPendingRemote();
  }

  function removeRemoteMatch(matchId) {
    pendingRemoteMatches.set(matchId, null);
    flushPendingRemote();
  }

  function flushPendingRemote() {
    if (!liveScoresReady || (!pendingRemoteMatches.size && !pendingRemoteGroups) || remoteFlushPromise) return remoteFlushPromise;
    remoteFlushPromise = (async () => {
      while (liveScoresReady && (pendingRemoteGroups || pendingRemoteMatches.size)) {
        if (pendingRemoteGroups) {
          const groupsToSend = pendingRemoteGroups;
          try {
            await writeRemote('', { method: 'PUT', body: JSON.stringify({ action: 'saveGroups', groups: groupsToSend }) });
            if (pendingRemoteGroups === groupsToSend) pendingRemoteGroups = null;
          } catch (_) {
            setSyncStatus('offline', 'Perubahan lokal tersimpan · sinkronisasi akan dicoba lagi');
            return;
          }
          continue;
        }
        const [matchId, entry] = pendingRemoteMatches.entries().next().value;
        try {
          if (entry) {
            await writeRemote('', { method: 'PUT', body: JSON.stringify({ matchId, entry }) });
          } else {
            await writeRemote(`?matchId=${encodeURIComponent(matchId)}`, { method: 'DELETE' });
          }
          if (pendingRemoteMatches.get(matchId) === entry) pendingRemoteMatches.delete(matchId);
        } catch (_) {
          setSyncStatus('offline', 'Perubahan lokal tersimpan · sinkronisasi akan dicoba lagi');
          return;
        }
      }
      setSyncStatus('live', 'Live · skor & tim tersinkron ke semua perangkat');
    })().finally(() => {
      remoteFlushPromise = null;
      if (liveScoresReady && (pendingRemoteGroups || pendingRemoteMatches.size)) flushPendingRemote();
    });
    return remoteFlushPromise;
  }

  async function syncRemoteScores(initial = false) {
    if (liveSyncInFlight) return;
    liveSyncInFlight = true;
    if (!/^https?:$/.test(location.protocol)) {
      setSyncStatus('offline', 'Mode lokal · skor hanya tersedia di browser ini');
      liveSyncInFlight = false;
      return;
    }
    try {
      let snapshot = await writeRemote('', { method: 'GET', headers: {} });
      let groupsChanged = false;
      if (snapshot.groups && !pendingRemoteGroups) {
        groupsChanged = applyRemoteGroups(snapshot.groups);
      } else if (initial && !snapshot.groups && hasLocalTeamConfig) {
        snapshot = await writeRemote('', {
          method: 'POST',
          body: JSON.stringify({ action: 'initializeGroups', groups: serializeCurrentGroups() }),
        });
        if (snapshot.groups && !pendingRemoteGroups) groupsChanged = applyRemoteGroups(snapshot.groups);
      }
      if (initial && !snapshot.initialized && Object.keys(state.results).length) {
        snapshot = await writeRemote('', {
          method: 'POST',
          body: JSON.stringify({ action: 'initialize', results: state.results }),
        });
      }
      const remoteResults = {};
      Object.keys(snapshot.results || {}).forEach((matchId) => {
        const isPlayoff = BT.data.isPlayoffMatchId(matchId);
        const id = isPlayoff || BT.data.findMatch(matchId) ? matchId : (BT.data.legacyMatchId(matchId) || matchId);
        if (isPlayoff || BT.data.findMatch(id)) remoteResults[id] = snapshot.results[matchId];
      });
      const merged = Object.assign({}, remoteResults);
      pendingRemoteMatches.forEach((entry, matchId) => {
        if (entry) merged[matchId] = entry;
        else delete merged[matchId];
      });
      const changed = groupsChanged || JSON.stringify(merged) !== JSON.stringify(state.results);
      state.results = merged;
      liveScoresReady = true;
      BT.storage.saveResults(state.results, state.legacy, state.unknown);
      setSyncStatus('live', 'Live · pembaruan otomatis untuk semua perangkat');
      if (changed) render();
      flushPendingRemote();
    } catch (_) {
      liveScoresReady = false;
      setSyncStatus('offline', 'Papan skor bersama tidak terhubung · data lokal tetap tersimpan');
    } finally {
      liveSyncInFlight = false;
    }
  }

  function startLiveScores() {
    if (livePollTimer) clearInterval(livePollTimer);
    if (!/^https?:$/.test(location.protocol)) {
      setSyncStatus('offline', 'Mode lokal · skor hanya tersedia di browser ini');
      return;
    }
    syncRemoteScores(true);
    livePollTimer = setInterval(() => syncRemoteScores(false), 2500);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncRemoteScores(false);
    });
  }

  // ---------- Dialog konfirmasi ----------
  function confirmAction({ title, message, confirmLabel }) {
    const dialog = $('#confirm-dialog');
    if (typeof dialog.showModal !== 'function') {
      return Promise.resolve(root.confirm(`${title}\n\n${message}`));
    }
    $('#confirm-title').textContent = title;
    $('#confirm-message').textContent = message;
    $('#confirm-ok').textContent = confirmLabel || 'Ya';
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    });
  }

  // ---------- Form skor ----------
  const scoreDialog = $('#score-dialog');
  const scoreForm = $('#score-form');
  const inputs = $$('.score-input', scoreForm);
  const teamDialog = $('#team-dialog');
  const teamForm = $('#team-form');

  $('#edit-teams').addEventListener('click', () => {
    renderTeamEditor();
    if (typeof teamDialog.showModal === 'function') teamDialog.showModal();
    else teamDialog.setAttribute('open', '');
    const firstInput = $('.team-editor-input', teamForm);
    if (firstInput) firstInput.focus();
  });

  $('#team-cancel').addEventListener('click', () => {
    if (typeof teamDialog.close === 'function') teamDialog.close();
    else teamDialog.removeAttribute('open');
  });

  teamForm.addEventListener('input', (e) => {
    if (e.target.matches('[data-match-round-group], [data-team-field="player-0"], [data-team-field="player-1"]')) renderRoundConflictStatus();
  });

  teamForm.addEventListener('click', (e) => {
    const autoRounds = e.target.closest('[data-auto-rounds]');
    const toggleWo = e.target.closest('[data-toggle-wo]');
    const add = e.target.closest('[data-add-team]');
    const remove = e.target.closest('[data-remove-team]');
    if (autoRounds) { autoArrangeEditorRounds(); return; }
    if (toggleWo) {
      const row = toggleWo.closest('.team-editor-row');
      const nextWo = row.dataset.teamWo !== '1';
      row.dataset.teamWo = nextWo ? '1' : '0';
      row.classList.toggle('is-wo', nextWo);
      toggleWo.setAttribute('aria-pressed', String(nextWo));
      toggleWo.className = `btn btn-small ${nextWo ? 'btn-wo-active' : 'btn-secondary'}`;
      toggleWo.textContent = nextWo ? 'WO · Gugur' : 'Tandai WO';
      return;
    }
    if (add) {
      const group = BT.data.getGroup(add.dataset.addTeam);
      const fieldset = add.closest('fieldset');
      const currentCount = fieldset.querySelectorAll('.team-editor-row').length;
      if (currentCount >= 16) { showStatus('Maksimal 16 tim per grup.'); return; }
      let n = 1;
      while ($$('.team-editor-code', fieldset).some((el) => el.textContent.trim() === `${group.id}${n}`)) n++;
      const id = `${group.id}-N${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const row = document.createElement('div');
      row.className = 'team-editor-row'; row.dataset.teamId = id; row.dataset.teamWo = '0';
      row.innerHTML = `<div class="team-editor-code">${group.id}${n}</div>
        <label>Nama tim <span>(opsional)</span><input class="team-editor-input" data-team-field="name" data-team="${id}" maxlength="48" placeholder="Nama tim"></label>
        <label>Pemain 1<input class="team-editor-input" data-team-field="player-0" data-team="${id}" maxlength="32" required></label>
        <label>Pemain 2<input class="team-editor-input" data-team-field="player-1" data-team="${id}" maxlength="32" required></label>
        <div class="team-editor-row-actions">
          <button type="button" class="btn btn-secondary btn-small" data-toggle-wo="${id}" aria-pressed="false">Tandai WO</button>
          <button type="button" class="btn btn-secondary btn-small" data-remove-team="${id}">Hapus</button>
        </div>`;
      fieldset.appendChild(row);
      const slots = $(`[data-qualifying-slots="${group.id}"]`);
      const option = document.createElement('option'); option.value = String(currentCount + 1); option.textContent = `${option.value} tim`; slots.appendChild(option);
    }
    if (remove) {
      const row = remove.closest('.team-editor-row');
      const fieldset = remove.closest('fieldset');
      if (fieldset.querySelectorAll('.team-editor-row').length <= 2) { showStatus('Setiap grup harus memiliki sedikitnya 2 tim.'); return; }
      row.remove();
      const slots = fieldset.querySelector('[data-qualifying-slots]');
      const removed = slots.querySelector('option:last-child'); if (+slots.value > +removed.value) slots.value = removed.value;
      removed.remove();
    }
    if (add || remove) renderRoundConflictStatus();
  });

  teamForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const updates = {};
    let firstInvalid = null;
    TOURNAMENT.groups.forEach((group) => {
      const fieldset = $(`[data-qualifying-slots="${group.id}"]`, teamForm).closest('fieldset');
      updates[group.id] = { qualifyingSlots: +$(`[data-qualifying-slots="${group.id}"]`, teamForm).value, teams: [], roundAssignments: {} };
      $$(`[data-match-round-group="${group.id}"]`, fieldset).forEach((input) => {
        const round = Number(input.value);
        input.setCustomValidity(Number.isInteger(round) && round >= 1 && round <= BT.data.MAX_ROUNDS ? '' : `Masukkan ronde 1 sampai ${BT.data.MAX_ROUNDS}.`);
        if (!input.checkValidity() && !firstInvalid) firstInvalid = input;
        if (input.checkValidity()) updates[group.id].roundAssignments[input.dataset.matchPair] = round;
      });
      $$('.team-editor-row', fieldset).forEach((row, index) => {
        const id = row.dataset.teamId;
        const inputsForTeam = $$(`[data-team="${id}"]`, row);
        const nameInput = inputsForTeam.find((input) => input.dataset.teamField === 'name');
        const playerInputs = [0, 1].map((i) => inputsForTeam.find((input) => input.dataset.teamField === `player-${i}`));
        playerInputs.forEach((input) => {
          input.setCustomValidity(input.value.trim() ? '' : 'Nama pemain wajib diisi.');
          if (!input.checkValidity() && !firstInvalid) firstInvalid = input;
        });
        const players = playerInputs.map((input) => input.value.trim());
        updates[group.id].teams.push({ id, code: $('.team-editor-code', row).textContent.trim(), name: nameInput.value.trim() || players.join(' & '), players, groupId: group.id, seed: index + 1, wo: row.dataset.teamWo === '1' });
      });
    });
    if (firstInvalid) { firstInvalid.reportValidity(); firstInvalid.focus(); return; }
    const roundConflicts = BT.data.getRoundConflicts(TOURNAMENT, roundAssignmentsFromEditor(), playerNamesFromEditor());
    if (roundConflicts.length) {
      renderRoundConflictStatus();
      const firstConflict = roundConflicts[0];
      showStatus(`Simpan dibatalkan: ${firstConflict.playerName} masih bermain di dua partai pada ronde ${firstConflict.round}. Ubah salah satu rondenya.`);
      const conflictMatchIds = new Set(firstConflict.matches.map((entry) => entry.match.id));
      const roundInput = $$('[data-match-round-group]', teamForm).find((input) => {
        const group = BT.data.getGroup(input.dataset.matchRoundGroup);
        const match = group && group.matches.find((item) => item.pairKey === input.dataset.matchPair);
        return match && conflictMatchIds.has(match.id);
      });
      if (roundInput) { roundInput.focus(); roundInput.scrollIntoView({ block: 'center' }); }
      return;
    }
    const priorGroups = TOURNAMENT.groups.map((g) => ({ id: g.id, teams: g.teams, qualifyingSlots: g.qualifyingSlots, roundAssignments: g.roundAssignments }));
    const validGroups = updates;
    const applied = TOURNAMENT.groups.every((group) => BT.data.setTeams(group.id, validGroups[group.id].teams, validGroups[group.id].qualifyingSlots, validGroups[group.id].roundAssignments));
    BT.data.setPlayoffMatchups(TOURNAMENT.playoffMatchups);
    const storedGroups = serializeCurrentGroups();
    if (!applied || !BT.storage.saveTeams(storedGroups)) {
      priorGroups.forEach((g) => BT.data.setTeams(g.id, g.teams, g.qualifyingSlots, g.roundAssignments));
      showStatus('Pengaturan grup gagal disimpan. Periksa penyimpanan lokal browser.');
      return;
    }
    publishRemoteGroups(serializeCurrentGroups());
    if (typeof teamDialog.close === 'function') teamDialog.close();
    else teamDialog.removeAttribute('open');
    render();
    const remainingConflicts = BT.data.getRoundConflicts(TOURNAMENT);
    showStatus(remainingConflicts.length
      ? `Pengaturan tersimpan, tetapi masih ada ${remainingConflicts.length} bentrok ronde. Atur ronde untuk memisahkan jadwal pemain.`
      : 'Pengaturan grup disimpan. Jadwal, klasemen, dan bagan semifinal sudah diperbarui tanpa bentrok ronde.');
  });

  function readRawGames() {
    const games = [['', ''], ['', ''], ['', '']];
    inputs.forEach((input) => { games[+input.dataset.game][+input.dataset.side] = input.value; });
    return games;
  }

  function resolveEditableMatch(matchId) {
    if (!matchId) return null;
    const groupMatch = BT.data.findMatch(matchId);
    if (groupMatch) {
      const group = BT.data.getGroup(groupMatch.groupId);
      return {
        id: groupMatch.id,
        isPlayoff: false,
        home: group.teamById[groupMatch.homeId],
        away: group.teamById[groupMatch.awayId],
        meta: `${group.name} · Ronde ${groupMatch.round} · Partai ${groupMatch.number}`,
        label: `Partai ${groupMatch.number} ${group.name}`,
      };
    }
    if (BT.data.isPlayoffMatchId(matchId)) {
      const bracket = BT.insights.buildPlayoffBracket(state.computed, state.results, TOURNAMENT.playoffMatchups);
      const allPlayoff = bracket.games
        .concat(bracket.finalGame && bracket.games.length > 1 ? [bracket.finalGame] : [])
        .concat(bracket.thirdPlaceGame ? [bracket.thirdPlaceGame] : []);
      const game = allPlayoff.find((g) => g.matchId === matchId);
      if (!game || !game.canScore || !game.left || !game.right) return null;
      return {
        id: game.matchId,
        isPlayoff: true,
        home: game.left.team,
        away: game.right.team,
        meta: `Playoff · ${game.label} · BO3`,
        label: `Playoff ${game.label}`,
      };
    }
    return null;
  }

  function openScoreForm(matchId) {
    const info = resolveEditableMatch(matchId);
    if (!info) return;
    const { home, away } = info;
    const entry = state.results[matchId];
    const legacy = !entry ? state.legacy[matchId] : null;
    // Skor lama hanya ditampilkan untuk diperiksa; tidak tersimpan sebagai 15×3 sebelum panitia menekan Simpan.
    const prefill = entry || (legacy && Array.isArray(legacy.games) ? legacy : null);

    state.editingMatchId = matchId;
    state.submitted = !!legacy; // tampilkan langsung alasan skor lama tidak sah

    $('#score-title').textContent = entry ? 'Edit skor' : legacy ? 'Masukkan ulang skor' : 'Masukkan skor';
    const legacyBox = $('#score-legacy');
    legacyBox.hidden = !legacy;
    legacyBox.textContent = legacy
      ? `Hasil lama tersimpan dengan aturan 21 poin: ${formatRawGames(legacy.games)}. Skor ini belum dihitung. ` +
        'Periksa dan ubah menjadi skor 15×3 yang benar, lalu tekan Simpan — atau hapus hasil lama.'
      : '';
    $('#score-meta').textContent = info.meta;
    $('#score-home-head').innerHTML = teamHtml(home);
    $('#score-away-head').innerHTML = teamHtml(away);

    inputs.forEach((input) => {
      const g = +input.dataset.game;
      const side = +input.dataset.side;
      const team = side === 0 ? home : away;
      const pair = prefill && prefill.games[g];
      input.value = Array.isArray(pair) && pair[side] !== undefined && pair[side] !== null ? String(pair[side]) : '';
      input.setAttribute('aria-label', `Skor Gim ${g + 1} — ${team.name}`);
      input.removeAttribute('aria-invalid');
    });
    $('#score-delete').hidden = !entry && !legacy;
    $('#score-delete').textContent = legacy ? 'Hapus hasil lama' : 'Hapus hasil';
    $('#score-errors').innerHTML = '';
    updateLiveStatus();

    if (typeof scoreDialog.showModal === 'function') scoreDialog.showModal();
    else scoreDialog.setAttribute('open', '');
    inputs[0].focus();
  }

  function closeScoreForm() {
    state.editingMatchId = null;
    if (typeof scoreDialog.close === 'function') scoreDialog.close();
    else scoreDialog.removeAttribute('open');
  }

  /** Petunjuk langsung: apakah Gim 3 diperlukan, dan siapa pemenangnya. */
  function updateLiveStatus() {
    const info = resolveEditableMatch(state.editingMatchId);
    if (!info) return;
    const raw = readRawGames();
    const result = validateMatch(raw);

    // Status Gim 3 berdasarkan Gim 1 & 2 yang sudah valid.
    const winnerOf = (pair) => {
      const a = parseScoreInput(pair[0]);
      const b = parseScoreInput(pair[1]);
      if (a.value === undefined || b.value === undefined || checkGameScore(a.value, b.value)) return null;
      return a.value > b.value ? 0 : 1;
    };
    const w1 = winnerOf(raw[0]);
    const w2 = winnerOf(raw[1]);
    const g3Row = $$('[data-game="2"]', scoreForm);
    const hint = $('#g3-hint');
    let g3State = 'unknown';
    if (w1 !== null && w2 !== null) g3State = w1 === w2 ? 'not-needed' : 'needed';
    hint.textContent = g3State === 'not-needed' ? 'tidak diperlukan' : g3State === 'needed' ? 'wajib diisi' : 'jika diperlukan';
    g3Row.forEach((el) => el.classList.toggle('is-not-needed', g3State === 'not-needed'));
    $('#label-g3').classList.toggle('is-not-needed', g3State === 'not-needed');

    const live = $('#score-live');
    if (result.ok) {
      const s = result.summary;
      const winner = s.winner === 'home' ? info.home : info.away;
      live.textContent = `Pemenang: ${winner.name} (${Math.max(s.homeGames, s.awayGames)}–${Math.min(s.homeGames, s.awayGames)} gim)`;
      live.className = 'live-status ok';
    } else {
      live.textContent = '';
      live.className = 'live-status';
    }

    if (state.submitted) showErrors(result);
    return result;
  }

  function showErrors(result) {
    const errorGames = new Set(result.errors.map((e) => e.game));
    inputs.forEach((input) => {
      if (errorGames.has(+input.dataset.game)) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    });
    $('#score-errors').innerHTML = result.errors.map((e) => `<li>${esc(e.message)}</li>`).join('');
  }

  scoreForm.addEventListener('input', (e) => {
    if (e.target.classList.contains('score-input')) updateLiveStatus();
  });

  scoreForm.addEventListener('submit', (e) => {
    e.preventDefault();
    state.submitted = true;
    const result = updateLiveStatus();
    if (!result || !result.ok) {
      const firstInvalid = inputs.find((i) => i.getAttribute('aria-invalid') === 'true');
      if (firstInvalid) firstInvalid.focus();
      return;
    }
    const info = resolveEditableMatch(state.editingMatchId);
    if (!info) return;
    const isEdit = !!state.results[info.id] || !!state.legacy[info.id];
    state.results[info.id] = { games: result.games, scoring: BT.scoring.RULES.id, updatedAt: new Date().toISOString() };
    delete state.legacy[info.id]; // hasil lama digantikan oleh skor 15×3 yang dikonfirmasi panitia
    persist();
    publishRemoteMatch(info.id);
    closeScoreForm();
    render();
    showStatus(`Hasil ${info.label} ${isEdit ? 'diperbarui' : 'disimpan'}. ${info.isPlayoff ? 'Bagan playoff diperbarui.' : 'Klasemen telah diperbarui.'}`);
  });

  $('#score-cancel').addEventListener('click', closeScoreForm);
  scoreDialog.addEventListener('cancel', () => { state.editingMatchId = null; });

  async function deleteResult(matchId, closeForm) {
    const info = resolveEditableMatch(matchId);
    if (!info) return;
    const isLegacy = !state.results[matchId] && !!state.legacy[matchId];
    const ok = await confirmAction({
      title: isLegacy ? 'Hapus hasil lama?' : 'Hapus hasil pertandingan?',
      message: `${isLegacy ? 'Hasil lama' : 'Hasil'} ${info.home.name} vs ${info.away.name} akan dihapus dan pertandingan kembali berstatus “Belum dimainkan”.`,
      confirmLabel: isLegacy ? 'Hapus hasil lama' : 'Hapus hasil',
    });
    if (!ok) return;
    delete state.results[matchId];
    delete state.legacy[matchId];
    persist();
    removeRemoteMatch(matchId);
    if (closeForm) closeScoreForm();
    render();
    showStatus(`Hasil ${info.label} dihapus. ${info.isPlayoff ? 'Bagan playoff diperbarui.' : 'Klasemen telah diperbarui.'}`);
  }

  $('#score-delete').addEventListener('click', () => deleteResult(state.editingMatchId, true));

  // ---------- Dialog pengaturan pasangan semifinal ----------
  const playoffDialog = $('#playoff-dialog');
  const playoffForm = $('#playoff-form');

  function openPlayoffMatchupDialog() {
    const autoBracket = BT.insights.buildPlayoffBracket(state.computed, state.results, {});
    if (autoBracket.games.length <= 1) return;
    const current = TOURNAMENT.playoffMatchups || {};

    const buildOptions = (selectedId, autoRow) => {
      const autoText = autoRow ? `Otomatis (${autoRow.team.code} ${autoRow.team.name})` : 'Otomatis (sesuai klasemen)';
      const groupsHtml = state.computed.map((standing) => {
        const activeRows = standing.rows.filter((r) => !r.wo);
        if (!activeRows.length) return '';
        const opts = activeRows.map((r) => {
          const rankPart = r.rank ? `#${r.rank} · ` : '';
          const qualMark = standing.qualifiers.rows.includes(r) ? ' ★' : '';
          return `<option value="${esc(r.team.id)}" ${selectedId === r.team.id ? 'selected' : ''}>${esc(`${rankPart}${r.team.code} ${r.team.name}${qualMark}`)}</option>`;
        }).join('');
        return `<optgroup label="${esc(standing.group.name)}">${opts}</optgroup>`;
      }).join('');
      return `<option value="" ${!selectedId ? 'selected' : ''}>${esc(autoText)}</option>${groupsHtml}`;
    };

    $('#playoff-editor-list').innerHTML = autoBracket.games.map((game) => {
      const saved = current[game.matchId] || {};
      return `<fieldset class="playoff-editor-item">
        <legend>${esc(game.label)}</legend>
        <div class="playoff-editor-grid">
          <label>Tim 1
            <select class="team-editor-input playoff-editor-select" data-sf-match="${esc(game.matchId)}" data-sf-side="home">
              ${buildOptions(saved.homeId || '', game.left)}
            </select>
          </label>
          <span class="playoff-editor-vs" aria-hidden="true">VS</span>
          <label>Tim 2
            <select class="team-editor-input playoff-editor-select" data-sf-match="${esc(game.matchId)}" data-sf-side="away">
              ${buildOptions(saved.awayId || '', game.right)}
            </select>
          </label>
        </div>
      </fieldset>`;
    }).join('');
    $('#playoff-errors').innerHTML = '';

    if (typeof playoffDialog.showModal === 'function') playoffDialog.showModal();
    else playoffDialog.setAttribute('open', '');
    const firstSelect = $('.playoff-editor-select', playoffForm);
    if (firstSelect) firstSelect.focus();
  }

  function closePlayoffMatchupDialog() {
    if (typeof playoffDialog.close === 'function') playoffDialog.close();
    else playoffDialog.removeAttribute('open');
  }

  $('#playoff-cancel').addEventListener('click', closePlayoffMatchupDialog);

  $('#playoff-reset-auto').addEventListener('click', () => {
    $$('.playoff-editor-select', playoffForm).forEach((sel) => { sel.value = ''; });
    $('#playoff-errors').innerHTML = '';
  });

  playoffForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const byMatch = {};
    const errors = [];
    const seenTeams = new Map();

    $$('.playoff-editor-select', playoffForm).forEach((sel) => {
      const matchId = sel.dataset.sfMatch;
      const side = sel.dataset.sfSide;
      if (!byMatch[matchId]) byMatch[matchId] = { homeId: null, awayId: null };
      if (side === 'home') byMatch[matchId].homeId = sel.value || null;
      else byMatch[matchId].awayId = sel.value || null;
    });

    Object.keys(byMatch).forEach((matchId) => {
      const pair = byMatch[matchId];
      const label = matchId.replace('PO-SF', 'Semifinal ');
      if (pair.homeId && pair.awayId && pair.homeId === pair.awayId) {
        errors.push(`Tim yang sama tidak boleh bertanding melawan dirinya sendiri pada ${label}.`);
      }
      [pair.homeId, pair.awayId].forEach((teamId) => {
        if (!teamId) return;
        if (seenTeams.has(teamId) && seenTeams.get(teamId) !== matchId) {
          const team = BT.data.getTeam(teamId);
          errors.push(`${team ? `${team.code} ${team.name}` : teamId} tidak boleh dipilih di dua semifinal sekaligus.`);
        } else {
          seenTeams.set(teamId, matchId);
        }
      });
    });

    const errList = $('#playoff-errors');
    if (errors.length) {
      errList.innerHTML = errors.map((msg) => `<li>${esc(msg)}</li>`).join('');
      return;
    }
    errList.innerHTML = '';

    BT.data.setPlayoffMatchups(byMatch);
    const payload = serializeCurrentGroups();
    if (!BT.storage.saveTeams(payload)) {
      showStatus('Pengaturan semifinal gagal disimpan. Periksa penyimpanan lokal browser.');
      return;
    }
    publishRemoteGroups(payload);
    closePlayoffMatchupDialog();
    render();
    const hasCustom = Object.keys(TOURNAMENT.playoffMatchups || {}).length > 0;
    showStatus(hasCustom
      ? 'Pasangan semifinal berhasil diatur dan disinkronkan.'
      : 'Pasangan semifinal dikembalikan ke mode otomatis sesuai klasemen.');
  });

  // ---------- Event umum ----------
  document.addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-action="edit-score"]');
    if (editBtn) { openScoreForm(editBtn.dataset.match); return; }
    if (e.target.closest('[data-action="edit-playoff-matchups"]')) { openPlayoffMatchupDialog(); return; }
    const legacyDelete = e.target.closest('[data-action="legacy-delete"]');
    if (legacyDelete) { deleteResult(legacyDelete.dataset.match, false); return; }
    if (e.target.closest('[data-action="legacy-delete-all"]')) { deleteAllLegacy(); return; }
    const mainTab = e.target.closest('#main-tabs .main-tab');
    if (mainTab) { setActiveTab(mainTab.dataset.tab); return; }
    const groupBtn = e.target.closest('[data-action="select-group"]');
    if (groupBtn) setActiveGroup(groupBtn.dataset.group);
  });

  $('#main-tabs').addEventListener('keydown', (e) => {
    const idx = MAIN_TABS.indexOf(state.activeTab);
    let nextIdx = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % MAIN_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx + MAIN_TABS.length - 1) % MAIN_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = MAIN_TABS.length - 1;
    if (nextIdx === null) return;
    setActiveTab(MAIN_TABS[nextIdx], true);
    e.preventDefault();
  });

  async function deleteAllLegacy() {
    const count = Object.keys(state.legacy).length;
    const ok = await confirmAction({
      title: 'Hapus semua hasil lama?',
      message: `${count} hasil lama (aturan 21 poin) akan dihapus. Hasil 15×3 yang sudah tersimpan, daftar tim, dan jadwal tidak terpengaruh.`,
      confirmLabel: 'Hapus hasil lama',
    });
    if (!ok) return;
    state.legacy = {};
    persist();
    render();
    showStatus('Semua hasil lama telah dihapus. Pertandingan terkait kembali berstatus “Belum dimainkan”.');
  }

  $('#reset-all').addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Reset semua hasil?',
      message: 'Semua skor pertandingan di kedua grup akan dihapus untuk semua perangkat. Daftar tim dan jadwal tetap ada. Tindakan ini tidak dapat dibatalkan.',
      confirmLabel: 'Reset semua hasil',
    });
    if (!ok) return;
    state.results = {};
    state.legacy = {};
    state.unknown = {};
    BT.storage.clearResults();
    if (liveScoresReady) {
      pendingRemoteMatches.clear();
      Promise.resolve(remoteFlushPromise)
        .then(() => writeRemote('?all=1', { method: 'DELETE' }))
        .then(() => setSyncStatus('live', 'Live · seluruh skor telah dihapus untuk semua perangkat'))
        .catch(() => setSyncStatus('offline', 'Reset lokal tersimpan · server belum menerima penghapusan'));
    }
    render();
    showStatus('Semua hasil telah dihapus. Tim dan jadwal tetap tersedia.');
  });

  // ---------- Inisialisasi ----------
  const tabMatch = location.hash.match(/^#(input|klasemen|playoff)(?:-grup-([a-z]))?$/i);
  if (tabMatch) {
    state.activeTab = tabMatch[1].toLowerCase();
    if (tabMatch[2] && BT.data.getGroup(tabMatch[2].toUpperCase())) {
      state.activeGroupId = tabMatch[2].toUpperCase();
    }
  } else {
    const legacyHash = (location.hash.match(/^#grup-([a-z])$/i) || [])[1];
    if (legacyHash && BT.data.getGroup(legacyHash.toUpperCase())) {
      state.activeGroupId = legacyHash.toUpperCase();
    }
  }

  $('#tournament-name').textContent = TOURNAMENT.name;
  $('#tournament-format').textContent = TOURNAMENT.format;
  $('#storage-warning').hidden = BT.storage.available;
  $('#rules-hint').textContent = BT.scoring.RULES_TEXT;
  render();
  startLiveScores();
})(window);
