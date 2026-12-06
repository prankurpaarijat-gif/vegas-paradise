import { PointError } from './pointsEngine.js';
import { buildShoe, computeBaccaratPayout, scoreBlackjackHand } from './gameEngines.js';

async function saveRoomState(store, roomId, state) {
  state.seq = Number(state.seq || 0) + 1;
  return store.saveMultiplayerState(roomId, state);
}

export function createInitialRoomState(gameId) {
  if (gameId === 'golden-baccarat') {
    return {
      gameId: 'golden-baccarat',
      phase: 'betting',
      seq: 1,
      roundNumber: 1,
      cardsLeft: 416,
      dealSpeed: 'normal',
      nextRevealTurn: 'host',
      road: [],
      hostSeat: { bets: {}, lastBets: null, ready: false },
      guestSeat: { bets: {}, lastBets: null, ready: false },
      lastDeal: null,
    };
  }
  return {
    gameId: 'royal-blackjack',
    phase: 'betting',
    seq: 1,
    roundNumber: 1,
    turn: null,
    shoe: buildShoe(6),
    dealer: [],
    lastRoundSummary: null,
    hostSeat: {
      bet: 0,
      lastBet: 0,
      ready: false,
      hand: [],
      doubled: false,
      done: false,
      settled: false,
      outcome: null,
      payout: 0,
      tierBuffApplied: false,
      tierMultiplier: 1,
    },
    guestSeat: {
      bet: 0,
      lastBet: 0,
      ready: false,
      hand: [],
      doubled: false,
      done: false,
      settled: false,
      outcome: null,
      payout: 0,
      tierBuffApplied: false,
      tierMultiplier: 1,
    },
  };
}

export function sanitizeRoomForViewer(room, viewerUserId) {
  const viewerSeat = room.host.id === viewerUserId ? 'host' : 'guest';
  const rawState = room.state || {};

  if (room.gameId === 'royal-blackjack') {
    const settled = rawState.phase === 'settled' || room.status === 'ended';
    const rawDealer = Array.isArray(rawState.dealer) ? rawState.dealer : [];
    const visibleDealer =
      rawDealer.length === 0
        ? []
        : settled
          ? rawDealer
          : [rawDealer[0], { hidden: true }];
    const dealerScore =
      rawDealer.length === 0 ? null : scoreBlackjackHand(settled ? rawDealer : [rawDealer[0]]);

    const decorateSeat = (seat) => {
      const hand = Array.isArray(seat?.hand) ? seat.hand : [];
      return {
        ...seat,
        score: hand.length ? scoreBlackjackHand(hand) : null,
        canDouble:
          rawState.phase === 'playing' &&
          !seat?.done &&
          hand.length === 2 &&
          !seat?.doubled,
      };
    };

    const { shoe: _hiddenShoe, ...publicRest } = rawState;
    return {
      ...room,
      viewerSeat,
      state: {
        ...publicRest,
        dealer: visibleDealer,
        dealerScore,
        hostSeat: decorateSeat(rawState.hostSeat),
        guestSeat: decorateSeat(rawState.guestSeat),
      },
    };
  }

  if (room.gameId === 'golden-baccarat' && rawState.lastDeal) {
    const deal = rawState.lastDeal;
    const rs = deal.revealState;
    if (rs && !rs.done) {
      const pCards = [...(deal.playerCards || [])];
      const bCards = [...(deal.bankerCards || [])];
      if (rs.playerThirdNeeded && !rs.playerThirdRevealed && pCards[2]) {
        pCards[2] = { hidden: true };
      }
      if (rs.bankerThirdNeeded && !rs.bankerThirdRevealed && bCards[2]) {
        bCards[2] = { hidden: true };
      }
      return {
        ...room,
        viewerSeat,
        state: {
          ...rawState,
          lastDeal: {
            ...deal,
            playerCards: pCards,
            bankerCards: bCards,
          },
        },
      };
    }
  }

  return {
    ...room,
    viewerSeat,
    state: rawState,
  };
}

