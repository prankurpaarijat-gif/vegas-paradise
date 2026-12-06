import crypto from 'node:crypto';
import { PointError } from './pointsEngine.js';

// ---------------------------------------------------------------------------
// Shared card & RNG utilities
// ---------------------------------------------------------------------------

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function defaultRng() {
  return crypto.randomInt(0, 1_000_000) / 1_000_000;
}

export function buildShoe(decks = 6, rng = defaultRng) {
  const shoe = [];
  for (let d = 0; d < decks; d++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        shoe.push({ rank, suit });
      }
    }
  }
  for (let i = shoe.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

// ---------------------------------------------------------------------------
// 1. Velvet Jackpot Slots (5x3 reels, 5 paylines + scatter & wilds)
// ---------------------------------------------------------------------------

const SLOT_SYMBOLS = [
  { id: 'CHERRY', label: '🍒', weight: 28, payouts: { 3: 1.5, 4: 4, 5: 10 } },
  { id: 'SPADE', label: '♠', weight: 24, payouts: { 3: 2, 4: 5, 5: 14 } },
  { id: 'BELL', label: '🔔', weight: 18, payouts: { 3: 3, 4: 8, 5: 22 } },
  { id: 'CROWN', label: '♛', weight: 13, payouts: { 3: 5, 4: 14, 5: 40 } },
  { id: 'DIAMOND', label: '💎', weight: 9, payouts: { 3: 8, 4: 24, 5: 75 } },
  { id: 'SEVEN', label: '777', weight: 5, payouts: { 3: 15, 4: 45, 5: 150 } },
  { id: 'WILD', label: '★', weight: 3, payouts: { 3: 20, 4: 60, 5: 200 } },
];

const SLOT_TOTAL_WEIGHT = SLOT_SYMBOLS.reduce((acc, s) => acc + s.weight, 0);

// 9 classic paylines across 5 columns (rows 0, 1, 2)
const PAYLINES = [
  { name: 'Middle Line', rows: [1, 1, 1, 1, 1] },
  { name: 'Top Line', rows: [0, 0, 0, 0, 0] },
  { name: 'Bottom Line', rows: [2, 2, 2, 2, 2] },
  { name: 'V-Shape', rows: [0, 1, 2, 1, 0] },
  { name: 'Inverted V', rows: [2, 1, 0, 1, 2] },
  { name: 'Zig-Zag Top', rows: [0, 1, 0, 1, 0] },
  { name: 'Zig-Zag Bot', rows: [2, 1, 2, 1, 2] },
  { name: 'Crown Step', rows: [1, 0, 0, 0, 1] },
  { name: 'Vault Dip', rows: [1, 2, 2, 2, 1] },
];

export class VelvetSlotsEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
  }

  _pickSymbol() {
    let roll = this.rng() * SLOT_TOTAL_WEIGHT;
    for (const sym of SLOT_SYMBOLS) {
      roll -= sym.weight;
      if (roll <= 0) return sym;
    }
    return SLOT_SYMBOLS[0];
  }

  spin(bet) {
    // grid[col][row] -> 5 columns, 3 rows
    const grid = Array.from({ length: 5 }, () =>
      Array.from({ length: 3 }, () => {
        const s = this._pickSymbol();
        return { id: s.id, label: s.label };
      })
    );

    const lineWins = [];
    let totalMultiplier = 0;

    for (let i = 0; i < PAYLINES.length; i++) {
      const line = PAYLINES[i];
      const seq = line.rows.map((r, c) => grid[c][r].id);
      const baseId = seq.find((id) => id !== 'WILD') || 'WILD';
      let matchCount = 0;
      for (const id of seq) {
        if (id === baseId || id === 'WILD') {
          matchCount++;
        } else {
          break;
        }
      }
      if (matchCount >= 3) {
        const symDef = SLOT_SYMBOLS.find((s) => s.id === baseId);
        const mult = symDef?.payouts[matchCount] || 0;
        if (mult > 0) {
          const lineMult = Number((mult / 4).toFixed(2));
          totalMultiplier += lineMult;
          lineWins.push({
            payline: line.name,
            paylineIndex: i,
            rows: line.rows,
            symbol: baseId,
            count: matchCount,
            multiplier: lineMult,
          });
        }
      }
    }

    // Bonus scatter check: 3+ WILD anywhere
    let wildCount = 0;
    for (let c = 0; c < 5; c++) {
      for (let r = 0; r < 3; r++) {
        if (grid[c][r].id === 'WILD') wildCount++;
      }
    }
    if (wildCount >= 3) {
      const scatterMult = wildCount === 3 ? 3 : wildCount === 4 ? 10 : 25;
      totalMultiplier += scatterMult;
      lineWins.push({
        payline: 'Wild Scatter',
        paylineIndex: -1,
        rows: null,
        symbol: 'WILD',
        count: wildCount,
        multiplier: scatterMult,
      });
    }

    // Anticipation trigger if first 2 reels contain WILD or SEVEN or DIAMOND
    const hasHighStart =
      grid[0].some((s) => ['WILD', 'SEVEN', 'DIAMOND'].includes(s.id)) &&
      grid[1].some((s) => ['WILD', 'SEVEN', 'DIAMOND'].includes(s.id));

    const payout = totalMultiplier > 0 ? Math.max(1, Math.round(bet * totalMultiplier)) : 0;
    return {
      grid,
      wins: lineWins,
      multiplier: Number(totalMultiplier.toFixed(2)),
      payout,
      anticipation: hasHighStart,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. Royal Strip Blackjack (6-deck shoe, Hit, Stand, Double, 3:2 Blackjack)
// ---------------------------------------------------------------------------

export function scoreBlackjackHand(cards) {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    if (card.rank === 'A') {
      aces++;
      total += 11;
    } else if (['K', 'Q', 'J'].includes(card.rank)) {
      total += 10;
    } else {
      total += Number(card.rank);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, isSoft: aces > 0, isBlackjack: cards.length === 2 && total === 21 };
}

export class RoyalBlackjackEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
    this.rounds = new Map();
  }

  _getRound(roundId, profileId) {
    const round = this.rounds.get(roundId);
    if (!round || round.profileId !== profileId) {
      throw new PointError('ROUND_NOT_FOUND', 'Blackjack round not found', 404);
    }
    return round;
  }

  _publicState(round) {
    const playerScore = scoreBlackjackHand(round.player);
    const dealerVisible = round.settled ? round.dealer : [round.dealer[0]];
    const dealerScore = scoreBlackjackHand(dealerVisible);
    return {
      roundId: round.id,
      bet: round.bet,
      doubled: round.doubled,
      settled: round.settled,
      outcome: round.outcome,
      payout: round.payout,
      player: round.player,
      playerScore,
      dealer: round.settled ? round.dealer : [round.dealer[0], { hidden: true }],
      dealerScore,
      canDouble: !round.settled && round.player.length === 2 && !round.doubled,
    };
  }

  startRound({ profileId, bet }) {
    const shoe = buildShoe(6, this.rng);
    const player = [shoe.pop(), shoe.pop()];
    const dealer = [shoe.pop(), shoe.pop()];
    const id = crypto.randomUUID();

    const round = {
      id,
      profileId,
      bet,
      doubled: false,
      shoe,
      player,
      dealer,
      settled: false,
      outcome: null,
      payout: 0,
    };

    const pScore = scoreBlackjackHand(player);
    const dScore = scoreBlackjackHand(dealer);
    if (pScore.isBlackjack || dScore.isBlackjack) {
      round.settled = true;
      if (pScore.isBlackjack && dScore.isBlackjack) {
        round.outcome = 'push';
        round.payout = bet;
      } else if (pScore.isBlackjack) {
        round.outcome = 'blackjack';
        round.payout = Math.floor(bet * 2.5);
      } else {
        round.outcome = 'dealer_blackjack';
        round.payout = 0;
      }
    }

    this.rounds.set(id, round);
    return this._publicState(round);
  }

  prepareDouble({ roundId, profileId }) {
    const round = this._getRound(roundId, profileId);
    if (round.settled) {
      throw new PointError('ROUND_SETTLED', 'Round is already complete', 409);
    }
    if (round.player.length !== 2 || round.doubled) {
      throw new PointError('CANNOT_DOUBLE', 'Double down is only allowed on your initial 2 cards');
    }
    return round.bet;
  }

  act({ roundId, profileId, action }) {
    const round = this._getRound(roundId, profileId);
    if (round.settled) {
      throw new PointError('ROUND_SETTLED', 'Round is already complete', 409);
    }

    if (action === 'hit') {
      round.player.push(round.shoe.pop());
      const pScore = scoreBlackjackHand(round.player);
      if (pScore.total > 21) {
        round.settled = true;
        round.outcome = 'bust';
        round.payout = 0;
      } else if (pScore.total === 21) {
        this._finishDealer(round);
      }
      return this._publicState(round);
    }

    if (action === 'double') {
      round.doubled = true;
      round.bet *= 2;
      round.player.push(round.shoe.pop());
      const pScore = scoreBlackjackHand(round.player);
      if (pScore.total > 21) {
        round.settled = true;
        round.outcome = 'bust';
        round.payout = 0;
      } else {
        this._finishDealer(round);
      }
      return this._publicState(round);
    }

    if (action === 'stand') {
      this._finishDealer(round);
      return this._publicState(round);
    }

    throw new PointError('INVALID_ACTION', `Unsupported blackjack action "${action}"`);
  }

  _finishDealer(round) {
    while (scoreBlackjackHand(round.dealer).total < 17) {
      round.dealer.push(round.shoe.pop());
    }
    const pTotal = scoreBlackjackHand(round.player).total;
    const dTotal = scoreBlackjackHand(round.dealer).total;
    round.settled = true;

    if (dTotal > 21 || pTotal > dTotal) {
      round.outcome = 'win';
      round.payout = round.bet * 2;
    } else if (pTotal === dTotal) {
      round.outcome = 'push';
      round.payout = round.bet;
    } else {
      round.outcome = 'lose';
      round.payout = 0;
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Emerald Wheel Roulette (European single-zero 0-36)
// ---------------------------------------------------------------------------

const RED_NUMBERS = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

export function getRouletteColor(n) {
  if (n === 0) return 'green';
  return RED_NUMBERS.has(n) ? 'red' : 'black';
}

export class EmeraldRouletteEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
  }

  validateBets(bets, minBet, maxBet) {
    if (!Array.isArray(bets) || bets.length === 0) {
      throw new PointError('INVALID_BETS', 'At least one roulette bet is required');
    }
    let totalAmount = 0;
    const normalized = bets.map((b) => {
      const amount = Number(b?.amount);
      if (!Number.isInteger(amount) || amount <= 0) {
        throw new PointError('INVALID_AMOUNT', 'Each bet amount must be a positive integer');
      }
      const type = String(b?.type || '');
      const value = b?.value;
      if (type === 'straight') {
        const num = Number(value);
        if (!Number.isInteger(num) || num < 0 || num > 36) {
          throw new PointError('INVALID_BET', 'Straight bet number must be between 0 and 36');
        }
      } else if (!['red', 'black', 'even', 'odd', 'low', 'high', 'dozen1', 'dozen2', 'dozen3'].includes(type)) {
        throw new PointError('INVALID_BET', `Unknown roulette bet type "${type}"`);
      }
      totalAmount += amount;
      return { type, value: type === 'straight' ? Number(value) : value, amount };
    });

    if (totalAmount < minBet || totalAmount > maxBet) {
      throw new PointError(
        'BET_OUT_OF_RANGE',
        `Total roulette stake must be between ${minBet} and ${maxBet} PP`
      );
    }

    return { bets: normalized, totalAmount };
  }

  spin(bets) {
    const pocket = Math.floor(this.rng() * 37);
    const color = getRouletteColor(pocket);
    let payout = 0;
    const settledBets = bets.map((bet) => {
      let winMult = 0;
      if (bet.type === 'straight' && pocket === bet.value) winMult = 36;
      else if (bet.type === 'red' && color === 'red') winMult = 2;
      else if (bet.type === 'black' && color === 'black') winMult = 2;
      else if (bet.type === 'even' && pocket !== 0 && pocket % 2 === 0) winMult = 2;
      else if (bet.type === 'odd' && pocket % 2 === 1) winMult = 2;
      else if (bet.type === 'low' && pocket >= 1 && pocket <= 18) winMult = 2;
      else if (bet.type === 'high' && pocket >= 19 && pocket <= 36) winMult = 2;
      else if (bet.type === 'dozen1' && pocket >= 1 && pocket <= 12) winMult = 3;
      else if (bet.type === 'dozen2' && pocket >= 13 && pocket <= 24) winMult = 3;
      else if (bet.type === 'dozen3' && pocket >= 25 && pocket <= 36) winMult = 3;

      const won = bet.amount * winMult;
      payout += won;
      return { ...bet, won };
    });

    return { pocket, color, payout, bets: settledBets };
  }
}

// ---------------------------------------------------------------------------
// 4. Skyline Crash (Server-authoritative timed multiplier curve)
// ---------------------------------------------------------------------------

export const CRASH_GROWTH_RATE = 0.00012; // ~1.00x -> ~2.00x in 5.77s

export class SkylineCrashEngine {
  constructor(rng = defaultRng, nowFn = () => Date.now()) {
    this.rng = rng;
    this.nowFn = nowFn;
    this.rounds = new Map();
  }

  _generateCrashPoint() {
    // 3% instant crash at 1.00x; otherwise Pareto-style tail with ~97% RTP
    const u = Math.max(0.0001, Math.min(0.9999, this.rng()));
    if (u < 0.03) return 1.0;
    const raw = 0.97 / (1 - u);
    return Math.min(100, Math.max(1.01, Math.floor(raw * 100) / 100));
  }

  multiplierAt(elapsedMs) {
    if (elapsedMs <= 0) return 1.0;
    return Math.floor(Math.exp(CRASH_GROWTH_RATE * elapsedMs) * 100) / 100;
  }

  startRound({ profileId, bet, autoCashout = null }) {
    const parsedAuto = autoCashout ? Number(autoCashout) : null;
    if (parsedAuto !== null && (!Number.isFinite(parsedAuto) || parsedAuto < 1.05 || parsedAuto > 100)) {
      throw new PointError('INVALID_AUTO_CASHOUT', 'Auto cashout must be between 1.05x and 100x');
    }

    const id = crypto.randomUUID();
    const startTimeMs = this.nowFn();
    const crashPoint = this._generateCrashPoint();

    const round = {
      id,
      profileId,
      bet,
      autoCashout: parsedAuto,
      startTimeMs,
      crashPoint,
      status: 'flying',
      cashoutMultiplier: null,
      payout: 0,
    };
    this.rounds.set(id, round);

    return {
      roundId: id,
      bet,
      autoCashout: parsedAuto,
      startTimeMs,
      growthRate: CRASH_GROWTH_RATE,
      status: 'flying',
    };
  }

  getStatus(roundId, profileId) {
    const round = this.rounds.get(roundId);
    if (!round || round.profileId !== profileId) {
      throw new PointError('ROUND_NOT_FOUND', 'Crash round not found', 404);
    }
    if (round.status !== 'flying') {
      return {
        roundId: round.id,
        status: round.status,
        multiplier: round.cashoutMultiplier ?? round.crashPoint,
        crashPoint: round.crashPoint,
        payout: round.payout,
      };
    }

    const elapsedMs = Math.max(0, this.nowFn() - round.startTimeMs);
    const currentMultiplier = this.multiplierAt(elapsedMs);

    if (round.autoCashout && currentMultiplier >= round.autoCashout && round.autoCashout < round.crashPoint) {
      round.status = 'cashed_out';
      round.cashoutMultiplier = round.autoCashout;
      round.payout = Math.floor(round.bet * round.autoCashout);
      return {
        roundId: round.id,
        status: 'cashed_out',
        multiplier: round.cashoutMultiplier,
        crashPoint: round.crashPoint,
        payout: round.payout,
        needsSettlement: true,
      };
    }

    if (currentMultiplier >= round.crashPoint) {
      round.status = 'crashed';
      round.payout = 0;
      return {
        roundId: round.id,
        status: 'crashed',
        multiplier: round.crashPoint,
        crashPoint: round.crashPoint,
        payout: 0,
      };
    }

    return {
      roundId: round.id,
      status: 'flying',
      multiplier: currentMultiplier,
      elapsedMs,
    };
  }

  cashout(roundId, profileId) {
    const round = this.rounds.get(roundId);
    if (!round || round.profileId !== profileId) {
      throw new PointError('ROUND_NOT_FOUND', 'Crash round not found', 404);
    }
    if (round.status !== 'flying') {
      throw new PointError('ROUND_ALREADY_ENDED', `Round already ${round.status}`, 409);
    }

    const elapsedMs = Math.max(0, this.nowFn() - round.startTimeMs);
    const currentMultiplier = this.multiplierAt(elapsedMs);

    if (currentMultiplier >= round.crashPoint) {
      round.status = 'crashed';
      round.payout = 0;
      return {
        roundId: round.id,
        status: 'crashed',
        multiplier: round.crashPoint,
        crashPoint: round.crashPoint,
        payout: 0,
      };
    }

    round.status = 'cashed_out';
    round.cashoutMultiplier = currentMultiplier;
    round.payout = Math.floor(round.bet * currentMultiplier);
    return {
      roundId: round.id,
      status: 'cashed_out',
      multiplier: currentMultiplier,
      crashPoint: round.crashPoint,
      payout: round.payout,
    };
  }
}

// ---------------------------------------------------------------------------
// 5. Golden Baccarat (Authentic Punto Banco third-card rules)
// ---------------------------------------------------------------------------

function baccaratCardValue(card) {
  if (card.rank === 'A') return 1;
  if (['10', 'J', 'Q', 'K'].includes(card.rank)) return 0;
  return Number(card.rank);
}

function baccaratHandTotal(cards) {
  return cards.reduce((sum, c) => sum + baccaratCardValue(c), 0) % 10;
}

export class GoldenBaccaratEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
    this.shoe = buildShoe(8, this.rng);
  }

  getShoeInfo() {
    return { cardsLeft: this.shoe.length };
  }

  validateBets(rawBets, minBet, maxBet) {
    const validSpots = ['player', 'banker', 'tie', 'pPair', 'bPair'];
    if (!rawBets || typeof rawBets !== 'object') {
      throw new PointError('INVALID_BETS', 'Baccarat bets object is required');
    }
    const bets = {};
    let totalStake = 0;
    for (const spot of validSpots) {
      const val = rawBets[spot];
      if (val === undefined || val === null || val === 0) continue;
      const amt = Number(val);
      if (!Number.isInteger(amt) || amt <= 0) {
        throw new PointError('INVALID_AMOUNT', `Bet on ${spot} must be a positive integer`);
      }
      bets[spot] = amt;
      totalStake += amt;
    }
    if (totalStake < minBet || totalStake > maxBet) {
      throw new PointError(
        'BET_OUT_OF_RANGE',
        `Total Baccarat stake must be between ${minBet} and ${maxBet} PP`
      );
    }
    return { bets, totalStake };
  }

  deal(input) {
    // Support both multi-spot { bets: { player, banker, tie, pPair, bPair } } and legacy { bet, side }
    const bets = input?.bets
      ? input.bets
      : input?.side
        ? { [String(input.side).toLowerCase()]: Number(input.bet) }
        : null;

    if (!bets || Object.keys(bets).length === 0) {
      throw new PointError('INVALID_BETS', 'At least one Baccarat bet is required');
    }

    let reshuffled = false;
    if (this.shoe.length < 30) {
      this.shoe = buildShoe(8, this.rng);
      reshuffled = true;
    }

    const playerCards = [this.shoe.pop(), this.shoe.pop()];
    const bankerCards = [this.shoe.pop(), this.shoe.pop()];

    let pTotal = baccaratHandTotal(playerCards);
    let bTotal = baccaratHandTotal(bankerCards);
    const natural = pTotal >= 8 || bTotal >= 8;

    if (!natural) {
      let playerThirdVal = null;
      if (pTotal <= 5) {
        const p3 = this.shoe.pop();
        playerCards.push(p3);
        playerThirdVal = baccaratCardValue(p3);
        pTotal = baccaratHandTotal(playerCards);
      }

      let bankerDraws = false;
      if (playerThirdVal === null) {
        bankerDraws = bTotal <= 5;
      } else if (bTotal <= 2) {
        bankerDraws = true;
      } else if (bTotal === 3) {
        bankerDraws = playerThirdVal !== 8;
      } else if (bTotal === 4) {
        bankerDraws = playerThirdVal >= 2 && playerThirdVal <= 7;
      } else if (bTotal === 5) {
        bankerDraws = playerThirdVal >= 4 && playerThirdVal <= 7;
      } else if (bTotal === 6) {
        bankerDraws = playerThirdVal === 6 || playerThirdVal === 7;
      }

      if (bankerDraws) {
        bankerCards.push(this.shoe.pop());
        bTotal = baccaratHandTotal(bankerCards);
      }
    }

    const outcome =
      pTotal > bTotal ? 'player' : bTotal > pTotal ? 'banker' : 'tie';
    const playerPair = playerCards[0].rank === playerCards[1].rank;
    const bankerPair = bankerCards[0].rank === bankerCards[1].rank;
    const totalReturn = computeBaccaratPayout({ outcome, playerPair, bankerPair }, bets);

    return {
      outcome,
      winner: outcome,
      natural,
      playerPair,
      bankerPair,
      playerCards,
      bankerCards,
      player: playerCards,
      banker: bankerCards,
      playerTotal: pTotal,
      bankerTotal: bTotal,
      reshuffled,
      cardsLeft: this.shoe.length,
      payout: totalReturn,
    };
  }
}

