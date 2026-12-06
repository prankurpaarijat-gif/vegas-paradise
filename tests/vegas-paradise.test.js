import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { PointsEngine, PointError } from '../server/pointsEngine.js';
import { GameRegistry, GAME_STATUS } from '../server/gameRegistry.js';
import {
  VelvetSlotsEngine,
  RoyalBlackjackEngine,
  EmeraldRouletteEngine,
  SkylineCrashEngine,
  GoldenBaccaratEngine,
  FortuneWheelEngine,
  VegasCrapsEngine,
  ParadiseMinesEngine,
  NeonPlinkoEngine,
  DiamondKenoEngine,
  ParadiseHiLoEngine,
  scoreBlackjackHand,
} from '../server/gameEngines.js';
import { createHandler } from '../server/app.js';

function tmpStorePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vegas-paradise-'));
  return path.join(dir, 'store.json');
}

function invokeHandler(handleRequest, { method = 'GET', url = '/', body = null, token = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = new Readable({ read() {} });
    req.method = method;
    req.url = url;
    req.headers = {};
    if (body) req.headers['content-type'] = 'application/json';
    if (token) req.headers.authorization = `Bearer ${token}`;

    const chunks = [];
    let statusCode = 200;
    let headers = {};
    const res = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        cb();
      },
    });
    res.writeHead = (status, hdrs = {}) => {
      statusCode = status;
      headers = hdrs;
      return res;
    };
    res.on('finish', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      resolve({
        status: statusCode,
        headers,
        text,
        json: () => JSON.parse(text),
      });
    });
    res.on('error', reject);

    handleRequest(req, res).catch(reject);
    if (body !== null) {
      req.push(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.push(null);
  });
}

test('PointsEngine handles welcome bankroll, vault transfers, daily bonus, and promos', () => {
  const storePath = tmpStorePath();
  const engine = new PointsEngine(storePath);

  let snap = engine.getSnapshot();
  assert.equal(snap.profile.balance, 10000);
  assert.equal(snap.profile.vaultBalance, 0);
  assert.equal(snap.daily.canClaim, true);

  engine.vaultDeposit(4000);
  snap = engine.getSnapshot();
  assert.equal(snap.profile.balance, 6000);
  assert.equal(snap.profile.vaultBalance, 4000);

  assert.throws(() => engine.vaultDeposit(7000), (err) => err instanceof PointError && err.code === 'INSUFFICIENT_FUNDS');

  engine.vaultWithdraw(1500);
  snap = engine.getSnapshot();
  assert.equal(snap.profile.balance, 7500);
  assert.equal(snap.profile.vaultBalance, 2500);

  const t0 = 1_700_000_000_000;
  const daily = engine.claimDaily('guest', t0);
  assert.equal(daily.reward, 1000);
  assert.equal(daily.snapshot.profile.dailyStreak, 1);

  assert.throws(
    () => engine.claimDaily('guest', t0 + 1000),
    (err) => err instanceof PointError && err.code === 'DAILY_COOLDOWN'
  );

  const promo = engine.redeemPromo('vegas2026');
  assert.equal(promo.amount, 2500);
  assert.throws(
    () => engine.redeemPromo('VEGAS2026'),
    (err) => err instanceof PointError && err.code === 'PROMO_ALREADY_REDEEMED'
  );

  const reloaded = new PointsEngine(storePath);
  assert.equal(reloaded.getSnapshot().profile.balance, promo.snapshot.profile.balance);
});

test('GameRegistry enables all 11 non-poker games and keeps Poker coming_soon', () => {
  const registry = new GameRegistry();
  const games = registry.list();
  assert.equal(games.length, 12);

  const activeIds = [
    'velvet-slots',
    'royal-blackjack',
    'emerald-roulette',
    'skyline-crash',
    'golden-baccarat',
    'fortune-wheel',
    'vegas-craps',
    'paradise-mines',
    'neon-plinko',
    'diamond-keno',
    'paradise-hilo',
  ];
  for (const id of activeIds) {
    assert.equal(registry.isPlayable(id), true);
  }
  assert.equal(registry.get('paradise-holdem').status, GAME_STATUS.COMING_SOON);
  assert.equal(registry.isPlayable('paradise-holdem'), false);
});