function sanitizePartialBaccBets(rawBets, maxBet) {
  const validSpots = ['player', 'banker', 'tie', 'pPair', 'bPair'];
  const clean = {};
  let total = 0;
  for (const s of validSpots) {
    const v = Number(rawBets?.[s] || 0);
    if (Number.isInteger(v) && v > 0) {
      clean[s] = v;
      total += v;
    }
  }
  if (total > maxBet) {
    throw new PointError('BET_OUT_OF_RANGE', `Total stake cannot exceed ${maxBet} PP`);
  }
  return { cleanBets: clean, totalStake: total };
}

export async function handleBaccaratRoomAction({ room, userId, body, game, store, baccaratEngine }) {
  if (room.status !== 'active') {
    throw new PointError('ROOM_NOT_ACTIVE', 'Multiplayer session is not active', 409);
  }
  const seatKey = room.host.id === userId ? 'hostSeat' : 'guestSeat';
  const otherKey = seatKey === 'hostSeat' ? 'guestSeat' : 'hostSeat';
  const state = JSON.parse(JSON.stringify(room.state || createInitialRoomState('golden-baccarat')));
  const actionType = String(body.type || 'place_bet');
  const hasPendingPeel = Boolean(
    state.phase === 'result' && state.lastDeal?.revealState && !state.lastDeal.revealState.done
  );

  if (actionType === 'next_round') {
    if (hasPendingPeel) {
      throw new PointError('PEEL_PENDING', 'Peel the 3rd card first before starting the next round', 409);
    }
    state.phase = 'betting';
    state.hostSeat.ready = false;
    state.guestSeat.ready = false;
    const saved = await saveRoomState(store, room.id, state);
    return { room: sanitizeRoomForViewer(saved, userId), snapshot: null };
  }

  if (actionType === 'set_speed') {
    const speed = String(body.speed || 'normal');
    if (!['slow', 'normal', 'fast'].includes(speed)) {
      throw new PointError('INVALID_SPEED', 'Speed must be slow, normal, or fast');
    }
    state.dealSpeed = speed;
    const saved = await saveRoomState(store, room.id, state);
    return { room: sanitizeRoomForViewer(saved, userId), snapshot: null };
  }

  if (actionType === 'reveal_third') {
    const myRole = room.host.id === userId ? 'host' : 'guest';
    const rs = state.lastDeal?.revealState;
    if (!rs || rs.done) {
      return { room: sanitizeRoomForViewer(room, userId), snapshot: null };
    }
    if (rs.turn !== myRole) {
      throw new PointError('NOT_YOUR_TURN', 'It is your partner’s turn to peel this card', 409);
    }
    const which = String(body.which || '');
    if (which === 'player') {
      if (!rs.playerThirdNeeded || rs.playerThirdRevealed) {
        throw new PointError('INVALID_ACTION', 'Player 3rd card is already revealed or not dealt');
      }
      rs.playerThirdRevealed = true;
    } else if (which === 'banker') {
      if (!rs.bankerThirdNeeded || rs.bankerThirdRevealed) {
        throw new PointError('INVALID_ACTION', 'Banker 3rd card is already revealed or not dealt');
      }
      rs.bankerThirdRevealed = true;
    } else {
      throw new PointError('INVALID_ACTION', 'Specify player or banker card to reveal');
    }

    const done =
      (!rs.playerThirdNeeded || rs.playerThirdRevealed) &&
      (!rs.bankerThirdNeeded || rs.bankerThirdRevealed);
    const nextRole = myRole === 'host' ? 'guest' : 'host';
    rs.done = done;
    rs.turn = done ? null : nextRole;
    state.nextRevealTurn = nextRole;
    if (done && state.lastDeal?.outcome) {
      state.road = [...(state.road || []), state.lastDeal.outcome].slice(-28);
    }

    const saved = await saveRoomState(store, room.id, state);
    const snap = done ? await store.getSnapshot(userId) : null;
    return { room: sanitizeRoomForViewer(saved, userId), snapshot: snap };
  }

  if (actionType === 'place_bet' || actionType === 'sync_bets') {
    if (hasPendingPeel) {
      throw new PointError('PEEL_PENDING', 'Peel the 3rd card first before placing next bets', 409);
    }
    if (state.phase === 'result') {
      state.phase = 'betting';
      state[otherKey].ready = false;
    }

    const ready = Boolean(body.ready);
    const playerSummary = seatKey === 'hostSeat' ? room.host : room.guest;
    const prevLastBets = state[seatKey]?.lastBets || null;

    if (state[seatKey]?.ready && !ready && state[otherKey]?.ready) {
      throw new PointError('ALREADY_DEALING', 'Both players are ready — round is starting', 409);
    }

    const { cleanBets, totalStake } = sanitizePartialBaccBets(body.bets, game.maxBet);
    if (totalStake > playerSummary.balance) {
      throw new PointError('INSUFFICIENT_FUNDS', 'Insufficient active chips for that bet');
    }
    if (ready && totalStake < game.minBet) {
      throw new PointError('BET_OUT_OF_RANGE', `Place at least ${game.minBet} PP in chips before clicking Ready`);
    }

    state[seatKey] = {
      bets: cleanBets,
      lastBets: prevLastBets,
      ready,
    };

    let viewerSnapshot = null;
    if (state.hostSeat.ready && state.guestSeat.ready) {
      const hostValidated = baccaratEngine.validateBets(state.hostSeat.bets, game.minBet, game.maxBet);
      const guestValidated = baccaratEngine.validateBets(state.guestSeat.bets, game.minBet, game.maxBet);
      const deal = baccaratEngine.deal({ bets: { player: game.minBet } });

      const hostBasePayout = computeBaccaratPayout(deal, hostValidated.bets);
      const guestBasePayout = computeBaccaratPayout(deal, guestValidated.bets);

      const [hostPlay, guestPlay] = await Promise.all([
        store.playRound(
          { gameId: 'golden-baccarat', wager: hostValidated.totalStake, payout: hostBasePayout, roundId: room.id },
          room.host.id
        ),
        store.playRound(
          { gameId: 'golden-baccarat', wager: guestValidated.totalStake, payout: guestBasePayout, roundId: room.id },
          room.guest.id
        ),
      ]);

      viewerSnapshot = seatKey === 'hostSeat' ? hostPlay.snapshot : guestPlay.snapshot;

      const hostFinal = hostPlay.tierBuffApplied ? hostPlay.effectivePayout : hostBasePayout;
      const guestFinal = guestPlay.tierBuffApplied ? guestPlay.effectivePayout : guestBasePayout;
      const hasP3 = deal.playerCards.length >= 3;
      const hasB3 = deal.bankerCards.length >= 3;
      const initialTurn = state.nextRevealTurn || 'host';

      state.phase = 'result';
      state.cardsLeft = deal.cardsLeft;
      if (!(hasP3 || hasB3)) {
        state.road = [...(state.road || []), deal.outcome].slice(-28);
      }
      state.lastDeal = {
        roundNumber: state.roundNumber,
        outcome: deal.outcome,
        natural: deal.natural,
        playerPair: deal.playerPair,
        bankerPair: deal.bankerPair,
        playerCards: deal.playerCards,
        bankerCards: deal.bankerCards,
        playerTotal: deal.playerTotal,
        bankerTotal: deal.bankerTotal,
        cardsLeft: deal.cardsLeft,
        revealState: {
          playerThirdNeeded: hasP3,
          bankerThirdNeeded: hasB3,
          playerThirdRevealed: false,
          bankerThirdRevealed: false,
          turn: hasP3 || hasB3 ? initialTurn : null,
          done: !(hasP3 || hasB3),
        },
        hostResult: {
          stake: hostValidated.totalStake,
          payout: hostFinal,
          net: hostFinal - hostValidated.totalStake,
          tierBuffApplied: Boolean(hostPlay.tierBuffApplied),
          tierMultiplier: hostPlay.tierMultiplier || 1,
        },
        guestResult: {
          stake: guestValidated.totalStake,
          payout: guestFinal,
          net: guestFinal - guestValidated.totalStake,
          tierBuffApplied: Boolean(guestPlay.tierBuffApplied),
          tierMultiplier: guestPlay.tierMultiplier || 1,
        },
      };
      state.roundNumber = (state.roundNumber || 1) + 1;
      state.hostSeat = { bets: {}, lastBets: { ...hostValidated.bets }, ready: false };
      state.guestSeat = { bets: {}, lastBets: { ...guestValidated.bets }, ready: false };
    }

    const saved = await saveRoomState(store, room.id, state);
    return { room: sanitizeRoomForViewer(saved, userId), snapshot: viewerSnapshot };
  }

  throw new PointError('INVALID_ACTION', 'Unknown multiplayer Baccarat action');
}