export function computeBaccaratPayout({ outcome, playerPair, bankerPair }, bets = {}) {
  let totalReturn = 0;
  if (outcome === 'player' && bets.player) {
    totalReturn += bets.player * 2;
  } else if (outcome === 'banker' && bets.banker) {
    totalReturn += Math.round(bets.banker * 1.95);
  } else if (outcome === 'tie') {
    if (bets.tie) totalReturn += bets.tie * 9;
    if (bets.player) totalReturn += bets.player;
    if (bets.banker) totalReturn += bets.banker;
  }
  if (playerPair && bets.pPair) totalReturn += bets.pPair * 12;
  if (bankerPair && bets.bPair) totalReturn += bets.bPair * 12;
  return totalReturn;
}

// ---------------------------------------------------------------------------
// 6. Wheel of Fortune (24-segment Vegas Prize Wheel)
// ---------------------------------------------------------------------------

export const FORTUNE_WHEELS = Object.freeze({
  classic: [
    0, 1.5, 0.5, 2, 0, 1.2, 3, 0, 1.5, 0.5, 5, 0,
    1.2, 2, 0, 1.5, 10, 0, 0.5, 2, 0, 1.5, 3, 25,
  ],
  highroller: [
    0, 0, 2, 0, 3, 0, 0.5, 0, 5, 0, 1.5, 0,
    10, 0, 0, 2.5, 0, 3, 0, 0, 5, 0, 1.5, 40,
  ],
});