test('Game engines compute valid Blackjack, Roulette, Crash, Slots, and Baccarat outcomes', () => {
  // Blackjack soft ace & blackjack check
  assert.equal(scoreBlackjackHand([{ rank: 'A', suit: '♠' }, { rank: 'K', suit: '♥' }]).isBlackjack, true);
  assert.equal(scoreBlackjackHand([{ rank: 'A', suit: '♠' }, { rank: '9', suit: '♥' }, { rank: '5', suit: '♦' }]).total, 15);

  // Slots deterministic spin -> all WILD jackpot
  const slots = new VelvetSlotsEngine(() => 0.99);
  const spinRes = slots.spin(100);
  assert.equal(spinRes.grid.length, 5);
  assert.equal(spinRes.grid[0].length, 3);
  assert.ok(spinRes.payout > 0);

  // Roulette pocket 0 -> green
  const roul = new EmeraldRouletteEngine(() => 0.0);
  const { bets } = roul.validateBets([{ type: 'straight', value: 0, amount: 50 }], 10, 25000);
  const roulRes = roul.spin(bets);
  assert.equal(roulRes.pocket, 0);
  assert.equal(roulRes.color, 'green');
  assert.equal(roulRes.payout, 1800);

  // Crash timing & cashout
  let now = 10_000;
  const crash = new SkylineCrashEngine(() => 0.9, () => now);
  const round = crash.startRound({ profileId: 'guest', bet: 100 });
  now += 5000;
  const cashed = crash.cashout(round.roundId, 'guest');
  assert.equal(cashed.status, 'cashed_out');
  assert.ok(cashed.multiplier > 1.5);
  assert.ok(cashed.payout > 150);

  // Baccarat deal produces valid hands, multi-spot payouts, and persistent shoe decrement
  const bacc = new GoldenBaccaratEngine(() => 0.25);
  assert.equal(bacc.getShoeInfo().cardsLeft, 416);
  const baccRes = bacc.deal({ bets: { banker: 200, pPair: 50 } });
  assert.ok(['player', 'banker', 'tie'].includes(baccRes.outcome));
  assert.ok(baccRes.playerTotal >= 0 && baccRes.playerTotal <= 9);
  assert.ok(baccRes.bankerTotal >= 0 && baccRes.bankerTotal <= 9);
  assert.ok(baccRes.cardsLeft < 416);

  // Wheel of Fortune
  const fortune = new FortuneWheelEngine(() => 0.99);
  const fwRes = fortune.spin({ bet: 100, mode: 'classic' });
  assert.equal(fwRes.segmentIndex, 23);
  assert.equal(fwRes.multiplier, 25);
  assert.equal(fwRes.payout, 2500);

  // Craps
  const craps = new VegasCrapsEngine(() => 0.5);
  const crapsRes = craps.roll({ profileId: 'guest', bets: { pass: 100, field: 50 } });
  assert.equal(crapsRes.dice.length, 2);
  assert.ok(crapsRes.sum >= 2 && crapsRes.sum <= 12);

  // Mines (1 mine, pick safe tile & cashout)
  const mines = new ParadiseMinesEngine(() => 0.0);
  const mStart = mines.startRound({ profileId: 'guest', bet: 100, mines: 1 });
  assert.equal(mStart.status, 'active');

  // Plinko
  const plinko = new NeonPlinkoEngine(() => 0.9);
  const pRes = plinko.drop({ bet: 100, risk: 'high' });
  assert.equal(pRes.path.length, 12);
  assert.equal(pRes.bucket, 12);
  assert.equal(pRes.payout, 5000);

  // Keno
  const keno = new DiamondKenoEngine(() => 0.3);
  const kRes = keno.draw({ bet: 100, picks: [1, 2, 3, 4, 5] });
  assert.equal(kRes.drawn.length, 10);

  // Hi-Lo
  const hilo = new ParadiseHiLoEngine(() => 0.5);
  const hStart = hilo.startRound({ profileId: 'guest', bet: 100 });
  assert.equal(hStart.status, 'active');
  assert.ok(hStart.currentCard);
});

