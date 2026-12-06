import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const VIP_TIERS = Object.freeze([
  { id: 'bronze', name: 'Bronze Lounge', minXp: 0, dailyMultiplier: 1.0, reloadBonus: 0, color: '#cd7f32' },
  { id: 'silver', name: 'Silver Velvet', minXp: 5000, dailyMultiplier: 1.25, reloadBonus: 250, color: '#c0c7d1' },
  { id: 'gold', name: 'Gold Strip', minXp: 20000, dailyMultiplier: 1.5, reloadBonus: 500, color: '#d4af37' },
  { id: 'platinum', name: 'Platinum Suite', minXp: 60000, dailyMultiplier: 2.0, reloadBonus: 1000, color: '#7dd3fc' },
  { id: 'diamond', name: 'Diamond Penthouse', minXp: 150000, dailyMultiplier: 2.5, reloadBonus: 2000, color: '#a78bfa' },
  { id: 'royal', name: 'Royal Paradise', minXp: 400000, dailyMultiplier: 3.5, reloadBonus: 5000, color: '#fb7185' },
]);

export const PROMO_CODES = Object.freeze({
  VEGAS2026: { amount: 2500, label: 'Vegas 2026 Welcome Boost' },
  PARADISEVIP: { amount: 5000, label: 'Paradise VIP Drop' },
  HIGHROLLER: { amount: 10000, label: 'High Roller Chip Grant' },
});

export const DAILY_BASE_REWARD = 1000;
export const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const FAUCET_THRESHOLD = 500;
export const FAUCET_AMOUNT = 1500;

export class PointError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'PointError';
    this.code = code;
    this.status = status;
  }
}

export function computeVipTier(xp) {
  let current = VIP_TIERS[0];
  let next = VIP_TIERS[1] || null;
  for (let i = 0; i < VIP_TIERS.length; i++) {
    if (xp >= VIP_TIERS[i].minXp) {
      current = VIP_TIERS[i];
      next = VIP_TIERS[i + 1] || null;
    }
  }
  const progress = next
    ? Math.min(1, Math.max(0, (xp - current.minXp) / (next.minXp - current.minXp)))
    : 1;
  return { current, next, progress };
}