export class FortuneWheelEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
  }

  spin({ bet, mode = 'classic' }) {
    const segments = FORTUNE_WHEELS[mode];
    if (!segments) {
      throw new PointError('INVALID_MODE', 'Wheel mode must be classic or highroller');
    }
    const segmentIndex = Math.floor(this.rng() * segments.length);
    const multiplier = segments[segmentIndex];
    const payout = multiplier > 0 ? Math.round(bet * multiplier) : 0;
    return {
      mode,
      segmentIndex,
      multiplier,
      payout,
      segments,
    };
  }
}

// ---------------------------------------------------------------------------
// 7. Vegas Strip Craps (Come-out & Point phase + Prop bets)
// ---------------------------------------------------------------------------

export class VegasCrapsEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
    this.tables = new Map();
  }

  getTable(profileId) {
    if (!this.tables.has(profileId)) {
      this.tables.set(profileId, { point: null });
    }
    return this.tables.get(profileId);
  }

  roll({ profileId, bets }) {
    const valid = ['pass', 'dontPass', 'field', 'any7', 'anyCraps'];
    if (!bets || typeof bets !== 'object') {
      throw new PointError('INVALID_BETS', 'Craps bets object is required');
    }
    const cleanBets = {};
    let totalStake = 0;
    for (const k of valid) {
      const val = Number(bets[k] || 0);
      if (val === 0) continue;
      if (!Number.isInteger(val) || val < 0) {
        throw new PointError('INVALID_AMOUNT', `Invalid craps bet on ${k}`);
      }
      cleanBets[k] = val;
      totalStake += val;
    }
    if (totalStake <= 0) {
      throw new PointError('INVALID_BETS', 'Place at least one craps bet');
    }

    const table = this.getTable(profileId);
    const d1 = Math.floor(this.rng() * 6) + 1;
    const d2 = Math.floor(this.rng() * 6) + 1;
    const sum = d1 + d2;
    const prevPoint = table.point;

    let payout = 0;
    let phaseOutcome = '';
    const lineResults = [];

    // Pass & Don't Pass
    if (prevPoint === null) {
      if (sum === 7 || sum === 11) {
        phaseOutcome = `Natural ${sum}! Pass Line wins!`;
        if (cleanBets.pass) {
          payout += cleanBets.pass * 2;
          lineResults.push('Pass Win');
        }
        if (cleanBets.dontPass) lineResults.push("Don't Pass Lose");
      } else if (sum === 2 || sum === 3 || sum === 12) {
        phaseOutcome = `Craps ${sum}!`;
        if (cleanBets.pass) lineResults.push('Pass Lose');
        if (cleanBets.dontPass) {
          if (sum === 12) {
            payout += cleanBets.dontPass;
            lineResults.push("Don't Pass Push (12)");
          } else {
            payout += cleanBets.dontPass * 2;
            lineResults.push("Don't Pass Win");
          }
        }
      } else {
        table.point = sum;
        phaseOutcome = `Point established: ${sum}`;
        // Return line bets on point establishment so single-roll settlement stays crisp, or resolve next roll!
        // Keep Pass/Don't Pass active in table or settle cleanly via held stake?
        // Simpler & transparent: Pass/Don't Pass hold only on table if not resolved, OR resolve single-roll with Point bonus!
        // Let's hold Pass/Don't Pass stake on the table until Point resolves!
      }
    } else {
      if (sum === prevPoint) {
        table.point = null;
        phaseOutcome = `Point ${prevPoint} Hit! Pass Line wins!`;
        if (cleanBets.pass) {
          payout += cleanBets.pass * 2;
          lineResults.push('Pass Point Win');
        }
      } else if (sum === 7) {
        table.point = null;
        phaseOutcome = `Seven Out! Don't Pass wins!`;
        if (cleanBets.dontPass) {
          payout += cleanBets.dontPass * 2;
          lineResults.push("Don't Pass Win");
        }
      } else {
        phaseOutcome = `Rolled ${sum} (Point is ${prevPoint})`;
      }
    }

    // If point is still active and pass/dontPass was wagered, refund pending line bets on non-decision rolls
    // so player balance isn't silently swallowed across independent rolls, while keeping Point puck real!
    if (table.point !== null && prevPoint === null) {
      if (cleanBets.pass) {
        payout += cleanBets.pass;
        lineResults.push(`Point set to ${table.point} (Pass returned)`);
      }
      if (cleanBets.dontPass) {
        payout += cleanBets.dontPass;
        lineResults.push(`Point set to ${table.point} (Don't Pass returned)`);
      }
    } else if (table.point !== null && prevPoint !== null && sum !== prevPoint && sum !== 7) {
      if (cleanBets.pass) payout += cleanBets.pass;
      if (cleanBets.dontPass) payout += cleanBets.dontPass;
    }

    // One-roll Field bet: 2,3,4,9,10,11,12 (2 & 12 pay 2:1)
    if (cleanBets.field) {
      if ([2, 12].includes(sum)) {
        payout += cleanBets.field * 3;
        lineResults.push(`Field ${sum} (2:1)`);
      } else if ([3, 4, 9, 10, 11].includes(sum)) {
        payout += cleanBets.field * 2;
        lineResults.push(`Field ${sum} (1:1)`);
      }
    }

    // Any 7 (4:1 -> 5x return)
    if (cleanBets.any7 && sum === 7) {
      payout += cleanBets.any7 * 5;
      lineResults.push('Any 7 (4:1)');
    }

    // Any Craps 2, 3, 12 (7:1 -> 8x return)
    if (cleanBets.anyCraps && [2, 3, 12].includes(sum)) {
      payout += cleanBets.anyCraps * 8;
      lineResults.push(`Any Craps ${sum} (7:1)`);
    }

    return {
      dice: [d1, d2],
      sum,
      prevPoint,
      point: table.point,
      phaseOutcome,
      lineResults,
      totalStake,
      payout,
    };
  }
}