test('HTTP play routes execute all 11 active games, remove SDK tab, and keep Poker gated', async () => {
  const storePath = tmpStorePath();
  let now = 50_000;
  const { handleRequest } = createHandler({
    storagePath: storePath,
    crashEngine: new SkylineCrashEngine(() => 0.95, () => now),
  });

  const html = (await invokeHandler(handleRequest, { method: 'GET', url: '/' })).text;
  assert.equal(html.includes('view-sdk'), false);
  assert.equal(html.includes('music-track-select'), true);

  const health = (await invokeHandler(handleRequest, { method: 'GET', url: '/api/health' })).json();
  assert.equal(health.gamesActive, 11);
  assert.equal(health.gamesCatalogCount, 12);

  // 1. Slots
  const slotsRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/velvet-slots/spin',
    body: { bet: 100 },
  });
  assert.equal(slotsRes.status, 200);
  assert.equal(slotsRes.json().grid.length, 5);

  // 2. Blackjack
  const bjStart = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/royal-blackjack/start',
    body: { bet: 100 },
  });
  assert.equal(bjStart.status, 200);
  const bjRound = bjStart.json().round;
  if (!bjRound.settled) {
    const bjStand = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/play/royal-blackjack/action',
      body: { roundId: bjRound.roundId, action: 'stand' },
    });
    assert.equal(bjStand.status, 200);
    assert.equal(bjStand.json().round.settled, true);
  }

  // 3. Roulette
  const roulRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/emerald-roulette/spin',
    body: { bets: [{ type: 'red', amount: 50 }] },
  });
  assert.equal(roulRes.status, 200);
  assert.ok(roulRes.json().pocket >= 0 && roulRes.json().pocket <= 36);

  // 4. Crash
  const crashStart = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/skyline-crash/start',
    body: { bet: 100 },
  });
  assert.equal(crashStart.status, 200);
  const crashId = crashStart.json().round.roundId;
  now += 4000;
  const crashOut = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/skyline-crash/cashout',
    body: { roundId: crashId },
  });
  assert.equal(crashOut.status, 200);
  assert.equal(crashOut.json().round.status, 'cashed_out');

  // 5. Baccarat (multi-spot & shoe check)
  const shoeRes = await invokeHandler(handleRequest, {
    method: 'GET',
    url: '/api/play/golden-baccarat/shoe',
  });
  assert.equal(shoeRes.status, 200);
  assert.equal(shoeRes.json().cardsLeft, 416);

  const baccRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/golden-baccarat/deal',
    body: { bets: { player: 100, pPair: 20 } },
  });
  assert.equal(baccRes.status, 200);
  const baccJson = baccRes.json();
  assert.ok(['player', 'banker', 'tie'].includes(baccJson.outcome));
  assert.equal(baccJson.totalStake, 120);
  assert.ok(baccJson.cardsLeft < 416);

  // 6. Wheel of Fortune
  const fwRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/fortune-wheel/spin',
    body: { bet: 100, mode: 'classic' },
  });
  assert.equal(fwRes.status, 200);
  assert.ok(fwRes.json().segmentIndex >= 0 && fwRes.json().segmentIndex < 24);

  // 7. Craps
  const crapsRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/vegas-craps/roll',
    body: { bets: { pass: 50, field: 25 } },
  });
  assert.equal(crapsRes.status, 200);
  assert.equal(crapsRes.json().dice.length, 2);

  // 8. Mines
  const minesStart = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/paradise-mines/start',
    body: { bet: 100, mines: 1 },
  });
  assert.equal(minesStart.status, 200);
  const minesRoundId = minesStart.json().round.roundId;
  const pickRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/paradise-mines/pick',
    body: { roundId: minesRoundId, tileIndex: 0 },
  });
  assert.equal(pickRes.status, 200);

  // 9. Plinko
  const plinkoRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/neon-plinko/drop',
    body: { bet: 50, risk: 'medium' },
  });
  assert.equal(plinkoRes.status, 200);
  assert.equal(plinkoRes.json().path.length, 12);

  // 10. Keno
  const kenoRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/diamond-keno/draw',
    body: { bet: 50, picks: [3, 9, 15, 22, 31] },
  });
  assert.equal(kenoRes.status, 200);
  assert.equal(kenoRes.json().drawn.length, 10);

  // 11. Hi-Lo
  const hiloStart = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/paradise-hilo/start',
    body: { bet: 50 },
  });
  assert.equal(hiloStart.status, 200);
  const hiloGuess = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/paradise-hilo/guess',
    body: { roundId: hiloStart.json().round.roundId, choice: 'same' },
  });
  assert.equal(hiloGuess.status, 200);

  // Poker stays coming_soon (409 GAME_NOT_ACTIVE)
  const pokerWager = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/games/paradise-holdem/wager',
    body: { amount: 100 },
  });
  assert.equal(pokerWager.status, 409);
  assert.equal(pokerWager.json().error.code, 'GAME_NOT_ACTIVE');

  assert.equal(html.includes('view-leaderboard'), true);
  assert.equal(html.includes('view-friends'), true);
  assert.equal(html.includes('auth-modal'), true);
  assert.equal(html.includes('donate-modal'), true);
  assert.equal(html.includes('settings-modal'), true);
  assert.equal(html.includes('hdr-tier-buff-btn'), true);
  assert.equal(html.includes('phone-bottom-nav'), true);
  assert.equal(html.includes('id="view-play"'), true);
  assert.equal(html.includes('Quit to Games'), true);
});