function resolveBlackjackOutcome(hand, doubled, dealerCards) {
  const pScore = scoreBlackjackHand(hand);
  const dScore = scoreBlackjackHand(dealerCards);
  const playerNatural = pScore.isBlackjack && !doubled;
  const dealerNatural = dScore.isBlackjack;

  if (pScore.total > 21) return { outcome: 'bust', mult: 0 };
  if (dealerNatural && playerNatural) return { outcome: 'push', mult: 1 };
  if (dealerNatural) return { outcome: 'dealer_blackjack', mult: 0 };
  if (playerNatural) return { outcome: 'blackjack', mult: 2.5 };
  if (dScore.total > 21 || pScore.total > dScore.total) return { outcome: 'win', mult: 2 };
  if (pScore.total === dScore.total) return { outcome: 'push', mult: 1 };
  return { outcome: 'lose', mult: 0 };
}

async function settleMultiplayerBlackjack({ state, room, store, viewerId }) {
  const anyPlayerAlive =
    scoreBlackjackHand(state.hostSeat.hand).total <= 21 ||
    scoreBlackjackHand(state.guestSeat.hand).total <= 21;
  while (anyPlayerAlive && scoreBlackjackHand(state.dealer).total < 17) {
    if (!state.shoe || state.shoe.length < 5) state.shoe = buildShoe(6);
    state.dealer.push(state.shoe.pop());
  }

  const hostRes = resolveBlackjackOutcome(state.hostSeat.hand, state.hostSeat.doubled, state.dealer);
  const guestRes = resolveBlackjackOutcome(state.guestSeat.hand, state.guestSeat.doubled, state.dealer);

  const hostBase = Math.floor(state.hostSeat.bet * hostRes.mult);
  const guestBase = Math.floor(state.guestSeat.bet * guestRes.mult);

  state.hostSeat.outcome = hostRes.outcome;
  state.guestSeat.outcome = guestRes.outcome;

  const [hostSettle, guestSettle] = await Promise.all([
    hostBase > 0
      ? store.settlePayout(
          {
            gameId: 'royal-blackjack',
            amount: hostBase,
            roundId: room.id,
            applyBuff: hostRes.outcome !== 'push',
          },
          room.host.id
        )
      : Promise.resolve(null),
    guestBase > 0
      ? store.settlePayout(
          {
            gameId: 'royal-blackjack',
            amount: guestBase,
            roundId: room.id,
            applyBuff: guestRes.outcome !== 'push',
          },
          room.guest.id
        )
      : Promise.resolve(null),
  ]);

  state.hostSeat.payout = hostSettle?.tierBuffApplied ? hostSettle.effectivePayout : hostBase;
  state.hostSeat.tierBuffApplied = Boolean(hostSettle?.tierBuffApplied);
  state.hostSeat.tierMultiplier = hostSettle?.tierMultiplier || 1;
  state.hostSeat.settled = true;

  state.guestSeat.payout = guestSettle?.tierBuffApplied ? guestSettle.effectivePayout : guestBase;
  state.guestSeat.tierBuffApplied = Boolean(guestSettle?.tierBuffApplied);
  state.guestSeat.tierMultiplier = guestSettle?.tierMultiplier || 1;
  state.guestSeat.settled = true;

  state.phase = 'settled';
  state.turn = null;
  state.lastRoundSummary = {
    roundNumber: state.roundNumber || 1,
    hostOutcome: state.hostSeat.outcome,
    hostPayout: state.hostSeat.payout,
    hostBet: state.hostSeat.bet,
    guestOutcome: state.guestSeat.outcome,
    guestPayout: state.guestSeat.payout,
    guestBet: state.guestSeat.bet,
  };

  const mySettle = viewerId === room.host.id ? hostSettle : guestSettle;
  return mySettle ? mySettle.snapshot : await store.getSnapshot(viewerId);
}

