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
const SPEED_MS = { slow: 620, normal: 280, fast: 120 };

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
  if (!rank) return 0;
  if (rank === 'A') return 1;
  if (['10', 'J', 'Q', 'K'].includes(rank)) return 0;
  return parseInt(rank, 10) || 0;
}

export function mountMultiplayerStage(container, host, initialRoom, { createTierCrestEl, realtime = null, onExit }) {
  let room = initialRoom;
  let pollTimer = null;
  let dealTimers = [];
  let unmounted = false;
  let actionBusy = false;
  let dealingAnim = false;
  let bjAnimating = false;

  let myDraftBaccBets = { ...(room?.state?.[`${room.viewerSeat}Seat`]?.bets || {}) };
  let myDraftBjBet = Number(room?.state?.[`${room.viewerSeat}Seat`]?.bet || 0);
  let optimisticMyReady = null; // null | boolean
  let lastAnimatedDealSeq = room?.state?.lastDeal?.roundNumber || 0;
  let baccAnimEpoch = 0;
  let baccLastRoundKey = '';
  let pendingSnapshot = null;
  let actionsInFlight = 0;
  let refreshingSnapshot = false;
  let betDirty = false;
  let betSyncTimer = null;
  let betSyncEpoch = 0;
  let betSyncInFlight = false;

  // Direct Supabase Realtime Broadcast WebSocket for <50ms peer sync
  let rtSocket = null;
  let rtHeartbeat = null;
  let rtReconnect = null;
  let rtReady = false;
  let rtRef = 1;
  const rtTopic = `realtime:vp-mp-${room.id}`;

  // Blackjack progressive animation tracking
  let bjAnimEpoch = 0;
  let bjLastPhase = room?.state?.phase || 'betting';
  let bjAnimatedRound = room?.state?.phase !== 'betting' ? (room?.state?.roundNumber || 1) : 0;
  let bjSettledRoundSeen = room?.state?.phase === 'settled' ? (room?.state?.roundNumber || 1) : 0;
  let bjPrevDealerHidden = (room?.state?.phase || 'betting') !== 'settled';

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

  const sharedChipRack = createChipRack({ initialVal: 100, soundEngine: host.sound });

  function clearTimers() {
    baccAnimEpoch += 1;
    bjAnimEpoch += 1;
    dealTimers.forEach((id) => clearTimeout(id));
    dealTimers = [];
  }

  function sendRealtime(event, payload) {
    if (!rtSocket || rtSocket.readyState !== 1 || !rtReady) return;
    try {
      rtSocket.send(
        JSON.stringify({
          topic: rtTopic,
          event: 'broadcast',
          payload: { type: 'broadcast', event, payload },
          ref: String(rtRef++),
        })
      );
    } catch {
      // ignore transient ws error
    }
  }

  function closeRealtime() {
    rtReady = false;
    if (rtHeartbeat) {
      clearInterval(rtHeartbeat);
      rtHeartbeat = null;
    }
    if (rtReconnect) {
      clearTimeout(rtReconnect);
      rtReconnect = null;
    }
    if (rtSocket) {
      try {
        rtSocket.onclose = null;
        rtSocket.onmessage = null;
        rtSocket.onerror = null;
        rtSocket.close();
      } catch {
        // ignore
      }
      rtSocket = null;
    }
  }

  function connectRealtime() {
    if (unmounted || !realtime?.url || !realtime?.anonKey || typeof WebSocket === 'undefined') return;
    closeRealtime();
    try {
      const wsUrl =
        realtime.url.replace(/^http/i, 'ws').replace(/\/+$/, '') +
        `/realtime/v1/websocket?apikey=${encodeURIComponent(realtime.anonKey)}&vsn=1.0.0`;
      const ws = new WebSocket(wsUrl);
      rtSocket = ws;

      ws.onopen = () => {
        if (unmounted || rtSocket !== ws) return;
        ws.send(
          JSON.stringify({
            topic: rtTopic,
            event: 'phx_join',
            payload: { config: { broadcast: { self: false, ack: false } } },
            ref: String(rtRef++),
          })
        );
        rtHeartbeat = setInterval(() => {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(rtRef++) }));
          }
        }, 25000);
      };

      ws.onmessage = (evt) => {
        if (unmounted || rtSocket !== ws) return;
        try {
          const msg = JSON.parse(evt.data);
          if (msg.topic === rtTopic && msg.event === 'phx_reply' && msg.payload?.status === 'ok') {
            rtReady = true;
            if (room.status === 'active' && Number(room.state?.seq || 0) <= 1) {
              sendRealtime('room_state', { room });
            }
            return;
          }
          if (msg.topic === rtTopic && msg.event === 'broadcast') {
            const ev = msg.payload?.event;
            const data = msg.payload?.payload;
            if (!data) return;
            if (ev === 'draft_bets' && data.seat && data.seat !== room.viewerSeat) {
              const targetKey = `${data.seat}Seat`;
              if (!room.state) room.state = {};
              if (room.gameId === 'golden-baccarat') {
                if (room.state.phase === 'result') room.state.phase = 'betting';
                room.state[targetKey] = {
                  ...(room.state[targetKey] || {}),
                  bets: data.bets || {},
                  ready: Boolean(data.ready),
                };
              } else if (room.gameId === 'royal-blackjack') {
                if (room.state.phase === 'betting' || room.state.phase === 'settled') {
                  room.state[targetKey] = {
                    ...(room.state[targetKey] || {}),
                    bet: Number(data.bet || 0),
                    ready: Boolean(data.ready),
                  };
                }
              }
              renderRoom();
            } else if (ev === 'room_state' && data.room) {
              const syncedRoom = {
                ...data.room,
                viewerSeat: room.viewerSeat,
              };
              if (actionsInFlight === 0 && isRoomNewer(syncedRoom, room)) {
                applyServerRoom(syncedRoom);
              }
            }
          }
        } catch {
          // ignore malformed broadcast packet
        }
      };

      ws.onclose = () => {
        rtReady = false;
        if (rtHeartbeat) {
          clearInterval(rtHeartbeat);
          rtHeartbeat = null;
        }
        if (!unmounted && room.status !== 'ended' && room.status !== 'declined') {
          rtReconnect = setTimeout(connectRealtime, 2000);
        }
      };
    } catch {
      rtReady = false;
    }
  }

  function cancelBetSync() {
    betSyncEpoch += 1;
    if (betSyncTimer) {
      clearTimeout(betSyncTimer);
      betSyncTimer = null;
    }
  }

  function broadcastMyDraft(extraReady = null) {
    const myKey = `${room.viewerSeat}Seat`;
    const isReady = extraReady !== null ? extraReady : optimisticMyReady !== null ? optimisticMyReady : Boolean(room.state?.[myKey]?.ready);
    if (room.gameId === 'golden-baccarat') {
      sendRealtime('draft_bets', { seat: room.viewerSeat, bets: myDraftBaccBets, ready: isReady });
    } else {
      sendRealtime('draft_bets', { seat: room.viewerSeat, bet: myDraftBjBet, ready: isReady });
    }
  }

  function scheduleBetSync(buildPayload) {
    betDirty = true;
    broadcastMyDraft(false);
    cancelBetSync();
    const mySyncEpoch = betSyncEpoch;
    const delayMs = rtReady ? 220 : 120;
    betSyncTimer = setTimeout(async () => {
      betSyncTimer = null;
      if (unmounted || room.status !== 'active' || mySyncEpoch !== betSyncEpoch) return;
      if (betSyncInFlight || actionsInFlight > 0) {
        scheduleBetSync(buildPayload);
        return;
      }
      betSyncInFlight = true;
      actionsInFlight += 1;
      try {
        const res = await host._apiFetch(`/api/multiplayer/room/${encodeURIComponent(room.id)}/action`, {
          method: 'POST',
          body: buildPayload(),
        });
        if (!unmounted && mySyncEpoch === betSyncEpoch) {
          betDirty = false;
          if (res.room) applyServerRoom(res.room);
        }
      } catch {
        // ignore transient background bet sync errors
      } finally {
        betSyncInFlight = false;
        actionsInFlight = Math.max(0, actionsInFlight - 1);
      }
    }, delayMs);
  }

  function isRoomNewer(nextRoom, curRoom) {
    if (!nextRoom) return false;
    if (!curRoom) return true;
    if (nextRoom.status !== curRoom.status) return true;
    const nSeq = Number(nextRoom.state?.seq || 0);
    const cSeq = Number(curRoom.state?.seq || 0);
    if (nSeq !== cSeq) return nSeq > cSeq;
    const nTs = Date.parse(nextRoom.updatedAt || '') || 0;
    const cTs = Date.parse(curRoom.updatedAt || '') || 0;
    return nTs > cTs;
  }

  function maybeSyncBalanceFromRoom() {
    if (dealingAnim) return;
    const myServerBal = room?.[room.viewerSeat]?.balance;
    if (typeof myServerBal !== 'number') return;
    if (myServerBal !== host.getBalance() && !refreshingSnapshot) {
      refreshingSnapshot = true;
      host
        ._apiFetch('/api/state', { method: 'GET' })
        .then((res) => {
          if (unmounted) return;
          const snap = res?.snapshot || (res?.profile ? res : null);
          if (snap) host.applySnapshot(snap);
        })
        .catch(() => {})
        .finally(() => {
          refreshingSnapshot = false;
        });
    }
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
      const isMe = room.viewerSeat === seatKey;
      const isTurn =
        room.gameId === 'royal-blackjack' && room.state?.phase === 'playing' && room.state?.turn === seatKey;
      const effectiveReady = isMe && optimisticMyReady !== null ? optimisticMyReady : Boolean(seatObj?.ready);

      const st = room.state || {};
      let tagText = 'BETTING';
      let tagClass = '';
      if (room.status === 'pending') {
        tagText = seatKey === 'host' ? 'Host' : 'Invited';
      } else if (room.status === 'ended' || room.status === 'declined') {
        tagText = room.endedBy === player.id ? 'Left' : 'Ended';
      } else if (dealingAnim || bjAnimating) {
        tagText = 'DEALING';
      } else if (room.gameId === 'royal-blackjack' && (st.phase === 'playing' || st.phase === 'settled')) {
        if (seatObj?.outcome === 'bust' || seatObj?.score?.total > 21) {
          tagText = 'BUSTED';
          tagClass = 'bust';
        } else if (seatObj?.outcome === 'blackjack') {
          tagText = 'BLACKJACK';
          tagClass = 'ready';
        } else if (seatObj?.outcome === '21' || seatObj?.score?.total === 21) {
          tagText = '21!';
          tagClass = 'ready';
        } else if (st.phase === 'settled' && seatObj?.outcome) {
          tagText = seatObj.outcome.replace('_', ' ').toUpperCase();
          if (seatObj.outcome === 'win') tagClass = 'ready';
        } else if (seatObj?.done) {
          tagText = 'STOOD';
          tagClass = 'ready';
        } else if (isTurn) {
          tagText = 'YOUR TURN';
          tagClass = 'live';
        } else {
          tagText = 'WAITING';
        }
      } else if (isTurn) {
        tagText = 'YOUR TURN';
        tagClass = 'live';
      } else if (effectiveReady) {
        tagText = 'READY ✓';
        tagClass = 'ready';
      }

      const liveBal = typeof player.balance === 'number' ? player.balance : isMe ? host.getBalance() : 0;
      const renderKey = `${player.id}:${player.vip.id}:${liveBal}:${isMe ? 1 : 0}:${isTurn ? 1 : 0}:${tagText}:${tagClass}`;
      if (el.dataset.renderKey === renderKey) return;
      el.dataset.renderKey = renderKey;

      el.textContent = '';
      const color = SEAT_COLORS[seatIndex];
      el.className = `mp-player-pill${isMe ? ' is-me' : ''}${isTurn ? ' active-turn' : ''}`;
      el.style.borderLeft = `4px solid ${color}`;

      el.appendChild(createTierCrestEl(player.vip.id, 36));
      const meta = document.createElement('div');
      meta.style.flex = '1';
      meta.style.minWidth = '0';
      meta.innerHTML = `<div class="mp-p-name">${player.displayName}${isMe ? ' (You)' : ''}</div><div class="muted tabular" style="font-size:0.75rem;">${formatPP(liveBal)} · ${player.vip.name}</div>`;

      const tag = document.createElement('span');
      tag.className = `mp-seat-tag${tagClass ? ` ${tagClass}` : ''}`;
      tag.textContent = tagText;
      el.append(meta, tag);
    };
    drawSeat(hostCard, room.host, room.state?.hostSeat, 'host', 0);
    drawSeat(guestCard, room.guest, room.state?.guestSeat, 'guest', 1);
  }

  async function sendAction(payload, { quiet = false, holdSnapshot = false } = {}) {
    if (unmounted || room.status !== 'active') return null;
    cancelBetSync();
    betDirty = false;
    actionsInFlight += 1;
    try {
      const res = await host._apiFetch(`/api/multiplayer/room/${encodeURIComponent(room.id)}/action`, {
        method: 'POST',
        body: payload,
      });
      if (res.snapshot) {
        if (holdSnapshot) pendingSnapshot = res.snapshot;
        else host.applySnapshot(res.snapshot);
      }
      if (res.room && !unmounted) {
        optimisticMyReady = null;
        sendRealtime('room_state', { room: res.room });
        applyServerRoom(res.room, { force: true });
      }
      return res;
    } catch (err) {
      optimisticMyReady = null;
      if (!quiet) host.toast(err.message, true);
      if (!unmounted) renderRoom();
      return null;
    } finally {
      actionsInFlight = Math.max(0, actionsInFlight - 1);
    }
  }

  function flushPendingSnapshot() {
    if (pendingSnapshot) {
      const s = pendingSnapshot;
      pendingSnapshot = null;
      host.applySnapshot(s);
    }
    maybeSyncBalanceFromRoom();
  }

  function applyServerRoom(nextRoom, { force = false } = {}) {
    if (!force && !isRoomNewer(nextRoom, room)) {
      return;
    }
    const prevDealSeq = room?.state?.lastDeal?.roundNumber || 0;
    const nextDealSeq = nextRoom?.state?.lastDeal?.roundNumber || 0;
    const prevPhase = room?.state?.phase;
    room = nextRoom;

    const mySeatKey = `${room.viewerSeat}Seat`;
    const serverMySeat = room.state?.[mySeatKey] || {};

    if (room.gameId === 'golden-baccarat') {
      if (nextDealSeq > prevDealSeq && nextDealSeq > lastAnimatedDealSeq) {
        lastAnimatedDealSeq = nextDealSeq;
        betDirty = false;
        cancelBetSync();
        myDraftBaccBets = {};
        renderSeatsBar();
        animateBaccaratDeal(room.state.lastDeal);
        return;
      }
      if (serverMySeat.ready && !betDirty) {
        myDraftBaccBets = { ...(serverMySeat.bets || {}) };
      }
    } else if (room.gameId === 'royal-blackjack') {
      if (room.state?.phase === 'settled' && prevPhase !== 'settled' && !betDirty) {
        myDraftBjBet = 0;
      } else if (prevPhase === 'settled' && room.state?.phase === 'betting' && !betDirty) {
        myDraftBjBet = Number(serverMySeat.bet || 0);
      } else if ((serverMySeat.ready || room.state?.phase !== 'betting') && !betDirty) {
        myDraftBjBet = Number(serverMySeat.bet || 0);
      }
      const prevSum = room.state?.lastRoundSummary;
      if (room.state?.phase === 'betting' && prevSum && prevSum.roundNumber > bjSettledRoundSeen) {
        bjSettledRoundSeen = prevSum.roundNumber;
        host.toast(
          `Last Hand — ${room.host.displayName}: ${String(prevSum.hostOutcome || '').toUpperCase()} · ${room.guest.displayName}: ${String(prevSum.guestOutcome || '').toUpperCase()}`
        );
      }
    }

    maybeSyncBalanceFromRoom();
    renderRoom();
  }

  function renderEndedState() {
    stopPolling();
    clearTimers();
    flushPendingSnapshot();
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
        ._apiFetch('/api/multiplayer/respond', {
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
  // MULTIPLAYER BACCARAT (3 Speeds + Alternating 3rd Card Peel + Coin Towers)
  // =========================================================================
  let baccRefs = null;

  function ensureBaccaratDom() {
    if (baccRefs) return baccRefs;
    body.textContent = '';

    const topTools = document.createElement('div');
    topTools.className = 'mp-bacc-tools';
    const speedBar = document.createElement('div');
    speedBar.className = 'filter-pills bacc-speed-pills';
    const speedBtns = {};
    for (const [k, label] of [
      ['slow', '🐢 Slow'],
      ['normal', '⚖ Normal'],
      ['fast', '⚡ Fast'],
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pill';
      b.textContent = label;
      b.addEventListener('click', () => sendAction({ type: 'set_speed', speed: k }));
      speedBtns[k] = b;
      speedBar.appendChild(b);
    }
    const shoePill = document.createElement('div');
    shoePill.className = 'stage-status-pill tabular';
    shoePill.textContent = `Shoe: ${room.state?.cardsLeft || 416}`;
    topTools.append(speedBar, shoePill);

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
    banner.className = 'royal-banner mp-inline-banner hidden';
    const bannerTitle = document.createElement('h4');
    const bannerSub = document.createElement('p');
    banner.append(bannerTitle, bannerSub);

    hands.append(pBox, bBox);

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

    felt.append(hands, banner, betGrid);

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

    body.append(topTools, felt, controls, roadmap);
    baccRefs = {
      speedBtns,
      shoePill,
      felt,
      pScore,
      pRow,
      bScore,
      bRow,
      banner,
      bannerTitle,
      bannerSub,
      betGrid,
      spotEls,
      spotChipZones,
      rebetBtn,
      dblBtn,
      clrBtn,
      readyBtn,
      beads,
    };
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
    scheduleBetSync(() => ({ type: 'sync_bets', bets: { ...myDraftBaccBets }, ready: false }));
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
    scheduleBetSync(() => ({ type: 'sync_bets', bets: { ...myDraftBaccBets }, ready: false }));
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
    scheduleBetSync(() => ({ type: 'sync_bets', bets: { ...myDraftBaccBets }, ready: false }));
  }

  function handleBaccaratClear() {
    if (dealingAnim || room.status !== 'active') return;
    const myKey = `${room.viewerSeat}Seat`;
    if (room.state?.[myKey]?.ready) return;
    myDraftBaccBets = {};
    host.sound?.playChipClack(false);
    renderBaccarat();
    scheduleBetSync(() => ({ type: 'sync_bets', bets: {}, ready: false }));
  }

  async function handleBaccaratReady() {
    if (dealingAnim || actionBusy || room.status !== 'active') return;
    const myKey = `${room.viewerSeat}Seat`;
    const isReady = optimisticMyReady !== null ? optimisticMyReady : Boolean(room.state?.[myKey]?.ready);
    if (!isReady && baccStake(myDraftBaccBets) < 10) {
      host.toast('Tap the felt spots to stack coins first!', true);
      return;
    }
    const nextReady = !isReady;
    optimisticMyReady = nextReady;
    actionBusy = true;
    broadcastMyDraft(nextReady);
    renderSeatsBar();
    renderBaccarat();
    try {
      await sendAction({ type: 'place_bet', bets: { ...myDraftBaccBets }, ready: nextReady }, { holdSnapshot: true });
    } finally {
      optimisticMyReady = null;
      actionBusy = false;
      if (!unmounted && room.status === 'active' && room.gameId === 'golden-baccarat') {
        renderSeatsBar();
        renderBaccarat();
      }
    }
  }

  let baccCelebratedSeq = room?.state?.lastDeal?.roundNumber || 0;

  function renderBaccaratHandsSnapshot(deal) {
    const ui = ensureBaccaratDom();
    const dealKey = `${deal.roundNumber}`;
    if (baccLastRoundKey !== dealKey) {
      baccLastRoundKey = dealKey;
      ui.pRow.textContent = '';
      (deal.playerCards || []).forEach((c, idx) =>
        ui.pRow.appendChild(createCardEl(c, { isThird: idx === 2, dealAnim: false }))
      );
      ui.bRow.textContent = '';
      (deal.bankerCards || []).forEach((c, idx) =>
        ui.bRow.appendChild(createCardEl(c, { isThird: idx === 2, dealAnim: false }))
      );
      ui.pScore.textContent = String(deal.playerTotal);
      ui.bScore.textContent = String(deal.bankerTotal);
    }
    showBaccaratResultBanner(deal);
  }

  function showBaccaratResultBanner(deal) {
    const ui = ensureBaccaratDom();
    Object.values(ui.spotEls).forEach((el) => el.classList.remove('win-glow'));
    if (room.state?.phase === 'result') {
      ui.spotEls[deal.outcome]?.classList.add('win-glow');
      if (deal.playerPair) ui.spotEls.pPair?.classList.add('win-glow');
      if (deal.bankerPair) ui.spotEls.bPair?.classList.add('win-glow');
    }

    const titleMap = { player: 'PLAYER WINS', banker: 'BANKER WINS', tie: 'TIE GAME' };
    ui.bannerTitle.textContent = `${deal.natural ? '★ NATURAL • ' : '★ '}${titleMap[deal.outcome]} ★`;

    const myRes = room.viewerSeat === 'host' ? deal.hostResult : deal.guestResult;
    if (myRes?.net > 0) {
      const buff = myRes.tierBuffApplied ? ` · ⚡${myRes.tierMultiplier}x BUFF` : '';
      ui.bannerSub.style.color = '#22ff88';
      ui.bannerSub.textContent = `JACKPOT! +${formatPP(myRes.net)}${buff}`;
      if (baccCelebratedSeq !== deal.roundNumber) {
        baccCelebratedSeq = deal.roundNumber;
        host.sound?.playWinFanfare();
        spawnWinConfetti(ui.felt);
      }
    } else if (myRes?.net === 0) {
      ui.bannerSub.style.color = '#fff0a8';
      ui.bannerSub.textContent = 'Push — Coins Returned';
    } else {
      ui.bannerSub.style.color = '#ff6b8b';
      ui.bannerSub.textContent = `-${formatPP(Math.abs(myRes?.net || 0))}`;
    }
    baccCelebratedSeq = deal.roundNumber;
    ui.banner.classList.remove('hidden');
  }

  function animateBaccaratDeal(deal) {
    dealingAnim = true;
    clearTimers();
    const myEpoch = baccAnimEpoch;
    const ui = ensureBaccaratDom();
    baccLastRoundKey = '';
    ui.pRow.textContent = '';
    ui.bRow.textContent = '';
    ui.pScore.textContent = '0';
    ui.bScore.textContent = '0';
    ui.banner.classList.add('hidden');
    Object.values(ui.spotEls).forEach((el) => el.classList.remove('win-glow'));
    renderBaccarat();

    const interval = SPEED_MS[room.state?.dealSpeed || 'normal'] || 480;
    const steps = [
      { side: 'p', card: deal.playerCards[0], isThird: false },
      { side: 'b', card: deal.bankerCards[0], isThird: false },
      { side: 'p', card: deal.playerCards[1], isThird: false },
      { side: 'b', card: deal.bankerCards[1], isThird: false },
    ];
    if (deal.playerCards[2]) steps.push({ side: 'p', card: deal.playerCards[2], isThird: true });
    if (deal.bankerCards[2]) steps.push({ side: 'b', card: deal.bankerCards[2], isThird: true });

    let pSum = 0;
    let bSum = 0;
    steps.forEach((step, idx) => {
      dealTimers.push(
        setTimeout(() => {
          if (unmounted || myEpoch !== baccAnimEpoch) return;
          host.sound?.playCardSound();
          if (step.side === 'p') {
            ui.pRow.appendChild(createCardEl(step.card, { isThird: step.isThird }));
            pSum = (pSum + baccaratCardVal(step.card.rank)) % 10;
            ui.pScore.textContent = String(pSum);
          } else {
            ui.bRow.appendChild(createCardEl(step.card, { isThird: step.isThird }));
            bSum = (bSum + baccaratCardVal(step.card.rank)) % 10;
            ui.bScore.textContent = String(bSum);
          }
        }, idx * interval)
      );
    });

    const totalDelay = Math.max(180, (steps.length - 1) * interval + 200);
    dealTimers.push(
      setTimeout(() => {
        if (unmounted || myEpoch !== baccAnimEpoch) return;
        dealingAnim = false;
        baccLastRoundKey = `${deal.roundNumber}`;
        flushPendingSnapshot();
        renderSeatsBar();
        renderBaccarat();
      }, totalDelay)
    );
  }

  function renderBaccarat() {
    const ui = ensureBaccaratDom();
    const st = room.state || {};
    const speed = st.dealSpeed || 'normal';
    for (const [k, btn] of Object.entries(ui.speedBtns)) {
      btn.classList.toggle('active', k === speed);
    }
    ui.shoePill.textContent = `Shoe: ${st.cardsLeft || 416}`;

    if (st.lastDeal && !dealingAnim) {
      renderBaccaratHandsSnapshot(st.lastDeal);
    }

    const myKey = `${room.viewerSeat}Seat`;
    const otherKey = myKey === 'hostSeat' ? 'guestSeat' : 'hostSeat';
    const mySeat = st[myKey] || { bets: {}, lastBets: null, ready: false };
    const otherSeat = st[otherKey] || { bets: {}, ready: false };
    const myReady = optimisticMyReady !== null ? optimisticMyReady : Boolean(mySeat.ready);

    const myShownBets = myReady && !betDirty ? mySeat.bets || {} : myDraftBaccBets;
    const hostBets = room.viewerSeat === 'host' ? myShownBets : otherSeat.bets || {};
    const guestBets = room.viewerSeat === 'guest' ? myShownBets : otherSeat.bets || {};

    for (const sp of BACC_SPOTS) {
      const zone = ui.spotChipZones[sp.id];
      const hAmt = Number(hostBets[sp.id] || 0);
      const gAmt = Number(guestBets[sp.id] || 0);
      const betKey = `${hAmt}:${gAmt}`;
      if (zone.dataset.betKey !== betKey) {
        zone.dataset.betKey = betKey;
        zone.textContent = '';
        if (hAmt > 0) zone.appendChild(createCoinTowerEl(hAmt, 0, seatTag(room.host)));
        if (gAmt > 0) zone.appendChild(createCoinTowerEl(gAmt, 1, seatTag(room.guest)));
      }
    }

    const myTotal = baccStake(myShownBets);
    ui.rebetBtn.disabled = dealingAnim || myReady || !mySeat.lastBets;
    ui.dblBtn.disabled = dealingAnim || myReady || myTotal <= 0;
    ui.clrBtn.disabled = dealingAnim || myReady || myTotal === 0;

    if (dealingAnim) {
      ui.readyBtn.disabled = true;
      ui.readyBtn.textContent = 'DEALING...';
    } else if (myReady) {
      ui.readyBtn.disabled = actionBusy && Boolean(otherSeat.ready);
      ui.readyBtn.className = 'btn btn-outline btn-lg';
      ui.readyBtn.textContent = otherSeat.ready ? '★ BOTH READY — DEALING!' : 'WAITING PARTNER... (Unready)';
    } else {
      ui.readyBtn.disabled = myTotal < 10;
      ui.readyBtn.className = 'btn btn-gold btn-lg';
      ui.readyBtn.textContent = 'READY / DEAL (Enter)';
    }

    const roadArr = st.road || [];
    const roadKey = roadArr.join(',');
    if (ui.beads.dataset.roadKey !== roadKey) {
      ui.beads.dataset.roadKey = roadKey;
      ui.beads.textContent = '';
      roadArr.forEach((o) => {
        const bead = document.createElement('div');
        bead.className = `royal-bead ${o}`;
        bead.textContent = o[0].toUpperCase();
        ui.beads.appendChild(bead);
      });
    }
  }

  // =========================================================================
  // MULTIPLAYER BLACKJACK (Smooth Staggered Deal + Clean Result Strip + 3D Coins)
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
    dealerWrap.appendChild(dBox);

    const statusStrip = document.createElement('div');
    statusStrip.className = 'game-result-banner muted bj-result-strip';
    statusStrip.textContent = 'Stack 3D casino coins in your Betting Circle and click READY / DEAL!';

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
      const circleCoins = document.createElement('div');
      circleCoins.className = 'royal-spot-chips';
      const circleHint = document.createElement('span');
      circleHint.className = 'bj-circle-hint';
      circle.append(circleCoins, circleHint);

      const outcomeLbl = document.createElement('div');
      outcomeLbl.className = 'bj-seat-outcome';

      box.append(hdr, cards, circle, outcomeLbl);
      return { box, hdr, score, cards, circle, circleCoins, circleHint, outcomeLbl };
    };

    const hostBj = buildBjSeatEl(0);
    const guestBj = buildBjSeatEl(1);
    seatsArea.append(hostBj.box, guestBj.box);
    felt.append(dealerWrap, statusStrip, seatsArea);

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
    hitBtn.addEventListener('click', () => runBjMove('hit'));

    const standBtn = document.createElement('button');
    standBtn.type = 'button';
    standBtn.className = 'btn btn-outline btn-lg';
    standBtn.textContent = 'Stand';
    standBtn.addEventListener('click', () => runBjMove('stand'));

    const doubleDownBtn = document.createElement('button');
    doubleDownBtn.type = 'button';
    doubleDownBtn.className = 'btn btn-ghost';
    doubleDownBtn.textContent = 'Double Down';
    doubleDownBtn.addEventListener('click', () => runBjMove('double'));

    playActions.append(hitBtn, standBtn, doubleDownBtn);
    controls.append(sharedChipRack.el, betActions, playActions);

    const mySeatUi = room.viewerSeat === 'host' ? hostBj : guestBj;
    mySeatUi.circle.addEventListener('click', () => handleBjAddCoin(mySeatUi.circle));
    mySeatUi.circle.classList.add('clickable');

    body.append(felt, controls);
    bjRefs = {
      felt,
      dScore,
      dRow,
      statusStrip,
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
    };
    return bjRefs;
  }

  let pendingMoveLabel = '';

  async function runBjMove(type) {
    if (actionBusy || bjAnimating || room.status !== 'active') return;
    actionBusy = true;
    pendingMoveLabel = type;
    renderBlackjackControls();
    try {
      await sendAction({ type });
    } finally {
      actionBusy = false;
      pendingMoveLabel = '';
      if (!unmounted && room.status === 'active' && room.gameId === 'royal-blackjack') {
        renderBlackjackControls();
      }
    }
  }

  function handleBjAddCoin(circleEl) {
    if (room.status !== 'active' || bjAnimating) return;
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (st.phase === 'betting' && mySeat.ready) return;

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
    scheduleBetSync(() => ({ type: 'sync_bet', bet: myDraftBjBet, ready: false }));
  }

  function handleBjRebet() {
    if (bjAnimating) return;
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (st.phase === 'betting' && mySeat.ready) return;
    if (!mySeat.lastBet) return;
    if (mySeat.lastBet > host.getBalance()) {
      host.toast('Insufficient active chips to rebet.', true);
      return;
    }
    myDraftBjBet = mySeat.lastBet;
    host.sound?.playChipClack(true);
    renderBlackjack();
    scheduleBetSync(() => ({ type: 'sync_bet', bet: myDraftBjBet, ready: false }));
  }

  function handleBjDoubleBet() {
    if (bjAnimating) return;
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (st.phase === 'betting' && mySeat.ready) return;
    if (myDraftBjBet <= 0) return;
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
    scheduleBetSync(() => ({ type: 'sync_bet', bet: myDraftBjBet, ready: false }));
  }

  function handleBjClearBet() {
    if (bjAnimating) return;
    const st = room.state || {};
    if (st.phase !== 'betting' && st.phase !== 'settled') return;
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    if (st.phase === 'betting' && mySeat.ready) return;
    myDraftBjBet = 0;
    host.sound?.playChipClack(false);
    renderBlackjack();
    scheduleBetSync(() => ({ type: 'sync_bet', bet: 0, ready: false }));
  }

  async function handleBjReady() {
    if (actionBusy || bjAnimating || room.status !== 'active') return;
    const st = room.state || {};
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    const isReady =
      st.phase === 'betting' && (optimisticMyReady !== null ? optimisticMyReady : Boolean(mySeat.ready));
    if (!isReady && myDraftBjBet < 10) {
      host.toast('Tap your Betting Circle below your hand to stack coins first!', true);
      return;
    }
    const nextReady = !isReady;
    optimisticMyReady = nextReady;
    actionBusy = true;
    broadcastMyDraft(nextReady);
    renderSeatsBar();
    renderBlackjackControls();
    try {
      await sendAction({ type: 'bet', bet: myDraftBjBet, ready: nextReady });
    } finally {
      optimisticMyReady = null;
      actionBusy = false;
      if (!unmounted && room.status === 'active' && room.gameId === 'royal-blackjack') {
        renderSeatsBar();
        renderBlackjackControls();
      }
    }
  }

  function renderBlackjackControls() {
    const ui = ensureBlackjackDom();
    const st = room.state || {};
    const phase = st.phase || 'betting';
    const mySeat = st[`${room.viewerSeat}Seat`] || {};
    const otherSeat = st[room.viewerSeat === 'host' ? 'guestSeat' : 'hostSeat'] || {};

    const showBetControls = phase === 'betting' || phase === 'settled';
    const showPlayControls = phase === 'playing';

    sharedChipRack.el.classList.toggle('hidden', !showBetControls);
    ui.betActions.classList.toggle('hidden', !showBetControls);
    ui.playActions.classList.toggle('hidden', !showPlayControls);

    if (showBetControls) {
      const myReady = optimisticMyReady !== null ? optimisticMyReady : Boolean(mySeat.ready);
      const locked = phase === 'betting' && myReady;
      ui.rebetBtn.disabled = bjAnimating || locked || !mySeat.lastBet;
      ui.dblBetBtn.disabled = bjAnimating || locked || myDraftBjBet <= 0;
      ui.clrBtn.disabled = bjAnimating || locked || myDraftBjBet === 0;
      if (bjAnimating) {
        ui.readyBtn.disabled = true;
        ui.readyBtn.textContent = 'DEALING...';
      } else if (locked) {
        ui.readyBtn.disabled = actionBusy && Boolean(otherSeat.ready);
        ui.readyBtn.className = 'btn btn-outline btn-lg';
        ui.readyBtn.textContent = otherSeat.ready ? '★ BOTH READY — DEALING!' : 'WAITING PARTNER... (Unready)';
      } else {
        ui.readyBtn.disabled = myDraftBjBet < 10;
        ui.readyBtn.className = 'btn btn-gold btn-lg';
        ui.readyBtn.textContent = 'READY / DEAL (Enter)';
      }
    } else if (showPlayControls) {
      const isMyTurn = st.turn === room.viewerSeat && !bjAnimating && !actionBusy;
      ui.hitBtn.disabled = !isMyTurn;
      ui.standBtn.disabled = !isMyTurn;
      ui.doubleDownBtn.disabled = !isMyTurn || !mySeat.canDouble;
      ui.hitBtn.textContent = pendingMoveLabel === 'hit' ? 'Hitting...' : 'Hit';
      ui.standBtn.textContent = pendingMoveLabel === 'stand' ? 'Standing...' : 'Stand';
      ui.doubleDownBtn.textContent = pendingMoveLabel === 'double' ? 'Doubling...' : 'Double Down';
    }
  }

  function syncHandCardsIncremental(rowEl, hand, roundKey) {
    if (rowEl.dataset.roundKey !== roundKey) {
      rowEl.dataset.roundKey = roundKey;
      rowEl.textContent = '';
    }
    const existing = rowEl.children.length;
    if (existing > hand.length) {
      rowEl.textContent = '';
    }
    for (let idx = rowEl.children.length; idx < hand.length; idx += 1) {
      if (idx >= 2) host.sound?.playCardSound();
      rowEl.appendChild(createCardEl(hand[idx], { dealAnim: true }));
    }
  }

  function renderBlackjack() {
    const ui = ensureBlackjackDom();
    const st = room.state || {};
    const phase = st.phase || 'betting';
    const roundNo = st.roundNumber || 1;
    const roundKey = String(roundNo);
    const hHand = st.hostSeat?.hand || [];
    const gHand = st.guestSeat?.hand || [];
    const dHand = st.dealer || [];

    const justDealtInitial =
      (phase === 'playing' || phase === 'settled') &&
      hHand.length >= 2 &&
      gHand.length >= 2 &&
      bjAnimatedRound !== roundNo;

    if (justDealtInitial) {
      clearTimers();
      bjAnimatedRound = roundNo;
      const myEpoch = bjAnimEpoch;
      bjAnimating = true;
      ui.dRow.dataset.roundKey = '';
      ui.hostBj.cards.dataset.roundKey = '';
      ui.guestBj.cards.dataset.roundKey = '';
      ui.dRow.textContent = '';
      ui.hostBj.cards.textContent = '';
      ui.guestBj.cards.textContent = '';
      ui.dScore.textContent = '-';
      ui.hostBj.score.textContent = '-';
      ui.guestBj.score.textContent = '-';
      ui.hostBj.box.classList.remove('is-bust', 'active-turn');
      ui.guestBj.box.classList.remove('is-bust', 'active-turn');
      ui.hostBj.outcomeLbl.textContent = '';
      ui.guestBj.outcomeLbl.textContent = '';
      ui.statusStrip.className = 'game-result-banner muted bj-result-strip';
      ui.statusStrip.textContent = 'Dealing Blackjack hands...';

      const steps = [
        { row: ui.hostBj.cards, card: hHand[0] },
        { row: ui.guestBj.cards, card: gHand[0] },
        { row: ui.dRow, card: dHand[0] },
        { row: ui.hostBj.cards, card: hHand[1] },
        { row: ui.guestBj.cards, card: gHand[1] },
        { row: ui.dRow, card: dHand[1] || { hidden: true } },
      ];
      steps.forEach((s, idx) => {
        dealTimers.push(
          setTimeout(() => {
            if (unmounted || myEpoch !== bjAnimEpoch) return;
            host.sound?.playCardSound();
            s.row.appendChild(createCardEl(s.card, { dealAnim: true }));
            if (idx === steps.length - 1) {
              bjAnimating = false;
              ui.dRow.dataset.roundKey = roundKey;
              ui.dRow.dataset.dealerSettled = phase === 'settled' ? '1' : '0';
              ui.hostBj.cards.dataset.roundKey = roundKey;
              ui.guestBj.cards.dataset.roundKey = roundKey;
              bjLastPhase = phase;
              bjPrevDealerHidden = phase !== 'settled';
              renderSeatsBar();
              renderBlackjack();
            }
          }, idx * 55)
        );
      });
    } else if (!bjAnimating) {
      ui.dScore.textContent = st.dealerScore ? `${st.dealerScore.total}${phase === 'settled' ? '' : '+'}` : '-';
      if (dHand.length === 0) {
        ui.dRow.dataset.roundKey = '';
        ui.dRow.dataset.dealerSettled = '0';
        ui.dRow.textContent = '';
      } else {
        if (ui.dRow.dataset.roundKey !== roundKey || ui.dRow.children.length > dHand.length) {
          ui.dRow.dataset.roundKey = roundKey;
          ui.dRow.dataset.dealerSettled = phase === 'settled' ? '1' : '0';
          ui.dRow.textContent = '';
          dHand.forEach((c, idx) => {
            const el = createCardEl(c, { dealAnim: idx >= 2 && phase === 'settled' });
            if (idx === 1 && bjPrevDealerHidden && phase === 'settled') el.classList.add('flip-reveal');
            ui.dRow.appendChild(el);
          });
        } else {
          if (phase === 'settled' && ui.dRow.dataset.dealerSettled !== '1' && dHand[1] && ui.dRow.children[1]) {
            ui.dRow.dataset.dealerSettled = '1';
            const flipEl = createCardEl(dHand[1], { dealAnim: false });
            flipEl.classList.add('flip-reveal');
            host.sound?.playCardSound();
            ui.dRow.children[1].replaceWith(flipEl);
          }
          for (let idx = ui.dRow.children.length; idx < dHand.length; idx += 1) {
            host.sound?.playCardSound();
            ui.dRow.appendChild(createCardEl(dHand[idx], { dealAnim: true }));
          }
        }
      }

      for (const [role, pObj, seatUi, seatIdx] of [
        ['host', room.host, ui.hostBj, 0],
        ['guest', room.guest, ui.guestBj, 1],
      ]) {
        const serverSeat = st[`${role}Seat`] || {};
        const hand = serverSeat.hand || [];
        const isMe = room.viewerSeat === role;
        const isTurn = phase === 'playing' && st.turn === role;
        const isBust =
          (phase === 'playing' || phase === 'settled') &&
          (serverSeat.outcome === 'bust' || (serverSeat.score?.total || 0) > 21);
        seatUi.box.className = `royal-hand-box mp-bj-seat${isTurn ? ' active-turn' : ''}${isBust ? ' is-bust' : ''}`;

        seatUi.hdr.textContent = '';
        seatUi.hdr.append(`${pObj.displayName.toUpperCase()}${isMe ? ' (YOU)' : ''} `, seatUi.score);
        seatUi.score.textContent = serverSeat.score ? `${serverSeat.score.total}${serverSeat.score.isSoft ? 's' : ''}` : '-';

        if (hand.length === 0) {
          seatUi.cards.dataset.roundKey = '';
          seatUi.cards.textContent = '';
        } else {
          syncHandCardsIncremental(seatUi.cards, hand, roundKey);
        }

        const shownBet = isMe && !serverSeat.ready && phase !== 'playing' ? myDraftBjBet : Number(serverSeat.bet || 0);
        let hintText = isMe && phase !== 'playing' ? 'TAP TO BET' : 'No Coins';
        let coinAmt = 0;
        if (shownBet > 0 && phase !== 'settled') {
          coinAmt = shownBet;
          hintText = isMe && phase === 'betting' && !serverSeat.ready ? 'Tap to +coin' : '';
        } else if (phase === 'settled' && isMe && myDraftBjBet > 0) {
          coinAmt = myDraftBjBet;
          hintText = 'Next hand bet';
        }
        const coinKey = `${coinAmt}:${hintText}`;
        if (seatUi.circleCoins.dataset.coinKey !== coinKey) {
          seatUi.circleCoins.dataset.coinKey = coinKey;
          seatUi.circleCoins.textContent = '';
          if (coinAmt > 0) seatUi.circleCoins.appendChild(createCoinTowerEl(coinAmt, seatIdx, seatTag(pObj)));
          seatUi.circleHint.textContent = hintText;
        }
        seatUi.circle.classList.toggle('clickable', isMe && phase !== 'playing' && !serverSeat.ready);

        seatUi.outcomeLbl.textContent = '';
        if (isBust && phase === 'playing') {
          seatUi.outcomeLbl.style.color = '#fb7185';
          seatUi.outcomeLbl.textContent = `💥 BUST (${serverSeat.score?.total || '>21'})`;
        } else if (phase === 'playing' && serverSeat.done) {
          seatUi.outcomeLbl.style.color = serverSeat.score?.total === 21 ? '#22ff88' : '#fff0a8';
          seatUi.outcomeLbl.textContent =
            serverSeat.outcome === 'blackjack' ? '★ BLACKJACK!' : serverSeat.score?.total === 21 ? '★ 21!' : 'STOOD';
        } else if (phase === 'settled' && serverSeat.outcome) {
          const buff = serverSeat.tierBuffApplied ? ` ⚡${serverSeat.tierMultiplier}x` : '';
          seatUi.outcomeLbl.textContent =
            serverSeat.payout > 0
              ? `${serverSeat.outcome.replace('_', ' ').toUpperCase()} +${formatPP(serverSeat.payout)}${buff}`
              : `${serverSeat.outcome.replace('_', ' ').toUpperCase()}`;
          seatUi.outcomeLbl.style.color =
            serverSeat.payout > serverSeat.bet ? '#22ff88' : serverSeat.payout === serverSeat.bet ? '#fff0a8' : '#fda4af';
        }
      }

      if (phase === 'betting') {
        const mySeat = st[`${room.viewerSeat}Seat`] || {};
        const other = room.viewerSeat === 'host' ? room.guest : room.host;
        ui.statusStrip.className = 'game-result-banner muted bj-result-strip';
        ui.statusStrip.textContent = mySeat.ready
          ? `Coins locked! Waiting for ${other.displayName} to click READY...`
          : 'Tap your Betting Circle to stack 3D coins, then press READY / DEAL!';
      } else if (phase === 'playing') {
        const turnPlayer = st.turn === 'host' ? room.host : room.guest;
        const otherRole = room.viewerSeat === 'host' ? 'guest' : 'host';
        const otherSeat = st[`${otherRole}Seat`] || {};
        const otherPlayer = room[otherRole];
        const otherBustNote =
          otherSeat.outcome === 'bust' || (otherSeat.score?.total || 0) > 21
            ? `💥 ${otherPlayer.displayName} BUSTED! · `
            : '';
        const isMyTurn = st.turn === room.viewerSeat;
        ui.statusStrip.className = `game-result-banner ${isMyTurn ? 'win' : 'muted'} bj-result-strip`;
        ui.statusStrip.textContent = isMyTurn
          ? `${otherBustNote}★ YOUR TURN — Choose Hit, Stand, or Double Down!`
          : `Waiting for ${turnPlayer.displayName} to play their hand...`;
      } else {
        bjSettledRoundSeen = roundNo;
        const mySeat = st[`${room.viewerSeat}Seat`] || {};
        const won = mySeat.payout > mySeat.bet;
        if (bjLastPhase !== 'settled' && won) {
          host.sound?.playWinFanfare();
          spawnWinConfetti(ui.felt);
        }
        const bustText = mySeat.outcome === 'bust' ? `💥 BUST (${mySeat.score?.total || '>21'}) — ` : '';
        ui.statusStrip.className = `game-result-banner ${won ? 'win' : mySeat.outcome === 'bust' ? 'loss' : 'muted'} bj-result-strip`;
        ui.statusStrip.textContent = won
          ? `YOU WON ${formatPP(mySeat.payout)}! Tap Rebet or stack coins for next hand.`
          : `${bustText}Hand Complete — Tap Rebet (R) or stack new coins to play next hand!`;
      }

      bjLastPhase = phase;
      bjPrevDealerHidden = phase !== 'settled';
    }

    renderBlackjackControls();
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
    if (unmounted || room.status !== 'active' || dealingAnim || bjAnimating) return;
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.code === 'Enter') {
      if (room.gameId === 'golden-baccarat' && !baccRefs?.readyBtn.disabled) {
        e.preventDefault();
        handleBaccaratReady();
      } else if (room.gameId === 'royal-blackjack' && room.state?.phase !== 'playing' && !bjRefs?.readyBtn.disabled) {
        e.preventDefault();
        handleBjReady();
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
      const curSeq = Number(room.state?.seq || 0);
      const curStatus = encodeURIComponent(room.status || '');
      const res = await host._apiFetch(
        `/api/multiplayer/room/${encodeURIComponent(room.id)}?seq=${curSeq}&status=${curStatus}&t=${Date.now()}`,
        { method: 'GET' }
      );
      if (!res?.unchanged && res.room && !unmounted && actionsInFlight === 0 && isRoomNewer(res.room, room)) {
        applyServerRoom(res.room);
      }
    } catch {
      // ignore transient error
    }
    if (!unmounted && room.status !== 'ended' && room.status !== 'declined') {
      const st = room.state || {};
      const activePoll =
        st.phase === 'playing' || st.hostSeat?.ready || st.guestSeat?.ready || room.status === 'pending';
      const delay = rtReady ? (activePoll ? 1100 : 1800) : activePoll ? 420 : 650;
      pollTimer = setTimeout(pollLoop, delay);
    }
  }

  connectRealtime();
  renderRoom();
  pollTimer = setTimeout(pollLoop, rtReady ? 1200 : 420);

  return {
    getRoom: () => room,
    cleanup: () => {
      unmounted = true;
      closeRealtime();
      stopPolling();
      clearTimers();
      cancelBetSync();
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