test('Tier Buff multiplies winning payouts by VIP multiplier while keeping losses unchanged', async () => {
  const storePath = tmpStorePath();
  const { handleRequest, store } = createHandler({
    storagePath: storePath,
    wheelRandom: undefined,
    fortuneEngine: {
      spin({ bet }) {
        return { mode: 'classic', segmentIndex: 1, multiplier: 2, label: '2x', payout: bet * 2 };
      },
    },
  });

  // Grant enough XP via Gold tier pack to unlock Silver/Gold multiplier (1.5x at 20,000 XP)
  store._getProfile('guest').xp = 20000;
  store._save();

  const toggleRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/profile/tier-buff',
    body: { active: true },
  });
  assert.equal(toggleRes.status, 200);
  assert.equal(toggleRes.json().tierBuffActive, true);
  assert.equal(toggleRes.json().snapshot.profile.tierBuffActive, true);

  const beforeBal = toggleRes.json().snapshot.profile.balance;
  // Spin Fortune Wheel winning base 200 on 100 bet -> Gold 1.5x Tier Buff makes payout 300 (+200 net)
  const winSpin = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/fortune-wheel/spin',
    body: { bet: 100 },
  });
  assert.equal(winSpin.status, 200);
  const wJson = winSpin.json();
  assert.equal(wJson.tierBuffApplied, true);
  assert.equal(wJson.tierMultiplier, 1.5);
  assert.equal(wJson.payout, 300);
  assert.equal(wJson.snapshot.profile.balance, beforeBal - 100 + 300);

  // Verify Mines safe pick + cashout also receives 1.5x Tier Buff
  const mStart = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/paradise-mines/start',
    body: { bet: 100, mines: 1 },
  });
  const rid = mStart.json().round.roundId;
  // Pick tile 0, or if deterministic bomb try tile 1..3
  let safeTilePicked = false;
  for (let idx = 0; idx < 25; idx++) {
    const pRes = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/play/paradise-mines/pick',
      body: { roundId: rid, tileIndex: idx },
    });
    if (!pRes.json().round.hitMine) {
      safeTilePicked = true;
      break;
    }
    break;
  }
  if (safeTilePicked) {
    const cRes = await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/play/paradise-mines/cashout',
      body: { roundId: rid },
    });
    assert.equal(cRes.status, 200);
    assert.equal(cRes.json().round.tierBuffApplied, true);
    assert.equal(cRes.json().round.tierMultiplier, 1.5);
  }

  // Loss keeps loss at 1.0x wager
  const balBeforeLoss = store.getSnapshot('guest').profile.balance;
  const lossPlay = store.playRound({ gameId: 'velvet-slots', wager: 100, payout: 0 }, 'guest');
  assert.equal(lossPlay.tierBuffApplied, false);
  assert.equal(lossPlay.snapshot.profile.balance, balBeforeLoss - 100);
});

