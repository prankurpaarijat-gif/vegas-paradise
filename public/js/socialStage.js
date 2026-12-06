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

const SEAT_COLORS = ['#f5c542', '#38bdf8'];

function chipColorForAmount(amt) {
  if (amt >= 5000) return '#18181b';
  if (amt >= 1000) return '#d97706';
  if (amt >= 500) return '#9333ea';
  if (amt >= 100) return '#16a34a';
  if (amt >= 50) return '#dc2626';
  return '#2563eb';
}

function createCoinTowerEl(amount, seatIndex, playerTag = '') {
  const seatColor = SEAT_COLORS[seatIndex % SEAT_COLORS.length];
  const discColor = chipColorForAmount(amount);
  const discCount = amount >= 5000 ? 5 : amount >= 1000 ? 4 : amount >= 500 ? 3 : amount >= 100 ? 2 : 1;

  const tower = document.createElement('div');
  tower.className = 'chip-tower';

  const stack = document.createElement('div');
  stack.className = 'disc-stack';
  for (let d = 0; d < discCount; d++) {
    const disc = document.createElement('div');
    disc.className = 'mini-disc';
    disc.style.bottom = `${d * 4}px`;
    disc.style.background = discColor;
    disc.style.borderColor = amount >= 5000 ? '#f5c542' : 'rgba(255, 255, 255, 0.88)';
    stack.appendChild(disc);
  }

  const lbl = document.createElement('span');
  lbl.className = 'tower-label';
  lbl.style.background = seatColor;
  lbl.style.color = '#090612';
  lbl.textContent = playerTag ? `${playerTag} ${formatCompact(amount)}` : formatCompact(amount);

  tower.append(stack, lbl);
  return tower;
}

function baccaratCardVal(rank) {
  if (rank === 'A') return 1;
  if (['10', 'J', 'Q', 'K'].includes(rank)) return 0;
  return parseInt(rank, 10);
}