function createDefaultProfile(id = 'guest', displayName = 'High Roller', extra = {}) {
  const now = new Date().toISOString();
  return {
    id,
    username: extra.username || id,
    email: extra.email || null,
    passwordHash: extra.passwordHash || null,
    displayName,
    balance: 10000,
    vaultBalance: 0,
    xp: 1200,
    totalEarned: 10000,
    totalWagered: 0,
    totalWonFromGames: 0,
    gamesPlayed: 0,
    biggestWin: 0,
    dailyStreak: 0,
    lastDailyClaimAt: null,
    redeemedPromos: [],
    waitlistedGames: [],
    tierBuffActive: false,
    createdAt: now,
    updatedAt: now,
    ledger: [
      {
        id: crypto.randomUUID(),
        type: 'WELCOME_BONUS',
        category: 'bonus',
        amount: 10000,
        balanceAfter: 10000,
        vaultAfter: 0,
        description: 'Vegas Paradise Welcome Bankroll',
        gameId: null,
        createdAt: now,
      },
    ],
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  return keyBuf.length === derived.length && crypto.timingSafeEqual(keyBuf, derived);
}

export class PointsEngine {
  constructor(storagePath = null, sessionSecret = null) {
    this.storagePath = storagePath;
    this.sessionSecret =
      sessionSecret ||
      process.env.SESSION_SECRET ||
      crypto.createHash('sha256').update(storagePath || 'vegas-paradise-dev-secret').digest('hex');
    this.state = {
      activeProfileId: 'guest',
      profiles: {
        guest: createDefaultProfile('guest', 'High Roller'),
      },
      friendships: [],
      spectateSessions: {},
      multiplayerRooms: [],
    };
    if (this.storagePath) {
      this._load();
    }
  }

  _load() {
    try {
      if (fs.existsSync(this.storagePath)) {
        const raw = fs.readFileSync(this.storagePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.profiles && typeof parsed.profiles === 'object') {
          this.state = {
            activeProfileId: parsed.activeProfileId || 'guest',
            profiles: parsed.profiles,
            friendships: Array.isArray(parsed.friendships) ? parsed.friendships : [],
            spectateSessions: parsed.spectateSessions && typeof parsed.spectateSessions === 'object' ? parsed.spectateSessions : {},
            multiplayerRooms: Array.isArray(parsed.multiplayerRooms) ? parsed.multiplayerRooms : [],
          };
        }
      } else {
        this._save();
      }
    } catch {
      this._save();
    }
  }

  _save() {
    if (!this.storagePath) return;
    const dir = path.dirname(this.storagePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.storagePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.storagePath);
  }

  _getProfile(profileId = this.state.activeProfileId) {
    const profile = this.state.profiles[profileId];
    if (!profile) {
      throw new PointError('PROFILE_NOT_FOUND', `Profile "${profileId}" does not exist`, 404);
    }
    return profile;
  }

  _assertPositiveInt(amount, field = 'amount') {
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0) {
      throw new PointError('INVALID_AMOUNT', `${field} must be a positive integer`);
    }
  }

  _recordTx(profile, { type, category, amount, description, gameId = null, xpDelta = 0 }) {
    const now = new Date().toISOString();
    profile.xp = Math.max(0, profile.xp + xpDelta);
    profile.updatedAt = now;
    const entry = {
      id: crypto.randomUUID(),
      type,
      category,
      amount,
      balanceAfter: profile.balance,
      vaultAfter: profile.vaultBalance,
      description,
      gameId,
      createdAt: now,
    };
    profile.ledger.unshift(entry);
    if (profile.ledger.length > 250) {
      profile.ledger = profile.ledger.slice(0, 250);
    }
    this._save();
    return entry;
  }

  getSnapshot(profileId = this.state.activeProfileId, nowMs = Date.now()) {
    const profile = this._getProfile(profileId);
    const vip = computeVipTier(profile.xp);
    const lastClaimMs = profile.lastDailyClaimAt ? Date.parse(profile.lastDailyClaimAt) : 0;
    const nextClaimAtMs = lastClaimMs ? lastClaimMs + DAILY_COOLDOWN_MS : 0;
    const canClaimDaily = !lastClaimMs || nowMs >= nextClaimAtMs;
    const dailyCooldownRemainingMs = canClaimDaily ? 0 : Math.max(0, nextClaimAtMs - nowMs);
    const nextStreak = lastClaimMs && nowMs - lastClaimMs > DAILY_COOLDOWN_MS * 2 ? 1 : profile.dailyStreak + 1;
    const streakBonusPct = Math.min(60, Math.max(0, (nextStreak - 1) * 10));
    const estimatedDailyReward = Math.round(
      DAILY_BASE_REWARD * vip.current.dailyMultiplier * (1 + streakBonusPct / 100)
    );

    return {
      profile: {
        id: profile.id,
        username: profile.username || profile.id,
        displayName: profile.displayName,
        balance: profile.balance,
        vaultBalance: profile.vaultBalance,
        netWorth: profile.balance + profile.vaultBalance,
        xp: profile.xp,
        totalEarned: profile.totalEarned,
        totalWagered: profile.totalWagered,
        totalWonFromGames: profile.totalWonFromGames || 0,
        gamesPlayed: profile.gamesPlayed || 0,
        biggestWin: profile.biggestWin || 0,
        dailyStreak: profile.dailyStreak,
        lastDailyClaimAt: profile.lastDailyClaimAt,
        redeemedPromos: [...profile.redeemedPromos],
        waitlistedGames: [...profile.waitlistedGames],
        tierBuffActive: Boolean(profile.tierBuffActive),
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
      },
      vip,
      daily: {
        canClaim: canClaimDaily,
        cooldownRemainingMs: dailyCooldownRemainingMs,
        estimatedReward: estimatedDailyReward,
        nextStreak,
      },
      faucet: {
        eligible: profile.balance < FAUCET_THRESHOLD,
        threshold: FAUCET_THRESHOLD,
        amount: FAUCET_AMOUNT + vip.current.reloadBonus,
      },
      ledger: profile.ledger,
      profiles: Object.values(this.state.profiles).map((p) => ({
        id: p.id,
        displayName: p.displayName,
        balance: p.balance,
        vaultBalance: p.vaultBalance,
        vip: computeVipTier(p.xp).current.name,
      })),
    };
  }

  switchOrCreateProfile(id, displayName) {
    const cleanId = String(id || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (!cleanId) {
      throw new PointError('INVALID_PROFILE', 'Profile id must contain alphanumeric characters');
    }
    if (!this.state.profiles[cleanId]) {
      const name = String(displayName || cleanId).trim().slice(0, 32) || 'Player';
      this.state.profiles[cleanId] = createDefaultProfile(cleanId, name);
    } else if (displayName && String(displayName).trim()) {
      this.state.profiles[cleanId].displayName = String(displayName).trim().slice(0, 32);
    }
    this.state.activeProfileId = cleanId;
    this._save();
    return this.getSnapshot(cleanId);
  }

  updateDisplayName(displayName, profileId = this.state.activeProfileId) {
    const profile = this._getProfile(profileId);
    const cleaned = String(displayName || '').trim().slice(0, 32);
    if (!cleaned) {
      throw new PointError('INVALID_NAME', 'Display name cannot be empty');
    }
    profile.displayName = cleaned;
    profile.updatedAt = new Date().toISOString();
    this._save();
    return this.getSnapshot(profileId);
  }

  claimDaily(profileId = this.state.activeProfileId, nowMs = Date.now()) {
    const profile = this._getProfile(profileId);
    const lastMs = profile.lastDailyClaimAt ? Date.parse(profile.lastDailyClaimAt) : 0;
    if (lastMs && nowMs < lastMs + DAILY_COOLDOWN_MS) {
      const remainingSec = Math.ceil((lastMs + DAILY_COOLDOWN_MS - nowMs) / 1000);
      throw new PointError(
        'DAILY_COOLDOWN',
        `Daily bonus already claimed. Next drop in ${remainingSec}s`,
        429
      );
    }

    const streakBroken = lastMs && nowMs - lastMs > DAILY_COOLDOWN_MS * 2;
    profile.dailyStreak = streakBroken ? 1 : profile.dailyStreak + 1;
    profile.lastDailyClaimAt = new Date(nowMs).toISOString();

    const vip = computeVipTier(profile.xp);
    const streakBonusPct = Math.min(60, Math.max(0, (profile.dailyStreak - 1) * 10));
    const reward = Math.round(
      DAILY_BASE_REWARD * vip.current.dailyMultiplier * (1 + streakBonusPct / 100)
    );

    profile.balance += reward;
    profile.totalEarned += reward;
    const tx = this._recordTx(profile, {
      type: 'DAILY_BONUS',
      category: 'bonus',
      amount: reward,
      xpDelta: 250,
      description: `Daily Paradise Drop (Day ${profile.dailyStreak} · ${vip.current.name})`,
    });

    return { reward, transaction: tx, snapshot: this.getSnapshot(profileId, nowMs) };
  }

  claimFaucet(profileId = this.state.activeProfileId) {
    const profile = this._getProfile(profileId);
    if (profile.balance >= FAUCET_THRESHOLD) {
      throw new PointError(
        'FAUCET_NOT_ELIGIBLE',
        `Free reload is available when active balance is below ${FAUCET_THRESHOLD} PP`
      );
    }
    const vip = computeVipTier(profile.xp);
    const grant = FAUCET_AMOUNT + vip.current.reloadBonus;
    profile.balance += grant;
    profile.totalEarned += grant;
    const tx = this._recordTx(profile, {
      type: 'FREE_RELOAD',
      category: 'bonus',
      amount: grant,
      xpDelta: 100,
      description: `Emergency Chip Reload (${vip.current.name})`,
    });
    return { grant, transaction: tx, snapshot: this.getSnapshot(profileId) };
  }

  redeemPromo(code, profileId = this.state.activeProfileId) {
    const profile = this._getProfile(profileId);
    const normalized = String(code || '').trim().toUpperCase();
    const promo = PROMO_CODES[normalized];
    if (!promo) {
      throw new PointError('INVALID_PROMO', 'Promo code is invalid or expired', 404);
    }
    if (profile.redeemedPromos.includes(normalized)) {
      throw new PointError('PROMO_ALREADY_REDEEMED', `Promo code "${normalized}" already claimed`, 409);
    }

    profile.redeemedPromos.push(normalized);
    profile.balance += promo.amount;
    profile.totalEarned += promo.amount;
    const tx = this._recordTx(profile, {
      type: 'PROMO_CODE',
      category: 'promo',
      amount: promo.amount,
      xpDelta: 300,
      description: `Promo "${normalized}" — ${promo.label}`,
    });
    return { code: normalized, amount: promo.amount, transaction: tx, snapshot: this.getSnapshot(profileId) };
  }

  purchaseSimulatedPackage(packageId, profileId = this.state.activeProfileId) {
    const packages = {
      starter: { amount: 5000, xp: 500, label: 'Starter Stack (5,000 PP)' },
      highroller: { amount: 25000, xp: 2500, label: 'Strip High Roller (25,000 PP)' },
      penthouse: { amount: 100000, xp: 10000, label: 'Penthouse Vault Pack (100,000 PP)' },
    };
    const pack = packages[packageId];
    if (!pack) {
      throw new PointError('INVALID_PACKAGE', 'Unknown point package', 404);
    }
    const profile = this._getProfile(profileId);
    profile.balance += pack.amount;
    profile.totalEarned += pack.amount;
    const tx = this._recordTx(profile, {
      type: 'CHIP_GRANT',
      category: 'cashier',
      amount: pack.amount,
      xpDelta: pack.xp,
      description: `Simulated Cashier: ${pack.label}`,
    });
    return { package: pack, transaction: tx, snapshot: this.getSnapshot(profileId) };
  }

  vaultDeposit(amount, profileId = this.state.activeProfileId) {
    this._assertPositiveInt(amount, 'amount');
    const profile = this._getProfile(profileId);
    if (profile.balance < amount) {
      throw new PointError('INSUFFICIENT_FUNDS', 'Insufficient active balance to move to Vault');
    }
    profile.balance -= amount;
    profile.vaultBalance += amount;
    const tx = this._recordTx(profile, {
      type: 'VAULT_DEPOSIT',
      category: 'vault',
      amount: -amount,
      description: `Secured ${amount.toLocaleString('en-US')} PP in Paradise Vault`,
    });
    return { transaction: tx, snapshot: this.getSnapshot(profileId) };
  }

  vaultWithdraw(amount, profileId = this.state.activeProfileId) {
    this._assertPositiveInt(amount, 'amount');
    const profile = this._getProfile(profileId);
    if (profile.vaultBalance < amount) {
      throw new PointError('INSUFFICIENT_VAULT', 'Insufficient Vault balance');
    }
    profile.vaultBalance -= amount;
    profile.balance += amount;
    const tx = this._recordTx(profile, {
      type: 'VAULT_WITHDRAW',
      category: 'vault',
      amount,
      description: `Withdrew ${amount.toLocaleString('en-US')} PP from Paradise Vault`,
    });
    return { transaction: tx, snapshot: this.getSnapshot(profileId) };
  }

  setTierBuff(active = null, profileId = this.state.activeProfileId) {
    const profile = this._getProfile(profileId);
    const nextActive = typeof active === 'boolean' ? active : !Boolean(profile.tierBuffActive);
    profile.tierBuffActive = nextActive;
    profile.updatedAt = new Date().toISOString();
    this._save();
    return { tierBuffActive: nextActive, snapshot: this.getSnapshot(profileId) };
  }

  toggleGameWaitlist(gameId, profileId = this.state.activeProfileId) {
    const profile = this._getProfile(profileId);
    const idx = profile.waitlistedGames.indexOf(gameId);
    let waitlisted;
    if (idx >= 0) {
      profile.waitlistedGames.splice(idx, 1);
      waitlisted = false;
    } else {
      profile.waitlistedGames.push(gameId);
      waitlisted = true;
    }
    profile.updatedAt = new Date().toISOString();
    this._save();
    return { gameId, waitlisted, snapshot: this.getSnapshot(profileId) };
  }

  /**
   * Future Game SDK Hook: Debit a wager when a game round starts.
   * Not exposed to playable games yet while all games remain `coming_soon`.
   */
  placeWager({ gameId, amount, roundId = null }, profileId = this.state.activeProfileId) {
    this._assertPositiveInt(amount, 'wager amount');
    if (!gameId) {
      throw new PointError('INVALID_GAME', 'gameId is required for wager');
    }
    const profile = this._getProfile(profileId);
    if (profile.balance < amount) {
      throw new PointError('INSUFFICIENT_FUNDS', 'Insufficient active balance for wager');
    }
    profile.balance -= amount;
    profile.totalWagered += amount;
    profile.gamesPlayed = (profile.gamesPlayed || 0) + 1;
    const xpGain = Math.max(1, Math.floor(amount * 0.25));
    const tx = this._recordTx(profile, {
      type: 'GAME_WAGER',
      category: 'game',
      amount: -amount,
      xpDelta: xpGain,
      gameId,
      description: `Wager in ${gameId}${roundId ? ` (#${roundId})` : ''}`,
    });
    return { transaction: tx, snapshot: this.getSnapshot(profileId) };
  }

  startRoundSession({ gameId, wager, roundId }, profileId = this.state.activeProfileId) {
    return this.placeWager({ gameId, amount: wager, roundId }, profileId);
  }

  /**
   * Future Game SDK Hook: Credit a payout when a game round settles.
   */
  settlePayout({ gameId, amount, roundId = null, applyBuff = true }, profileId = this.state.activeProfileId) {
    this._assertPositiveInt(amount, 'payout amount');
    if (!gameId) {
      throw new PointError('INVALID_GAME', 'gameId is required for payout');
    }
    const profile = this._getProfile(profileId);
    const vip = computeVipTier(profile.xp);
    const tierMult = profile.tierBuffActive ? vip.current.dailyMultiplier : 1.0;
    const buffApplied = Boolean(applyBuff && tierMult > 1.0);
    const effectivePayout = buffApplied ? Math.round(amount * tierMult) : amount;
    const buffNote = buffApplied ? ` [⚡ ${tierMult}x Tier Buff]` : '';
    profile.balance += effectivePayout;
    profile.totalEarned += effectivePayout;
    profile.totalWonFromGames = (profile.totalWonFromGames || 0) + effectivePayout;
    profile.biggestWin = Math.max(profile.biggestWin || 0, effectivePayout);
    const tx = this._recordTx(profile, {
      type: 'GAME_PAYOUT',
      category: 'game',
      amount: effectivePayout,
      gameId,
      description: `Payout from ${gameId}${roundId ? ` (#${roundId})` : ''}${buffNote}`,
    });
    return {
      transaction: tx,
      effectivePayout,
      tierMultiplier: tierMult,
      tierBuffApplied: buffApplied,
      snapshot: this.getSnapshot(profileId),
    };
  }

  playRound({ gameId, wager, payout = 0, roundId = null }, profileId = this.state.activeProfileId) {
    const res = this.placeWager({ gameId, amount: wager, roundId }, profileId);
    if (payout > 0) {
      return this.settlePayout({ gameId, amount: payout, roundId, applyBuff: payout > wager }, profileId);
    }
    return { ...res, effectivePayout: 0, tierMultiplier: 1.0, tierBuffApplied: false };
  }

  resetActiveProfile(profileId = this.state.activeProfileId) {
    const existing = this._getProfile(profileId);
    this.state.profiles[profileId] = createDefaultProfile(profileId, existing.displayName, {
      username: existing.username || existing.id,
      email: existing.email || null,
      passwordHash: existing.passwordHash || null,
    });
    this._save();
    return this.getSnapshot(profileId);
  }

  // -------------------------------------------------------------------------
  // Multi-User Authentication (Local Store Mode)
  // -------------------------------------------------------------------------
  issueToken(userId) {
    const payload = Buffer.from(JSON.stringify({ uid: userId, iat: Date.now() })).toString('base64url');
    const sig = crypto.createHmac('sha256', this.sessionSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyToken(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const [payload, sig] = token.split('.');
    const expected = crypto.createHmac('sha256', this.sessionSecret).update(payload).digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!data?.uid || !this.state.profiles[data.uid]) return null;
      return data.uid;
    } catch {
      return null;
    }
  }

  registerAccount({ username, email, password, displayName }) {
    const cleanUsername = String(username || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (cleanUsername.length < 3 || cleanUsername.length > 24) {
      throw new PointError('INVALID_USERNAME', 'Username must be 3–24 alphanumeric characters');
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new PointError('INVALID_EMAIL', 'A valid email address is required');
    }
    if (!password || String(password).length < 6) {
      throw new PointError('INVALID_PASSWORD', 'Password must be at least 6 characters');
    }
    if (this.state.profiles[cleanUsername]) {
      throw new PointError('USERNAME_TAKEN', `Username "@${cleanUsername}" is already registered`, 409);
    }
    for (const p of Object.values(this.state.profiles)) {
      if (p.email && p.email.toLowerCase() === cleanEmail) {
        throw new PointError('EMAIL_TAKEN', 'An account with this email already exists', 409);
      }
    }

    const name = String(displayName || username).trim().slice(0, 32) || cleanUsername;
    this.state.profiles[cleanUsername] = createDefaultProfile(cleanUsername, name, {
      username: cleanUsername,
      email: cleanEmail,
      passwordHash: hashPassword(password),
    });
    this._save();
    return {
      token: this.issueToken(cleanUsername),
      snapshot: this.getSnapshot(cleanUsername),
    };
  }

  loginAccount({ identifier, password }) {
    const rawId = String(identifier || '').trim().toLowerCase();
    if (!rawId || !password) {
      throw new PointError('INVALID_CREDENTIALS', 'Email/username and password are required', 401);
    }
    const user = Object.values(this.state.profiles).find(
      (p) => p.id === rawId || (p.username && p.username.toLowerCase() === rawId) || (p.email && p.email.toLowerCase() === rawId)
    );
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      throw new PointError('INVALID_CREDENTIALS', 'Invalid username/email or password', 401);
    }
    return {
      token: this.issueToken(user.id),
      snapshot: this.getSnapshot(user.id),
    };
  }

  // -------------------------------------------------------------------------
  // Leaderboard, Friends & Donations
  // -------------------------------------------------------------------------
  _findFriendship(userA, userB) {
    return (this.state.friendships || []).find(
      (f) => (f.fromUserId === userA && f.toUserId === userB) || (f.fromUserId === userB && f.toUserId === userA)
    );
  }

  _publicPlayerSummary(profile) {
    const vip = computeVipTier(profile.xp || 0);
    return {
      id: profile.id,
      username: profile.username || profile.id,
      displayName: profile.displayName,
      balance: profile.balance,
      vaultBalance: profile.vaultBalance,
      netWorth: profile.balance + profile.vaultBalance,
      xp: profile.xp || 0,
      gamesPlayed: profile.gamesPlayed || 0,
      biggestWin: profile.biggestWin || 0,
      vip: vip.current,
    };
  }

  getLeaderboard(viewerUserId = this.state.activeProfileId, searchQuery = '') {
    const q = String(searchQuery || '').trim().toLowerCase();
    const sorted = Object.values(this.state.profiles)
      .map((p) => this._publicPlayerSummary(p))
      .sort((a, b) => b.netWorth - a.netWorth || b.xp - a.xp);

    return sorted
      .map((player, idx) => {
        let friendshipStatus = 'none';
        let friendshipId = null;
        if (player.id === viewerUserId) {
          friendshipStatus = 'self';
        } else {
          const rel = this._findFriendship(viewerUserId, player.id);
          if (rel) {
            friendshipId = rel.id;
            if (rel.status === 'accepted') {
              friendshipStatus = 'accepted';
            } else if (rel.fromUserId === viewerUserId) {
              friendshipStatus = 'pending_outgoing';
            } else {
              friendshipStatus = 'pending_incoming';
            }
          }
        }
        return {
          rank: idx + 1,
          ...player,
          friendshipStatus,
          friendshipId,
        };
      })
      .filter((row) => {
        if (!q) return true;
        return row.displayName.toLowerCase().includes(q) || row.username.toLowerCase().includes(q);
      });
  }

  getFriendsData(userId = this.state.activeProfileId) {
    this._getProfile(userId);
    const all = this.state.friendships || [];
    const friends = [];
    const incomingRequests = [];
    const outgoingRequests = [];
    const spectates = this.state.spectateSessions || {};
    const now = Date.now();

    for (const rel of all) {
      if (rel.fromUserId !== userId && rel.toUserId !== userId) continue;
      const otherId = rel.fromUserId === userId ? rel.toUserId : rel.fromUserId;
      const otherProf = this.state.profiles[otherId];
      if (!otherProf) continue;
      const summary = this._publicPlayerSummary(otherProf);

      if (rel.status === 'accepted') {
        const sp = spectates[otherId];
        const liveActivity =
          sp && sp.status === 'playing' && sp.gameId && now - Date.parse(sp.updatedAt || 0) < 10 * 60 * 1000
            ? { gameId: sp.gameId, status: sp.status, updatedAt: sp.updatedAt }
            : null;
        friends.push({ friendshipId: rel.id, since: rel.updatedAt || rel.createdAt, ...summary, liveActivity });
      } else if (rel.toUserId === userId) {
        incomingRequests.push({ requestId: rel.id, createdAt: rel.createdAt, player: summary });
      } else {
        outgoingRequests.push({ requestId: rel.id, createdAt: rel.createdAt, player: summary });
      }
    }

    friends.sort((a, b) => b.netWorth - a.netWorth);

    const rooms = this.state.multiplayerRooms || [];
    const multiplayerInvites = [];
    const outgoingInvites = [];
    const activeRooms = [];
    for (const r of rooms) {
      if (r.status !== 'pending' && r.status !== 'active') continue;
      if (r.hostUserId !== userId && r.guestUserId !== userId) continue;
      const hostProf = this.state.profiles[r.hostUserId];
      const guestProf = this.state.profiles[r.guestUserId];
      if (!hostProf || !guestProf) continue;
      const item = {
        id: r.id,
        gameId: r.gameId,
        status: r.status,
        host: this._publicPlayerSummary(hostProf),
        guest: this._publicPlayerSummary(guestProf),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
      if (r.status === 'active') activeRooms.push(item);
      else if (r.guestUserId === userId) multiplayerInvites.push(item);
      else outgoingInvites.push(item);
    }

    return { friends, incomingRequests, outgoingRequests, multiplayerInvites, outgoingInvites, activeRooms };
  }

  sendFriendRequest(fromUserId, toUserId) {
    this._getProfile(fromUserId);
    const target = this._getProfile(toUserId);
    if (fromUserId === toUserId) {
      throw new PointError('SELF_FRIEND', 'You cannot send a friend request to yourself');
    }

    const existing = this._findFriendship(fromUserId, toUserId);
    if (existing) {
      if (existing.status === 'accepted') {
        throw new PointError('ALREADY_FRIENDS', `You are already friends with ${target.displayName}`, 409);
      }
      if (existing.fromUserId === fromUserId) {
        throw new PointError('REQUEST_PENDING', `Friend request to ${target.displayName} is already pending`, 409);
      }
      // Mutual request: auto-accept!
      existing.status = 'accepted';
      existing.updatedAt = new Date().toISOString();
      this._save();
      return { status: 'accepted', friendship: existing, friendsData: this.getFriendsData(fromUserId) };
    }

    const rel = {
      id: crypto.randomUUID(),
      fromUserId,
      toUserId,
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.state.friendships.push(rel);
    this._save();
    return { status: 'pending', friendship: rel, friendsData: this.getFriendsData(fromUserId) };
  }

  respondFriendRequest(userId, requestId, action) {
    this._getProfile(userId);
    const idx = (this.state.friendships || []).findIndex((f) => f.id === requestId);
    if (idx < 0) {
      throw new PointError('REQUEST_NOT_FOUND', 'Friend request not found', 404);
    }
    const rel = this.state.friendships[idx];
    if (rel.status !== 'pending') {
      throw new PointError('REQUEST_ALREADY_HANDLED', 'Friend request was already handled', 409);
    }

    if (action === 'accept') {
      if (rel.toUserId !== userId) {
        throw new PointError('FORBIDDEN', 'Only the recipient can accept a friend request', 403);
      }
      rel.status = 'accepted';
      rel.updatedAt = new Date().toISOString();
      this._save();
      return { action: 'accepted', friendsData: this.getFriendsData(userId) };
    }

    if (action === 'decline' || action === 'cancel') {
      if (rel.toUserId !== userId && rel.fromUserId !== userId) {
        throw new PointError('FORBIDDEN', 'You cannot modify this friend request', 403);
      }
      this.state.friendships.splice(idx, 1);
      this._save();
      return { action: 'removed', friendsData: this.getFriendsData(userId) };
    }

    throw new PointError('INVALID_ACTION', 'Action must be accept, decline, or cancel');
  }

  removeFriend(userId, friendId) {
    this._getProfile(userId);
    const idx = (this.state.friendships || []).findIndex(
      (f) =>
        f.status === 'accepted' &&
        ((f.fromUserId === userId && f.toUserId === friendId) || (f.fromUserId === friendId && f.toUserId === userId))
    );
    if (idx < 0) {
      throw new PointError('NOT_FRIENDS', 'Friendship not found', 404);
    }
    this.state.friendships.splice(idx, 1);
    this._save();
    return { removed: true, friendsData: this.getFriendsData(userId) };
  }

  donatePoints(fromUserId, toUserId, amount) {
    this._assertPositiveInt(amount, 'donation amount');
    if (fromUserId === toUserId) {
      throw new PointError('SELF_DONATION', 'You cannot donate points to yourself');
    }
    const sender = this._getProfile(fromUserId);
    const recipient = this._getProfile(toUserId);

    const rel = this._findFriendship(fromUserId, toUserId);
    if (!rel || rel.status !== 'accepted') {
      throw new PointError('NOT_FRIENDS', 'You can only donate points to accepted friends', 403);
    }
    if (sender.balance < amount) {
      throw new PointError('INSUFFICIENT_FUNDS', 'Insufficient active chips to donate');
    }

    sender.balance -= amount;
    recipient.balance += amount;
    recipient.totalEarned += amount;

    const sentTx = this._recordTx(sender, {
      type: 'DONATION_SENT',
      category: 'social',
      amount: -amount,
      description: `Donated ${amount.toLocaleString('en-US')} PP to ${recipient.displayName} (@${recipient.username || recipient.id})`,
    });
    this._recordTx(recipient, {
      type: 'DONATION_RECEIVED',
      category: 'social',
      amount,
      description: `Gift of ${amount.toLocaleString('en-US')} PP from ${sender.displayName} (@${sender.username || sender.id})`,
    });

    return {
      amount,
      recipient: this._publicPlayerSummary(recipient),
      transaction: sentTx,
      snapshot: this.getSnapshot(fromUserId),
    };
  }

  saveRound(_roundId, _userId, _gameId, _stateObj) {
    // Local mode keeps active rounds directly in engine memory maps.
  }

  loadRound(_roundId, _userId) {
    return null;
  }

  publishSpectateState(userId, gameId, liveState = {}) {
    if (!this.state.spectateSessions) this.state.spectateSessions = {};
    this.state.spectateSessions[userId] = {
      userId,
      gameId: gameId || null,
      status: gameId ? 'playing' : 'idle',
      liveState: liveState || {},
      updatedAt: new Date().toISOString(),
    };
    this._save();
  }

  clearSpectateState(userId) {
    this.publishSpectateState(userId, null, {});
  }

  getSpectateFeed(viewerUserId, targetUserId) {
    this._getProfile(viewerUserId);
    const target = this._getProfile(targetUserId);
    if (viewerUserId !== targetUserId) {
      const rel = this._findFriendship(viewerUserId, targetUserId);
      if (!rel || rel.status !== 'accepted') {
        throw new PointError('NOT_FRIENDS', 'You can only spectate accepted friends', 403);
      }
    }
    const s = (this.state.spectateSessions || {})[targetUserId];
    return {
      player: this._publicPlayerSummary(target),
      session: s
        ? {
            gameId: s.gameId,
            status: s.status,
            liveState: s.liveState || {},
            updatedAt: s.updatedAt,
          }
        : { gameId: null, status: 'idle', liveState: {}, updatedAt: null },
    };
  }

  _hydrateRoom(r) {
    return {
      id: r.id,
      gameId: r.gameId,
      status: r.status,
      endedReason: r.endedReason || null,
      endedBy: r.endedBy || null,
      host: this._publicPlayerSummary(this._getProfile(r.hostUserId)),
      guest: this._publicPlayerSummary(this._getProfile(r.guestUserId)),
      state: r.state || {},
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  createMultiplayerInvite(hostUserId, guestUserId, gameId, initialState = {}) {
    if (!['royal-blackjack', 'golden-baccarat'].includes(gameId)) {
      throw new PointError('INVALID_GAME', 'Multiplayer is supported for Blackjack and Baccarat only');
    }
    this._getProfile(hostUserId);
    this._getProfile(guestUserId);
    const rel = this._findFriendship(hostUserId, guestUserId);
    if (!rel || rel.status !== 'accepted') {
      throw new PointError('NOT_FRIENDS', 'You can only invite accepted friends to play', 403);
    }
    if (!this.state.multiplayerRooms) this.state.multiplayerRooms = [];
    const now = new Date().toISOString();
    for (const prev of this.state.multiplayerRooms) {
      if (prev.hostUserId === hostUserId && prev.guestUserId === guestUserId && prev.status === 'pending') {
        prev.status = 'ended';
        prev.endedReason = 'superseded';
        prev.endedBy = hostUserId;
        prev.updatedAt = now;
      }
    }
    const room = {
      id: crypto.randomUUID(),
      hostUserId,
      guestUserId,
      gameId,
      status: 'pending',
      endedReason: null,
      endedBy: null,
      state: initialState,
      createdAt: now,
      updatedAt: now,
    };
    this.state.multiplayerRooms.unshift(room);
    this._save();
    return this._hydrateRoom(room);
  }

  getMultiplayerRoom(userId, roomId, { knownSeq = null, knownStatus = null } = {}) {
    const r = (this.state.multiplayerRooms || []).find((x) => x.id === roomId);
    if (!r) throw new PointError('ROOM_NOT_FOUND', 'Multiplayer room not found', 404);
    if (r.hostUserId !== userId && r.guestUserId !== userId) {
      throw new PointError('FORBIDDEN', 'You are not a player in this room', 403);
    }
    if (
      knownSeq !== null &&
      knownSeq > 0 &&
      (!knownStatus || r.status === knownStatus) &&
      Number(r.state?.seq || 0) === knownSeq
    ) {
      return { unchanged: true };
    }
    return this._hydrateRoom(r);
  }

  respondMultiplayerInvite(userId, roomId, action) {
    const r = (this.state.multiplayerRooms || []).find((x) => x.id === roomId);
    if (!r) throw new PointError('ROOM_NOT_FOUND', 'Invite not found', 404);
    const now = new Date().toISOString();
    if (action === 'accept') {
      if (r.guestUserId !== userId) throw new PointError('FORBIDDEN', 'Only recipient can accept', 403);
      if (r.status !== 'pending') throw new PointError('INVITE_CLOSED', 'Invite is no longer pending', 409);
      r.status = 'active';
      r.updatedAt = now;
      this._save();
      return this._hydrateRoom(r);
    }
    if (action === 'decline') {
      if (r.guestUserId !== userId) throw new PointError('FORBIDDEN', 'Only recipient can decline', 403);
      r.status = 'declined';
      r.endedReason = 'declined';
      r.endedBy = userId;
      r.updatedAt = now;
      this._save();
      return this._hydrateRoom(r);
    }
    if (action === 'cancel') {
      if (r.hostUserId !== userId && r.guestUserId !== userId) {
        throw new PointError('FORBIDDEN', 'Cannot cancel this invite', 403);
      }
      r.status = 'ended';
      r.endedReason = 'cancelled';
      r.endedBy = userId;
      r.updatedAt = now;
      this._save();
      return this._hydrateRoom(r);
    }
    throw new PointError('INVALID_ACTION', 'Invalid invite action');
  }

  saveMultiplayerState(roomId, nextState, expectedSeq = null) {
    const r = (this.state.multiplayerRooms || []).find((x) => x.id === roomId);
    if (!r) throw new PointError('ROOM_NOT_FOUND', 'Room not found', 404);
    if (expectedSeq !== null && expectedSeq > 0 && Number(r.state?.seq || 0) !== expectedSeq) {
      throw new PointError('ROOM_CONFLICT', 'Room state changed concurrently, please retry', 409);
    }
    r.state = nextState;
    r.updatedAt = new Date().toISOString();
    this._save();
    return this._hydrateRoom(r);
  }

  leaveMultiplayerRoom(userId, roomId, nextState = null) {
    const r = (this.state.multiplayerRooms || []).find((x) => x.id === roomId);
    if (!r) throw new PointError('ROOM_NOT_FOUND', 'Room not found', 404);
    if (r.hostUserId !== userId && r.guestUserId !== userId) {
      throw new PointError('FORBIDDEN', 'Not a member of this room', 403);
    }
    r.status = 'ended';
    r.endedReason = 'left';
    r.endedBy = userId;
    if (nextState) r.state = nextState;
    r.updatedAt = new Date().toISOString();
    this._save();
    return this._hydrateRoom(r);
  }
}
