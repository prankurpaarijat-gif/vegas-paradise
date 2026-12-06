import crypto from 'node:crypto';
import {
  computeVipTier,
  DAILY_BASE_REWARD,
  DAILY_COOLDOWN_MS,
  FAUCET_AMOUNT,
  FAUCET_THRESHOLD,
  PointError,
  PROMO_CODES,
} from './pointsEngine.js';

/**
 * Cloud persistence adapter backed by Supabase Auth + PostgreSQL REST/RPC.
 * Automatically activated when SUPABASE_URL, SUPABASE_ANON_KEY, and
 * SUPABASE_SERVICE_ROLE_KEY are provided in environment variables.
 */
export class SupabaseStore {
  constructor({ url, anonKey, serviceRoleKey }) {
    this.url = String(url || '').replace(/\/+$/, '');
    this.anonKey = anonKey;
    this.serviceRoleKey = serviceRoleKey;
    this.tokenCache = new Map();
    if (!this.url || !this.anonKey || !this.serviceRoleKey) {
      throw new Error('SupabaseStore requires SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY');
    }
  }

  async _authFetch(endpoint, { method = 'GET', body = null, token = null } = {}) {
    const headers = {
      apikey: this.anonKey,
      'Content-Type': 'application/json',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${this.url}/auth/v1${endpoint}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new PointError('AUTH_ERROR', data.msg || data.error_description || data.message || 'Authentication failed', res.status);
    }
    return data;
  }

  async _rest(endpoint, { method = 'GET', body = null, prefer = null } = {}) {
    const headers = {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      'Content-Type': 'application/json',
    };
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(`${this.url}/rest/v1${endpoint}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const msg = data?.message || data?.hint || 'Database error';
      if (msg.includes('INSUFFICIENT_FUNDS')) throw new PointError('INSUFFICIENT_FUNDS', 'Insufficient active chips');
      if (msg.includes('NOT_FRIENDS')) throw new PointError('NOT_FRIENDS', 'You can only donate points to accepted friends', 403);
      if (msg.includes('SELF_DONATION')) throw new PointError('SELF_DONATION', 'Cannot donate to yourself');
      throw new PointError('DB_ERROR', msg, res.status >= 400 ? res.status : 500);
    }
    return data;
  }

  async verifyToken(token) {
    if (!token) return null;
    const now = Date.now();
    const cached = this.tokenCache.get(token);
    if (cached && cached.expMs > now) {
      return cached.uid;
    }
    try {
      const user = await this._authFetch('/user', { token });
      const uid = user?.id || null;
      if (uid) {
        if (this.tokenCache.size > 500) this.tokenCache.clear();
        this.tokenCache.set(token, { uid, expMs: now + 5 * 60 * 1000 });
      }
      return uid;
    } catch {
      this.tokenCache.delete(token);
      return null;
    }
  }

  async registerAccount({ username, email, password, displayName }) {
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

    const existing = await this._rest(`/vp_profiles?username=eq.${encodeURIComponent(cleanUsername)}&select=id`);
    if (existing?.length) {
      throw new PointError('USERNAME_TAKEN', `Username "@${cleanUsername}" is already taken`, 409);
    }

    const display = String(displayName || username).trim().slice(0, 32) || cleanUsername;

    // Create confirmed user via Admin API so players can play immediately without email confirmation delays
    const adminRes = await fetch(`${this.url}/auth/v1/admin/users`, {
      method: 'POST',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: cleanEmail,
        password,
        email_confirm: true,
        user_metadata: { username: cleanUsername, display_name: display },
      }),
    });
    const adminData = await adminRes.json().catch(() => ({}));
    if (!adminRes.ok || !adminData?.id) {
      throw new PointError(
        'SIGNUP_FAILED',
        adminData?.msg || adminData?.message || 'Could not create Supabase user account',
        adminRes.status >= 400 ? adminRes.status : 400
      );
    }

    const userId = adminData.id;

    await this._rest('/vp_profiles', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        id: userId,
        username: cleanUsername,
        display_name: display,
        balance: 10000,
        vault_balance: 0,
        xp: 1200,
        total_earned: 10000,
      },
    });

    await this._insertLedger(userId, {
      type: 'WELCOME_BONUS',
      category: 'bonus',
      amount: 10000,
      balanceAfter: 10000,
      vaultAfter: 0,
      description: 'Vegas Paradise Welcome Bankroll',
    });

    const loginRes = await this._authFetch('/token?grant_type=password', {
      method: 'POST',
      body: { email: cleanEmail, password },
    });

    return {
      token: loginRes.access_token,
      snapshot: await this.getSnapshot(userId),
    };
  }

  async loginAccount({ identifier, password }) {
    const raw = String(identifier || '').trim().toLowerCase();
    if (!raw || !password) {
      throw new PointError('INVALID_CREDENTIALS', 'Email/username and password are required', 401);
    }
    const email = raw.includes('@') ? raw : await this._resolveEmailByUsername(raw);
    const data = await this._authFetch('/token?grant_type=password', {
      method: 'POST',
      body: { email, password },
    });
    const userId = data.user?.id;
    if (!userId) {
      throw new PointError('INVALID_CREDENTIALS', 'Invalid credentials', 401);
    }
    return {
      token: data.access_token,
      snapshot: await this.getSnapshot(userId),
    };
  }

  async _resolveEmailByUsername(username) {
    const rows = await this._rest(`/vp_profiles?username=eq.${encodeURIComponent(username)}&select=id`);
    if (!rows?.length) {
      throw new PointError('INVALID_CREDENTIALS', 'Invalid username or password', 401);
    }
    const res = await fetch(`${this.url}/auth/v1/admin/users/${rows[0].id}`, {
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
      },
    });
    const user = await res.json();
    if (!res.ok || !user?.email) {
      throw new PointError('INVALID_CREDENTIALS', 'Invalid username or password', 401);
    }
    return user.email;
  }

  async _getProfileRow(userId) {
    const rows = await this._rest(`/vp_profiles?id=eq.${encodeURIComponent(userId)}&select=*`);
    if (!rows?.length) {
      throw new PointError('PROFILE_NOT_FOUND', 'Player profile not found', 404);
    }
    return rows[0];
  }

  async _patchProfile(userId, patch) {
    const rows = await this._rest(`/vp_profiles?id=eq.${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: { ...patch, updated_at: new Date().toISOString() },
    });
    return rows[0];
  }