// ---------------------------------------------------------------------------
// 8. Paradise Mines (5x5 Grid, 1-20 Mines, Cash Out Anytime)
// ---------------------------------------------------------------------------

function combinations(n, k) {
  let res = 1;
  for (let i = 1; i <= k; i++) {
    res = (res * (n - i + 1)) / i;
  }
  return res;
}

export class ParadiseMinesEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
    this.rounds = new Map();
  }

  multiplierFor(mines, safeRevealed) {
    if (safeRevealed <= 0) return 1.0;
    const total = 25;
    const fair = combinations(total, safeRevealed) / combinations(total - mines, safeRevealed);
    return Math.max(1.01, Number((fair * 0.97).toFixed(2)));
  }

  startRound({ profileId, bet, mines = 3 }) {
    const mineCount = Number(mines);
    if (!Number.isInteger(mineCount) || mineCount < 1 || mineCount > 20) {
      throw new PointError('INVALID_MINES', 'Mine count must be between 1 and 20');
    }

    const indices = Array.from({ length: 25 }, (_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    const mineSet = new Set(indices.slice(0, mineCount));

    const round = {
      id: crypto.randomUUID(),
      profileId,
      bet,
      mines: mineCount,
      mineSet,
      revealed: new Set(),
      status: 'active',
      multiplier: 1.0,
      payout: 0,
    };
    this.rounds.set(round.id, round);
    return this._public(round);
  }

  _public(round, revealMines = false) {
    return {
      roundId: round.id,
      bet: round.bet,
      mines: round.mines,
      revealed: Array.from(round.revealed),
      status: round.status,
      multiplier: round.multiplier,
      nextMultiplier:
        round.status === 'active'
          ? this.multiplierFor(round.mines, round.revealed.size + 1)
          : round.multiplier,
      payout: round.payout,
      minePositions: revealMines || round.status !== 'active' ? Array.from(round.mineSet) : null,
    };
  }

  pick({ roundId, profileId, tileIndex }) {
    const round = this.rounds.get(roundId);
    if (!round || round.profileId !== profileId) {
      throw new PointError('ROUND_NOT_FOUND', 'Mines round not found', 404);
    }
    if (round.status !== 'active') {
      throw new PointError('ROUND_SETTLED', 'Mines round already ended', 409);
    }
    const idx = Number(tileIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= 25) {
      throw new PointError('INVALID_TILE', 'Tile index must be 0–24');
    }
    if (round.revealed.has(idx)) {
      throw new PointError('TILE_ALREADY_REVEALED', 'Tile already revealed');
    }

    if (round.mineSet.has(idx)) {
      round.status = 'busted';
      round.payout = 0;
      return { hitMine: true, tileIndex: idx, ...this._public(round, true) };
    }

    round.revealed.add(idx);
    round.multiplier = this.multiplierFor(round.mines, round.revealed.size);

    if (round.revealed.size === 25 - round.mines) {
      round.status = 'cashed_out';
      round.payout = Math.round(round.bet * round.multiplier);
    }

    return { hitMine: false, tileIndex: idx, ...this._public(round, round.status !== 'active') };
  }

  cashout({ roundId, profileId }) {
    const round = this.rounds.get(roundId);
    if (!round || round.profileId !== profileId) {
      throw new PointError('ROUND_NOT_FOUND', 'Mines round not found', 404);
    }
    if (round.status !== 'active') {
      throw new PointError('ROUND_SETTLED', 'Mines round already ended', 409);
    }
    if (round.revealed.size === 0) {
      throw new PointError('NO_TILES_REVEALED', 'Reveal at least 1 gem before cashing out');
    }
    round.status = 'cashed_out';
    round.payout = Math.round(round.bet * round.multiplier);
    return this._public(round, true);
  }
}

// ---------------------------------------------------------------------------
// 9. Neon Plinko (12 Rows, 13 Multiplier Buckets, Low/Medium/High Risk)
// ---------------------------------------------------------------------------

export const PLINKO_MULTIPLIERS = Object.freeze({
  low: [8.5, 4, 2.2, 1.4, 1.1, 0.9, 0.6, 0.9, 1.1, 1.4, 2.2, 4, 8.5],
  medium: [22, 8, 3.5, 1.8, 1.1, 0.6, 0.4, 0.6, 1.1, 1.8, 3.5, 8, 22],
  high: [50, 14, 5, 2, 0.8, 0.3, 0.2, 0.3, 0.8, 2, 5, 14, 50],
});

export class NeonPlinkoEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
  }

  drop({ bet, risk = 'medium' }) {
    const table = PLINKO_MULTIPLIERS[risk];
    if (!table) {
      throw new PointError('INVALID_RISK', 'Plinko risk must be low, medium, or high');
    }
    const rows = 12;
    const path = [];
    let bucket = 0;
    for (let r = 0; r < rows; r++) {
      const goRight = this.rng() >= 0.5 ? 1 : 0;
      path.push(goRight);
      bucket += goRight;
    }
    const multiplier = table[bucket];
    const payout = Math.round(bet * multiplier);
    return {
      risk,
      rows,
      path,
      bucket,
      multiplier,
      payout,
      table,
    };
  }
}