export async function handleBlackjackRoomAction({ room, userId, body, game, store }) {
  if (room.status !== 'active') {
    throw new PointError('ROOM_NOT_ACTIVE', 'Multiplayer session is not active', 409);
  }
  const myKey = room.host.id === userId ? 'hostSeat' : 'guestSeat';
  const myRole = room.host.id === userId ? 'host' : 'guest';
  const otherRole = myRole === 'host' ? 'guest' : 'host';
  const otherKey = myKey === 'hostSeat' ? 'guestSeat' : 'hostSeat';
  const state = JSON.parse(JSON.stringify(room.state || createInitialRoomState('royal-blackjack')));
  if (!Array.isArray(state.shoe) || state.shoe.length < 24) state.shoe = buildShoe(6);

  const actionType = String(body.type || '');
  let viewerSnapshot = null;

  if (actionType === 'next_round') {
    if (state.phase === 'playing') {
      throw new PointError('ROUND_IN_PROGRESS', 'Finish current Blackjack hand first', 409);
    }
    state.phase = 'betting';
    state.turn = null;
    state.dealer = [];
    state.roundNumber = (state.roundNumber || 1) + 1;
    for (const k of ['hostSeat', 'guestSeat']) {
      state[k] = {
        bet: 0,
        lastBet: state[k]?.lastBet || 0,
        ready: false,
        hand: [],
        doubled: false,
        done: false,
        settled: false,
        outcome: null,
        payout: 0,
        tierBuffApplied: false,
        tierMultiplier: 1,
      };
    }
    const saved = await saveRoomState(store, room.id, state);
    return { room: sanitizeRoomForViewer(saved, userId), snapshot: null };
  }

  if (actionType === 'bet' || actionType === 'sync_bet') {
    if (state.phase === 'playing') {
      throw new PointError('ROUND_IN_PROGRESS', 'Hand is already in progress', 409);
    }
    if (state.phase === 'settled') {
      state.phase = 'betting';
      state.dealer = [];
      state.roundNumber = (state.roundNumber || 1) + 1;
      for (const k of ['hostSeat', 'guestSeat']) {
        state[k] = {
          bet: 0,
          lastBet: state[k]?.lastBet || 0,
          ready: false,
          hand: [],
          doubled: false,
          done: false,
          settled: false,
          outcome: null,
          payout: 0,
          tierBuffApplied: false,
          tierMultiplier: 1,
        };
      }
    }

    const bet = Number(body.bet || 0);
    const ready = Boolean(body.ready);
    if (!Number.isInteger(bet) || bet < 0 || bet > game.maxBet) {
      throw new PointError('BET_OUT_OF_RANGE', `Bet must be 0–${game.maxBet} PP`);
    }
    if (ready && bet < game.minBet) {
      throw new PointError('BET_OUT_OF_RANGE', `Stack at least ${game.minBet} PP in chips before clicking Ready`);
    }
    const summary = myRole === 'host' ? room.host : room.guest;
    if (bet > summary.balance) {
      throw new PointError('INSUFFICIENT_FUNDS', 'Insufficient active chips for this bet');
    }
    if (state[myKey].ready && !ready && state[otherKey].ready) {
      throw new PointError('ALREADY_DEALING', 'Round is starting', 409);
    }

    state[myKey].bet = bet;
    state[myKey].ready = ready;

    if (state.hostSeat.ready && state.guestSeat.ready) {
      state.hostSeat.lastBet = state.hostSeat.bet;
      state.guestSeat.lastBet = state.guestSeat.bet;

      const [hWager, gWager] = await Promise.all([
        store.placeWager({ gameId: 'royal-blackjack', amount: state.hostSeat.bet, roundId: room.id }, room.host.id),
        store.placeWager({ gameId: 'royal-blackjack', amount: state.guestSeat.bet, roundId: room.id }, room.guest.id),
      ]);
      viewerSnapshot = myRole === 'host' ? hWager.snapshot : gWager.snapshot;

      state.hostSeat.hand = [state.shoe.pop(), state.shoe.pop()];
      state.guestSeat.hand = [state.shoe.pop(), state.shoe.pop()];
      state.dealer = [state.shoe.pop(), state.shoe.pop()];

      const hScore = scoreBlackjackHand(state.hostSeat.hand);
      const gScore = scoreBlackjackHand(state.guestSeat.hand);
      const dScore = scoreBlackjackHand(state.dealer);

      state.hostSeat.done = hScore.total === 21 || dScore.isBlackjack;
      state.guestSeat.done = gScore.total === 21 || dScore.isBlackjack;
      if (hScore.isBlackjack) state.hostSeat.outcome = 'blackjack';
      if (gScore.isBlackjack) state.guestSeat.outcome = 'blackjack';
      state.hostSeat.ready = false;
      state.guestSeat.ready = false;

      if (dScore.isBlackjack || (state.hostSeat.done && state.guestSeat.done)) {
        viewerSnapshot = await settleMultiplayerBlackjack({ state, room, store, viewerId: userId });
      } else {
        state.phase = 'playing';
        state.turn = state.hostSeat.done ? 'guest' : 'host';
      }
    }

    const saved = await saveRoomState(store, room.id, state);
    return { room: sanitizeRoomForViewer(saved, userId), snapshot: viewerSnapshot };
  }

  if (['hit', 'stand', 'double'].includes(actionType)) {
    if (state.phase !== 'playing') {
      throw new PointError('ROUND_NOT_ACTIVE', 'Wait for both players to ready up', 409);
    }
    if (state.turn !== myRole) {
      throw new PointError('NOT_YOUR_TURN', 'Wait for your friend to finish their turn', 409);
    }

    const seat = state[myKey];
    if (actionType === 'double') {
      if (seat.hand.length !== 2 || seat.doubled) {
        throw new PointError('CANNOT_DOUBLE', 'Double down is only allowed on your initial 2 cards');
      }
      const dblWager = await store.placeWager(
        { gameId: 'royal-blackjack', amount: seat.bet, roundId: room.id },
        userId
      );
      viewerSnapshot = dblWager.snapshot;
      seat.bet *= 2;
      seat.doubled = true;
      seat.hand.push(state.shoe.pop());
      seat.done = true;
      seat.outcome = scoreBlackjackHand(seat.hand).total > 21 ? 'bust' : 'stand';
    } else if (actionType === 'hit') {
      seat.hand.push(state.shoe.pop());
      const sc = scoreBlackjackHand(seat.hand);
      if (sc.total > 21) {
        seat.done = true;
        seat.outcome = 'bust';
      } else if (sc.total === 21) {
        seat.done = true;
        seat.outcome = '21';
      }
    } else {
      seat.done = true;
      seat.outcome = 'stand';
    }

    if (state.hostSeat.done && state.guestSeat.done) {
      viewerSnapshot = await settleMultiplayerBlackjack({ state, room, store, viewerId: userId });
    } else if (seat.done) {
      state.turn = state[otherKey].done ? null : otherRole;
    }

    const saved = await saveRoomState(store, room.id, state);
    return { room: sanitizeRoomForViewer(saved, userId), snapshot: viewerSnapshot };
  }

  throw new PointError('INVALID_ACTION', 'Unknown multiplayer Blackjack action');
}

export async function refundUnsettledBlackjackOnLeave({ room, store }) {
  const st = room.state;
  if (room.gameId !== 'royal-blackjack' || st?.phase !== 'playing') return null;
  const tasks = [];
  for (const [seatKey, uid] of [
    ['hostSeat', room.host.id],
    ['guestSeat', room.guest.id],
  ]) {
    const seat = st[seatKey];
    if (seat && !seat.settled && seat.bet > 0) {
      seat.settled = true;
      seat.outcome = 'refunded';
      seat.payout = seat.bet;
      tasks.push(
        store.settlePayout(
          { gameId: 'royal-blackjack', amount: seat.bet, roundId: room.id, applyBuff: false },
          uid
        )
      );
    }
  }
  await Promise.all(tasks);
  st.phase = 'settled';
  st.turn = null;
  return st;
}
