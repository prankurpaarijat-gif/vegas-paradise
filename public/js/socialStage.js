import {
  createCardEl,
  createChipRack,
  formatCompact,
  formatPP,
  launchFlyingChip,
  spawnWinConfetti,
} from '../games/shared/ui.js';

const BACC_SPOTS = [
  { id: 'pPair', title: 'P PAIR', odds: '11 : 1', color: '#e9d5ff' },
  { id: 'player', title: 'PLAYER', odds: '1 : 1', color: '#60a5fa' },
  { id: 'tie', title: 'TIE', odds: '8 : 1', color: '#4ade80' },
  { id: 'banker', title: 'BANKER', odds: '0.95 : 1', color: '#fb7185' },
  { id: 'bPair', title: 'B PAIR', odds: '11 : 1', color: '#fde68a' },
];

export function mountMultiplayerStage(container, host, initialRoom, { createTierCrestEl, onExit }) {
  let room = initialRoom;
  let pollTimer = null;
  let unmounted = false;
  let localBets = {};
  let localBjBet = 100;
  let lastDealSeq = room?.state?.lastDeal?.roundNumber || 0;
  let busy = false;

  const root = document.createElement('div');
  root.className = 'game-stage-inner mp-stage';
  container.textContent = '';
  container.appendChild(root);

  const playersBar = document.createElement('div');
  playersBar.className = 'mp-players-bar';

  const hostCard = document.createElement('div');
  hostCard.className = 'mp-player-pill';
  const vsBadge = document.createElement('div');
  vsBadge.className = 'mp-vs-pill';
  vsBadge.textContent = room.gameId === 'golden-baccarat' ? 'SHARED BACCARAT' : 'SHARED BLACKJACK';
  const guestCard = document.createElement('div');
  guestCard.className = 'mp-player-pill';
  playersBar.append(hostCard, vsBadge, guestCard);

  const body = document.createElement('div');
  body.className = 'mp-body';
  root.append(playersBar, body);

  function renderPlayersBar() {
    const drawSeat = (el, player, seatObj, seatKey) => {
      el.textContent = '';
      const isMe = room.viewerSeat === seatKey;
      const isTurn = room.gameId === 'royal-blackjack' && room.state?.phase === 'playing' && room.state?.turn === seatKey;
      el.className = `mp-player-pill${isMe ? ' is-me' : ''}${isTurn ? ' active-turn' : ''}`;
      el.appendChild(createTierCrestEl(player.vip.id, 34));
      const meta = document.createElement('div');
      meta.style.flex = '1';
      meta.innerHTML = `<div class="mp-p-name">${player.displayName}${isMe ? ' (You)' : ''}</div><div class="muted tabular" style="font-size:0.74rem;">${formatPP(player.balance)} · ${player.vip.name}</div>`;
      const tag = document.createElement('span');
      tag.className = 'mp-seat-tag';
      if (room.status === 'pending') {
        tag.textContent = seatKey === 'host' ? 'Host' : 'Invited';
      } else if (room.status === 'ended' || room.status === 'declined') {
        tag.textContent = room.endedBy === player.id ? 'Left' : 'Ended';
      } else if (isTurn) {
        tag.textContent = 'TURN';
        tag.classList.add('live');
      } else if (seatObj?.ready) {
        tag.textContent = 'READY';
        tag.classList.add('ready');
      } else {
        tag.textContent = seatKey === 'host' ? 'Seat 1' : 'Seat 2';
      }
      el.append(meta, tag);
    };
    drawSeat(hostCard, room.host, room.state?.hostSeat, 'host');
    drawSeat(guestCard, room.guest, room.state?.guestSeat, 'guest');
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  async function sendAction(payload) {
    if (busy || unmounted) return null;
    busy = true;
    try {
      const res = await host.request(`/api/multiplayer/room/${encodeURIComponent(room.id)}/action`, {
        method: 'POST',
        body: payload,
      });
      if (res.room) {
        room = res.room;
        renderRoom();
      }
      return res;
    } catch (err) {
      host.toast(err.message, true);
      return null;
    } finally {
      busy = false;
    }
  }

  function renderEndedState() {
    stopPolling();
    body.textContent = '';
    const endedCard = document.createElement('div');
    endedCard.className = 'stage-placeholder';
    const leaver =
      room.endedBy === room.host.id ? room.host.displayName : room.endedBy === room.guest.id ? room.guest.displayName : 'A player';
    const title =
      room.status === 'declined'
        ? `${leaver} Declined the Invitation`
        : room.endedReason === 'cancelled'
          ? 'Invitation Cancelled'
          : `${leaver} Left the Table`;
    endedCard.innerHTML = `<div class="stage-badge">MULTIPLAYER ENDED</div><h3>${title}</h3><p class="muted">When a friend leaves, the multiplayer session ends immediately.</p>`;
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn btn-gold';
    backBtn.textContent = '← Back to Friends';
    backBtn.addEventListener('click', () => onExit('friends'));
    endedCard.appendChild(backBtn);
    body.appendChild(endedCard);
  }

  function renderPendingState() {
    body.textContent = '';
    const box = document.createElement('div');
    box.className = 'stage-placeholder';
    const other = room.viewerSeat === 'host' ? room.guest : room.host;
    box.innerHTML = `<div class="stage-badge">INVITE SENT</div><div class="stage-spinner"></div><h3>Waiting for ${other.displayName} (@${other.username})</h3><p class="muted">As soon as your friend accepts from their Friends tab, the shared table will start automatically.</p>`;
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-outline';
    cancelBtn.textContent = 'Cancel Invite';
    cancelBtn.addEventListener('click', async () => {
      await host.request('/api/multiplayer/respond', {
        method: 'POST',
        body: { roomId: room.id, action: 'cancel' },
      }).catch(() => {});
      onExit('friends');
    });
    box.appendChild(cancelBtn);
    body.appendChild(box);
  }

  function renderBaccarat() {
    const st = room.state || {};
    const myKey = room.viewerSeat === 'host' ? 'hostSeat' : 'guestSeat';
    const otherKey = myKey === 'hostSeat' ? 'guestSeat' : 'hostSeat';
    const mySeat = st[myKey] || { bets: {}, ready: false };
    const otherSeat = st[otherKey] || { bets: {}, ready: false };
    const otherPlayer = room.viewerSeat === 'host' ? room.guest : room.host;

    body.textContent = '';

    const felt = document.createElement('div');
    felt.className = 'royal-felt-stage';

    const hands = document.createElement('div');
    hands.className = 'royal-hands-area';
    const deal = st.lastDeal;

    const pBox = document.createElement('div');
    pBox.className = 'royal-hand-box';
    pBox.innerHTML = `<div class="royal-hand-header">PLAYER <span class="royal-score-pill tabular">${deal ? deal.playerTotal : '-'}</span></div>`;
    const pRow = document.createElement('div');
    pRow.className = 'royal-cards-row';
    (deal?.playerCards || []).forEach((c, idx) => pRow.appendChild(createCardEl(c, { isThird: idx === 2, dealAnim: deal.roundNumber > lastDealSeq })));
    pBox.appendChild(pRow);

    const bBox = document.createElement('div');
    bBox.className = 'royal-hand-box';
    bBox.innerHTML = `<div class="royal-hand-header">BANKER <span class="royal-score-pill tabular">${deal ? deal.bankerTotal : '-'}</span></div>`;
    const bRow = document.createElement('div');
    bRow.className = 'royal-cards-row';
    (deal?.bankerCards || []).forEach((c, idx) => bRow.appendChild(createCardEl(c, { isThird: idx === 2, dealAnim: deal.roundNumber > lastDealSeq })));
    bBox.appendChild(bRow);
    hands.append(pBox, bBox);

    if (deal && deal.roundNumber > lastDealSeq) {
      lastDealSeq = deal.roundNumber;
      const myRes = room.viewerSeat === 'host' ? deal.hostResult : deal.guestResult;
      if (myRes?.payout > 0) {
        host.sound?.playWinFanfare();
        spawnWinConfetti(felt);
      }
    }

    const resultBar = document.createElement('div');
    resultBar.className = 'game-result-banner muted';
    if (st.phase === 'result' && deal) {
      const hR = deal.hostResult;
      const gR = deal.guestResult;
      resultBar.className = 'game-result-banner win';
      resultBar.textContent = `Outcome: ${deal.outcome.toUpperCase()} (${deal.playerTotal}-${deal.bankerTotal}) · ${room.host.displayName}: ${hR.net >= 0 ? '+' : ''}${formatPP(hR.net)} · ${room.guest.displayName}: ${gR.net >= 0 ? '+' : ''}${formatPP(gR.net)} — Place bets below for next round!`;
    } else if (mySeat.ready && !otherSeat.ready) {
      resultBar.textContent = `Your bets are locked! Waiting for ${otherPlayer.displayName} to lock bets...`;
    } else if (!mySeat.ready && otherSeat.ready) {
      resultBar.textContent = `${otherPlayer.displayName} is ready! Place your chips and click Lock Bets to deal.`;
    } else {
      resultBar.textContent = 'Both friends stack chips and click Lock Bets & Ready to deal together!';
    }

    const chipRack = createChipRack({ initialVal: 100, soundEngine: host.sound });

    const betGrid = document.createElement('div');
    betGrid.className = 'royal-bet-grid';
    const stakeTotal = () => Object.values(localBets).reduce((s, v) => s + v, 0);

    for (const sp of BACC_SPOTS) {
      const amt = mySeat.ready ? (mySeat.bets?.[sp.id] || 0) : (localBets[sp.id] || 0);
      const el = document.createElement('div');
      el.className = `royal-spot${st.phase === 'result' && deal?.outcome === sp.id ? ' win-glow' : ''}`;
      el.innerHTML = `<div><div class="royal-spot-title" style="color:${sp.color};">${sp.title}</div><div class="royal-spot-odds">${sp.odds}</div></div>`;
      const badge = document.createElement('div');
      badge.className = 'royal-spot-chips';
      if (amt > 0) {
        const lbl = document.createElement('span');
        lbl.className = 'tower-label';
        lbl.textContent = formatCompact(amt);
        badge.appendChild(lbl);
      }
      el.appendChild(badge);
      el.addEventListener('click', () => {
        if (mySeat.ready || busy) return;
        const val = chipRack.getValue();
        if (stakeTotal() + val > host.getBalance()) {
          host.toast('Insufficient active chips.', true);
          return;
        }
        localBets[sp.id] = (localBets[sp.id] || 0) + val;
        launchFlyingChip(chipRack.getActiveButton(), el, val, host.sound);
        renderBaccarat();
      });
      betGrid.appendChild(el);
    }

    felt.append(hands, betGrid);

    const controls = document.createElement('div');
    controls.className = 'royal-controls';

    const btnRow = document.createElement('div');
    btnRow.className = 'btn-row';

    const dblBtn = document.createElement('button');
    dblBtn.type = 'button';
    dblBtn.className = 'btn btn-outline';
    dblBtn.textContent = '2× Double';
    dblBtn.disabled = mySeat.ready || stakeTotal() <= 0;
    dblBtn.addEventListener('click', () => {
      if (mySeat.ready) return;
      if (stakeTotal() * 2 > host.getBalance()) {
        host.toast('Insufficient active chips to double.', true);
        return;
      }
      for (const k of Object.keys(localBets)) localBets[k] *= 2;
      host.sound?.playChipClack(true);
      renderBaccarat();
    });

    const clrBtn = document.createElement('button');
    clrBtn.type = 'button';
    clrBtn.className = 'btn btn-ghost';
    clrBtn.textContent = 'Clear';
    clrBtn.disabled = mySeat.ready || stakeTotal() === 0;
    clrBtn.addEventListener('click', () => {
      localBets = {};
      renderBaccarat();
    });

    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = `btn ${mySeat.ready ? 'btn-outline' : 'btn-gold btn-lg'}`;
    lockBtn.textContent = mySeat.ready ? 'Waiting for Partner (Unlock)' : `Lock Bets & Ready (${formatPP(stakeTotal())})`;
    lockBtn.disabled = busy || (!mySeat.ready && stakeTotal() < 10);
    lockBtn.addEventListener('click', async () => {
      if (mySeat.ready) {
        await sendAction({ type: 'place_bet', bets: localBets, ready: false });
      } else {
        const res = await sendAction({ type: 'place_bet', bets: localBets, ready: true });
        if (res?.room?.state?.phase === 'result') {
          localBets = {};
        }
      }
    });

    btnRow.append(dblBtn, clrBtn, lockBtn);
    controls.append(chipRack.el, btnRow);

    const roadmap = document.createElement('div');
    roadmap.className = 'royal-roadmap';
    roadmap.innerHTML = '<span class="royal-roadmap-label">SHARED ROAD:</span>';
    const beads = document.createElement('div');
    beads.className = 'royal-beads';
    (st.road || []).forEach((o) => {
      const b = document.createElement('div');
      b.className = `royal-bead ${o}`;
      b.textContent = o[0].toUpperCase();
      beads.appendChild(b);
    });
    roadmap.appendChild(beads);

    body.append(felt, resultBar, controls, roadmap);
  }

  function renderBlackjack() {
    const st = room.state || {};
    const myRole = room.viewerSeat;
    const mySeat = st[`${myRole}Seat`] || {};
    const otherRole = myRole === 'host' ? 'guest' : 'host';
    const otherPlayer = otherRole === 'host' ? room.host : room.guest;

    body.textContent = '';

    const felt = document.createElement('div');
    felt.className = 'royal-felt-stage';

    const dealerBox = document.createElement('div');
    dealerBox.className = 'royal-hand-box';
    const dScoreText = st.dealerScore ? `${st.dealerScore.total}${st.phase === 'settled' ? '' : '+'}` : '-';
    dealerBox.innerHTML = `<div class="royal-hand-header">SHARED DEALER <span class="royal-score-pill tabular">${dScoreText}</span></div>`;
    const dRow = document.createElement('div');
    dRow.className = 'royal-cards-row';
    (st.dealer || []).forEach((c) => dRow.appendChild(createCardEl(c, { dealAnim: false })));
    dealerBox.appendChild(dRow);

    const seatsArea = document.createElement('div');
    seatsArea.className = 'royal-hands-area';

    for (const [role, pObj] of [
      ['host', room.host],
      ['guest', room.guest],
    ]) {
      const seat = st[`${role}Seat`] || {};
      const box = document.createElement('div');
      box.className = `royal-hand-box mp-bj-seat${st.phase === 'playing' && st.turn === role ? ' active-turn' : ''}`;
      const scoreTxt = seat.score ? `${seat.score.total}${seat.score.isSoft ? 's' : ''}` : '-';
      box.innerHTML = `<div class="royal-hand-header">${pObj.displayName.toUpperCase()}${role === myRole ? ' (YOU)' : ''} <span class="royal-score-pill tabular">${scoreTxt}</span></div>`;
      const row = document.createElement('div');
      row.className = 'royal-cards-row';
      (seat.hand || []).forEach((c) => row.appendChild(createCardEl(c, { dealAnim: false })));
      box.appendChild(row);
      const sub = document.createElement('div');
      sub.className = 'muted tabular';
      sub.style.fontSize = '0.78rem';
      sub.style.marginTop = '6px';
      if (st.phase === 'settled' && seat.outcome) {
        const label = `${seat.outcome.toUpperCase()} (${seat.payout > 0 ? `+${formatPP(seat.payout)}` : '0 PP'}${seat.tierBuffApplied ? ` · ⚡${seat.tierMultiplier}x` : ''})`;
        sub.textContent = label;
        sub.style.color = seat.payout > seat.bet ? '#22ff88' : seat.payout === seat.bet ? '#fff0a8' : '#fda4af';
      } else {
        sub.textContent = seat.bet ? `Bet: ${formatPP(seat.bet)}${seat.ready ? ' · READY' : ''}` : 'Choosing wager...';
      }
      box.appendChild(sub);
      seatsArea.appendChild(box);
    }

    felt.append(dealerBox, seatsArea);

    const statusBanner = document.createElement('div');
    statusBanner.className = 'game-result-banner muted';
    if (st.phase === 'betting') {
      statusBanner.textContent = mySeat.ready
        ? `Bet ${formatPP(mySeat.bet)} locked! Waiting for ${otherPlayer.displayName} to lock bet...`
        : 'Pick your bet chip amount and click Lock Bet & Ready to deal with your friend!';
    } else if (st.phase === 'playing') {
      statusBanner.textContent =
        st.turn === myRole ? '★ YOUR TURN — Choose Hit, Stand, or Double!' : `Waiting for ${otherPlayer.displayName}'s move...`;
    } else {
      statusBanner.className = 'game-result-banner win';
      statusBanner.textContent = `Hand Settled! Click Next Hand when ready to bet again.`;
    }

    const controls = document.createElement('div');
    controls.className = 'game-controls-row';

    if (st.phase === 'betting') {
      const betWrap = document.createElement('div');
      betWrap.className = 'bet-controls-bar';
      betWrap.innerHTML = `<label>Your Wager (PP)</label>`;
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '10';
      input.max = '25000';
      input.step = '50';
      input.value = String(localBjBet);
      input.disabled = mySeat.ready;
      input.addEventListener('input', () => {
        localBjBet = Math.max(10, Number(input.value) || 100);
      });
      const chips = document.createElement('div');
      chips.className = 'quick-chips';
      for (const amt of [50, 100, 250, 500, 1000]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip-btn';
        b.textContent = formatCompact(amt);
        b.disabled = mySeat.ready;
        b.addEventListener('click', () => {
          localBjBet = amt;
          input.value = String(amt);
        });
        chips.appendChild(b);
      }
      betWrap.append(input, chips);

      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = `btn ${mySeat.ready ? 'btn-outline' : 'btn-gold btn-lg'}`;
      lockBtn.textContent = mySeat.ready ? 'Unlock Bet' : 'Lock Bet & Ready';
      lockBtn.addEventListener('click', () =>
        sendAction({ type: 'bet', bet: localBjBet, ready: !mySeat.ready })
      );
      controls.append(betWrap, lockBtn);
    } else if (st.phase === 'playing') {
      const btnRow = document.createElement('div');
      btnRow.className = 'btn-row';
      const isMyTurn = st.turn === myRole;
      for (const [act, lbl, cls] of [
        ['hit', 'Hit', 'btn-gold'],
        ['stand', 'Stand', 'btn-outline'],
        ['double', 'Double Down', 'btn-ghost'],
      ]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn ${cls}`;
        btn.textContent = lbl;
        btn.disabled = busy || !isMyTurn || (act === 'double' && !mySeat.canDouble);
        btn.addEventListener('click', () => sendAction({ type: act }));
        btnRow.appendChild(btn);
      }
      controls.appendChild(btnRow);
    } else {
      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'btn btn-gold btn-lg';
      nextBtn.textContent = 'Play Next Hand';
      nextBtn.addEventListener('click', () => sendAction({ type: 'next_round' }));
      controls.appendChild(nextBtn);
    }

    body.append(felt, statusBanner, controls);
  }

  function renderRoom() {
    if (unmounted) return;
    renderPlayersBar();
    if (room.status === 'ended' || room.status === 'declined') {
      renderEndedState();
      return;
    }
    if (room.status === 'pending') {
      renderPendingState();
      return;
    }
    if (room.gameId === 'golden-baccarat') renderBaccarat();
    else renderBlackjack();
  }

  async function pollLoop() {
    if (unmounted || room.status === 'ended' || room.status === 'declined') return;
    try {
      const res = await host.request(`/api/multiplayer/room/${encodeURIComponent(room.id)}`, { method: 'GET' });
      if (res.room && !unmounted) {
        const prevUpdated = room.updatedAt;
        room = res.room;
        if (room.updatedAt !== prevUpdated || room.status === 'ended') {
          renderRoom();
        }
      }
    } catch {
      // Ignore transient poll glitches
    }
    if (!unmounted && room.status !== 'ended' && room.status !== 'declined') {
      pollTimer = setTimeout(pollLoop, 850);
    }
  }

  renderRoom();
  pollTimer = setTimeout(pollLoop, 850);

  return {
    getRoom: () => room,
    cleanup: () => {
      unmounted = true;
      stopPolling();
    },
  };
}

export function mountSpectatorStage(container, host, friendSummary, { createTierCrestEl, getGameName, onExit }) {
  let session = null;
  let player = friendSummary;
  let pollTimer = null;
  let unmounted = false;

  const root = document.createElement('div');
  root.className = 'game-stage-inner';
  container.textContent = '';
  container.appendChild(root);

  const headCard = document.createElement('div');
  headCard.className = 'mp-players-bar';
  const stageArea = document.createElement('div');
  stageArea.className = 'spectate-stage-body';
  root.append(headCard, stageArea);

  function renderHeader() {
    headCard.textContent = '';
    const left = document.createElement('div');
    left.className = 'mp-player-pill is-me';
    left.appendChild(createTierCrestEl(player.vip.id, 38));
    const info = document.createElement('div');
    info.innerHTML = `<div class="mp-p-name">Spectating ${player.displayName} (@${player.username})</div><div class="muted tabular" style="font-size:0.78rem;">${formatPP(player.balance)} · ${player.vip.name}${player.tierBuffActive ? ` · ⚡ ${player.vip.dailyMultiplier}x Buff ON` : ''}</div>`;
    const liveTag = document.createElement('span');
    liveTag.className = `mp-seat-tag${session?.status === 'playing' ? ' live' : ''}`;
    liveTag.textContent = session?.status === 'playing' ? `LIVE: ${getGameName(session.gameId)}` : 'IDLE';
    left.append(info, liveTag);
    headCard.appendChild(left);
  }

  function renderFeed() {
    renderHeader();
    stageArea.textContent = '';

    if (!session || session.status !== 'playing' || !session.gameId) {
      const idle = document.createElement('div');
      idle.className = 'stage-placeholder';
      idle.innerHTML = `<div class="stage-badge">SPECTATOR FEED</div><h3>${player.displayName} is browsing the Lounge</h3><p class="muted">Keep this screen open — as soon as they enter Slots, Mines, Crash, Roulette, or any solo game, you’ll see their moves live.</p>`;
      stageArea.appendChild(idle);
      return;
    }

    const st = session.liveState || {};
    const gId = session.gameId;
    const card = document.createElement('div');
    card.className = 'glass-card spectate-card';
    card.innerHTML = `<div class="card-kicker">WATCHING LIVE · ${getGameName(gId).toUpperCase()}</div>`;

    if (st.status === 'ready') {
      card.innerHTML += `<h3>${player.displayName} just opened ${getGameName(gId)}</h3><p class="muted">Waiting for their first spin/round...</p>`;
    } else if (gId === 'velvet-slots' && Array.isArray(st.grid)) {
      const reels = document.createElement('div');
      reels.className = 'spectate-slots-grid';
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 5; c++) {
          const cell = document.createElement('div');
          cell.className = 'spectate-slot-cell';
          cell.textContent = st.grid[c]?.[r]?.label || '★';
          reels.appendChild(cell);
        }
      }
      card.append(reels);
      const p = document.createElement('div');
      p.className = `game-result-banner ${st.payout > 0 ? 'win' : 'muted'}`;
      p.textContent = `Bet ${formatPP(st.bet)} · Multiplier ${st.multiplier || 0}x · Won ${formatPP(st.payout || 0)}`;
      card.appendChild(p);
    } else if ((gId === 'royal-blackjack' || gId === 'golden-baccarat') && (st.round || st.playerCards)) {
      const hands = document.createElement('div');
      hands.className = 'royal-hands-area';
      if (gId === 'royal-blackjack') {
        const rd = st.round;
        const dBox = document.createElement('div');
        dBox.className = 'royal-hand-box';
        dBox.innerHTML = `<div class="royal-hand-header">DEALER <span class="royal-score-pill">${rd.dealerScore?.total ?? '-'}</span></div>`;
        const dRow = document.createElement('div');
        dRow.className = 'royal-cards-row';
        (rd.dealer || []).forEach((c) => dRow.appendChild(createCardEl(c, { dealAnim: false })));
        dBox.appendChild(dRow);

        const pBox = document.createElement('div');
        pBox.className = 'royal-hand-box';
        pBox.innerHTML = `<div class="royal-hand-header">${player.displayName.toUpperCase()} <span class="royal-score-pill">${rd.playerScore?.total ?? '-'}</span></div>`;
        const pRow = document.createElement('div');
        pRow.className = 'royal-cards-row';
        (rd.player || []).forEach((c) => pRow.appendChild(createCardEl(c, { dealAnim: false })));
        pBox.appendChild(pRow);
        hands.append(dBox, pBox);
        card.appendChild(hands);
        const ban = document.createElement('div');
        ban.className = `game-result-banner ${rd.payout > 0 ? 'win' : 'muted'}`;
        ban.textContent = rd.settled ? `Outcome: ${(rd.outcome || '').toUpperCase()} · Payout ${formatPP(rd.payout || 0)}` : `Active Bet: ${formatPP(rd.bet)}`;
        card.appendChild(ban);
      } else {
        const pBox = document.createElement('div');
        pBox.className = 'royal-hand-box';
        pBox.innerHTML = `<div class="royal-hand-header">PLAYER <span class="royal-score-pill">${st.playerTotal}</span></div>`;
        const pRow = document.createElement('div');
        pRow.className = 'royal-cards-row';
        (st.playerCards || []).forEach((c, i) => pRow.appendChild(createCardEl(c, { isThird: i === 2, dealAnim: false })));
        pBox.appendChild(pRow);

        const bBox = document.createElement('div');
        bBox.className = 'royal-hand-box';
        bBox.innerHTML = `<div class="royal-hand-header">BANKER <span class="royal-score-pill">${st.bankerTotal}</span></div>`;
        const bRow = document.createElement('div');
        bRow.className = 'royal-cards-row';
        (st.bankerCards || []).forEach((c, i) => bRow.appendChild(createCardEl(c, { isThird: i === 2, dealAnim: false })));
        bBox.appendChild(bRow);
        hands.append(pBox, bBox);
        card.appendChild(hands);
        const ban = document.createElement('div');
        ban.className = `game-result-banner ${st.payout > 0 ? 'win' : 'muted'}`;
        ban.textContent = `${String(st.outcome || '').toUpperCase()} · Stake ${formatPP(st.totalStake || 0)} · Return ${formatPP(st.payout || 0)}`;
        card.appendChild(ban);
      }
    } else if (gId === 'paradise-mines' && st.round) {
      const rd = st.round;
      const mGrid = document.createElement('div');
      mGrid.className = 'mines-grid';
      const rev = new Set(rd.revealed || []);
      const bombs = new Set(rd.minePositions || []);
      for (let i = 0; i < 25; i++) {
        const tile = document.createElement('div');
        tile.className = `mine-tile${rev.has(i) ? ' gem' : bombs.has(i) ? ' bomb' : ''}`;
        tile.style.display = 'grid';
        tile.style.placeItems = 'center';
        tile.textContent = rev.has(i) ? '💎' : bombs.has(i) ? '💣' : '·';
        mGrid.appendChild(tile);
      }
      card.appendChild(mGrid);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${rd.status === 'busted' ? 'loss' : 'win'}`;
      ban.textContent = `Mines (${rd.mines}) · Bet ${formatPP(rd.bet)} · ${rd.multiplier.toFixed(2)}x · Status: ${rd.status.toUpperCase()}${rd.payout ? ` (+${formatPP(rd.payout)})` : ''}`;
      card.appendChild(ban);
    } else if (gId === 'diamond-keno' && Array.isArray(st.drawn)) {
      const board = document.createElement('div');
      board.className = 'keno-board';
      const picks = new Set(st.picks || []);
      const drawn = new Set(st.drawn || []);
      for (let n = 1; n <= 40; n++) {
        const c = document.createElement('div');
        const hit = picks.has(n) && drawn.has(n);
        c.className = `keno-cell${hit ? ' hit' : drawn.has(n) ? ' drawn' : picks.has(n) ? ' picked' : ''}`;
        c.textContent = String(n);
        board.appendChild(c);
      }
      card.appendChild(board);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${st.payout > 0 ? 'win' : 'muted'}`;
      ban.textContent = `Matched ${(st.hits || []).length}/${(st.picks || []).length} (${st.multiplier}x) · Won ${formatPP(st.payout || 0)}`;
      card.appendChild(ban);
    } else if (gId === 'paradise-hilo' && st.round) {
      const rd = st.round;
      const row = document.createElement('div');
      row.className = 'royal-cards-row';
      row.appendChild(createCardEl(rd.currentCard, { dealAnim: false }));
      card.appendChild(row);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${rd.status === 'lost' ? 'loss' : 'win'}`;
      ban.textContent = `Multiplier: ${rd.multiplier.toFixed(2)}x · Potential/Payout: ${formatPP(rd.payout || rd.potentialPayout || 0)} · Status: ${rd.status.toUpperCase()}`;
      card.appendChild(ban);
    } else if (gId === 'emerald-roulette') {
      const pill = document.createElement('div');
      pill.className = `roul-hist-bead ${st.color || 'green'}`;
      pill.style.width = '72px';
      pill.style.height = '72px';
      pill.style.fontSize = '1.8rem';
      pill.style.margin = '0 auto';
      pill.textContent = String(st.pocket ?? '?');
      card.appendChild(pill);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${st.payout > 0 ? 'win' : 'muted'}`;
      ban.textContent = `Pocket ${st.pocket} (${String(st.color || '').toUpperCase()}) · Stake ${formatPP(st.totalStake || 0)} · Return ${formatPP(st.payout || 0)}`;
      card.appendChild(ban);
    } else if (gId === 'skyline-crash' && st.round) {
      const rd = st.round;
      const big = document.createElement('div');
      big.className = `crash-multiplier tabular ${rd.status === 'crashed' ? 'crashed' : rd.status === 'cashed_out' ? 'won' : 'flying'}`;
      big.style.textAlign = 'center';
      big.textContent = `${Number(rd.multiplier || rd.crashPoint || 1).toFixed(2)}x`;
      card.appendChild(big);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${rd.status === 'crashed' ? 'loss' : 'win'}`;
      ban.textContent = `Status: ${rd.status.toUpperCase()} · Bet ${formatPP(rd.bet)} · Payout ${formatPP(rd.payout || 0)}`;
      card.appendChild(ban);
    } else if (gId === 'fortune-wheel') {
      const big = document.createElement('div');
      big.className = 'pack-amount tabular gold-text';
      big.style.textAlign = 'center';
      big.textContent = `${st.label || `${st.multiplier || 0}x`}`;
      card.appendChild(big);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${st.payout > 0 ? 'win' : 'muted'}`;
      ban.textContent = `${String(st.mode || 'classic').toUpperCase()} Wheel · Bet ${formatPP(st.bet || 0)} · Won ${formatPP(st.payout || 0)}`;
      card.appendChild(ban);
    } else if (gId === 'vegas-craps') {
      const big = document.createElement('div');
      big.className = 'pack-amount tabular gold-text';
      big.style.textAlign = 'center';
      big.textContent = `🎲 ${st.dice?.[0] ?? '-'} + ${st.dice?.[1] ?? '-'} = ${st.sum ?? '-'}`;
      card.appendChild(big);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${st.payout > 0 ? 'win' : 'muted'}`;
      ban.textContent = `Point: ${st.point || 'OFF'} · Returned ${formatPP(st.payout || 0)}`;
      card.appendChild(ban);
    } else if (gId === 'neon-plinko') {
      const big = document.createElement('div');
      big.className = 'pack-amount tabular gold-text';
      big.style.textAlign = 'center';
      big.textContent = `${st.multiplier || 0}x Bucket`;
      card.appendChild(big);
      const ban = document.createElement('div');
      ban.className = `game-result-banner ${st.payout > 0 ? 'win' : 'muted'}`;
      ban.textContent = `${String(st.risk || 'medium').toUpperCase()} Risk · Bet ${formatPP(st.bet || 0)} · Won ${formatPP(st.payout || 0)}`;
      card.appendChild(ban);
    } else {
      card.innerHTML += `<p class="muted">Playing ${getGameName(gId)}...</p>`;
    }

    stageArea.appendChild(card);
  }

  async function pollFeed() {
    if (unmounted) return;
    try {
      const res = await host.request(`/api/spectate/${encodeURIComponent(player.id)}`, { method: 'GET' });
      if (!unmounted && res.ok) {
        if (res.player) player = res.player;
        session = res.session;
        renderFeed();
      }
    } catch {
      // ignore transient error
    }
    if (!unmounted) {
      pollTimer = setTimeout(pollFeed, 950);
    }
  }

  renderFeed();
  pollFeed();

  return () => {
    unmounted = true;
    if (pollTimer) clearTimeout(pollTimer);
  };
}