test('Multi-user accounts, leaderboard rankings, friend requests, and point donations work end-to-end', async () => {
  const storePath = tmpStorePath();
  const { handleRequest } = createHandler({ storagePath: storePath });

  // Register Alice & Bob
  const aliceSignup = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/auth/signup',
    body: { username: 'alice', email: 'alice@vegas.test', password: 'password123', displayName: 'Alice Ace' },
  });
  assert.equal(aliceSignup.status, 201);
  const aliceToken = aliceSignup.json().token;
  assert.ok(aliceToken);

  const bobSignup = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/auth/signup',
    body: { username: 'bob', email: 'bob@vegas.test', password: 'password123', displayName: 'Bob Banker' },
  });
  assert.equal(bobSignup.status, 201);
  const bobToken = bobSignup.json().token;

  // Login check for Alice
  const aliceLogin = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/auth/login',
    body: { identifier: 'alice', password: 'password123' },
  });
  assert.equal(aliceLogin.status, 200);
  assert.equal(aliceLogin.json().profile.username, 'alice');

  // Alice redeems promo so she leads the Leaderboard
  await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/points/promo',
    token: aliceToken,
    body: { code: 'VEGAS2026' },
  });

  // Leaderboard shows Alice #1 with VIP tier
  const lbRes = await invokeHandler(handleRequest, {
    method: 'GET',
    url: '/api/leaderboard',
    token: bobToken,
  });
  assert.equal(lbRes.status, 200);
  const lb = lbRes.json().leaderboard;
  assert.equal(lb[0].username, 'alice');
  assert.equal(lb[0].rank, 1);
  assert.ok(lb[0].vip && lb[0].vip.name);
  assert.equal(lb[0].friendshipStatus, 'none');

  // Cannot donate before becoming friends
  const blockedDonate = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/friends/donate',
    token: aliceToken,
    body: { toUserId: 'bob', amount: 500 },
  });
  assert.equal(blockedDonate.status, 403);

  // Bob sends friend request to Alice from Leaderboard
  const reqRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/friends/request',
    token: bobToken,
    body: { targetUserId: 'alice' },
  });
  assert.equal(reqRes.status, 200);
  assert.equal(reqRes.json().status, 'pending');

  // Alice sees incoming request with Bob's VIP tier and accepts
  const aliceFriends1 = (
    await invokeHandler(handleRequest, { method: 'GET', url: '/api/friends', token: aliceToken })
  ).json();
  assert.equal(aliceFriends1.incomingRequests.length, 1);
  assert.ok(aliceFriends1.incomingRequests[0].player.vip.name);
  const reqId = aliceFriends1.incomingRequests[0].requestId;

  const acceptRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/friends/respond',
    token: aliceToken,
    body: { requestId: reqId, action: 'accept' },
  });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.json().friendsData.friends.length, 1);

  // Alice donates 1,500 PP to Bob
  const donateRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/friends/donate',
    token: aliceToken,
    body: { toUserId: 'bob', amount: 1500 },
  });
  assert.equal(donateRes.status, 200);
  assert.equal(donateRes.json().snapshot.profile.balance, 11000);

  const bobState = (
    await invokeHandler(handleRequest, { method: 'GET', url: '/api/state', token: bobToken })
  ).json();
  assert.equal(bobState.profile.balance, 11500);
  assert.equal(bobState.ledger[0].type, 'DONATION_RECEIVED');
});