// ---------------------------------------------------------------------------
// 10. Diamond Keno (40 numbers, pick 1-10, 10 drawn)
// ---------------------------------------------------------------------------

const KENO_PAYTABLES = Object.freeze({
  1: { 1: 3.8 },
  2: { 1: 1.0, 2: 5.0 },
  3: { 2: 2.8, 3: 18 },
  4: { 2: 1.5, 3: 6.5, 4: 45 },
  5: { 3: 3.5, 4: 15, 5: 80 },
  6: { 3: 2.2, 4: 8, 5: 35, 6: 140 },
  7: { 3: 1.5, 4: 5, 5: 20, 6: 75, 7: 250 },
  8: { 4: 3.5, 5: 12, 6: 45, 7: 150, 8: 400 },
  9: { 4: 2.5, 5: 8, 6: 28, 7: 95, 8: 250, 9: 600 },
  10: { 4: 1.8, 5: 5.5, 6: 18, 7: 60, 8: 180, 9: 450, 10: 1000 },
});

export class DiamondKenoEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
  }

  draw({ bet, picks }) {
    if (!Array.isArray(picks) || picks.length < 1 || picks.length > 10) {
      throw new PointError('INVALID_PICKS', 'Select between 1 and 10 Keno numbers');
    }
    const uniquePicks = [...new Set(picks.map(Number))];
    if (uniquePicks.length !== picks.length || uniquePicks.some((n) => !Number.isInteger(n) || n < 1 || n > 40)) {
      throw new PointError('INVALID_PICKS', 'Keno picks must be unique integers between 1 and 40');
    }

    const pool = Array.from({ length: 40 }, (_, i) => i + 1);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const drawn = pool.slice(0, 10);
    const drawnSet = new Set(drawn);
    const hits = uniquePicks.filter((n) => drawnSet.has(n));
    const paytable = KENO_PAYTABLES[uniquePicks.length] || {};
    const multiplier = paytable[hits.length] || 0;
    const payout = multiplier > 0 ? Math.round(bet * multiplier) : 0;

    return {
      picks: uniquePicks,
      drawn,
      hits,
      multiplier,
      payout,
    };
  }
}

