/*
 * Antarmuka dashboard: ringkasan, Playoff Final, Insight Klasemen, tab grup (klasemen + jadwal),
 * serta form skor dan dialog konfirmasi.
 */
(function (root) {
  'use strict';
  const BT = root.BT;
  const { TOURNAMENT } = BT.data;
  const { validateMatch, checkGameScore, parseScoreInput, summarizeGames } = BT.scoring;

  const loaded = BT.storage.loadResults();
  const savedTeams = BT.storage.loadTeams();
  TOURNAMENT.groups.forEach((group) => group.teams.forEach((team) => {
    const saved = savedTeams[team.id];
    if (!saved) return;
    team.players = saved.players.slice();
    team.name = saved.name || team.players.join(' & ');
  }));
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

  function renderTeamEditor() {
    $('#team-editor-list').innerHTML = TOURNAMENT.groups.map((group) => `
      <fieldset class="team-editor-group">
        <legend>${esc(group.name)}</legend>
        ${group.teams.map((team) => `
          <div class="team-editor-row" data-team-id="${esc(team.id)}">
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
          </div>`).join('')}
      </fieldset>`).join('');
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
    const bracket = BT.insights.buildPlayoffBracket(state.computed);
    const directConflict = bracket.conflict.severity === 'direct';

    const joinSvg = `
      <svg class="bracket-svg bracket-svg-join" viewBox="0 0 44 100" preserveAspectRatio="none" role="img" aria-labelledby="bracket-join-title bracket-join-desc">
        <title id="bracket-join-title">Garis bagan Playoff Final</title>
        <desc id="bracket-join-desc">Menghubungkan Juara Grup A dan Juara Grup B menuju pertandingan Final BO3.</desc>
        <path d="M 0 24 H 22 V 76 H 0 M 22 50 H 44" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
      </svg>`;

    const outSvg = `
      <svg class="bracket-svg bracket-svg-out" viewBox="0 0 36 100" preserveAspectRatio="none" role="img" aria-labelledby="bracket-out-title">
        <title id="bracket-out-title">Garis menuju Juara Turnamen</title>
        <path d="M 0 50 H 36" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
      </svg>`;

    const matchupLine = !directConflict && bracket.slotA.row && bracket.slotB.row
      ? `<p class="bracket-matchup">${esc(bracket.slotA.row.team.code)} ${esc(bracket.slotA.row.team.name)} <span class="bracket-vs">vs</span> ${esc(bracket.slotB.row.team.code)} ${esc(bracket.slotB.row.team.name)}</p>`
      : '';

    return `
      ${conflictAlertHtml(bracket.conflict)}
      <div class="bracket-board">
        <div class="bracket-slots">
          ${bracketSlotHtml(bracket.slotA, directConflict)}
          ${bracketSlotHtml(bracket.slotB, directConflict)}
        </div>
        <div class="bracket-connector">${joinSvg}</div>
        <div class="bracket-mobile-arrow" aria-hidden="true">↓</div>
        <article class="bracket-card bracket-match tone-${esc(bracket.matchTone)}">
          <div class="bracket-card-head">
            <span class="bracket-origin">${esc(bracket.format)}</span>
          </div>
          ${matchupLine}
          <p class="bracket-match-status">${esc(bracket.matchStatus)}</p>
        </article>
        <div class="bracket-connector bracket-connector-out">${outSvg}</div>
        <div class="bracket-mobile-arrow" aria-hidden="true">↓</div>
        <article class="bracket-card bracket-champion">
          <div class="bracket-card-head">
            <span class="bracket-origin bracket-champion-origin">
              <svg class="inline-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M11.7994 12.1504C12.0264 11.9801 12.3306 11.9525 12.5845 12.0791C12.8386 12.2061 12.9996 12.4659 12.9996 12.75V18.25C12.9996 18.6642 12.6638 19 12.2496 19C11.8356 18.9997 11.4996 18.6641 11.4996 18.25V14.249L10.6998 14.8496C10.3685 15.0978 9.89848 15.0312 9.64997 14.7002C9.4018 14.369 9.46862 13.899 9.79938 13.6504L11.7994 12.1504Z"/>
                <path fill-rule="evenodd" clip-rule="evenodd" d="M7.6695 3C8.29732 3.0001 8.87747 3.33678 9.18903 3.88184L11.5494 8.01465C11.6983 8.00582 11.8484 8.00001 11.9996 8C12.1502 8 12.3003 8.00491 12.4488 8.01367L14.8111 3.88184C15.1227 3.33661 15.7027 3 16.3306 3H21.2769C22.6205 3.00008 23.463 4.45157 22.7965 5.61816L18.8697 12.4902C19.274 13.4117 19.4996 14.4293 19.4996 15.5C19.4996 19.6421 16.1417 23 11.9996 23C7.85766 22.9997 4.49958 19.642 4.49958 15.5C4.49958 14.4294 4.72527 13.4116 5.12946 12.4902L1.20368 5.61816C0.537315 4.45169 1.37987 3.00034 2.72321 3H7.6695ZM11.9996 9.5C8.68609 9.50026 5.99958 12.1865 5.99958 15.5C5.99958 18.8135 8.68609 21.4997 11.9996 21.5C15.3133 21.5 17.9996 18.8137 17.9996 15.5C17.9996 12.1863 15.3133 9.5 11.9996 9.5ZM2.72321 4.5C2.53165 4.50034 2.41061 4.70755 2.50544 4.87402L6.00251 10.9951C6.97892 9.69725 8.36759 8.72803 9.97321 8.27832L7.8863 4.62598C7.8418 4.54828 7.75904 4.5001 7.6695 4.5H2.72321ZM16.3306 4.5C16.241 4.5 16.1584 4.54821 16.1138 4.62598L14.0259 8.27832C15.6313 8.72774 17.0191 9.69681 17.9957 10.9941L21.4937 4.87402C21.5889 4.7074 21.4688 4.50008 21.2769 4.5H16.3306Z"/>
              </svg>
              <span>Juara Turnamen</span>
            </span>
          </div>
          <p class="bracket-champion-status">${esc(bracket.championNote)}</p>
        </article>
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
      const aria = `Posisi ${b.rankLabel}, ${r.team.code} ${r.team.name}: ${r.points} poin klasemen`;
      return `<li class="bar-row" aria-label="${esc(aria)}">
        <div class="bar-meta">
          <span class="bar-rank">${esc(b.rankLabel)}</span>
          ${teamHtml(r.team)}
          <span class="bar-points">${r.points} poin</span>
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
    $('#main-panel-playoff').innerHTML = `
      <div class="playoff-header">
        <h2 class="section-title">Playoff Final</h2>
        <p class="section-note">Juara Grup A melawan Juara Grup B (BO3). Input skor final belum tersedia.</p>
      </div>
      ${playoffBracketHtml()}`;
  }

  function statusBadges(row, standing) {
    const badges = [];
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
      const leader = r.rank === 1 && r.status !== 'tie' && r.status !== 'unplayed';
      return `<tr class="${leader ? 'row-leader' : ''}">
        <td class="col-pos">${r.rank}${r.status === 'tie' || r.status === 'unplayed' ? '<span class="pos-shared" title="Posisi sama">=</span>' : ''}</td>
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
    const s = entry ? summarizeGames(entry.games) : null;

    const sideRow = (team, sideIndex) => {
      const isWinner = s && ((sideIndex === 0 && s.winner === 'home') || (sideIndex === 1 && s.winner === 'away'));
      const gameCells = s
        ? entry.games.map((g) => {
          const won = g[sideIndex] > g[1 - sideIndex];
          return `<span class="game-score ${won ? 'won' : ''}">${g[sideIndex]}</span>`;
        }).join('')
        : '';
      const total = s ? `<span class="games-total ${isWinner ? 'won' : ''}">${sideIndex === 0 ? s.homeGames : s.awayGames}</span>` : '';
      return `<div class="match-side ${isWinner ? 'is-winner' : ''}">${teamHtml(team)}<span class="match-scores">${gameCells}${total}</span></div>`;
    };

    const legacy = !s && state.legacy[match.id];
    const status = s
      ? `<span class="match-status done">Skor akhir ${s.homeGames}–${s.awayGames}</span>`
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

    return `<article class="match ${s ? 'is-done' : ''} ${legacy ? 'is-legacy' : ''}">
      <div class="match-meta"><span>Partai ${match.number}</span>${status}</div>
      ${sideRow(home, 0)}
      ${sideRow(away, 1)}
      ${legacyNote}
      <div class="match-actions">
        <button type="button" class="btn ${s ? 'btn-secondary' : 'btn-primary'} btn-small" data-action="edit-score" data-match="${match.id}">
          ${editIcon}<span>${buttonLabel}</span></button>
      </div>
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
    if (!liveScoresReady || !pendingRemoteMatches.size || remoteFlushPromise) return remoteFlushPromise;
    remoteFlushPromise = (async () => {
      while (liveScoresReady && pendingRemoteMatches.size) {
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
      setSyncStatus('live', 'Live · skor tersinkron ke semua perangkat');
    })().finally(() => {
      remoteFlushPromise = null;
      if (liveScoresReady && pendingRemoteMatches.size) flushPendingRemote();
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
      if (initial && !snapshot.initialized && Object.keys(state.results).length) {
        snapshot = await writeRemote('', {
          method: 'POST',
          body: JSON.stringify({ action: 'initialize', results: state.results }),
        });
      }
      const remoteResults = snapshot.results || {};
      const merged = Object.assign({}, remoteResults);
      pendingRemoteMatches.forEach((entry, matchId) => {
        if (entry) merged[matchId] = entry;
        else delete merged[matchId];
      });
      const changed = JSON.stringify(merged) !== JSON.stringify(state.results);
      state.results = merged;
      liveScoresReady = true;
      BT.storage.saveResults(state.results, state.legacy, state.unknown);
      setSyncStatus('live', 'Live · pembaruan skor otomatis untuk semua perangkat');
      if (changed) render();
      flushPendingRemote();
    } catch (_) {
      liveScoresReady = false;
      setSyncStatus('offline', 'Papan skor bersama tidak terhubung · skor lokal tetap tersimpan');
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

  teamForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const updates = {};
    let firstInvalid = null;
    TOURNAMENT.groups.forEach((group) => group.teams.forEach((team) => {
      const row = $(`[data-team-id="${team.id}"]`, teamForm);
      const inputsForTeam = $$(`[data-team="${team.id}"]`, row);
      const nameInput = inputsForTeam.find((input) => input.dataset.teamField === 'name');
      const playerInputs = [0, 1].map((i) => inputsForTeam.find((input) => input.dataset.teamField === `player-${i}`));
      playerInputs.forEach((input) => {
        input.setCustomValidity(input.value.trim() ? '' : 'Nama pemain wajib diisi.');
        if (!input.checkValidity() && !firstInvalid) firstInvalid = input;
      });
      const players = playerInputs.map((input) => input.value.trim());
      updates[team.id] = { name: nameInput.value.trim(), players };
    }));
    if (firstInvalid) { firstInvalid.reportValidity(); firstInvalid.focus(); return; }
    if (!BT.storage.saveTeams(updates)) {
      showStatus('Nama tim gagal disimpan. Periksa penyimpanan lokal browser.');
      return;
    }
    Object.keys(updates).forEach((id) => {
      const team = BT.data.getTeam(id);
      team.players = updates[id].players;
      team.name = updates[id].name || team.players.join(' & ');
    });
    if (typeof teamDialog.close === 'function') teamDialog.close();
    else teamDialog.removeAttribute('open');
    render();
    showStatus('Nama tim dan pemain berhasil diperbarui. Skor pertandingan tetap tersimpan.');
  });

  function readRawGames() {
    const games = [['', ''], ['', ''], ['', '']];
    inputs.forEach((input) => { games[+input.dataset.game][+input.dataset.side] = input.value; });
    return games;
  }

  function openScoreForm(matchId) {
    const match = BT.data.findMatch(matchId);
    if (!match) return;
    const group = BT.data.getGroup(match.groupId);
    const home = group.teamById[match.homeId];
    const away = group.teamById[match.awayId];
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
    $('#score-meta').textContent = `${group.name} · Ronde ${match.round} · Partai ${match.number}`;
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
    const match = BT.data.findMatch(state.editingMatchId);
    if (!match) return;
    const group = BT.data.getGroup(match.groupId);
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
      const winner = group.teamById[s.winner === 'home' ? match.homeId : match.awayId];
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
    const match = BT.data.findMatch(state.editingMatchId);
    const isEdit = !!state.results[match.id] || !!state.legacy[match.id];
    state.results[match.id] = { games: result.games, scoring: BT.scoring.RULES.id, updatedAt: new Date().toISOString() };
    delete state.legacy[match.id]; // hasil lama digantikan oleh skor 15×3 yang dikonfirmasi panitia
    persist();
    publishRemoteMatch(match.id);
    closeScoreForm();
    render();
    showStatus(`Hasil Partai ${match.number} ${BT.data.getGroup(match.groupId).name} ${isEdit ? 'diperbarui' : 'disimpan'}. Klasemen telah diperbarui.`);
  });

  $('#score-cancel').addEventListener('click', closeScoreForm);
  scoreDialog.addEventListener('cancel', () => { state.editingMatchId = null; });

  async function deleteResult(matchId, closeForm) {
    const match = BT.data.findMatch(matchId);
    if (!match) return;
    const group = BT.data.getGroup(match.groupId);
    const isLegacy = !state.results[matchId] && !!state.legacy[matchId];
    const ok = await confirmAction({
      title: isLegacy ? 'Hapus hasil lama?' : 'Hapus hasil pertandingan?',
      message: `${isLegacy ? 'Hasil lama' : 'Hasil'} ${group.teamById[match.homeId].name} vs ${group.teamById[match.awayId].name} akan dihapus dan pertandingan kembali berstatus “Belum dimainkan”.`,
      confirmLabel: isLegacy ? 'Hapus hasil lama' : 'Hapus hasil',
    });
    if (!ok) return;
    delete state.results[matchId];
    delete state.legacy[matchId];
    persist();
    removeRemoteMatch(matchId);
    if (closeForm) closeScoreForm();
    render();
    showStatus(`Hasil Partai ${match.number} ${group.name} dihapus. Klasemen telah diperbarui.`);
  }

  $('#score-delete').addEventListener('click', () => deleteResult(state.editingMatchId, true));

  // ---------- Event umum ----------
  document.addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-action="edit-score"]');
    if (editBtn) { openScoreForm(editBtn.dataset.match); return; }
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