  async _insertLedger(userId, { type, category, amount, balanceAfter, vaultAfter, description, gameId = null }) {
    const rows = await this._rest('/vp_ledger', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        id: crypto.randomUUID(),
        user_id: userId,
        type,
        category,
        amount,
        balance_after: balanceAfter,
        vault_after: vaultAfter,
        description,
        game_id: gameId,
      },
    });
    return this._mapLedgerRow(rows[0]);
  }

  _mapLedgerRow(r) {
    return {
      id: r.id,
      type: r.type,
      category: r.category,
      amount: Number(r.amount),
      balanceAfter: Number(r.balance_after),
      vaultAfter: Number(r.vault_after),
      description: r.description,
      gameId: r.game_id,
      createdAt: r.created_at,
    };
  }

  _publicSummary(p) {
    const xp = Number(p.xp || 0);
    const balance = Number(p.balance || 0);
    const vaultBalance = Number(p.vault_balance || 0);
    return {
      id: p.id,
      username: p.username,
      displayName: p.display_name,
      balance,
      vaultBalance,
      netWorth: balance + vaultBalance,
      xp,
      gamesPlayed: Number(p.games_played || 0),
      biggestWin: Number(p.biggest_win || 0),
      vip: computeVipTier(xp).current,
    };
  }

  async getSnapshot(userId, nowMs = Date.now()) {
    const [p, ledgerRows] = await Promise.all([
      this._getProfileRow(userId),
      this._rest(`/vp_ledger?user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=60`),
    ]);
    return this._buildSnapshot(p, ledgerRows, nowMs);
  }

  _buildSnapshot(p, ledgerRows, nowMs = Date.now()) {

    const xp = Number(p.xp || 0);
    const balance = Number(p.balance || 0);
    const vaultBalance = Number(p.vault_balance || 0);
    const vip = computeVipTier(xp);

    const lastClaimMs = p.last_daily_claim_at ? Date.parse(p.last_daily_claim_at) : 0;
    const nextClaimAtMs = lastClaimMs ? lastClaimMs + DAILY_COOLDOWN_MS : 0;
    const canClaimDaily = !lastClaimMs || nowMs >= nextClaimAtMs;
    const dailyCooldownRemainingMs = canClaimDaily ? 0 : Math.max(0, nextClaimAtMs - nowMs);
    const nextStreak = lastClaimMs && nowMs - lastClaimMs > DAILY_COOLDOWN_MS * 2 ? 1 : Number(p.daily_streak || 0) + 1;
    const streakBonusPct = Math.min(60, Math.max(0, (nextStreak - 1) * 10));
    const estimatedDailyReward = Math.round(
      DAILY_BASE_REWARD * vip.current.dailyMultiplier * (1 + streakBonusPct / 100)
    );

    return {
      profile: {
        id: p.id,
        username: p.username,
        displayName: p.display_name,
        balance,
        vaultBalance,
        netWorth: balance + vaultBalance,
        xp,
        totalEarned: Number(p.total_earned || 0),
        totalWagered: Number(p.total_wagered || 0),
        totalWonFromGames: Number(p.total_won_from_games || 0),
        gamesPlayed: Number(p.games_played || 0),
        biggestWin: Number(p.biggest_win || 0),
        dailyStreak: Number(p.daily_streak || 0),
        lastDailyClaimAt: p.last_daily_claim_at,
        redeemedPromos: Array.isArray(p.redeemed_promos) ? p.redeemed_promos : [],
        waitlistedGames: Array.isArray(p.waitlisted_games) ? p.waitlisted_games : [],
        tierBuffActive: Boolean(p.tier_buff_active),
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      },
      vip,
      daily: {
        canClaim: canClaimDaily,
        cooldownRemainingMs: dailyCooldownRemainingMs,
        estimatedReward: estimatedDailyReward,
        nextStreak,
      },
      faucet: {
        eligible: balance < FAUCET_THRESHOLD,
        threshold: FAUCET_THRESHOLD,
        amount: FAUCET_AMOUNT + vip.current.reloadBonus,
      },
      ledger: (ledgerRows || []).map((r) => this._mapLedgerRow(r)),
      profiles: [],
    };
  }

  async updateDisplayName(displayName, userId) {
    const cleaned = String(displayName || '').trim().slice(0, 32);
    if (!cleaned) throw new PointError('INVALID_NAME', 'Display name cannot be empty');
    await this._patchProfile(userId, { display_name: cleaned });
    return this.getSnapshot(userId);
  }

  async resetActiveProfile(userId) {
    await this._patchProfile(userId, {
      balance: 10000,
      vault_balance: 0,
      xp: 1200,
      total_earned: 10000,
      total_wagered: 0,
      total_won_from_games: 0,
      games_played: 0,
      biggest_win: 0,
      daily_streak: 0,
      last_daily_claim_at: null,
      redeemed_promos: [],
    });
    await this._insertLedger(userId, {
      type: 'BANKROLL_RESET',
      category: 'bonus',
      amount: 10000,
      balanceAfter: 10000,
      vaultAfter: 0,
      description: 'Bankroll Reset to 10,000 PP',
    });
    return this.getSnapshot(userId);
  }

  async setTierBuff(active = null, userId) {
    let nextActive = typeof active === 'boolean' ? active : null;
    if (nextActive === null) {
      const p = await this._getProfileRow(userId);
      nextActive = !Boolean(p.tier_buff_active);
    }
    await this._patchProfile(userId, { tier_buff_active: nextActive });
    return { tierBuffActive: nextActive, snapshot: await this.getSnapshot(userId) };
  }

  async claimDaily(userId, nowMs = Date.now()) {
    const p = await this._getProfileRow(userId);
    const lastMs = p.last_daily_claim_at ? Date.parse(p.last_daily_claim_at) : 0;
    if (lastMs && nowMs < lastMs + DAILY_COOLDOWN_MS) {
      const remainingSec = Math.ceil((lastMs + DAILY_COOLDOWN_MS - nowMs) / 1000);
      throw new PointError('DAILY_COOLDOWN', `Daily bonus already claimed. Next drop in ${remainingSec}s`, 429);
    }
    const streakBroken = lastMs && nowMs - lastMs > DAILY_COOLDOWN_MS * 2;
    const nextStreak = streakBroken ? 1 : Number(p.daily_streak || 0) + 1;
    const vip = computeVipTier(Number(p.xp || 0));
    const streakBonusPct = Math.min(60, Math.max(0, (nextStreak - 1) * 10));
    const reward = Math.round(DAILY_BASE_REWARD * vip.current.dailyMultiplier * (1 + streakBonusPct / 100));
    const nextBalance = Number(p.balance) + reward;

    await this._patchProfile(userId, {
      balance: nextBalance,
      total_earned: Number(p.total_earned) + reward,
      xp: Number(p.xp) + 250,
      daily_streak: nextStreak,
      last_daily_claim_at: new Date(nowMs).toISOString(),
    });
    const tx = await this._insertLedger(userId, {
      type: 'DAILY_BONUS',
      category: 'bonus',
      amount: reward,
      balanceAfter: nextBalance,
      vaultAfter: Number(p.vault_balance),
      description: `Daily Paradise Drop (Day ${nextStreak} · ${vip.current.name})`,
    });
    return { reward, transaction: tx, snapshot: await this.getSnapshot(userId, nowMs) };
  }

  async claimFaucet(userId) {
    const p = await this._getProfileRow(userId);
    if (Number(p.balance) >= FAUCET_THRESHOLD) {
      throw new PointError('FAUCET_NOT_ELIGIBLE', `Free reload available below ${FAUCET_THRESHOLD} PP`);
    }
    const vip = computeVipTier(Number(p.xp || 0));
    const grant = FAUCET_AMOUNT + vip.current.reloadBonus;
    const nextBalance = Number(p.balance) + grant;
    await this._patchProfile(userId, {
      balance: nextBalance,
      total_earned: Number(p.total_earned) + grant,
      xp: Number(p.xp) + 100,
    });
    const tx = await this._insertLedger(userId, {
      type: 'FREE_RELOAD',
      category: 'bonus',
      amount: grant,
      balanceAfter: nextBalance,
      vaultAfter: Number(p.vault_balance),
      description: `Emergency Chip Reload (${vip.current.name})`,
    });
    return { grant, transaction: tx, snapshot: await this.getSnapshot(userId) };
  }

  async redeemPromo(code, userId) {
    const p = await this._getProfileRow(userId);
    const normalized = String(code || '').trim().toUpperCase();
    const promo = PROMO_CODES[normalized];
    if (!promo) throw new PointError('INVALID_PROMO', 'Promo code is invalid or expired', 404);
    const redeemed = Array.isArray(p.redeemed_promos) ? p.redeemed_promos : [];
    if (redeemed.includes(normalized)) {
      throw new PointError('PROMO_ALREADY_REDEEMED', `Promo code "${normalized}" already claimed`, 409);
    }
    const nextBalance = Number(p.balance) + promo.amount;
    await this._patchProfile(userId, {
      balance: nextBalance,
      total_earned: Number(p.total_earned) + promo.amount,
      xp: Number(p.xp) + 300,
      redeemed_promos: [...redeemed, normalized],
    });
    const tx = await this._insertLedger(userId, {
      type: 'PROMO_CODE',
      category: 'promo',
      amount: promo.amount,
      balanceAfter: nextBalance,
      vaultAfter: Number(p.vault_balance),
      description: `Promo "${normalized}" — ${promo.label}`,
    });
    return { code: normalized, amount: promo.amount, transaction: tx, snapshot: await this.getSnapshot(userId) };
  }

  async purchaseSimulatedPackage(packageId, userId) {
    const packages = {
      starter: { amount: 5000, xp: 500, label: 'Starter Stack (5,000 PP)' },
      highroller: { amount: 25000, xp: 2500, label: 'Strip High Roller (25,000 PP)' },
      penthouse: { amount: 100000, xp: 10000, label: 'Penthouse Vault Pack (100,000 PP)' },
    };
    const pack = packages[packageId];
    if (!pack) throw new PointError('INVALID_PACKAGE', 'Unknown point package', 404);
    const p = await this._getProfileRow(userId);
    const nextBalance = Number(p.balance) + pack.amount;
    await this._patchProfile(userId, {
      balance: nextBalance,
      total_earned: Number(p.total_earned) + pack.amount,
      xp: Number(p.xp) + pack.xp,
    });
    const tx = await this._insertLedger(userId, {
      type: 'CHIP_GRANT',
      category: 'cashier',
      amount: pack.amount,
      balanceAfter: nextBalance,
      vaultAfter: Number(p.vault_balance),
      description: `Simulated Cashier: ${pack.label}`,
    });
    return { package: pack, transaction: tx, snapshot: await this.getSnapshot(userId) };
  }

  async vaultDeposit(amount, userId) {
    if (!Number.isInteger(amount) || amount <= 0) throw new PointError('INVALID_AMOUNT', 'amount must be a positive integer');
    const p = await this._getProfileRow(userId);
    if (Number(p.balance) < amount) throw new PointError('INSUFFICIENT_FUNDS', 'Insufficient active balance to move to Vault');
    const nextBalance = Number(p.balance) - amount;
    const nextVault = Number(p.vault_balance) + amount;
    await this._patchProfile(userId, { balance: nextBalance, vault_balance: nextVault });
    const tx = await this._insertLedger(userId, {
      type: 'VAULT_DEPOSIT',
      category: 'vault',
      amount: -amount,
      balanceAfter: nextBalance,
      vaultAfter: nextVault,
      description: `Secured ${amount.toLocaleString('en-US')} PP in Paradise Vault`,
    });
    return { transaction: tx, snapshot: await this.getSnapshot(userId) };
  }

  async vaultWithdraw(amount, userId) {
    if (!Number.isInteger(amount) || amount <= 0) throw new PointError('INVALID_AMOUNT', 'amount must be a positive integer');
    const p = await this._getProfileRow(userId);
    if (Number(p.vault_balance) < amount) throw new PointError('INSUFFICIENT_VAULT', 'Insufficient Vault balance');
    const nextBalance = Number(p.balance) + amount;
    const nextVault = Number(p.vault_balance) - amount;
    await this._patchProfile(userId, { balance: nextBalance, vault_balance: nextVault });
    const tx = await this._insertLedger(userId, {
      type: 'VAULT_WITHDRAW',
      category: 'vault',
      amount,
      balanceAfter: nextBalance,
      vaultAfter: nextVault,
      description: `Withdrew ${amount.toLocaleString('en-US')} PP from Paradise Vault`,
    });
    return { transaction: tx, snapshot: await this.getSnapshot(userId) };
  }

  async toggleGameWaitlist(gameId, userId) {
    const p = await this._getProfileRow(userId);
    const list = Array.isArray(p.waitlisted_games) ? [...p.waitlisted_games] : [];
    const idx = list.indexOf(gameId);
    let waitlisted;
    if (idx >= 0) {
      list.splice(idx, 1);
      waitlisted = false;
    } else {
      list.push(gameId);
      waitlisted = true;
    }
    await this._patchProfile(userId, { waitlisted_games: list });
    return { gameId, waitlisted, snapshot: await this.getSnapshot(userId) };
  }

  async playRound({ gameId, wager, payout = 0, roundId = null }, userId) {
    if (!Number.isInteger(wager) || wager <= 0) {
      throw new PointError('INVALID_AMOUNT', 'wager amount must be a positive integer');
    }
    if (!Number.isInteger(payout) || payout < 0) {
      throw new PointError('INVALID_AMOUNT', 'payout amount must be a non-negative integer');
    }
    const res = await this._rest('/rpc/vp_play_round', {
      method: 'POST',
      body: {
        p_user_id: userId,
        p_game_id: gameId,
        p_wager: wager,
        p_payout: payout,
        p_round_id: roundId,
      },
    });
    return {
      effectivePayout: Number(res.effective_payout ?? payout),
      tierMultiplier: Number(res.tier_multiplier ?? 1),
      tierBuffApplied: Boolean(res.tier_buff_applied),
      snapshot: this._buildSnapshot(res.profile, res.ledger || []),
    };
  }

  async placeWager({ gameId, amount, roundId = null }, userId) {
    return this.playRound({ gameId, wager: amount, payout: 0, roundId }, userId);
  }

  async startRoundSession({ gameId, wager, roundId, roundState }, userId) {
    if (!Number.isInteger(wager) || wager <= 0) {
      throw new PointError('INVALID_AMOUNT', 'wager amount must be a positive integer');
    }
    const res = await this._rest('/rpc/vp_start_round', {
      method: 'POST',
      body: {
        p_user_id: userId,
        p_game_id: gameId,
        p_wager: wager,
        p_round_id: roundId,
        p_round_state: roundState,
      },
    });
    return {
      snapshot: this._buildSnapshot(res.profile, res.ledger || []),
    };
  }

  async settlePayout({ gameId, amount, roundId = null, roundState = null, applyBuff = true }, userId) {
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new PointError('INVALID_AMOUNT', 'payout amount must be a positive integer');
    }
    const res = await this._rest('/rpc/vp_settle_payout', {
      method: 'POST',
      body: {
        p_user_id: userId,
        p_game_id: gameId,
        p_payout: amount,
        p_round_id: roundId,
        p_round_state: roundState,
        p_apply_buff: applyBuff,
      },
    });
    return {
      effectivePayout: Number(res.effective_payout ?? amount),
      tierMultiplier: Number(res.tier_multiplier ?? 1),
      tierBuffApplied: Boolean(res.tier_buff_applied),
      snapshot: this._buildSnapshot(res.profile, res.ledger || []),
    };
  }

  async getLeaderboard(viewerUserId, searchQuery = '') {
    const q = String(searchQuery || '').trim().toLowerCase();
    const [profiles, rels] = await Promise.all([
      this._rest('/vp_profiles?select=*'),
      this._rest(
        `/vp_friendships?or=(from_user_id.eq.${encodeURIComponent(viewerUserId)},to_user_id.eq.${encodeURIComponent(viewerUserId)})`
      ),
    ]);

    const relMap = new Map();
    for (const r of rels || []) {
      const otherId = r.from_user_id === viewerUserId ? r.to_user_id : r.from_user_id;
      relMap.set(otherId, r);
    }

    const sorted = (profiles || [])
      .map((p) => this._publicSummary(p))
      .sort((a, b) => b.netWorth - a.netWorth || b.xp - a.xp);

    return sorted
      .map((player, idx) => {
        let friendshipStatus = 'none';
        let friendshipId = null;
        if (player.id === viewerUserId) {
          friendshipStatus = 'self';
        } else {
          const rel = relMap.get(player.id);
          if (rel) {
            friendshipId = rel.id;
            if (rel.status === 'accepted') friendshipStatus = 'accepted';
            else if (rel.from_user_id === viewerUserId) friendshipStatus = 'pending_outgoing';
            else friendshipStatus = 'pending_incoming';
          }
        }
        return { rank: idx + 1, ...player, friendshipStatus, friendshipId };
      })
      .filter((row) => !q || row.displayName.toLowerCase().includes(q) || row.username.toLowerCase().includes(q));
  }

  async getFriendsData(userId) {
    const [rels, profiles, spectates, mpRooms] = await Promise.all([
      this._rest(
        `/vp_friendships?or=(from_user_id.eq.${encodeURIComponent(userId)},to_user_id.eq.${encodeURIComponent(userId)})`
      ),
      this._rest('/vp_profiles?select=*'),
      this._rest('/vp_spectate_sessions?status=eq.playing&select=user_id,game_id,status,updated_at'),
      this._rest(
        `/vp_multiplayer_rooms?status=in.(pending,active)&or=(host_user_id.eq.${encodeURIComponent(userId)},guest_user_id.eq.${encodeURIComponent(userId)})&order=created_at.desc`
      ),
    ]);
    const profMap = new Map((profiles || []).map((p) => [p.id, this._publicSummary(p)]));
    const now = Date.now();
    const spectateMap = new Map();
    for (const s of spectates || []) {
      const updatedMs = s.updated_at ? Date.parse(s.updated_at) : 0;
      if (s.game_id && now - updatedMs < 10 * 60 * 1000) {
        spectateMap.set(s.user_id, { gameId: s.game_id, status: s.status, updatedAt: s.updated_at });
      }
    }

    const friends = [];
    const incomingRequests = [];
    const outgoingRequests = [];

    for (const rel of rels || []) {
      const otherId = rel.from_user_id === userId ? rel.to_user_id : rel.from_user_id;
      const summary = profMap.get(otherId);
      if (!summary) continue;
      if (rel.status === 'accepted') {
        friends.push({
          friendshipId: rel.id,
          since: rel.updated_at || rel.created_at,
          ...summary,
          liveActivity: spectateMap.get(otherId) || null,
        });
      } else if (rel.to_user_id === userId) {
        incomingRequests.push({ requestId: rel.id, createdAt: rel.created_at, player: summary });
      } else {
        outgoingRequests.push({ requestId: rel.id, createdAt: rel.created_at, player: summary });
      }
    }
    friends.sort((a, b) => b.netWorth - a.netWorth);

    const multiplayerInvites = [];
    const outgoingInvites = [];
    const activeRooms = [];
    for (const r of mpRooms || []) {
      const host = profMap.get(r.host_user_id);
      const guest = profMap.get(r.guest_user_id);
      if (!host || !guest) continue;
      const item = {
        id: r.id,
        gameId: r.game_id,
        status: r.status,
        host,
        guest,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
      if (r.status === 'active') activeRooms.push(item);
      else if (r.status === 'pending' && r.guest_user_id === userId) multiplayerInvites.push(item);
      else if (r.status === 'pending' && r.host_user_id === userId) outgoingInvites.push(item);
    }

    return { friends, incomingRequests, outgoingRequests, multiplayerInvites, outgoingInvites, activeRooms };
  }

  async sendFriendRequest(fromUserId, toUserId) {
    if (fromUserId === toUserId) throw new PointError('SELF_FRIEND', 'You cannot send a friend request to yourself');
    await this._getProfileRow(toUserId);

    const existing = await this._rest(
      `/vp_friendships?or=(and(from_user_id.eq.${fromUserId},to_user_id.eq.${toUserId}),and(from_user_id.eq.${toUserId},to_user_id.eq.${fromUserId}))`
    );
    if (existing?.length) {
      const rel = existing[0];
      if (rel.status === 'accepted') throw new PointError('ALREADY_FRIENDS', 'Already friends', 409);
      if (rel.from_user_id === fromUserId) throw new PointError('REQUEST_PENDING', 'Request already pending', 409);
      await this._rest(`/vp_friendships?id=eq.${rel.id}`, {
        method: 'PATCH',
        body: { status: 'accepted', updated_at: new Date().toISOString() },
      });
      return { status: 'accepted', friendsData: await this.getFriendsData(fromUserId) };
    }

    const created = await this._rest('/vp_friendships', {
      method: 'POST',
      prefer: 'return=representation',
      body: { from_user_id: fromUserId, to_user_id: toUserId, status: 'pending' },
    });
    return { status: 'pending', friendship: created[0], friendsData: await this.getFriendsData(fromUserId) };
  }

  async respondFriendRequest(userId, requestId, action) {
    const rows = await this._rest(`/vp_friendships?id=eq.${encodeURIComponent(requestId)}`);
    if (!rows?.length) throw new PointError('REQUEST_NOT_FOUND', 'Friend request not found', 404);
    const rel = rows[0];
    if (rel.status !== 'pending') throw new PointError('REQUEST_ALREADY_HANDLED', 'Request already handled', 409);

    if (action === 'accept') {
      if (rel.to_user_id !== userId) throw new PointError('FORBIDDEN', 'Only recipient can accept', 403);
      await this._rest(`/vp_friendships?id=eq.${requestId}`, {
        method: 'PATCH',
        body: { status: 'accepted', updated_at: new Date().toISOString() },
      });
      return { action: 'accepted', friendsData: await this.getFriendsData(userId) };
    }

    if (action === 'decline' || action === 'cancel') {
      if (rel.to_user_id !== userId && rel.from_user_id !== userId) {
        throw new PointError('FORBIDDEN', 'Cannot modify this request', 403);
      }
      await this._rest(`/vp_friendships?id=eq.${requestId}`, { method: 'DELETE' });
      return { action: 'removed', friendsData: await this.getFriendsData(userId) };
    }
    throw new PointError('INVALID_ACTION', 'Invalid action');
  }

  async removeFriend(userId, friendId) {
    await this._rest(
      `/vp_friendships?status=eq.accepted&or=(and(from_user_id.eq.${userId},to_user_id.eq.${friendId}),and(from_user_id.eq.${friendId},to_user_id.eq.${userId}))`,
      { method: 'DELETE' }
    );
    return { removed: true, friendsData: await this.getFriendsData(userId) };
  }

  async donatePoints(fromUserId, toUserId, amount) {
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new PointError('INVALID_AMOUNT', 'donation amount must be a positive integer');
    }
    await this._rest('/rpc/vp_donate_points', {
      method: 'POST',
      body: { p_from_user_id: fromUserId, p_to_user_id: toUserId, p_amount: amount },
    });
    const recipient = this._publicSummary(await this._getProfileRow(toUserId));
    return {
      amount,
      recipient,
      snapshot: await this.getSnapshot(fromUserId),
    };
  }

  async saveRound(roundId, userId, gameId, stateObj) {
    if (!roundId || !stateObj) return;
    await this._rest('/vp_rounds?on_conflict=id', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: {
        id: roundId,
        user_id: userId,
        game_id: gameId,
        state: stateObj,
        updated_at: new Date().toISOString(),
      },
    });
  }

  async loadRound(roundId, userId) {
    if (!roundId) return null;
    const rows = await this._rest(
      `/vp_rounds?id=eq.${encodeURIComponent(roundId)}&user_id=eq.${encodeURIComponent(userId)}&select=state`
    );
    return rows?.[0]?.state || null;
  }

  // -------------------------------------------------------------------------
  // Spectator Feed (Single-Player Live Watching for Friends)
  // -------------------------------------------------------------------------
  async publishSpectateState(userId, gameId, liveState = {}) {
    await this._rest('/vp_spectate_sessions?on_conflict=user_id', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates',
      body: {
        user_id: userId,
        game_id: gameId || null,
        status: gameId ? 'playing' : 'idle',
        live_state: liveState || {},
        updated_at: new Date().toISOString(),
      },
    });
  }

  async clearSpectateState(userId) {
    await this.publishSpectateState(userId, null, {});
  }

  async _assertAcceptedFriends(userA, userB) {
    if (userA === userB) return;
    const rows = await this._rest(
      `/vp_friendships?status=eq.accepted&or=(and(from_user_id.eq.${encodeURIComponent(userA)},to_user_id.eq.${encodeURIComponent(userB)}),and(from_user_id.eq.${encodeURIComponent(userB)},to_user_id.eq.${encodeURIComponent(userA)}))&select=id`
    );
    if (!rows?.length) {
      throw new PointError('NOT_FRIENDS', 'You can only interact with accepted friends', 403);
    }
  }

  async getSpectateFeed(viewerUserId, targetUserId) {
    await this._assertAcceptedFriends(viewerUserId, targetUserId);
    const [targetRow, sessRows] = await Promise.all([
      this._getProfileRow(targetUserId),
      this._rest(`/vp_spectate_sessions?user_id=eq.${encodeURIComponent(targetUserId)}`),
    ]);
    const s = sessRows?.[0];
    return {
      player: this._publicSummary(targetRow),
      session: s
        ? {
            gameId: s.game_id,
            status: s.status,
            liveState: s.live_state || {},
            updatedAt: s.updated_at,
          }
        : { gameId: null, status: 'idle', liveState: {}, updatedAt: null },
    };
  }

  // -------------------------------------------------------------------------
  // 2-Player Multiplayer Rooms (Blackjack & Baccarat)
  // -------------------------------------------------------------------------
  async _hydrateRoom(row) {
    let hostRow = row.host && !Array.isArray(row.host) ? row.host : null;
    let guestRow = row.guest && !Array.isArray(row.guest) ? row.guest : null;
    if (!hostRow || !guestRow) {
      const profileRows = await this._rest(
        `/vp_profiles?id=in.(${encodeURIComponent(row.host_user_id)},${encodeURIComponent(row.guest_user_id)})`
      );
      const byId = new Map((profileRows || []).map((r) => [r.id, r]));
      hostRow = byId.get(row.host_user_id);
      guestRow = byId.get(row.guest_user_id);
    }
    if (!hostRow || !guestRow) throw new PointError('PROFILE_NOT_FOUND', 'Player profile not found', 404);
    return {
      id: row.id,
      gameId: row.game_id,
      status: row.status,
      endedReason: row.ended_reason || null,
      endedBy: row.ended_by || null,
      host: this._publicSummary(hostRow),
      guest: this._publicSummary(guestRow),
      state: row.state || {},
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createMultiplayerInvite(hostUserId, guestUserId, gameId, initialState = {}) {
    if (!['royal-blackjack', 'golden-baccarat'].includes(gameId)) {
      throw new PointError('INVALID_GAME', 'Multiplayer is supported for Blackjack and Baccarat only');
    }
    await this._assertAcceptedFriends(hostUserId, guestUserId);
    // Clean up any prior pending invite from this host to this guest so duplicate invites never pile up
    await this._rest(
      `/vp_multiplayer_rooms?host_user_id=eq.${encodeURIComponent(hostUserId)}&guest_user_id=eq.${encodeURIComponent(guestUserId)}&status=eq.pending`,
      {
        method: 'PATCH',
        body: { status: 'ended', ended_reason: 'superseded', ended_by: hostUserId, updated_at: new Date().toISOString() },
      }
    ).catch(() => {});
    const created = await this._rest('/vp_multiplayer_rooms', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        host_user_id: hostUserId,
        guest_user_id: guestUserId,
        game_id: gameId,
        status: 'pending',
        state: initialState,
      },
    });
    return this._hydrateRoom(created[0]);
  }

  async getMultiplayerRoom(userId, roomId, { knownSeq = null, knownStatus = null } = {}) {
    const rows = await this._rest(
      `/vp_multiplayer_rooms?id=eq.${encodeURIComponent(roomId)}&select=*,host:vp_profiles!host_user_id(*),guest:vp_profiles!guest_user_id(*)`
    );
    if (!rows?.length) throw new PointError('ROOM_NOT_FOUND', 'Multiplayer room not found', 404);
    const row = rows[0];
    if (row.host_user_id !== userId && row.guest_user_id !== userId) {
      throw new PointError('FORBIDDEN', 'You are not a player in this room', 403);
    }
    if (
      knownSeq !== null &&
      knownSeq > 0 &&
      (!knownStatus || row.status === knownStatus) &&
      Number(row.state?.seq || 0) === knownSeq
    ) {
      return { unchanged: true };
    }
    return this._hydrateRoom(row);
  }

  async respondMultiplayerInvite(userId, roomId, action) {
    const rows = await this._rest(`/vp_multiplayer_rooms?id=eq.${encodeURIComponent(roomId)}`);
    if (!rows?.length) throw new PointError('ROOM_NOT_FOUND', 'Invite not found', 404);
    const row = rows[0];
    if (action === 'accept') {
      if (row.guest_user_id !== userId) throw new PointError('FORBIDDEN', 'Only the invited friend can accept', 403);
      if (row.status !== 'pending') throw new PointError('INVITE_CLOSED', 'Invite is no longer pending', 409);
      const updated = await this._rest(`/vp_multiplayer_rooms?id=eq.${encodeURIComponent(roomId)}`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: { status: 'active', updated_at: new Date().toISOString() },
      });
      return this._hydrateRoom(updated[0]);
    }
    if (action === 'decline') {
      if (row.guest_user_id !== userId) throw new PointError('FORBIDDEN', 'Only recipient can decline', 403);
      const updated = await this._rest(`/vp_multiplayer_rooms?id=eq.${encodeURIComponent(roomId)}`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: { status: 'declined', ended_reason: 'declined', ended_by: userId, updated_at: new Date().toISOString() },
      });
      return this._hydrateRoom(updated[0]);
    }
    if (action === 'cancel') {
      if (row.host_user_id !== userId && row.guest_user_id !== userId) {
        throw new PointError('FORBIDDEN', 'Cannot cancel this invite', 403);
      }
      const updated = await this._rest(`/vp_multiplayer_rooms?id=eq.${encodeURIComponent(roomId)}`, {
        method: 'PATCH',
        prefer: 'return=representation',
        body: { status: 'ended', ended_reason: 'cancelled', ended_by: userId, updated_at: new Date().toISOString() },
      });
      return this._hydrateRoom(updated[0]);
    }
    throw new PointError('INVALID_ACTION', 'Invalid invite action');
  }

  async saveMultiplayerState(roomId, nextState, expectedSeq = null) {
    const filter =
      expectedSeq !== null && expectedSeq > 0
        ? `id=eq.${encodeURIComponent(roomId)}&state->>seq=eq.${encodeURIComponent(String(expectedSeq))}`
        : `id=eq.${encodeURIComponent(roomId)}`;
    const updated = await this._rest(
      `/vp_multiplayer_rooms?${filter}&select=*,host:vp_profiles!host_user_id(*),guest:vp_profiles!guest_user_id(*)`,
      {
        method: 'PATCH',
        prefer: 'return=representation',
        body: { state: nextState, updated_at: new Date().toISOString() },
      }
    );
    if (!updated?.length) {
      if (expectedSeq !== null && expectedSeq > 0) {
        throw new PointError('ROOM_CONFLICT', 'Room state changed concurrently, please retry', 409);
      }
      throw new PointError('ROOM_NOT_FOUND', 'Room not found', 404);
    }
    return this._hydrateRoom(updated[0]);
  }

  async leaveMultiplayerRoom(userId, roomId, nextState = null) {
    const rows = await this._rest(`/vp_multiplayer_rooms?id=eq.${encodeURIComponent(roomId)}`);
    if (!rows?.length) throw new PointError('ROOM_NOT_FOUND', 'Room not found', 404);
    const row = rows[0];
    if (row.host_user_id !== userId && row.guest_user_id !== userId) {
      throw new PointError('FORBIDDEN', 'Not a member of this room', 403);
    }
    const patch = {
      status: 'ended',
      ended_reason: 'left',
      ended_by: userId,
      updated_at: new Date().toISOString(),
    };
    if (nextState) patch.state = nextState;
    const updated = await this._rest(`/vp_multiplayer_rooms?id=eq.${encodeURIComponent(roomId)}`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: patch,
    });
    return this._hydrateRoom(updated[0]);
  }
}