export function mountMultiplayerStage(container, host, initialRoom, { createTierCrestEl, onExit }) {
  let room = initialRoom;
  let pollTimer = null;
  let dealTimers = [];
  let unmounted = false;
  let syncQueue = Promise.resolve();
  let busy = false;
  let dealingAnim = false;

  // Optimistic local bets so clicking chips updates 3D coin towers at 0ms while syncing in background
  let myDraftBaccBets = { ...(room?.state?.[`${room.viewerSeat}Seat`]?.bets || {}) };
  let myDraftBjBet = Number(room?.state?.[`${room.viewerSeat}Seat`]?.bet || 0);
  let lastAnimatedDealSeq = room?.state?.lastDeal?.roundNumber || 0;
  let lastBjPhase = room?.state?.phase || 'betting';

  const root = document.createElement('div');
  root.className = 'game-stage-inner mp-stage';
  container.textContent = '';
  container.appendChild(root);

  const seatsBar = document.createElement('div');
  seatsBar.className = 'mp-players-bar';
  const hostCard = document.createElement('div');
  const guestCard = document.createElement('div');
  seatsBar.append(hostCard, guestCard);

  const body = document.createElement('div');
  body.className = 'mp-body';
  root.append(seatsBar, body);

  // Persistent interactive elements (so chip rack & flying chips don't jitter across polls!)
  const sharedChipRack = createChipRack({ initialVal: 100, soundEngine: host.sound });

  function clearTimers() {
    dealTimers.forEach((id) => clearTimeout(id));
    dealTimers = [];
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function seatTag(player) {
    return (player.displayName || player.username || 'P').slice(0, 3).toUpperCase();
  }

  function renderSeatsBar() {
    const drawSeat = (el, player, seatObj, seatKey, seatIndex) => {
      el.textContent = '';
      const isMe = room.viewerSeat === seatKey;
      const isTurn = room.gameId === 'royal-blackjack' && room.state?.phase === 'playing' && room.state?.turn === seatKey;
      const color = SEAT_COLORS[seatIndex];
      el.className = `mp-player-pill${isMe ? ' is-me' : ''}${isTurn ? ' active-turn' : ''}`;
      el.style.borderLeft = `4px solid ${color}`;

      el.appendChild(createTierCrestEl(player.vip.id, 36));
      const meta = document.createElement('div');
      meta.style.flex = '1';
      meta.style.minWidth = '0';
      const liveBal = isMe ? host.getBalance() : player.balance;
      meta.innerHTML = `<div class="mp-p-name">${player.displayName}${isMe ? ' (You)' : ''}</div><div class="muted tabular" style="font-size:0.75rem;">${formatPP(liveBal)} · ${player.vip.name}</div>`;

      const tag = document.createElement('span');
      tag.className = 'mp-seat-tag';
      if (room.status === 'pending') {
        tag.textContent = seatKey === 'host' ? 'Host' : 'Invited';
      } else if (room.status === 'ended' || room.status === 'declined') {
        tag.textContent = room.endedBy === player.id ? 'Left' : 'Ended';
      } else if (dealingAnim) {
        tag.textContent = 'DEALING';
      } else if (isTurn) {
        tag.textContent = 'YOUR TURN';
        tag.classList.add('live');
      } else if (seatObj?.ready) {
        tag.textContent = 'READY ✓';
        tag.classList.add('ready');
      } else {
        tag.textContent = 'BETTING';
      }
      el.append(meta, tag);
    };
    drawSeat(hostCard, room.host, room.state?.hostSeat, 'host', 0);
    drawSeat(guestCard, room.guest, room.state?.guestSeat, 'guest', 1);
  }

  function queueAction(payload, { quiet = false } = {}) {
    syncQueue = syncQueue.then(async () => {
      if (unmounted || room.status !== 'active') return null;
      try {
        const res = await host.request(`/api/multiplayer/room/${encodeURIComponent(room.id)}/action`, {
          method: 'POST',
          body: payload,
        });
        if (res.room && !unmounted) {
          applyServerRoom(res.room);
        }
        return res;
      } catch (err) {
        if (!quiet) host.toast(err.message, true);
        return null;
      }
    });
    return syncQueue;
  }

  function applyServerRoom(nextRoom) {
    const prevDeal = room?.state?.lastDeal?.roundNumber || 0;
    const nextDeal = nextRoom?.state?.lastDeal?.roundNumber || 0;
    const prevPhase = room?.state?.phase;
    room = nextRoom;

    const mySeatKey = `${room.viewerSeat}Seat`;
    const serverMySeat = room.state?.[mySeatKey] || {};

    if (room.gameId === 'golden-baccarat') {
      if (nextDeal > prevDeal && nextDeal > lastAnimatedDealSeq) {
        lastAnimatedDealSeq = nextDeal;
        myDraftBaccBets = {};
        renderSeatsBar();
        animateBaccaratDeal(room.state.lastDeal);
        return;
      }
      if (serverMySeat.ready) {
        myDraftBaccBets = { ...(serverMySeat.bets || {}) };
      }
    } else if (room.gameId === 'royal-blackjack') {
      if (prevPhase === 'settled' && room.state?.phase === 'betting') {
        myDraftBjBet = 0;
      } else if (serverMySeat.ready || room.state?.phase !== 'betting') {
        myDraftBjBet = Number(serverMySeat.bet || 0);
      }
      lastBjPhase = room.state?.phase || 'betting';
    }

    renderRoom();
  }

  function renderEndedState() {
    stopPolling();
    clearTimers();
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
    endedCard.innerHTML = `<div class="stage-badge">MULTIPLAYER ENDED</div><h3>${title}</h3><p class="muted">When one player leaves, the multiplayer table closes immediately.</p>`;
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
    box.innerHTML = `<div class="stage-badge">INVITE PENDING</div><div class="stage-spinner"></div><h3>Waiting for ${other.displayName} (@${other.username})</h3><p class="muted">The table launches automatically as soon as your friend accepts.</p>`;
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-outline';
    cancelBtn.textContent = 'Cancel Invite';
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      await host
        .request('/api/multiplayer/respond', {
          method: 'POST',
          body: { roomId: room.id, action: 'cancel' },
        })
        .catch(() => {});
      onExit('friends');
    });
    box.appendChild(cancelBtn);
    body.appendChild(box);
  }

  // =========================================================================
  // MULTIPLAYER BACCARAT (Exact baccarat-coop coin towers & sync)
  // =========================================================================
  let baccRefs = null;

  function ensureBaccaratDom() {
    if (baccRefs) return baccRefs;
    body.textContent = '';

    const felt = document.createElement('div');
    felt.className = 'royal-felt-stage';

    const hands = document.createElement('div');
    hands.className = 'royal-hands-area';

    const pBox = document.createElement('div');
    pBox.className = 'royal-hand-box';
    const pScore = document.createElement('span');
    pScore.className = 'royal-score-pill tabular';
    pScore.textContent = '-';
    const pHdr = document.createElement('div');
    pHdr.className = 'royal-hand-header';
    pHdr.append('PLAYER ', pScore);
    const pRow = document.createElement('div');
    pRow.className = 'royal-cards-row';
    pBox.append(pHdr, pRow);

    const bBox = document.createElement('div');
    bBox.className = 'royal-hand-box';
    const bScore = document.createElement('span');
    bScore.className = 'royal-score-pill tabular';
    bScore.textContent = '-';
    const bHdr = document.createElement('div');
    bHdr.className = 'royal-hand-header';
    bHdr.append('BANKER ', bScore);
    const bRow = document.createElement('div');
    bRow.className = 'royal-cards-row';
    bBox.append(bHdr, bRow);

    const banner = document.createElement('div');
    banner.className = 'royal-banner hidden';
    const bannerTitle = document.createElement('h4');
    const bannerSub = document.createElement('p');
    banner.append(bannerTitle, bannerSub);

    hands.append(pBox, bBox, banner);

    const betGrid = document.createElement('div');
    betGrid.className = 'royal-bet-grid';
    const spotEls = {};
    const spotChipZones = {};
    for (const sp of BACC_SPOTS) {
      const el = document.createElement('div');
      el.className = 'royal-spot';
      el.innerHTML = `<div><div class="royal-spot-title" style="color:${sp.color};">${sp.title}</div><div class="royal-spot-odds">${sp.odds}</div></div>`;
      const chipsZone = document.createElement('div');
      chipsZone.className = 'royal-spot-chips';
      el.appendChild(chipsZone);
      el.addEventListener('click', () => handleBaccaratPlaceChip(sp.id, el));
      spotEls[sp.id] = el;
      spotChipZones[sp.id] = chipsZone;
      betGrid.appendChild(el);
    }

    felt.append(hands, betGrid);

    const controls = document.createElement('div');
    controls.className = 'royal-controls';
    const btnRow = document.createElement('div');
    btnRow.className = 'btn-row';

    const rebetBtn = document.createElement('button');
    rebetBtn.type = 'button';
    rebetBtn.className = 'btn btn-outline';
    rebetBtn.textContent = 'Rebet (R)';
    rebetBtn.addEventListener('click', handleBaccaratRebet);

    const dblBtn = document.createElement('button');
    dblBtn.type = 'button';
    dblBtn.className = 'btn btn-outline';
    dblBtn.textContent = '2× Double (D)';
    dblBtn.addEventListener('click', handleBaccaratDouble);

    const clrBtn = document.createElement('button');
    clrBtn.type = 'button';
    clrBtn.className = 'btn btn-ghost';
    clrBtn.textContent = 'Clear (C)';
    clrBtn.addEventListener('click', handleBaccaratClear);

    const readyBtn = document.createElement('button');
    readyBtn.type = 'button';
    readyBtn.className = 'btn btn-gold btn-lg';
    readyBtn.textContent = 'READY / DEAL (Enter)';
    readyBtn.addEventListener('click', handleBaccaratReady);

    btnRow.append(rebetBtn, dblBtn, clrBtn, readyBtn);
    controls.append(sharedChipRack.el, btnRow);

    const roadmap = document.createElement('div');
    roadmap.className = 'royal-roadmap';
    roadmap.innerHTML = '<span class="royal-roadmap-label">SHARED ROAD:</span>';
    const beads = document.createElement('div');
    beads.className = 'royal-beads';
    roadmap.appendChild(beads);

    body.append(felt, controls, roadmap);
    baccRefs = { felt, pScore, pRow, bScore, bRow, banner, bannerTitle, bannerSub, spotEls, spotChipZones, rebetBtn, dblBtn, clrBtn, readyBtn, beads };
    return baccRefs;
  }

  function baccStake(betsObj) {
    return Object.values(betsObj || {}).reduce((s, v) => s + Number(v || 0), 0);
  }

  function handleBaccaratPlaceChip(spotId, spotEl) {
    if (dealingAnim || room.status !== 'active') return;
    const myKey = `${room.viewerSeat}Seat`;
    if (room.state?.[myKey]?.ready) return;

    const val = sharedChipRack.getValue();
    if (baccStake(myDraftBaccBets) + val > host.getBalance()) {
      host.toast('Insufficient active chips for that coin.', true);
      return;
    }
    if (baccStake(myDraftBaccBets) + val > 25000) {
      host.toast('Max table stake reached (25,000 PP).', true);
      return;
    }
    myDraftBaccBets[spotId] = (myDraftBaccBets[spotId] || 0) + val;
    launchFlyingChip(sharedChipRack.getActiveButton(), spotEl, val, host.sound);
    renderBaccarat();
    queueAction({ type: 'sync_bets', bets: myDraftBaccBets, ready: false }, { quiet: true });
  }

  function handleBaccaratRebet() {
    if (dealingAnim || room.status !== 'active') return;
    const myKey = `${room.viewerSeat}Seat`;
    const seat = room.state?.[myKey];
    if (seat?.ready || !seat?.lastBets) return;
    const needed = baccStake(seat.lastBets);
    if (needed <= 0) return;
    if (needed > host.getBalance()) {
      host.toast('Insufficient active chips to rebet.', true);
      return;
    }
    myDraftBaccBets = { ...seat.lastBets };
    host.sound?.playChipClack(true);
    renderBaccarat();
    queueAction({ type: 'sync_bets', bets: myDraftBaccBets, ready: false }, { quiet: true });
  }

  function handleBaccaratDouble() {
    if (dealingAnim || room.status !== 'active') return;
    const myKey = `${room.viewerSeat}Seat`;
    if (room.state?.[myKey]?.ready) return;
    const stake = baccStake(myDraftBaccBets);
    if (stake <= 0) return;
    if (stake * 2 > host.getBalance()) {
      host.toast('Insufficient active chips to double bet.', true);
      return;
    }
    if (stake * 2 > 25000) {
      host.toast('Doubled stake exceeds max table bet (25,000 PP).', true);
      return;
    }
    for (const k of Object.keys(myDraftBaccBets)) myDraftBaccBets[k] *= 2;
    host.sound?.playChipClack(true);
    renderBaccarat();
    queueAction({ type: 'sync_bets', bets: myDraftBaccBets, ready: false }, { quiet: true });
  }

  function handleBaccaratClear() {
    if (dealingAnim || room.status !== 'active') return;
    const myKey = `${room.viewerSeat}Seat`;
    if (room.state?.[myKey]?.ready) return;
    myDraftBaccBets = {};
    host.sound?.playChipClack(false);
    renderBaccarat();
    queueAction({ type: 'sync_bets', bets: {}, ready: false }, { quiet: true });
  }

  async function handleBaccaratReady() {
    if (dealingAnim || busy || room.status !== 'active') return;
    const myKey = `${room.viewerSeat}Seat`;
    const isReady = Boolean(room.state?.[myKey]?.ready);
    if (!isReady && baccStake(myDraftBaccBets) < 10) {
      host.toast('Tap the felt spots to stack coins first!', true);
      return;
    }
    busy = true;
    try {
      await queueAction({ type: 'place_bet', bets: myDraftBaccBets, ready: !isReady });
    } finally {
      busy = false;
    }
  }

  function animateBaccaratDeal(deal) {
    dealingAnim = true;
    clearTimers();
    const ui = ensureBaccaratDom();
    ui.pRow.textContent = '';
    ui.bRow.textContent = '';
    ui.pScore.textContent = '0';
    ui.bScore.textContent = '0';
    ui.banner.classList.add('hidden');
    Object.values(ui.spotEls).forEach((el) => el.classList.remove('win-glow'));
    renderBaccarat();

    const steps = [
      { side: 'p', card: deal.playerCards[0], third: false },
      { side: 'b', card: deal.bankerCards[0], third: false },
      { side: 'p', card: deal.playerCards[1], third: false },
      { side: 'b', card: deal.bankerCards[1], third: false },
    ];
    if (deal.playerCards[2]) steps.push({ side: 'p', card: deal.playerCards[2], third: true });
    if (deal.bankerCards[2]) steps.push({ side: 'b', card: deal.bankerCards[2], third: true });

    let pSum = 0;
    let bSum = 0;
    steps.forEach((step, idx) => {
      dealTimers.push(
        setTimeout(() => {
          host.sound?.playCardSound();
          if (step.side === 'p') {
            ui.pRow.appendChild(createCardEl(step.card, { isThird: step.third }));
            pSum = (pSum + baccaratCardVal(step.card.rank)) % 10;
            ui.pScore.textContent = String(pSum);
          } else {
            ui.bRow.appendChild(createCardEl(step.card, { isThird: step.third }));
            bSum = (bSum + baccaratCardVal(step.card.rank)) % 10;
            ui.bScore.textContent = String(bSum);
          }
        }, idx * 200)
      );
    });

    dealTimers.push(
      setTimeout(() => {
        ui.spotEls[deal.outcome]?.classList.add('win-glow');
        if (deal.playerPair) ui.spotEls.pPair?.classList.add('win-glow');
        if (deal.bankerPair) ui.spotEls.bPair?.classList.add('win-glow');

        const titleMap = { player: 'PLAYER WINS', banker: 'BANKER WINS', tie: 'TIE GAME' };
        ui.bannerTitle.textContent = `${deal.natural ? '★ NATURAL • ' : '★ '}${titleMap[deal.outcome]} ★`;

        const myRes = room.viewerSeat === 'host' ? deal.hostResult : deal.guestResult;
        if (myRes?.net > 0) {
          const buff = myRes.tierBuffApplied ? ` · ⚡${myRes.tierMultiplier}x BUFF` : '';
          ui.bannerSub.style.color = '#22ff88';
          ui.bannerSub.textContent = `JACKPOT! +${formatPP(myRes.net)}${buff}`;
          host.sound?.playWinFanfare();
          spawnWinConfetti(ui.felt);
        } else if (myRes?.net === 0) {
          ui.bannerSub.style.color = '#fff0a8';
          ui.bannerSub.textContent = 'Push — Coins Returned';
          host.sound?.playChipClack(false);
        } else {
          ui.bannerSub.style.color = '#ff6b8b';
          ui.bannerSub.textContent = `-${formatPP(Math.abs(myRes?.net || 0))}`;
        }
        ui.banner.classList.remove('hidden');

        dealingAnim = false;
        renderBaccarat();
      }, steps.length * 200 + 160)
    );
  }

  function renderBaccarat() {
    const ui = ensureBaccaratDom();
    const st = room.state || {};
    const myKey = `${room.viewerSeat}Seat`;
    const otherKey = myKey === 'hostSeat' ? 'guestSeat' : 'hostSeat';
    const mySeat = st[myKey] || { bets: {}, lastBets: null, ready: false };
    const otherSeat = st[otherKey] || { bets: {}, ready: false };

    const myShownBets = mySeat.ready ? mySeat.bets || {} : myDraftBaccBets;
    const hostBets = room.viewerSeat === 'host' ? myShownBets : otherSeat.bets || {};
    const guestBets = room.viewerSeat === 'guest' ? myShownBets : otherSeat.bets || {};

    // Render BOTH players' 3D Stacked Coin Towers side-by-side inside EVERY spot!
    for (const sp of BACC_SPOTS) {
      const zone = ui.spotChipZones[sp.id];
      zone.textContent = '';
      const hAmt = Number(hostBets[sp.id] || 0);
      const gAmt = Number(guestBets[sp.id] || 0);
      if (hAmt > 0) zone.appendChild(createCoinTowerEl(hAmt, 0, seatTag(room.host)));
      if (gAmt > 0) zone.appendChild(createCoinTowerEl(gAmt, 1, seatTag(room.guest)));
    }

    const myTotal = baccStake(myShownBets);
    ui.rebetBtn.disabled = dealingAnim || mySeat.ready || !mySeat.lastBets;
    ui.dblBtn.disabled = dealingAnim || mySeat.ready || myTotal <= 0;
    ui.clrBtn.disabled = dealingAnim || mySeat.ready || myTotal === 0;

    if (dealingAnim) {
      ui.readyBtn.disabled = true;
      ui.readyBtn.textContent = 'DEALING...';
    } else if (mySeat.ready) {
      ui.readyBtn.disabled = false;
      ui.readyBtn.className = 'btn btn-outline btn-lg';
      ui.readyBtn.textContent = 'WAITING PARTNER... (Unready)';
    } else {
      ui.readyBtn.disabled = myTotal < 10;
      ui.readyBtn.className = 'btn btn-gold btn-lg';
      ui.readyBtn.textContent = 'READY / DEAL (Enter)';
    }

    // Sync road beads
    ui.beads.textContent = '';
    (st.road || []).forEach((o) => {
      const bead = document.createElement('div');
      bead.className = `royal-bead ${o}`;
      bead.textContent = o[0].toUpperCase();
      ui.beads.appendChild(bead);
    });
  }

  // =========================================================================
  // MULTIPLAYER BLACKJACK (3D Coin Betting Circles + Co-op Ready + Turn Flow)
  // =========================================================================
  let bjRefs = null;

  function ensureBlackjackDom() {
    if (bjRefs) return bjRefs;
    body.textContent = '';

    const felt = document.createElement('div');
    felt.className = 'royal-felt-stage';

    const dealerWrap = document.createElement('div');
    dealerWrap.className = 'royal-hands-area bj-dealer-top';
    const dBox = document.createElement('div');
    dBox.className = 'royal-hand-box';
    const dScore = document.createElement('span');
    dScore.className = 'royal-score-pill tabular';
    dScore.textContent = '-';
    const dHdr = document.createElement('div');
    dHdr.className = 'royal-hand-header';
    dHdr.append('SHARED DEALER ', dScore);
    const dRow = document.createElement('div');
    dRow.className = 'royal-cards-row';
    dBox.append(dHdr, dRow);

    const banner = document.createElement('div');
    banner.className = 'royal-banner hidden';
    const bannerTitle = document.createElement('h4');
    const bannerSub = document.createElement('p');
    banner.append(bannerTitle, bannerSub);
    dealerWrap.append(dBox, banner);

    const seatsArea = document.createElement('div');
    seatsArea.className = 'royal-hands-area';

    const buildBjSeatEl = (seatIndex) => {
      const box = document.createElement('div');
      box.className = 'royal-hand-box mp-bj-seat';
      const score = document.createElement('span');
      score.className = 'royal-score-pill tabular';
      score.textContent = '-';
      const hdr = document.createElement('div');
      hdr.className = 'royal-hand-header';
      const cards = document.createElement('div');
      cards.className = 'royal-cards-row';

      const circle = document.createElement('div');
      circle.className = 'bj-coin-circle';
      circle.style.borderColor = SEAT_COLORS[seatIndex];
      const circleHint = document.createElement('span');
      circleHint.className = 'bj-circle-hint';
      const circleCoins = document.createElement('div');
      circleCoins.className = 'royal-spot-chips';
      circle.append(circleCoins, circleHint);

      const outcomeLbl = document.createElement('div');
      outcomeLbl.className = 'bj-seat-outcome';

      box.append(hdr, cards, circle, outcomeLbl);
      return { box, hdr, score, cards, circle, circleHint, circleCoins, outcomeLbl };
    };

    const hostBj = buildBjSeatEl(0);
    const guestBj = buildBjSeatEl(1);
    seatsArea.append(hostBj.box, guestBj.box);
    felt.append(dealerWrap, seatsArea);

    const controls = document.createElement('div');
    controls.className = 'royal-controls';

    const betActions = document.createElement('div');
    betActions.className = 'btn-row';
    const rebetBtn = document.createElement('button');
    rebetBtn.type = 'button';
    rebetBtn.className = 'btn btn-outline';
    rebetBtn.textContent = 'Rebet (R)';
    rebetBtn.addEventListener('click', handleBjRebet);

    const dblBetBtn = document.createElement('button');
    dblBetBtn.type = 'button';
    dblBetBtn.className = 'btn btn-outline';
    dblBetBtn.textContent = '2× Double (D)';
    dblBetBtn.addEventListener('click', handleBjDoubleBet);

    const clrBtn = document.createElement('button');
    clrBtn.type = 'button';
    clrBtn.className = 'btn btn-ghost';
    clrBtn.textContent = 'Clear (C)';
    clrBtn.addEventListener('click', handleBjClearBet);

    const readyBtn = document.createElement('button');
    readyBtn.type = 'button';
    readyBtn.className = 'btn btn-gold btn-lg';
    readyBtn.textContent = 'READY / DEAL (Enter)';
    readyBtn.addEventListener('click', handleBjReady);
    betActions.append(rebetBtn, dblBetBtn, clrBtn, readyBtn);

    const playActions = document.createElement('div');
    playActions.className = 'btn-row hidden';
    const hitBtn = document.createElement('button');
    hitBtn.type = 'button';
    hitBtn.className = 'btn btn-gold btn-lg';
    hitBtn.textContent = 'Hit';
    hitBtn.addEventListener('click', () => queueAction({ type: 'hit' }));

    const standBtn = document.createElement('button');
    standBtn.type = 'button';
    standBtn.className = 'btn btn-outline btn-lg';
    standBtn.textContent = 'Stand';
    standBtn.addEventListener('click', () => queueAction({ type: 'stand' }));

    const doubleDownBtn = document.createElement('button');
    doubleDownBtn.type = 'button';
    doubleDownBtn.className = 'btn btn-ghost';
    doubleDownBtn.textContent = 'Double Down';
    doubleDownBtn.addEventListener('click', () => queueAction({ type: 'double' }));

    const nextHandBtn = document.createElement('button');
    nextHandBtn.type = 'button';
    nextHandBtn.className = 'btn btn-gold btn-lg hidden';
    nextHandBtn.textContent = 'Place Next Hand Bets';
    nextHandBtn.addEventListener('click', async () => {
      myDraftBjBet = 0;
      await queueAction({ type: 'next_round' });
    });

    playActions.append(hitBtn, standBtn, doubleDownBtn);
    controls.append(sharedChipRack.el, betActions, playActions, nextHandBtn);

    const mySeatUi = room.viewerSeat === 'host' ? hostBj : guestBj;
    mySeatUi.circle.addEventListener('click', () => handleBjAddCoin(mySeatUi.circle));
    mySeatUi.circle.classList.add('clickable');

    body.append(felt, controls);
    bjRefs = {
      felt,
      dScore,
      dRow,
      banner,
      bannerTitle,
      bannerSub,
      hostBj,
      guestBj,
      betActions,
      rebetBtn,
      dblBetBtn,
      clrBtn,
      readyBtn,
      playActions,
      hitBtn,
      standBtn,
      doubleDownBtn,
      nextHandBtn,
    };
    return bjRefs;
  }

  function handleBjAddCoin(circleEl) {
    if (room.status !== 'active') return;
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (mySeat.ready) return;

    const val = sharedChipRack.getValue();
    if (myDraftBjBet + val > host.getBalance()) {
      host.toast('Insufficient active chips.', true);
      return;
    }
    if (myDraftBjBet + val > 25000) {
      host.toast('Max bet is 25,000 PP.', true);
      return;
    }
    myDraftBjBet += val;
    launchFlyingChip(sharedChipRack.getActiveButton(), circleEl, val, host.sound);
    renderBlackjack();
    queueAction({ type: 'sync_bet', bet: myDraftBjBet, ready: false }, { quiet: true });
  }

  function handleBjRebet() {
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (mySeat.ready || !mySeat.lastBet) return;
    if (mySeat.lastBet > host.getBalance()) {
      host.toast('Insufficient active chips to rebet.', true);
      return;
    }
    myDraftBjBet = mySeat.lastBet;
    host.sound?.playChipClack(true);
    renderBlackjack();
    queueAction({ type: 'sync_bet', bet: myDraftBjBet, ready: false }, { quiet: true });
  }

  function handleBjDoubleBet() {
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (mySeat.ready || myDraftBjBet <= 0) return;
    if (myDraftBjBet * 2 > host.getBalance()) {
      host.toast('Insufficient active chips to double.', true);
      return;
    }
    if (myDraftBjBet * 2 > 25000) {
      host.toast('Max bet is 25,000 PP.', true);
      return;
    }
    myDraftBjBet *= 2;
    host.sound?.playChipClack(true);
    renderBlackjack();
    queueAction({ type: 'sync_bet', bet: myDraftBjBet, ready: false }, { quiet: true });
  }

  function handleBjClearBet() {
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (mySeat.ready) return;
    myDraftBjBet = 0;
    host.sound?.playChipClack(false);
    renderBlackjack();
    queueAction({ type: 'sync_bet', bet: 0, ready: false }, { quiet: true });
  }

  async function handleBjReady() {
    if (busy || room.status !== 'active') return;
    const mySeat = room.state?.[`${room.viewerSeat}Seat`] || {};
    const isReady = Boolean(mySeat.ready);
    if (!isReady && myDraftBjBet < 10) {
      host.toast('Tap your Betting Circle below your seat to stack coins first!', true);
      return;
    }
    busy = true;
    try {
      await queueAction({ type: 'bet', bet: myDraftBjBet, ready: !isReady });
    } finally {
      busy = false;
    }
  }

  function renderBlackjack() {
    const ui = ensureBlackjackDom();
    const st = room.state || {};
    const phase = st.phase || 'betting';

    ui.dScore.textContent = st.dealerScore ? `${st.dealerScore.total}${phase === 'settled' ? '' : '+'}` : '-';
    ui.dRow.textContent = '';
    (st.dealer || []).forEach((c) => ui.dRow.appendChild(createCardEl(c, { dealAnim: false })));

    for (const [role, pObj, seatUi, seatIdx] of [
      ['host', room.host, ui.hostBj, 0],
      ['guest', room.guest, ui.guestBj, 1],
    ]) {
      const serverSeat = st[`${role}Seat`] || {};
      const isMe = room.viewerSeat === role;
      const isTurn = phase === 'playing' && st.turn === role;
      seatUi.box.className = `royal-hand-box mp-bj-seat${isTurn ? ' active-turn' : ''}`;

      seatUi.hdr.textContent = '';
      seatUi.hdr.append(`${pObj.displayName.toUpperCase()}${isMe ? ' (YOU)' : ''} `, seatUi.score);
      seatUi.score.textContent = serverSeat.score ? `${serverSeat.score.total}${serverSeat.score.isSoft ? 's' : ''}` : '-';

      seatUi.cards.textContent = '';
      (serverSeat.hand || []).forEach((c) => seatUi.cards.appendChild(createCardEl(c, { dealAnim: false })));

      const shownBet = isMe && phase === 'betting' && !serverSeat.ready ? myDraftBjBet : Number(serverSeat.bet || 0);
      seatUi.circleCoins.textContent = '';
      if (shownBet > 0) {
        seatUi.circleCoins.appendChild(createCoinTowerEl(shownBet, seatIdx, seatTag(pObj)));
        seatUi.circleHint.textContent = isMe && phase === 'betting' && !serverSeat.ready ? 'Tap to +coin' : '';
      } else {
        seatUi.circleHint.textContent = isMe && phase === 'betting' ? 'TAP TO BET' : 'No Coins';
      }

      seatUi.outcomeLbl.textContent = '';
      if (phase === 'settled' && serverSeat.outcome) {
        const buff = serverSeat.tierBuffApplied ? ` ⚡${serverSeat.tierMultiplier}x` : '';
        seatUi.outcomeLbl.textContent =
          serverSeat.payout > 0 ? `${serverSeat.outcome.toUpperCase()} +${formatPP(serverSeat.payout)}${buff}` : serverSeat.outcome.toUpperCase();
        seatUi.outcomeLbl.style.color =
          serverSeat.payout > serverSeat.bet ? '#22ff88' : serverSeat.payout === serverSeat.bet ? '#fff0a8' : '#fda4af';
      }
    }

    if (phase === 'settled') {
      const mySeat = st[`${room.viewerSeat}Seat`] || {};
      ui.banner.classList.remove('hidden');
      ui.bannerTitle.textContent = '★ HAND SETTLED ★';
      ui.bannerSub.style.color = mySeat.payout > mySeat.bet ? '#22ff88' : mySeat.payout === mySeat.bet ? '#fff0a8' : '#ff6b8b';
      ui.bannerSub.textContent =
        mySeat.payout > mySeat.bet
          ? `WON ${formatPP(mySeat.payout)}!`
          : mySeat.payout === mySeat.bet
            ? 'Push — Coins Returned'
            : `${(mySeat.outcome || 'HOUSE WINS').toUpperCase()}`;
    } else {
      ui.banner.classList.add('hidden');
    }

    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    const showBetControls = phase === 'betting';
    const showPlayControls = phase === 'playing';
    const showSettledNext = phase === 'settled';

    sharedChipRack.el.classList.toggle('hidden', !showBetControls);
    ui.betActions.classList.toggle('hidden', !showBetControls);
    ui.playActions.classList.toggle('hidden', !showPlayControls);
    ui.nextHandBtn.classList.toggle('hidden', !showSettledNext);

    if (showBetControls) {
      ui.rebetBtn.disabled = mySeat.ready || !mySeat.lastBet;
      ui.dblBetBtn.disabled = mySeat.ready || myDraftBjBet <= 0;
      ui.clrBtn.disabled = mySeat.ready || myDraftBjBet === 0;
      if (mySeat.ready) {
        ui.readyBtn.disabled = false;
        ui.readyBtn.className = 'btn btn-outline btn-lg';
        ui.readyBtn.textContent = 'WAITING PARTNER... (Unready)';
      } else {
        ui.readyBtn.disabled = myDraftBjBet < 10;
        ui.readyBtn.className = 'btn btn-gold btn-lg';
        ui.readyBtn.textContent = 'READY / DEAL (Enter)';
      }
    } else if (showPlayControls) {
      const isMyTurn = st.turn === room.viewerSeat;
      ui.hitBtn.disabled = !isMyTurn;
      ui.standBtn.disabled = !isMyTurn;
      ui.doubleDownBtn.disabled = !isMyTurn || !mySeat.canDouble;
    }
  }

  function renderRoom() {
    if (unmounted) return;
    renderSeatsBar();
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

  const onKeyDown = (e) => {
    if (unmounted || room.status !== 'active' || dealingAnim) return;
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.code === 'Enter') {
      if (room.gameId === 'golden-baccarat' && !baccRefs?.readyBtn.disabled) {
        e.preventDefault();
        handleBaccaratReady();
      } else if (room.gameId === 'royal-blackjack' && room.state?.phase === 'betting' && !bjRefs?.readyBtn.disabled) {
        e.preventDefault();
        handleBjReady();
      } else if (room.gameId === 'royal-blackjack' && room.state?.phase === 'settled') {
        e.preventDefault();
        bjRefs?.nextHandBtn.click();
      }
    } else if (e.key === 'r' || e.key === 'R') {
      if (room.gameId === 'golden-baccarat') handleBaccaratRebet();
      else handleBjRebet();
    } else if (e.key === 'd' || e.key === 'D') {
      if (room.gameId === 'golden-baccarat') handleBaccaratDouble();
      else handleBjDoubleBet();
    } else if (e.key === 'c' || e.key === 'C') {
      if (room.gameId === 'golden-baccarat') handleBaccaratClear();
      else handleBjClearBet();
    } else if (['1', '2', '3', '4', '5', '6'].includes(e.key)) {
      sharedChipRack.selectByIndex(parseInt(e.key, 10) - 1);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  async function pollLoop() {
    if (unmounted || room.status === 'ended' || room.status === 'declined') return;
    try {
      const res = await host.request(`/api/multiplayer/room/${encodeURIComponent(room.id)}`, { method: 'GET' });
      if (res.room && !unmounted) {
        const changed = res.room.updatedAt !== room.updatedAt || res.room.status !== room.status;
        if (changed) {
          applyServerRoom(res.room);
        }
      }
    } catch {
      // ignore transient error
    }
    if (!unmounted && room.status !== 'ended' && room.status !== 'declined') {
      pollTimer = setTimeout(pollLoop, 650);
    }
  }

  renderRoom();
  pollTimer = setTimeout(pollLoop, 650);

  return {
    getRoom: () => room,
    cleanup: () => {
      unmounted = true;
      stopPolling();
      clearTimers();
      window.removeEventListener('keydown', onKeyDown);
    },
  };
}

export function mountSpectatorStage(container, host, friendSummary, { createTierCrestEl, getGameName }) {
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
      idle.innerHTML = `<div class="stage-badge">SPECTATOR FEED</div><h3>${player.displayName} is browsing the Lounge</h3><p class="muted">As soon as they enter Slots, Mines, Crash, Roulette, or any solo game, you’ll see their moves live.</p>`;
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