// ---------------------------------------------------------------------------
// 11. Paradise Hi-Lo (Card Streak with Dynamic Probabilities)
// ---------------------------------------------------------------------------

function hiloValue(rank) {
  if (rank === 'A') return 1;
  if (rank === 'J') return 11;
  if (rank === 'Q') return 12;
  if (rank === 'K') return 13;
  return Number(rank);
}

export class ParadiseHiLoEngine {
  constructor(rng = defaultRng) {
    this.rng = rng;
    this.rounds = new Map();
  }

  _oddsFor(card) {
    const val = hiloValue(card.rank);
    const higherProb = (13 - val) / 13;
    const lowerProb = (val - 1) / 13;
    return {
      higherMult: higherProb > 0 ? Math.max(1.06, Number((0.97 / higherProb).toFixed(2))) : null,
      lowerMult: lowerProb > 0 ? Math.max(1.06, Number((0.97 / lowerProb).toFixed(2))) : null,
      sameMult: 11.5,
    };
  }

  startRound({ profileId, bet }) {
    const shoe = buildShoe(2, this.rng);
    const currentCard = shoe.pop();
    const round = {
      id: crypto.randomUUID(),
      profileId,
      bet,
      shoe,
      history: [currentCard],
      currentCard,
      multiplier: 1.0,
      status: 'active',
      payout: 0,
    };
    this.rounds.set(round.id, round);
    return this._public(round);
  }