test('Friends multiplayer Baccarat & Blackjack (invite, accept, play, leave ends) and single-player Spectate work end-to-end', async () => {
  const storePath = tmpStorePath();
  const { handleRequest } = createHandler({ storagePath: storePath });

  // Register Alice, Bob (friends), and Eve (stranger)
  const aliceToken = (
    await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/auth/signup',
      body: { username: 'alice', email: 'alice@mp.test', password: 'password123', displayName: 'Alice' },
    })
  ).json().token;
  const bobToken = (
    await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/auth/signup',
      body: { username: 'bob', email: 'bob@mp.test', password: 'password123', displayName: 'Bob' },
    })
  ).json().token;
  const eveToken = (
    await invokeHandler(handleRequest, {
      method: 'POST',
      url: '/api/auth/signup',
      body: { username: 'eve', email: 'eve@mp.test', password: 'password123', displayName: 'Eve' },
    })
  ).json().token;

  // Alice and Bob become friends
  await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/friends/request',
    token: aliceToken,
    body: { targetUserId: 'bob' },
  });
  const bobFriendsReq = (
    await invokeHandler(handleRequest, { method: 'GET', url: '/api/friends', token: bobToken })
  ).json();
  await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/friends/respond',
    token: bobToken,
    body: { requestId: bobFriendsReq.incomingRequests[0].requestId, action: 'accept' },
  });

  // 1. Multiplayer Golden Baccarat: Alice invites Bob -> Bob accepts -> both bet & deal -> Alice leaves -> game ends
  const baccInv = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/multiplayer/invite',
    token: aliceToken,
    body: { friendId: 'bob', gameId: 'golden-baccarat' },
  });
  assert.equal(baccInv.status, 201);
  const baccRoomId = baccInv.json().room.id;

  const bobPending = (
    await invokeHandler(handleRequest, { method: 'GET', url: '/api/friends', token: bobToken })
  ).json();
  assert.equal(bobPending.multiplayerInvites.length, 1);

  const baccAcc = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/multiplayer/respond',
    token: bobToken,
    body: { roomId: baccRoomId, action: 'accept' },
  });
  assert.equal(baccAcc.status, 200);
  assert.equal(baccAcc.json().room.status, 'active');

  // Alice syncs live chip coins BEFORE readying -> Bob sees Alice's coins in real-time
  await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${baccRoomId}/action`,
    token: aliceToken,
    body: { type: 'sync_bets', bets: { player: 250 }, ready: false },
  });
  const bobSeesCoins = (
    await invokeHandler(handleRequest, { method: 'GET', url: `/api/multiplayer/room/${baccRoomId}`, token: bobToken })
  ).json();
  assert.equal(bobSeesCoins.room.state.hostSeat.bets.player, 250);
  assert.equal(bobSeesCoins.room.state.hostSeat.ready, false);

  // Ready with 0 chips fails cleanly
  const emptyReady = await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${baccRoomId}/action`,
    token: bobToken,
    body: { type: 'place_bet', bets: {}, ready: true },
  });
  assert.equal(emptyReady.status, 400);

  const spdRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${baccRoomId}/action`,
    token: bobToken,
    body: { type: 'set_speed', speed: 'slow' },
  });
  assert.equal(spdRes.status, 200);
  assert.equal(spdRes.json().room.state.dealSpeed, 'slow');

  let dealWithPeel = null;
  for (let round = 0; round < 10; round += 1) {
    if (round > 0) {
      await invokeHandler(handleRequest, {
        method: 'POST',
        url: `/api/multiplayer/room/${baccRoomId}/action`,
        token: aliceToken,
        body: { type: 'new_round' },
      });
    }
    const hBet = await invokeHandler(handleRequest, {
      method: 'POST',
      url: `/api/multiplayer/room/${baccRoomId}/action`,
      token: aliceToken,
      body: { type: 'place_bet', bets: { player: 20 }, ready: true },
    });
    assert.equal(hBet.status, 200);
    assert.equal(hBet.json().room.state.phase, 'betting');

    const gBet = await invokeHandler(handleRequest, {
      method: 'POST',
      url: `/api/multiplayer/room/${baccRoomId}/action`,
      token: bobToken,
      body: { type: 'place_bet', bets: { banker: 20 }, ready: true },
    });
    assert.equal(gBet.status, 200);
    const dealState = gBet.json().room.state;
    assert.equal(dealState.phase, 'result');
    assert.ok(dealState.lastDeal.playerCards.length >= 2);
    assert.ok(dealState.lastDeal.bankerCards.length >= 2);
    if (dealState.lastDeal.revealState && !dealState.lastDeal.revealState.done) {
      dealWithPeel = dealState;
      break;
    }
  }

  assert.ok(dealWithPeel, 'Expected at least one Baccarat deal with a 3rd card peel within 10 rounds');
  const rs = dealWithPeel.lastDeal.revealState;
  const firstTurn = rs.turn;
  const peelOrder = [
    ...(rs.playerThirdNeeded ? ['player'] : []),
    ...(rs.bankerThirdNeeded ? ['banker'] : []),
  ];
  assert.ok(peelOrder.length >= 1);
  const firstWhich = peelOrder[0];
  if (firstWhich === 'player') {
    assert.equal(dealWithPeel.lastDeal.playerCards[2].hidden, true);
  } else {
    assert.equal(dealWithPeel.lastDeal.bankerCards[2].hidden, true);
  }
  const wrongToken = firstTurn === 'host' ? bobToken : aliceToken;
  const rightToken = firstTurn === 'host' ? aliceToken : bobToken;
  const badPeel = await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${baccRoomId}/action`,
    token: wrongToken,
    body: { type: 'reveal_third', which: firstWhich },
  });
  assert.equal(badPeel.status, 409);

  // Betting is locked while a 3rd card peel is pending
  const lockedBet = await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${baccRoomId}/action`,
    token: aliceToken,
    body: { type: 'sync_bets', bets: { player: 10 }, ready: false },
  });
  assert.equal(lockedBet.status, 409);

  const okPeel = await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${baccRoomId}/action`,
    token: rightToken,
    body: { type: 'reveal_third', which: firstWhich },
  });
  assert.equal(okPeel.status, 200);
  const afterPeel = okPeel.json().room.state;
  const expectedNextTurn = firstTurn === 'host' ? 'guest' : 'host';
  assert.equal(afterPeel.nextRevealTurn, expectedNextTurn);
  if (peelOrder.length > 1) {
    assert.equal(afterPeel.lastDeal.revealState.done, false);
    assert.equal(afterPeel.lastDeal.revealState.turn, expectedNextTurn);
    const secondWhich = peelOrder[1];
    const secondRightToken = expectedNextTurn === 'host' ? aliceToken : bobToken;
    const secondPeel = await invokeHandler(handleRequest, {
      method: 'POST',
      url: `/api/multiplayer/room/${baccRoomId}/action`,
      token: secondRightToken,
      body: { type: 'reveal_third', which: secondWhich },
    });
    assert.equal(secondPeel.status, 200);
    assert.equal(secondPeel.json().room.state.lastDeal.revealState.done, true);
    assert.equal(secondPeel.json().room.state.nextRevealTurn, firstTurn);
  } else {
    assert.equal(afterPeel.lastDeal.revealState.done, true);
  }

  // Alice leaves -> room immediately marked ended for Bob & cleared from /api/friends activeRooms
  const leaveRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${baccRoomId}/leave`,
    token: aliceToken,
    body: {},
  });
  assert.equal(leaveRes.status, 200);
  assert.equal(leaveRes.json().room.status, 'ended');
  assert.equal(leaveRes.json().room.endedReason, 'left');

  const bobFriendsAfterLeave = (
    await invokeHandler(handleRequest, { method: 'GET', url: '/api/friends', token: bobToken })
  ).json();
  assert.equal(bobFriendsAfterLeave.multiplayerInvites.length, 0);
  assert.equal(bobFriendsAfterLeave.activeRooms.length, 0);

  const bobPollAfterLeave = await invokeHandler(handleRequest, {
    method: 'GET',
    url: `/api/multiplayer/room/${baccRoomId}`,
    token: bobToken,
  });
  assert.equal(bobPollAfterLeave.json().room.status, 'ended');

  // 2. Multiplayer Royal Blackjack: invite -> accept -> live sync_bet coin visibility -> both ready -> turn enforcement -> settle
  const bjInv = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/multiplayer/invite',
    token: aliceToken,
    body: { friendId: 'bob', gameId: 'royal-blackjack' },
  });
  const bjRoomId = bjInv.json().room.id;
  await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/multiplayer/respond',
    token: bobToken,
    body: { roomId: bjRoomId, action: 'accept' },
  });
  await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${bjRoomId}/action`,
    token: aliceToken,
    body: { type: 'sync_bet', bet: 500, ready: false },
  });
  const bobSeesBjCoins = (
    await invokeHandler(handleRequest, { method: 'GET', url: `/api/multiplayer/room/${bjRoomId}`, token: bobToken })
  ).json();
  assert.equal(bobSeesBjCoins.room.state.hostSeat.bet, 500);
  assert.equal(bobSeesBjCoins.room.state.hostSeat.ready, false);

  await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${bjRoomId}/action`,
    token: aliceToken,
    body: { type: 'bet', bet: 100, ready: true },
  });
  const bjDealt = await invokeHandler(handleRequest, {
    method: 'POST',
    url: `/api/multiplayer/room/${bjRoomId}/action`,
    token: bobToken,
    body: { type: 'bet', bet: 100, ready: true },
  });
  assert.equal(bjDealt.status, 200);
  let st = bjDealt.json().room.state;
  assert.ok(st.seq >= 2);
  if (st.phase === 'playing') {
    const turnRole = st.turn;
    const activeToken = turnRole === 'host' ? aliceToken : bobToken;
    const waitingToken = turnRole === 'host' ? bobToken : aliceToken;
    const outOfTurn = await invokeHandler(handleRequest, {
      method: 'POST',
      url: `/api/multiplayer/room/${bjRoomId}/action`,
      token: waitingToken,
      body: { type: 'stand' },
    });
    assert.equal(outOfTurn.status, 409);

    // Active player hits repeatedly until done (bust or >= 21) or stands, verifying bust outcome syncs immediately
    while (st.phase === 'playing' && st.turn === turnRole) {
      const prevSeq = st.seq;
      const moveRes = await invokeHandler(handleRequest, {
        method: 'POST',
        url: `/api/multiplayer/room/${bjRoomId}/action`,
        token: activeToken,
        body: { type: 'hit' },
      });
      assert.equal(moveRes.status, 200);
      st = moveRes.json().room.state;
      assert.ok(st.seq > prevSeq);
    }
    const activeSeatAfter = st[`${turnRole}Seat`];
    assert.equal(activeSeatAfter.done, true);
    if (activeSeatAfter.score.total > 21) {
      assert.equal(activeSeatAfter.outcome, 'bust');
    }

    // Other player polls and sees exact updated state + seq + outcome before standing
    const checkRoom = (
      await invokeHandler(handleRequest, { method: 'GET', url: `/api/multiplayer/room/${bjRoomId}`, token: waitingToken })
    ).json().room;
    assert.equal(checkRoom.state.seq, st.seq);
    if (activeSeatAfter.score.total > 21) {
      assert.equal(checkRoom.state[`${turnRole}Seat`].outcome, 'bust');
    }

    if (checkRoom.state.phase === 'playing') {
      const nextToken = checkRoom.state.turn === 'host' ? aliceToken : bobToken;
      const fin = await invokeHandler(handleRequest, {
        method: 'POST',
        url: `/api/multiplayer/room/${bjRoomId}/action`,
        token: nextToken,
        body: { type: 'stand' },
      });
      assert.equal(fin.json().room.state.phase, 'settled');
      assert.ok(fin.json().room.state.lastRoundSummary);
    }
  }

  // 3. Spectator mode: Alice plays solo Velvet Slots -> Bob sees liveActivity & Spectate feed, Eve is blocked (403)
  await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/play/velvet-slots/spin',
    token: aliceToken,
    body: { bet: 100 },
  });

  const bobFriendsLive = (
    await invokeHandler(handleRequest, { method: 'GET', url: '/api/friends', token: bobToken })
  ).json();
  assert.equal(bobFriendsLive.friends[0].liveActivity.gameId, 'velvet-slots');

  const feedRes = await invokeHandler(handleRequest, {
    method: 'GET',
    url: '/api/spectate/alice',
    token: bobToken,
  });
  assert.equal(feedRes.status, 200);
  assert.equal(feedRes.json().session.gameId, 'velvet-slots');
  assert.equal(feedRes.json().session.liveState.bet, 100);

  const eveSpectate = await invokeHandler(handleRequest, {
    method: 'GET',
    url: '/api/spectate/alice',
    token: eveToken,
  });
  assert.equal(eveSpectate.status, 403);
});
