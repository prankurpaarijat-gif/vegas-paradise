import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PointsEngine, PointError, VIP_TIERS } from './pointsEngine.js';
import { SupabaseStore } from './supabaseStore.js';
import { GameRegistry } from './gameRegistry.js';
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
} from './gameEngines.js';
import {
  createInitialRoomState,
  handleBaccaratRoomAction,
  handleBlackjackRoomAction,
  refundUnsettledBlackjackOnLeave,
  sanitizeRoomForViewer,
} from './multiplayerEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      try {
        return Promise.resolve(req.body ? JSON.parse(req.body) : {});
      } catch {
        return Promise.reject(new PointError('INVALID_JSON', 'Malformed JSON body', 400));
      }
    }
    return Promise.resolve(req.body || {});
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new PointError('PAYLOAD_TOO_LARGE', 'Request body too large', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new PointError('INVALID_JSON', 'Malformed JSON body', 400));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, publicDir, res) {
  const cleanUrl = reqPath.split('?')[0];
  const relative = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
  const resolved = path.resolve(publicDir, relative);
  if (!resolved.startsWith(publicDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let target = resolved;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    const ext = path.extname(target);
    if (!ext) {
      target = path.join(publicDir, 'index.html');
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
  }

  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  fs.createReadStream(target).pipe(res);
}

export function createStoreFromEnv(storagePath) {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && anonKey && serviceRoleKey) {
    return {
      storageMode: 'cloud',
      store: new SupabaseStore({ url, anonKey, serviceRoleKey }),
    };
  }
  return {
    storageMode: 'local',
    store: new PointsEngine(storagePath),
  };
}

export function createHandler({
  storagePath = path.resolve(__dirname, '../data/store.json'),
  publicDir = DEFAULT_PUBLIC_DIR,
  engine = null,
  storageMode = null,
  registry = new GameRegistry(),
  slotsEngine = new VelvetSlotsEngine(),
  blackjackEngine = new RoyalBlackjackEngine(),
  rouletteEngine = new EmeraldRouletteEngine(),
  crashEngine = new SkylineCrashEngine(),
  baccaratEngine = new GoldenBaccaratEngine(),
  fortuneEngine = new FortuneWheelEngine(),
  crapsEngine = new VegasCrapsEngine(),
  minesEngine = new ParadiseMinesEngine(),
  plinkoEngine = new NeonPlinkoEngine(),
  kenoEngine = new DiamondKenoEngine(),
  hiloEngine = new ParadiseHiLoEngine(),
} = {}) {
  let store = engine;
  let mode = storageMode;
  if (!store) {
    const resolved = createStoreFromEnv(storagePath);
    store = resolved.store;
    mode = mode || resolved.storageMode;
  } else {
    mode = mode || (store instanceof SupabaseStore ? 'cloud' : 'local');
  }
  const realtimePublic =
    mode === 'cloud' && store?.url && store?.anonKey
      ? { url: store.url, anonKey: store.anonKey }
      : null;

  async function resolveUserId(req, allowGuestFallback = true) {
    const authHdr = req.headers?.authorization || '';
    const token = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : null;
    if (token) {
      const uid = await store.verifyToken(token);
      if (uid) return { userId: uid, authenticated: true };
      if (mode === 'cloud') {
        throw new PointError('AUTH_INVALID', 'Session expired or invalid. Please sign in again.', 401);
      }
    }
    if (mode === 'cloud' || !allowGuestFallback) {
      throw new PointError('AUTH_REQUIRED', 'Please sign in or create an account to continue.', 401);
    }
    return { userId: 'guest', authenticated: false };
  }

  function requirePlayable(gameId, bet = null) {
    const game = registry.get(gameId);
    if (!game) {
      throw new PointError('GAME_NOT_FOUND', `Unknown game "${gameId}"`, 404);
    }
    if (!registry.isPlayable(gameId)) {
      throw new PointError(
        'GAME_NOT_ACTIVE',
        `${game.name} is currently "${game.status}" and not open for play.`,
        409
      );
    }
    if (bet !== null) {
      if (!Number.isInteger(bet) || bet < game.minBet || bet > game.maxBet) {
        throw new PointError(
          'BET_OUT_OF_RANGE',
          `Bet must be an integer between ${game.minBet} and ${game.maxBet} PP`,
          400
        );
      }
    }
    return game;
  }

  const handleRequest = async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405);
        res.end('Method Not Allowed');
        return;
      }
      serveStatic(pathname, publicDir, res);
      return;
    }

    try {
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'vegas-paradise',
          storageMode: mode,
          gamesActive: registry.list().filter((g) => registry.isPlayable(g.id)).length,
          gamesCatalogCount: registry.list().length,
        });
      }

      if (method === 'GET' && pathname === '/api/games') {
        const category = url.searchParams.get('category');
        return sendJson(res, 200, { ok: true, games: registry.list(category) });
      }

      // -----------------------------------------------------------------------
      // Auth Routes (Cloud & Local Multi-User Accounts)
      // -----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/api/auth/signup') {
        const body = await readJsonBody(req);
        const result = await store.registerAccount({
          username: body.username,
          email: body.email,
          password: body.password,
          displayName: body.displayName,
        });
        return sendJson(res, 201, {
          ok: true,
          storageMode: mode,
          realtime: realtimePublic,
          token: result.token,
          ...result.snapshot,
          vipTiers: VIP_TIERS,
          games: registry.list(),
        });
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const result = await store.loginAccount({
          identifier: body.identifier || body.email || body.username,
          password: body.password,
        });
        return sendJson(res, 200, {
          ok: true,
          storageMode: mode,
          realtime: realtimePublic,
          token: result.token,
          ...result.snapshot,
          vipTiers: VIP_TIERS,
          games: registry.list(),
        });
      }

      if (method === 'GET' && pathname === '/api/state') {
        try {
          const { userId, authenticated } = await resolveUserId(req, true);
          const snapshot = await store.getSnapshot(userId);
          return sendJson(res, 200, {
            ok: true,
            authenticated,
            storageMode: mode,
            realtime: realtimePublic,
            ...snapshot,
            vipTiers: VIP_TIERS,
            games: registry.list(),
          });
        } catch (err) {
          if (err instanceof PointError && err.status === 401 && mode === 'cloud') {
            return sendJson(res, 200, {
              ok: true,
              authenticated: false,
              storageMode: mode,
              realtime: realtimePublic,
              profile: null,
              vipTiers: VIP_TIERS,
              games: registry.list(),
            });
          }
          throw err;
        }
      }

      // Authenticated / Active Player Routes
      const { userId } = await resolveUserId(req, true);

      if (method === 'POST' && pathname === '/api/profile/rename') {
        const body = await readJsonBody(req);
        const snapshot = await store.updateDisplayName(body.displayName, userId);
        return sendJson(res, 200, { ok: true, ...snapshot });
      }

      if (method === 'POST' && pathname === '/api/profile/tier-buff') {
        const body = await readJsonBody(req);
        const activeArg = typeof body.active === 'boolean' ? body.active : null;
        const result = await store.setTierBuff(activeArg, userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/profile/reset') {
        const snapshot = await store.resetActiveProfile(userId);
        return sendJson(res, 200, { ok: true, ...snapshot });
      }

      if (method === 'POST' && pathname === '/api/points/daily') {
        const result = await store.claimDaily(userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/points/faucet') {
        const result = await store.claimFaucet(userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/points/promo') {
        const body = await readJsonBody(req);
        const result = await store.redeemPromo(body.code, userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/points/package') {
        const body = await readJsonBody(req);
        const result = await store.purchaseSimulatedPackage(body.packageId, userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/vault/deposit') {
        const body = await readJsonBody(req);
        const result = await store.vaultDeposit(Number(body.amount), userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/vault/withdraw') {
        const body = await readJsonBody(req);
        const result = await store.vaultWithdraw(Number(body.amount), userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      // -----------------------------------------------------------------------
      // Leaderboard, Friends & Donations
      // -----------------------------------------------------------------------
      if (method === 'GET' && pathname === '/api/leaderboard') {
        const query = url.searchParams.get('q') || '';
        const leaderboard = await store.getLeaderboard(userId, query);
        return sendJson(res, 200, { ok: true, leaderboard });
      }

      if (method === 'GET' && pathname === '/api/friends') {
        const friendsData = await store.getFriendsData(userId);
        return sendJson(res, 200, { ok: true, ...friendsData });
      }

      if (method === 'POST' && pathname === '/api/friends/request') {
        const body = await readJsonBody(req);
        const result = await store.sendFriendRequest(userId, String(body.targetUserId || ''));
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/friends/respond') {
        const body = await readJsonBody(req);
        const result = await store.respondFriendRequest(
          userId,
          String(body.requestId || ''),
          String(body.action || '')
        );
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/friends/remove') {
        const body = await readJsonBody(req);
        const result = await store.removeFriend(userId, String(body.friendId || ''));
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && pathname === '/api/friends/donate') {
        const body = await readJsonBody(req);
        const result = await store.donatePoints(
          userId,
          String(body.toUserId || ''),
          Number(body.amount)
        );
        return sendJson(res, 200, { ok: true, ...result });
      }

      // -----------------------------------------------------------------------
      // Spectator Routes & Live Activity Telemetry
      // -----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/api/spectate/update') {
        const body = await readJsonBody(req);
        const gameId = body.gameId ? String(body.gameId) : null;
        if (gameId && !registry.isPlayable(gameId)) {
          throw new PointError('GAME_NOT_ACTIVE', 'Game is not playable', 409);
        }
        await store.publishSpectateState(userId, gameId, body.liveState || { status: 'ready' });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && pathname === '/api/spectate/clear') {
        await store.clearSpectateState(userId);
        return sendJson(res, 200, { ok: true });
      }

      const spectateMatch = pathname.match(/^\/api\/spectate\/([a-zA-Z0-9_-]+)$/);
      if (method === 'GET' && spectateMatch) {
        const feed = await store.getSpectateFeed(userId, spectateMatch[1]);
        return sendJson(res, 200, { ok: true, ...feed });
      }

      // -----------------------------------------------------------------------
      // 2-Player Friends Multiplayer (Blackjack & Baccarat)
      // -----------------------------------------------------------------------
      if (method === 'POST' && pathname === '/api/multiplayer/invite') {
        const body = await readJsonBody(req);
        const friendId = String(body.friendId || '');
        const gameId = String(body.gameId || '');
        const game = requirePlayable(gameId);
        const room = await store.createMultiplayerInvite(
          userId,
          friendId,
          game.id,
          createInitialRoomState(game.id)
        );
        return sendJson(res, 201, { ok: true, room: sanitizeRoomForViewer(room, userId) });
      }

      if (method === 'POST' && pathname === '/api/multiplayer/respond') {
        const body = await readJsonBody(req);
        const room = await store.respondMultiplayerInvite(
          userId,
          String(body.roomId || ''),
          String(body.action || '')
        );
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForViewer(room, userId) });
      }

      const mpRoomGet = pathname.match(/^\/api\/multiplayer\/room\/([a-zA-Z0-9-]+)$/);
      if (method === 'GET' && mpRoomGet) {
        const seqParam = url.searchParams.get('seq');
        const statusParam = url.searchParams.get('status');
        const knownSeq = seqParam !== null ? Number(seqParam) : null;
        const result = await store.getMultiplayerRoom(userId, mpRoomGet[1], {
          knownSeq: Number.isFinite(knownSeq) && knownSeq > 0 ? knownSeq : null,
          knownStatus: statusParam || null,
        });
        if (result?.unchanged) {
          return sendJson(res, 200, { ok: true, unchanged: true });
        }
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForViewer(result, userId) });
      }

      const mpActionMatch = pathname.match(/^\/api\/multiplayer\/room\/([a-zA-Z0-9-]+)\/action$/);
      if (method === 'POST' && mpActionMatch) {
        const body = await readJsonBody(req);
        let outcome = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const room = await store.getMultiplayerRoom(userId, mpActionMatch[1]);
            const game = requirePlayable(room.gameId);
            outcome =
              room.gameId === 'golden-baccarat'
                ? await handleBaccaratRoomAction({ room, userId, body, game, store, baccaratEngine })
                : await handleBlackjackRoomAction({ room, userId, body, game, store });
            break;
          } catch (err) {
            if (err?.code === 'ROOM_CONFLICT' && attempt < 2) continue;
            throw err;
          }
        }
        return sendJson(res, 200, { ok: true, ...outcome });
      }

      const mpLeaveMatch = pathname.match(/^\/api\/multiplayer\/room\/([a-zA-Z0-9-]+)\/leave$/);
      if (method === 'POST' && mpLeaveMatch) {
        const existing = await store.getMultiplayerRoom(userId, mpLeaveMatch[1]);
        const refundedState =
          existing.status === 'active'
            ? await refundUnsettledBlackjackOnLeave({ room: existing, store })
            : null;
        const room = await store.leaveMultiplayerRoom(userId, mpLeaveMatch[1], refundedState);
        const snapshot = await store.getSnapshot(userId);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForViewer(room, userId), snapshot });
      }

      const waitlistMatch = pathname.match(/^\/api\/games\/([a-z0-9-]+)\/waitlist$/);
      if (method === 'POST' && waitlistMatch) {
        const gameId = waitlistMatch[1];
        if (!registry.get(gameId)) {
          throw new PointError('GAME_NOT_FOUND', `Unknown game "${gameId}"`, 404);
        }
        const result = await store.toggleGameWaitlist(gameId, userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      // -----------------------------------------------------------------------
      // Authoritative Play Routes (all 11 active games; Poker stays gated)
      // -----------------------------------------------------------------------
      const applyBuffResult = (target, final, wager = null) => {
        if (!final?.tierBuffApplied) return target;
        target.basePayout = target.payout;
        target.payout = final.effectivePayout;
        target.tierBuffApplied = true;
        target.tierMultiplier = final.tierMultiplier;
        if (wager !== null) target.net = final.effectivePayout - wager;
        return target;
      };

      const spectateSafe = (gameId, payload) => {
        Promise.resolve(store.publishSpectateState(userId, gameId, payload)).catch(() => {});
      };

      if (method === 'POST' && pathname === '/api/play/velvet-slots/spin') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('velvet-slots', bet);
        const result = slotsEngine.spin(bet);
        const final = await store.playRound({ gameId: 'velvet-slots', wager: bet, payout: result.payout }, userId);
        applyBuffResult(result, final, bet);
        spectateSafe('velvet-slots', { phase: 'spun', bet, payout: result.payout, multiplier: result.multiplier, grid: result.grid, winLines: result.winLines });
        return sendJson(res, 200, { ok: true, ...result, snapshot: final.snapshot });
      }

      if (method === 'POST' && pathname === '/api/play/royal-blackjack/start') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('royal-blackjack', bet);
        const round = blackjackEngine.startRound({ profileId: userId, bet });
        const memRound = blackjackEngine.rounds.get(round.roundId);
        try {
          const final = round.settled
            ? await store.playRound(
                { gameId: 'royal-blackjack', wager: bet, payout: round.payout, roundId: round.roundId },
                userId
              )
            : await store.startRoundSession(
                { gameId: 'royal-blackjack', wager: bet, roundId: round.roundId, roundState: memRound },
                userId
              );
          applyBuffResult(round, final);
          spectateSafe('royal-blackjack', { phase: round.settled ? 'settled' : 'playing', round });
          return sendJson(res, 200, { ok: true, round, snapshot: final.snapshot });
        } catch (err) {
          blackjackEngine.rounds.delete(round.roundId);
          throw err;
        }
      }

      if (method === 'POST' && pathname === '/api/play/royal-blackjack/action') {
        const body = await readJsonBody(req);
        requirePlayable('royal-blackjack');
        const action = String(body.action || '');
        const roundId = String(body.roundId || '');
        if (!blackjackEngine.rounds.has(roundId)) {
          const saved = await store.loadRound(roundId, userId);
          if (saved) blackjackEngine.rounds.set(roundId, saved);
        }
        let doubleSnapshot = null;
        if (action === 'double') {
          const extraBet = blackjackEngine.prepareDouble({ roundId, profileId: userId });
          const doubleRes = await store.placeWager({ gameId: 'royal-blackjack', amount: extraBet, roundId }, userId);
          doubleSnapshot = doubleRes.snapshot;
        }
        const round = blackjackEngine.act({ roundId, profileId: userId, action });
        const memRound = blackjackEngine.rounds.get(roundId);
        if (round.settled && round.payout > 0) {
          const final = await store.settlePayout(
            {
              gameId: 'royal-blackjack',
              amount: round.payout,
              roundId: round.roundId,
              roundState: memRound,
              applyBuff: round.outcome !== 'push',
            },
            userId
          );
          applyBuffResult(round, final);
          spectateSafe('royal-blackjack', { phase: 'settled', round });
          return sendJson(res, 200, { ok: true, round, snapshot: final.snapshot });
        }
        await store.saveRound(roundId, userId, 'royal-blackjack', memRound);
        spectateSafe('royal-blackjack', { phase: round.settled ? 'settled' : 'playing', round });
        return sendJson(res, 200, doubleSnapshot ? { ok: true, round, snapshot: doubleSnapshot } : { ok: true, round });
      }

      if (method === 'POST' && pathname === '/api/play/emerald-roulette/spin') {
        const body = await readJsonBody(req);
        const game = requirePlayable('emerald-roulette');
        const { bets, totalAmount } = rouletteEngine.validateBets(body.bets, game.minBet, game.maxBet);
        const result = rouletteEngine.spin(bets);
        const final = await store.playRound(
          { gameId: 'emerald-roulette', wager: totalAmount, payout: result.payout },
          userId
        );
        applyBuffResult(result, final, totalAmount);
        spectateSafe('emerald-roulette', { phase: 'spun', pocket: result.pocket, color: result.color, totalStake: totalAmount, payout: result.payout });
        return sendJson(res, 200, { ok: true, ...result, totalStake: totalAmount, snapshot: final.snapshot });
      }

      if (method === 'POST' && pathname === '/api/play/skyline-crash/start') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('skyline-crash', bet);
        const round = crashEngine.startRound({
          profileId: userId,
          bet,
          autoCashout: body.autoCashout ?? null,
        });
        try {
          const wagerRes = await store.startRoundSession(
            {
              gameId: 'skyline-crash',
              wager: bet,
              roundId: round.roundId,
              roundState: crashEngine.rounds.get(round.roundId),
            },
            userId
          );
          spectateSafe('skyline-crash', { phase: 'flying', bet, round });
          return sendJson(res, 200, { ok: true, round, snapshot: wagerRes.snapshot });
        } catch (err) {
          crashEngine.rounds.delete(round.roundId);
          throw err;
        }
      }

      if (method === 'GET' && pathname === '/api/play/skyline-crash/status') {
        requirePlayable('skyline-crash');
        const roundId = url.searchParams.get('roundId') || '';
        if (!crashEngine.rounds.has(roundId)) {
          const saved = await store.loadRound(roundId, userId);
          if (saved) crashEngine.rounds.set(roundId, saved);
        }
        const status = crashEngine.getStatus(roundId, userId);
        if (status.status === 'flying') {
          return sendJson(res, 200, { ok: true, round: status });
        }
        const memRound = crashEngine.rounds.get(roundId);
        if (status.needsSettlement && status.payout > 0) {
          delete status.needsSettlement;
          const final = await store.settlePayout(
            { gameId: 'skyline-crash', amount: status.payout, roundId, roundState: memRound },
            userId
          );
          applyBuffResult(status, final);
          spectateSafe('skyline-crash', { phase: status.status, round: status });
          return sendJson(res, 200, { ok: true, round: status, snapshot: final.snapshot });
        }
        await store.saveRound(roundId, userId, 'skyline-crash', memRound);
        spectateSafe('skyline-crash', { phase: status.status, round: status });
        return sendJson(res, 200, { ok: true, round: status });
      }

      if (method === 'POST' && pathname === '/api/play/skyline-crash/cashout') {
        const body = await readJsonBody(req);
        requirePlayable('skyline-crash');
        const roundId = String(body.roundId || '');
        if (!crashEngine.rounds.has(roundId)) {
          const saved = await store.loadRound(roundId, userId);
          if (saved) crashEngine.rounds.set(roundId, saved);
        }
        const round = crashEngine.cashout(roundId, userId);
        const memRound = crashEngine.rounds.get(roundId);
        if (round.status === 'cashed_out' && round.payout > 0) {
          const final = await store.settlePayout(
            { gameId: 'skyline-crash', amount: round.payout, roundId: round.roundId, roundState: memRound },
            userId
          );
          applyBuffResult(round, final);
          spectateSafe('skyline-crash', { phase: 'cashed_out', round });
          return sendJson(res, 200, { ok: true, round, snapshot: final.snapshot });
        }
        await store.saveRound(roundId, userId, 'skyline-crash', memRound);
        spectateSafe('skyline-crash', { phase: round.status, round });
        return sendJson(res, 200, { ok: true, round });
      }

      if (method === 'GET' && pathname === '/api/play/golden-baccarat/shoe') {
        requirePlayable('golden-baccarat');
        return sendJson(res, 200, { ok: true, ...baccaratEngine.getShoeInfo() });
      }

      if (method === 'POST' && pathname === '/api/play/golden-baccarat/deal') {
        const body = await readJsonBody(req);
        const game = requirePlayable('golden-baccarat');
        const rawBets = body.bets
          ? body.bets
          : body.side
            ? { [String(body.side).toLowerCase()]: Number(body.bet) }
            : null;
        const { bets, totalStake } = baccaratEngine.validateBets(rawBets, game.minBet, game.maxBet);
        const result = baccaratEngine.deal({ bets });
        const final = await store.playRound(
          { gameId: 'golden-baccarat', wager: totalStake, payout: result.payout },
          userId
        );
        result.net = result.payout - totalStake;
        applyBuffResult(result, final, totalStake);
        spectateSafe('golden-baccarat', { phase: 'dealt', ...result, totalStake });
        return sendJson(res, 200, {
          ok: true,
          ...result,
          totalStake,
          snapshot: final.snapshot,
        });
      }

      if (method === 'POST' && pathname === '/api/play/fortune-wheel/spin') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('fortune-wheel', bet);
        const result = fortuneEngine.spin({ bet, mode: String(body.mode || 'classic') });
        const final = await store.playRound(
          { gameId: 'fortune-wheel', wager: bet, payout: result.payout },
          userId
        );
        applyBuffResult(result, final, bet);
        spectateSafe('fortune-wheel', { phase: 'spun', bet, ...result });
        return sendJson(res, 200, { ok: true, ...result, snapshot: final.snapshot });
      }

      if (method === 'GET' && pathname === '/api/play/vegas-craps/state') {
        requirePlayable('vegas-craps');
        const crapsKey = `craps:${userId}`;
        if (!crapsEngine.tables.has(userId)) {
          const saved = await store.loadRound(crapsKey, userId);
          if (saved) crapsEngine.tables.set(userId, saved);
        }
        return sendJson(res, 200, { ok: true, ...crapsEngine.getTable(userId) });
      }

      if (method === 'POST' && pathname === '/api/play/vegas-craps/roll') {
        const body = await readJsonBody(req);
        const game = requirePlayable('vegas-craps');
        const rawBets = body.bets || {};
        const totalStake = Object.values(rawBets).reduce((s, v) => s + Number(v || 0), 0);
        if (!Number.isInteger(totalStake) || totalStake < game.minBet || totalStake > game.maxBet) {
          throw new PointError(
            'BET_OUT_OF_RANGE',
            `Total craps stake must be between ${game.minBet} and ${game.maxBet} PP`
          );
        }
        const crapsKey = `craps:${userId}`;
        if (!crapsEngine.tables.has(userId)) {
          const saved = await store.loadRound(crapsKey, userId);
          if (saved) crapsEngine.tables.set(userId, saved);
        }
        const result = crapsEngine.roll({ profileId: userId, bets: rawBets });
        const [final] = await Promise.all([
          store.playRound({ gameId: 'vegas-craps', wager: totalStake, payout: result.payout }, userId),
          store.saveRound(crapsKey, userId, 'vegas-craps', crapsEngine.getTable(userId)),
        ]);
        applyBuffResult(result, final, totalStake);
        spectateSafe('vegas-craps', { phase: 'rolled', ...result });
        return sendJson(res, 200, { ok: true, ...result, snapshot: final.snapshot });
      }

      const serializeMines = (m) => ({
        ...m,
        mineSet: Array.from(m.mineSet),
        revealed: Array.from(m.revealed),
      });

      if (method === 'POST' && pathname === '/api/play/paradise-mines/start') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('paradise-mines', bet);
        const round = minesEngine.startRound({
          profileId: userId,
          bet,
          mines: Number(body.mines || 3),
        });
        const memRound = minesEngine.rounds.get(round.roundId);
        try {
          const wagerRes = await store.startRoundSession(
            { gameId: 'paradise-mines', wager: bet, roundId: round.roundId, roundState: serializeMines(memRound) },
            userId
          );
          spectateSafe('paradise-mines', { phase: round.status, round });
          return sendJson(res, 200, { ok: true, round, snapshot: wagerRes.snapshot });
        } catch (err) {
          minesEngine.rounds.delete(round.roundId);
          throw err;
        }
      }

      if (method === 'POST' && pathname === '/api/play/paradise-mines/pick') {
        const body = await readJsonBody(req);
        requirePlayable('paradise-mines');
        const roundId = String(body.roundId || '');
        if (!minesEngine.rounds.has(roundId)) {
          const saved = await store.loadRound(roundId, userId);
          if (saved) {
            minesEngine.rounds.set(roundId, {
              ...saved,
              mineSet: new Set(saved.mineSet),
              revealed: new Set(saved.revealed),
            });
          }
        }
        const round = minesEngine.pick({
          roundId,
          profileId: userId,
          tileIndex: Number(body.tileIndex),
        });
        const serialized = serializeMines(minesEngine.rounds.get(roundId));
        if (round.status === 'cashed_out' && round.payout > 0) {
          const final = await store.settlePayout(
            { gameId: 'paradise-mines', amount: round.payout, roundId: round.roundId, roundState: serialized },
            userId
          );
          applyBuffResult(round, final);
          spectateSafe('paradise-mines', { phase: round.status, round });
          return sendJson(res, 200, { ok: true, round, snapshot: final.snapshot });
        }
        await store.saveRound(roundId, userId, 'paradise-mines', serialized);
        spectateSafe('paradise-mines', { phase: round.status, round });
        return sendJson(res, 200, { ok: true, round });
      }

      if (method === 'POST' && pathname === '/api/play/paradise-mines/cashout') {
        const body = await readJsonBody(req);
        requirePlayable('paradise-mines');
        const roundId = String(body.roundId || '');
        if (!minesEngine.rounds.has(roundId)) {
          const saved = await store.loadRound(roundId, userId);
          if (saved) {
            minesEngine.rounds.set(roundId, {
              ...saved,
              mineSet: new Set(saved.mineSet),
              revealed: new Set(saved.revealed),
            });
          }
        }
        const round = minesEngine.cashout({ roundId, profileId: userId });
        const serialized = serializeMines(minesEngine.rounds.get(roundId));
        if (round.payout > 0) {
          const final = await store.settlePayout(
            { gameId: 'paradise-mines', amount: round.payout, roundId: round.roundId, roundState: serialized },
            userId
          );
          applyBuffResult(round, final);
          spectateSafe('paradise-mines', { phase: round.status, round });
          return sendJson(res, 200, { ok: true, round, snapshot: final.snapshot });
        }
        await store.saveRound(roundId, userId, 'paradise-mines', serialized);
        spectateSafe('paradise-mines', { phase: round.status, round });
        return sendJson(res, 200, { ok: true, round });
      }

      if (method === 'POST' && pathname === '/api/play/neon-plinko/drop') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('neon-plinko', bet);
        const result = plinkoEngine.drop({ bet, risk: String(body.risk || 'medium') });
        const final = await store.playRound(
          { gameId: 'neon-plinko', wager: bet, payout: result.payout },
          userId
        );
        applyBuffResult(result, final, bet);
        spectateSafe('neon-plinko', { phase: 'dropped', bet, ...result });
        return sendJson(res, 200, { ok: true, ...result, snapshot: final.snapshot });
      }

      if (method === 'POST' && pathname === '/api/play/diamond-keno/draw') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('diamond-keno', bet);
        const result = kenoEngine.draw({ bet, picks: body.picks });
        const final = await store.playRound(
          { gameId: 'diamond-keno', wager: bet, payout: result.payout },
          userId
        );
        applyBuffResult(result, final, bet);
        spectateSafe('diamond-keno', { phase: 'drawn', bet, ...result });
        return sendJson(res, 200, { ok: true, ...result, snapshot: final.snapshot });
      }

      if (method === 'POST' && pathname === '/api/play/paradise-hilo/start') {
        const body = await readJsonBody(req);
        const bet = Number(body.bet);
        requirePlayable('paradise-hilo', bet);
        const round = hiloEngine.startRound({ profileId: userId, bet });
        try {
          const wagerRes = await store.startRoundSession(
            {
              gameId: 'paradise-hilo',
              wager: bet,
              roundId: round.roundId,
              roundState: hiloEngine.rounds.get(round.roundId),
            },
            userId
          );
          spectateSafe('paradise-hilo', { phase: round.status, round });
          return sendJson(res, 200, { ok: true, round, snapshot: wagerRes.snapshot });
        } catch (err) {
          hiloEngine.rounds.delete(round.roundId);
          throw err;
        }
      }

      if (method === 'POST' && pathname === '/api/play/paradise-hilo/guess') {
        const body = await readJsonBody(req);
        requirePlayable('paradise-hilo');
        const roundId = String(body.roundId || '');
        if (!hiloEngine.rounds.has(roundId)) {
          const saved = await store.loadRound(roundId, userId);
          if (saved) hiloEngine.rounds.set(roundId, saved);
        }
        const round = hiloEngine.guess({
          roundId,
          profileId: userId,
          choice: String(body.choice || ''),
        });
        await store.saveRound(roundId, userId, 'paradise-hilo', hiloEngine.rounds.get(roundId));
        spectateSafe('paradise-hilo', { phase: round.status, round });
        return sendJson(res, 200, { ok: true, round });
      }

      if (method === 'POST' && pathname === '/api/play/paradise-hilo/cashout') {
        const body = await readJsonBody(req);
        requirePlayable('paradise-hilo');
        const roundId = String(body.roundId || '');
        if (!hiloEngine.rounds.has(roundId)) {
          const saved = await store.loadRound(roundId, userId);
          if (saved) hiloEngine.rounds.set(roundId, saved);
        }
        const round = hiloEngine.cashout({ roundId, profileId: userId });
        const memRound = hiloEngine.rounds.get(roundId);
        if (round.payout > 0) {
          const final = await store.settlePayout(
            { gameId: 'paradise-hilo', amount: round.payout, roundId: round.roundId, roundState: memRound },
            userId
          );
          applyBuffResult(round, final);
          spectateSafe('paradise-hilo', { phase: round.status, round });
          return sendJson(res, 200, { ok: true, round, snapshot: final.snapshot });
        }
        await store.saveRound(roundId, userId, 'paradise-hilo', memRound);
        spectateSafe('paradise-hilo', { phase: round.status, round });
        return sendJson(res, 200, { ok: true, round });
      }

      // Generic Game SDK endpoints (also gated by registry.isPlayable)
      const gameActionMatch = pathname.match(/^\/api\/games\/([a-z0-9-]+)\/(wager|payout)$/);
      if (method === 'POST' && gameActionMatch) {
        const [, gameId, action] = gameActionMatch;
        const body = await readJsonBody(req);
        const amount = Number(body.amount);
        requirePlayable(gameId, action === 'wager' ? amount : null);
        if (action === 'wager') {
          const result = await store.placeWager({ gameId, amount, roundId: body.roundId || null }, userId);
          return sendJson(res, 200, { ok: true, ...result });
        }
        const result = await store.settlePayout({ gameId, amount, roundId: body.roundId || null }, userId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      return sendJson(res, 404, {
        ok: false,
        error: { code: 'NOT_FOUND', message: `Route ${method} ${pathname} not found` },
      });
    } catch (err) {
      if (err instanceof PointError) {
        return sendJson(res, err.status, {
          ok: false,
          error: { code: err.code, message: err.message },
        });
      }
      return sendJson(res, 500, {
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' },
      });
    }
  };

  return { handleRequest, store, storageMode: mode, registry };
}

export function createApp(options = {}) {
  const { handleRequest, store, storageMode, registry } = createHandler(options);
  const server = http.createServer(handleRequest);
  return { server, store, storageMode, registry };
}