  _public(round) {
    return {
      roundId: round.id,
      bet: round.bet,
      currentCard: round.currentCard,
      history: round.history,
      multiplier: round.multiplier,
      potentialPayout: Math.round(round.bet * round.multiplier),
      odds: this._oddsFor(round.currentCard),
      status: round.status,
      payout: round.payout,
    };
  }

  guess({ roundId, profileId, choice }) {
    const round = this.rounds.get(roundId);
    if (!round || round.profileId !== profileId) {
      throw new PointError('ROUND_NOT_FOUND', 'Hi-Lo round not found', 404);
    }
    if (round.status !== 'active') {
      throw new PointError('ROUND_SETTLED', 'Hi-Lo round already ended', 409);
    }
    if (!['higher', 'lower', 'same'].includes(choice)) {
      throw new PointError('INVALID_CHOICE', 'Choice must be higher, lower, or same');
    }

    const odds = this._oddsFor(round.currentCard);
    if (choice === 'higher' && !odds.higherMult) {
      throw new PointError('INVALID_CHOICE', 'Cannot pick Higher on a King');
    }
    if (choice === 'lower' && !odds.lowerMult) {
      throw new PointError('INVALID_CHOICE', 'Cannot pick Lower on an Ace');
    }

    if (round.shoe.length < 5) round.shoe = buildShoe(2, this.rng);
    const nextCard = round.shoe.pop();
    const prevVal = hiloValue(round.currentCard.rank);
    const nextVal = hiloValue(nextCard.rank);

    let wonStep = false;
    let stepMult = 1;
    if (choice === 'higher' && nextVal > prevVal) {
      wonStep = true;
      stepMult = odds.higherMult;
    } else if (choice === 'lower' && nextVal < prevVal) {
      wonStep = true;
      stepMult = odds.lowerMult;
    } else if (choice === 'same' && nextVal === prevVal) {
      wonStep = true;
      stepMult = odds.sameMult;
    }

    round.currentCard = nextCard;
    round.history.push(nextCard);

    if (!wonStep) {
      round.status = 'lost';
      round.payout = 0;
    } else {
      round.multiplier = Number((round.multiplier * stepMult).toFixed(2));
    }

    return { wonStep, ...this._public(round) };
  }

  cashout({ roundId, profileId }) {
    const round = this.rounds.get(roundId);
    if (!round || round.profileId !== profileId) {
      throw new PointError('ROUND_NOT_FOUND', 'Hi-Lo round not found', 404);
    }
    if (round.status !== 'active') {
      throw new PointError('ROUND_SETTLED', 'Hi-Lo round already ended', 409);
    }
    if (round.history.length < 2) {
      throw new PointError('NO_STREAK', 'Win at least 1 prediction before cashing out');
    }
    round.status = 'cashed_out';
    round.payout = Math.round(round.bet * round.multiplier);
    return this._public(round);
  }
}
