import { VegasGameHost } from './gameHost.js';
import { MUSIC_TRACKS, soundEngine } from './soundEngine.js';
import { createGameCardBanner, createTierCrestEl } from './casinoArt.js';
import { mountMultiplayerStage, mountSpectatorStage } from './socialStage.js';

let displayedHeaderBalance = 0;
let fxEnabled = localStorage.getItem('vp_fx') !== 'off';
let devicePreference = localStorage.getItem('vp_device_mode') || 'auto';

function resolveDeviceMode(pref = devicePreference) {
  if (pref === 'desktop' || pref === 'tablet' || pref === 'phone') return pref;
  const w = window.innerWidth;
  if (w <= 680) return 'phone';
  if (w <= 1060) return 'tablet';
  return 'desktop';
}

function applyDeviceMode(pref = devicePreference, persist = false) {
  const valid = ['auto', 'desktop', 'tablet', 'phone'].includes(pref) ? pref : 'auto';
  devicePreference = valid;
  if (persist) localStorage.setItem('vp_device_mode', valid);
  const effective = resolveDeviceMode(valid);
  document.body.dataset.device = effective;
  document.body.dataset.devicePref = valid;

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const hdrLbl = document.getElementById('hdr-device-label');
  if (hdrLbl) hdrLbl.textContent = valid === 'auto' ? `Auto (${cap(effective)})` : cap(effective);

  document.querySelectorAll('#device-mode-grid [data-device-choice]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.deviceChoice === valid);
  });
  const status = document.getElementById('device-mode-status');
  if (status) {
    status.textContent =
      valid === 'auto'
        ? `Active layout: Auto → ${cap(effective)} (${window.innerWidth}px viewport)`
        : `Active layout: ${cap(effective)} (manual override)`;
  }
}

const GAME_ICONS = {
  slot: '777',
  cards: '♠',
  wheel: '◎',
  rocket: '▲',
  chips: '◈',
  crown: '♛',
  fortune: '✺',
  dice: '⚄',
  gem: '◆',
  plinko: '▽',
  keno: '◉',
  hilo: '⇅',
};

const state = {
  snapshot: null,
  games: [],
  vipTiers: [],
  leaderboard: [],
  friendsData: { friends: [], incomingRequests: [], outgoingRequests: [], multiplayerInvites: [], outgoingInvites: [], activeRooms: [] },
  authenticated: false,
  storageMode: 'local',
  realtime: null,
  donateTarget: null,
  inviteTarget: null,
  activeView: 'lobby',
  gameCategory: 'All',
  selectedGame: null,
  stageSession: null, // { mode: 'solo'|'multiplayer'|'spectate', roomId?, cleanup? }
};
const seenMpInviteIds = new Set();

function getAuthToken() {
  return localStorage.getItem('vp_token') || '';
}

function setAuthToken(token) {
  if (token) localStorage.setItem('vp_token', token);
  else localStorage.removeItem('vp_token');
}

function fmtPP(n) {
  return `${Number(n || 0).toLocaleString('en-US')} PP`;
}

function fmtCooldown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

function toast(message, isError = false) {
  const region = document.getElementById('toast-region');
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

async function apiFetch(url, { method = 'GET', body = null } = {}) {
  const opts = { method, cache: 'no-store', headers: {} };
  const token = getAuthToken();
  if (token) {
    opts.headers.Authorization = `Bearer ${token}`;
  }
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok || !data.ok) {
    const msg = data?.error?.message || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

const VALID_VIEWS = new Set(['lobby', 'games', 'play', 'cashier', 'leaderboard', 'friends', 'vip', 'ledger']);

const gameHost = new VegasGameHost({
  apiFetch,
  getSnapshot: () => state.snapshot,
  notify: toast,
  sound: soundEngine,
  onStateUpdate: (nextSnapshot) => {
    setSnapshot(nextSnapshot);
    renderAll();
  },
});

// Expose host globally for future game modules / console inspection
window.VegasParadise = { gameHost };

function setSnapshot(nextSnapshot) {
  const prevVipId = state.snapshot?.vip?.current?.id;
  const prevProfileId = state.snapshot?.profile?.id;
  state.snapshot = nextSnapshot;
  const nextVip = nextSnapshot?.vip?.current;
  if (prevVipId && prevProfileId === nextSnapshot?.profile?.id && nextVip && nextVip.id !== prevVipId) {
    toast(`VIP Upgrade! Welcome to ${nextVip.name} (${nextVip.dailyMultiplier}x Daily Multiplier)`);
  }
}

function applyStatePayload(payload) {
  if (typeof payload.authenticated === 'boolean') {
    state.authenticated = payload.authenticated;
  }
  if (payload.storageMode) {
    state.storageMode = payload.storageMode;
  }
  if (payload.realtime !== undefined) {
    state.realtime = payload.realtime;
  }
  if (payload.profile) {
    setSnapshot({
      profile: payload.profile,
      vip: payload.vip,
      daily: payload.daily,
      faucet: payload.faucet,
      ledger: payload.ledger,
      profiles: payload.profiles,
    });
  } else if (payload.snapshot) {
    setSnapshot(payload.snapshot);
  }
  if (Array.isArray(payload.games)) {
    state.games = payload.games;
  }
  if (Array.isArray(payload.vipTiers)) {
    state.vipTiers = payload.vipTiers;
  }
}

function cleanupActiveStageSession({ notifyServer = true } = {}) {
  const sess = state.stageSession;
  state.stageSession = null;
  if (sess?.cleanup) {
    try {
      sess.cleanup();
    } catch {
      // ignore
    }
  }
  gameHost.unmount();
  const mountEl = document.getElementById('game-stage-mount');
  if (mountEl) mountEl.textContent = '';

  if (notifyServer && state.snapshot) {
    if (sess?.mode === 'multiplayer' && sess.roomId) {
      return apiFetch(`/api/multiplayer/room/${encodeURIComponent(sess.roomId)}/leave`, { method: 'POST', body: {} })
        .then((res) => {
          if (res.snapshot) {
            setSnapshot(res.snapshot);
            renderHeaderAndSidebar();
          }
          if (state.activeView === 'friends') refreshFriends(true);
        })
        .catch(() => {});
    }
    if (sess?.mode === 'solo') {
      return apiFetch('/api/spectate/clear', { method: 'POST', body: {} }).catch(() => {});
    }
  }
  return Promise.resolve();
}

function getGameNameById(gameId) {
  return state.games.find((g) => g.id === gameId)?.name || gameId || 'Casino Game';
}

function switchView(viewId, updateHash = true) {
  const prevView = state.activeView;
  let target = VALID_VIEWS.has(viewId) ? viewId : 'lobby';
  if (target === 'play' && !state.stageSession && !gameHost.getActiveGameId()) {
    target = 'games';
  }
  if (prevView === 'play' && target !== 'play') {
    const p = cleanupActiveStageSession({ notifyServer: true });
    if (target === 'friends') {
      state.activeView = target;
      p.finally(() => refreshFriends(true));
    }
  }
  state.activeView = target;
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${target}`);
  });
  const navHighlight =
    target === 'play'
      ? state.stageSession?.mode === 'multiplayer' || state.stageSession?.mode === 'spectate'
        ? 'friends'
        : 'games'
      : target;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === navHighlight);
  });
  document.querySelectorAll('.phone-nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === navHighlight);
  });
  document.getElementById('sidebar').classList.remove('open');
  if (updateHash && window.location.hash !== `#${target}`) {
    history.replaceState(null, '', `#${target}`);
  }
  if (target === 'lobby') renderLobby();
  else if (target === 'games') renderGamesView();
  else if (target === 'cashier') renderCashier();
  else if (target === 'vip') renderVip();
  else if (target === 'ledger') renderLedger();
  else if (target === 'leaderboard') refreshLeaderboard();
  else if (target === 'friends') refreshFriends();
}

function animateHeaderBalance(target) {
  const el = document.getElementById('hdr-balance');
  const start = displayedHeaderBalance;
  const diff = target - start;
  if (diff === 0) {
    el.textContent = fmtPP(target);
    return;
  }
  const t0 = performance.now();
  const duration = 420;
  function step(now) {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    const val = Math.round(start + diff * eased);
    el.textContent = fmtPP(val);
    if (p < 1) {
      requestAnimationFrame(step);
    } else {
      displayedHeaderBalance = target;
    }
  }
  requestAnimationFrame(step);
}

function renderHeaderAndSidebar() {
  const snap = state.snapshot;
  if (!snap) return;
  const { profile, vip, daily } = snap;

  animateHeaderBalance(profile.balance);
  document.getElementById('hdr-vault').textContent = fmtPP(profile.vaultBalance);
  document.getElementById('hdr-vip-badge').textContent = vip.current.name;
  document.getElementById('hdr-player-name').textContent = profile.displayName;
  document.getElementById('hdr-avatar').textContent = (profile.displayName[0] || 'P').toUpperCase();

  const dailyBtn = document.getElementById('hdr-daily-btn');
  const dailyText = document.getElementById('hdr-daily-text');
  if (daily.canClaim) {
    dailyBtn.classList.remove('cooldown');
    dailyText.textContent = `Claim +${daily.estimatedReward.toLocaleString('en-US')} PP`;
  } else {
    dailyBtn.classList.add('cooldown');
    dailyText.textContent = `Next: ${fmtCooldown(daily.cooldownRemainingMs)}`;
  }

  const buffBtn = document.getElementById('hdr-tier-buff-btn');
  const buffText = document.getElementById('hdr-tier-buff-text');
  if (buffBtn && buffText) {
    const active = Boolean(profile.tierBuffActive);
    const mult = vip.current.dailyMultiplier;
    buffBtn.classList.toggle('active', active);
    buffText.textContent = active ? `${mult}x BUFF ON` : `Buff: OFF (${mult}x)`;
  }

  document.getElementById('side-vip-name').textContent = vip.current.name;
  document.getElementById('side-xp-text').textContent = `${profile.xp.toLocaleString('en-US')} XP`;
  document.getElementById('side-vip-progress').style.width = `${Math.round(vip.progress * 100)}%`;
  document.getElementById('side-vip-next').textContent = vip.next
    ? `${(vip.next.minXp - profile.xp).toLocaleString('en-US')} XP to ${vip.next.name}`
    : 'Maximum VIP Tier Reached';

  const sideCrest = document.getElementById('side-vip-crest');
  if (sideCrest && sideCrest.dataset.tier !== vip.current.id) {
    sideCrest.dataset.tier = vip.current.id;
    sideCrest.textContent = '';
    sideCrest.appendChild(createTierCrestEl(vip.current.id, 38));
  }
}

function renderLobby() {
  const snap = state.snapshot;
  if (!snap) return;
  const { profile, vip, daily } = snap;

  document.getElementById('lobby-net-worth').textContent = fmtPP(profile.netWorth);
  document.getElementById('lobby-balance').textContent = fmtPP(profile.balance);
  document.getElementById('lobby-vault').textContent = fmtPP(profile.vaultBalance);
  document.getElementById('lobby-streak').textContent = `${profile.dailyStreak} Day${profile.dailyStreak === 1 ? '' : 's'}`;
  document.getElementById('lobby-mult').textContent = `${vip.current.dailyMultiplier}x`;
  document.getElementById('lobby-games-played').textContent = String(profile.gamesPlayed || 0);
  document.getElementById('lobby-biggest-win').textContent = fmtPP(profile.biggestWin || 0);

  const liveCount = state.games.filter((g) => g.status === 'active' || g.status === 'beta').length;
  const soonCount = state.games.length - liveCount;
  document.getElementById('lobby-floor-summary').textContent = `${liveCount} games live · ${soonCount} coming soon (Poker).`;
  document.getElementById('nav-games-tag').textContent = `${liveCount} Live`;

  document.getElementById('lobby-daily-reward').textContent = `+${fmtPP(daily.estimatedReward)}`;
  const lobbyClaimBtn = document.getElementById('lobby-claim-daily');
  const cardClaimBtn = document.getElementById('card-daily-btn');
  if (daily.canClaim) {
    lobbyClaimBtn.disabled = false;
    cardClaimBtn.disabled = false;
    lobbyClaimBtn.textContent = `Claim +${daily.estimatedReward.toLocaleString('en-US')} PP`;
    cardClaimBtn.textContent = 'Claim Daily Drop';
  } else {
    lobbyClaimBtn.disabled = true;
    cardClaimBtn.disabled = true;
    const label = `Cooldown (${fmtCooldown(daily.cooldownRemainingMs)})`;
    lobbyClaimBtn.textContent = label;
    cardClaimBtn.textContent = label;
  }

  const featuredIds = ['velvet-slots', 'fortune-wheel', 'golden-baccarat'];
  const featured = featuredIds
    .map((id) => state.games.find((g) => g.id === id))
    .filter(Boolean);
  renderGameGrid(
    document.getElementById('lobby-games-preview'),
    featured.length ? featured : state.games.slice(0, 3)
  );
}

function enterDedicatedPlayView({ title, meta, closeLabel, navHighlight }) {
  const titleEl = document.getElementById('play-game-title');
  const metaEl = document.getElementById('play-game-meta');
  const closeBtn = document.getElementById('close-stage-btn');
  if (titleEl) titleEl.textContent = title;
  if (metaEl) metaEl.textContent = meta || '';
  if (closeBtn) closeBtn.textContent = closeLabel;

  state.activeView = 'play';
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-play'));
  document.querySelectorAll('.nav-item, .phone-nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === navHighlight);
  });
  document.getElementById('sidebar').classList.remove('open');
  if (window.location.hash !== '#play') {
    history.replaceState(null, '', '#play');
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function launchGame(game) {
  cleanupActiveStageSession({ notifyServer: true });
  const mountEl = document.getElementById('game-stage-mount');
  enterDedicatedPlayView({
    title: game.name,
    meta: `${game.category} · RTP ${game.plannedRtp}`,
    closeLabel: '← Quit to Games',
    navHighlight: 'games',
  });
  state.stageSession = { mode: 'solo', gameId: game.id };
  mountEl.innerHTML = `<div class="stage-loading-skeleton"><div class="stage-spinner"></div><div>Opening <strong>${game.name}</strong>...</div></div>`;
  apiFetch('/api/spectate/update', { method: 'POST', body: { gameId: game.id, liveState: { status: 'ready' } } }).catch(() => {});
  try {
    await gameHost.mountGame(game, mountEl);
  } catch (err) {
    leaveGameStage();
    toast(err.message, true);
  }
}

function openMultiplayerRoom(room) {
  cleanupActiveStageSession({ notifyServer: true });
  const mountEl = document.getElementById('game-stage-mount');
  const gameName = getGameNameById(room.gameId);
  enterDedicatedPlayView({
    title: `${gameName} · 2P Friends`,
    meta: `${room.host.displayName} vs ${room.guest.displayName}`,
    closeLabel: '← Leave Multiplayer',
    navHighlight: 'friends',
  });
  apiFetch('/api/spectate/clear', { method: 'POST', body: {} }).catch(() => {});
  const mp = mountMultiplayerStage(mountEl, gameHost, room, {
    createTierCrestEl,
    realtime: state.realtime,
    onExit: async (destView = 'friends') => {
      const st = mp.getRoom().status;
      await cleanupActiveStageSession({ notifyServer: st === 'active' || st === 'pending' });
      switchView(destView);
      refreshFriends();
    },
  });
  state.stageSession = { mode: 'multiplayer', roomId: room.id, cleanup: mp.cleanup, returnView: 'friends' };
}

function openSpectatorView(friendSummary) {
  cleanupActiveStageSession({ notifyServer: true });
  const mountEl = document.getElementById('game-stage-mount');
  enterDedicatedPlayView({
    title: `Spectating @${friendSummary.username}`,
    meta: 'Live Friend Activity',
    closeLabel: '← Stop Spectating',
    navHighlight: 'friends',
  });
  const cleanup = mountSpectatorStage(mountEl, gameHost, friendSummary, {
    createTierCrestEl,
    getGameName: getGameNameById,
    onExit: () => leaveGameStage(),
  });
  state.stageSession = { mode: 'spectate', friendId: friendSummary.id, cleanup, returnView: 'friends' };
}

async function leaveGameStage() {
  const dest = state.stageSession?.returnView || 'games';
  await cleanupActiveStageSession({ notifyServer: true });
  switchView(dest);
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function renderGameGrid(container, gamesList) {
  const waitlistedList = state.snapshot?.profile?.waitlistedGames || [];
  const renderKey = gamesList.map((g) => `${g.id}:${g.status}`).join('|') + '::' + waitlistedList.join(',');
  if (container.dataset.renderKey === renderKey) {
    return;
  }
  container.dataset.renderKey = renderKey;
  container.textContent = '';
  const waitlisted = new Set(waitlistedList);

  for (const game of gamesList) {
    const isLive = game.status === 'active' || game.status === 'beta';
    const card = document.createElement('article');
    card.className = 'game-card';
    card.tabIndex = 0;
    const onSelect = () => (isLive ? launchGame(game) : openGameModal(game));
    card.addEventListener('click', onSelect);
    if (isLive) {
      const preload = () => gameHost.prefetchGame(game);
      card.addEventListener('pointerenter', preload, { once: true, passive: true });
      card.addEventListener('touchstart', preload, { once: true, passive: true });
    }
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect();
      }
    });

    const top = document.createElement('div');
    top.className = 'game-card-top';

    const emblem = document.createElement('div');
    emblem.className = 'game-emblem';
    emblem.style.color = game.accent;
    emblem.textContent = GAME_ICONS[game.icon] || '◈';

    const badge = document.createElement('span');
    if (isLive) {
      badge.className = 'status-badge live';
      badge.textContent = '● PLAY NOW';
    } else {
      badge.className = 'status-badge coming-soon';
      badge.textContent = waitlisted.has(game.id) ? 'WAITLISTED' : 'COMING SOON';
    }

    top.append(emblem, badge);

    const title = document.createElement('h3');
    title.textContent = game.name;

    const desc = document.createElement('p');
    desc.textContent = game.tagline;

    const meta = document.createElement('div');
    meta.className = 'game-meta tabular';
    const leftMeta = document.createElement('span');
    leftMeta.textContent = `${game.category} · RTP ${game.plannedRtp}`;
    const rightMeta = document.createElement('span');
    rightMeta.textContent = `${game.minBet.toLocaleString('en-US')}–${game.maxBet.toLocaleString('en-US')} PP`;
    meta.append(leftMeta, rightMeta);

    card.append(top, createGameCardBanner(game), title, desc, meta);
    container.appendChild(card);
  }
}

function renderGamesView() {
  const filtered =
    state.gameCategory === 'All'
      ? state.games
      : state.games.filter((g) => g.category === state.gameCategory);
  renderGameGrid(document.getElementById('games-catalog-grid'), filtered);

  document.querySelectorAll('#game-category-filters .pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cat === state.gameCategory);
  });
}

function renderCashier() {
  const snap = state.snapshot;
  if (!snap) return;
  document.getElementById('cashier-balance').textContent = fmtPP(snap.profile.balance);
  document.getElementById('cashier-vault').textContent = fmtPP(snap.profile.vaultBalance);

  const faucetBtn = document.getElementById('faucet-claim-btn');
  const faucetText = document.getElementById('faucet-status-text');
  if (snap.faucet.eligible) {
    faucetBtn.disabled = false;
    faucetText.textContent = `Eligible now! Claim +${fmtPP(snap.faucet.amount)} to keep playing.`;
  } else {
    faucetBtn.disabled = true;
    faucetText.textContent = `Available when active balance drops below ${fmtPP(snap.faucet.threshold)}.`;
  }
}

function renderVip() {
  const snap = state.snapshot;
  if (!snap) return;
  const { profile, vip } = snap;

  document.getElementById('vip-current-title').textContent = vip.current.name;
  document.getElementById('vip-current-perk-line').textContent = `${vip.current.dailyMultiplier}x Daily Drop · +${fmtPP(vip.current.reloadBonus)} Reload Bonus`;
  document.getElementById('vip-xp-current').textContent = `${profile.xp.toLocaleString('en-US')} XP`;
  document.getElementById('vip-xp-target').textContent = vip.next
    ? `/ ${vip.next.minXp.toLocaleString('en-US')} XP`
    : '· MAX TIER';
  document.getElementById('vip-main-progress').style.width = `${Math.round(vip.progress * 100)}%`;
  document.getElementById('vip-mult-val').textContent = `${vip.current.dailyMultiplier}x`;
  document.getElementById('vip-reload-val').textContent = `+${fmtPP(vip.current.reloadBonus)}`;
  document.getElementById('vip-streak-val').textContent = `${profile.dailyStreak} Days`;

  const heroCrest = document.getElementById('vip-hero-crest');
  if (heroCrest && heroCrest.dataset.tier !== vip.current.id) {
    heroCrest.dataset.tier = vip.current.id;
    heroCrest.textContent = '';
    heroCrest.appendChild(createTierCrestEl(vip.current.id, 72));
  }

  const vipBuffBtn = document.getElementById('vip-tier-buff-btn');
  const vipBuffHeadline = document.getElementById('vip-buff-headline');
  if (vipBuffBtn && vipBuffHeadline) {
    const buffOn = Boolean(profile.tierBuffActive);
    const mult = vip.current.dailyMultiplier;
    vipBuffHeadline.textContent = `Tier Buff (${mult}x Winning Payouts · Losses Unchanged)`;
    vipBuffBtn.textContent = buffOn ? `⚡ ${mult}x Buff ACTIVE (Tap to Disable)` : `⚡ Activate ${mult}x Tier Buff`;
    vipBuffBtn.className = buffOn ? 'btn btn-gold tier-buff-active-btn' : 'btn btn-outline';
  }

  const grid = document.getElementById('vip-tiers-grid');
  const vipKey = `${vip.current.id}:${state.vipTiers.length}`;
  if (grid.dataset.renderKey === vipKey) return;
  grid.dataset.renderKey = vipKey;
  grid.textContent = '';
  for (const tier of state.vipTiers) {
    const unlocked = profile.xp >= tier.minXp;
    const isCurrent = tier.id === vip.current.id;
    const card = document.createElement('article');
    card.className = `glass-card vip-tier-card tier-card-${tier.id}${unlocked ? ' unlocked' : ' locked'}${isCurrent ? ' current-tier' : ''}`;

    const headRow = document.createElement('div');
    headRow.className = 'vip-tier-card-head';
    headRow.appendChild(createTierCrestEl(tier.id, 54));

    const titleWrap = document.createElement('div');
    const kicker = document.createElement('div');
    kicker.className = 'card-kicker';
    kicker.style.color = tier.color;
    kicker.textContent = isCurrent
      ? 'ACTIVE RANK'
      : unlocked
        ? 'UNLOCKED TIER'
        : `REQUIRES ${tier.minXp.toLocaleString('en-US')} XP`;
    const h3 = document.createElement('h3');
    h3.textContent = tier.name;
    titleWrap.append(kicker, h3);
    headRow.appendChild(titleWrap);

    const perks = document.createElement('div');
    perks.className = 'vip-tier-perks';
    perks.innerHTML = `<div>Daily Boost: <b>${tier.dailyMultiplier}x</b></div><div>Reload Bonus: <b>+${fmtPP(tier.reloadBonus)}</b></div>`;

    card.append(headRow, perks);
    grid.appendChild(card);
  }
}

function renderLedger() {
  const snap = state.snapshot;
  if (!snap) return;
  const query = document.getElementById('ledger-search').value.trim().toLowerCase();
  const cat = document.getElementById('ledger-filter').value;
  const tbody = document.getElementById('ledger-tbody');
  tbody.textContent = '';

  const rows = snap.ledger.filter((entry) => {
    if (cat !== 'all' && entry.category !== cat) return false;
    if (query) {
      const hay = `${entry.description} ${entry.type} ${entry.gameId || ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (rows.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'muted';
    td.textContent = 'No matching transactions found.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const entry of rows) {
    const tr = document.createElement('tr');

    const timeTd = document.createElement('td');
    timeTd.textContent = new Date(entry.createdAt).toLocaleString();

    const typeTd = document.createElement('td');
    const code = document.createElement('code');
    code.textContent = entry.type;
    typeTd.appendChild(code);

    const descTd = document.createElement('td');
    descTd.textContent = entry.description;

    const deltaTd = document.createElement('td');
    deltaTd.className = `num ${entry.amount >= 0 ? 'delta-pos' : 'delta-neg'}`;
    deltaTd.textContent = `${entry.amount >= 0 ? '+' : ''}${fmtPP(entry.amount)}`;

    const balTd = document.createElement('td');
    balTd.className = 'num';
    balTd.textContent = fmtPP(entry.balanceAfter);

    tr.append(timeTd, typeTd, descTd, deltaTd, balTd);
    tbody.appendChild(tr);
  }
}

function createTierBadgePill(vip) {
  const wrap = document.createElement('span');
  wrap.className = 'social-tier-pill';
  wrap.style.borderColor = vip.color;
  wrap.style.color = vip.color;
  wrap.appendChild(createTierCrestEl(vip.id, 22));
  const txt = document.createElement('span');
  txt.textContent = vip.name;
  wrap.appendChild(txt);
  return wrap;
}

async function refreshLeaderboard() {
  if (!state.snapshot) return;
  try {
    const q = document.getElementById('lb-search')?.value.trim() || '';
    const res = await apiFetch(`/api/leaderboard?q=${encodeURIComponent(q)}`);
    state.leaderboard = res.leaderboard || [];
    renderLeaderboard();
  } catch (err) {
    toast(err.message, true);
  }
}

async function refreshFriends(silent = false) {
  if (!state.snapshot) return;
  try {
    const res = await apiFetch('/api/friends');
    const mpInvites = res.multiplayerInvites || [];
    for (const inv of mpInvites) {
      if (!seenMpInviteIds.has(inv.id)) {
        seenMpInviteIds.add(inv.id);
        toast(`🎮 ${inv.host.displayName} invited you to ${getGameNameById(inv.gameId)}! Check Friends.`);
      }
    }
    state.friendsData = {
      friends: res.friends || [],
      incomingRequests: res.incomingRequests || [],
      outgoingRequests: res.outgoingRequests || [],
      multiplayerInvites: mpInvites,
      outgoingInvites: res.outgoingInvites || [],
      activeRooms: res.activeRooms || [],
    };
    if (state.activeView === 'friends' || !silent) {
      renderFriends();
    }
    updateFriendsBadge();
  } catch (err) {
    if (!silent) toast(err.message, true);
  }
}

function updateFriendsBadge() {
  const badge = document.getElementById('friends-req-badge');
  if (!badge) return;
  const count =
    (state.friendsData.incomingRequests?.length || 0) +
    (state.friendsData.multiplayerInvites?.length || 0);
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count === 0);
}

function renderLeaderboard() {
  const podium = document.getElementById('lb-podium');
  const tbody = document.getElementById('lb-tbody');
  if (!podium || !tbody) return;
  podium.textContent = '';
  tbody.textContent = '';

  const rows = state.leaderboard;
  const top3 = rows.slice(0, 3);
  const rankLabels = ['1ST PLACE', '2ND PLACE', '3RD PLACE'];
  top3.forEach((p, idx) => {
    const card = document.createElement('article');
    card.className = `glass-card podium-card podium-${idx + 1}`;
    const kicker = document.createElement('div');
    kicker.className = 'card-kicker';
    kicker.textContent = rankLabels[idx];

    const head = document.createElement('div');
    head.className = 'vip-tier-card-head';
    head.appendChild(createTierCrestEl(p.vip.id, 46));
    const info = document.createElement('div');
    const h3 = document.createElement('h3');
    h3.textContent = p.displayName;
    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.style.fontSize = '0.8rem';
    sub.textContent = `@${p.username} · ${p.vip.name}`;
    info.append(h3, sub);
    head.appendChild(info);

    const nw = document.createElement('div');
    nw.className = 'card-metric tabular gold-text';
    nw.textContent = fmtPP(p.netWorth);

    card.append(kicker, head, nw);
    podium.appendChild(card);
  });

  if (rows.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.className = 'muted';
    td.textContent = 'No players found.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const p of rows) {
    const tr = document.createElement('tr');

    const rankTd = document.createElement('td');
    rankTd.className = 'tabular';
    rankTd.innerHTML = `<strong>#${p.rank}</strong>`;

    const nameTd = document.createElement('td');
    const nm = document.createElement('strong');
    nm.textContent = p.displayName;
    const handle = document.createElement('div');
    handle.className = 'muted';
    handle.style.fontSize = '0.78rem';
    handle.textContent = `@${p.username}`;
    nameTd.append(nm, handle);

    const tierTd = document.createElement('td');
    tierTd.appendChild(createTierBadgePill(p.vip));

    const nwTd = document.createElement('td');
    nwTd.className = 'num';
    nwTd.textContent = fmtPP(p.netWorth);

    const balTd = document.createElement('td');
    balTd.className = 'num';
    balTd.textContent = fmtPP(p.balance);

    const xpTd = document.createElement('td');
    xpTd.className = 'num';
    xpTd.textContent = `${p.xp.toLocaleString('en-US')} XP`;

    const actTd = document.createElement('td');
    actTd.className = 'num';

    if (p.friendshipStatus === 'self') {
      const you = document.createElement('span');
      you.className = 'muted';
      you.textContent = 'You';
      actTd.appendChild(you);
    } else if (p.friendshipStatus === 'accepted') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-outline btn-sm';
      btn.textContent = 'Donate';
      btn.addEventListener('click', () => openDonateModal(p));
      actTd.appendChild(btn);
    } else if (p.friendshipStatus === 'pending_outgoing') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost btn-sm';
      btn.disabled = true;
      btn.textContent = 'Pending';
      actTd.appendChild(btn);
    } else if (p.friendshipStatus === 'pending_incoming') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-gold btn-sm';
      btn.textContent = 'Accept Request';
      btn.addEventListener('click', () => handleRespondFriend(p.friendshipId, 'accept'));
      actTd.appendChild(btn);
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-gold btn-sm';
      btn.textContent = '+ Add Friend';
      btn.addEventListener('click', () => handleSendFriendRequest(p.id));
      actTd.appendChild(btn);
    }

    tr.append(rankTd, nameTd, tierTd, nwTd, balTd, xpTd, actTd);
    tbody.appendChild(tr);
  }
}

function renderFriends() {
  const {
    friends = [],
    incomingRequests = [],
    outgoingRequests = [],
    multiplayerInvites = [],
    outgoingInvites = [],
    activeRooms = [],
  } = state.friendsData;

  const mpWrap = document.getElementById('friends-mp-invites-wrap');
  const mpList = document.getElementById('friends-mp-invites-list');
  if (mpWrap && mpList) {
    mpList.textContent = '';
    const hasMp = multiplayerInvites.length > 0 || outgoingInvites.length > 0 || activeRooms.length > 0;
    mpWrap.classList.toggle('hidden', !hasMp);

    for (const r of activeRooms) {
      const other = r.host.id === state.snapshot?.profile?.id ? r.guest : r.host;
      const row = document.createElement('div');
      row.className = 'social-row';
      const left = document.createElement('div');
      left.className = 'social-row-info';
      left.appendChild(createTierBadgePill(other.vip));
      left.insertAdjacentHTML(
        'beforeend',
        `<span><strong>LIVE TABLE:</strong> ${getGameNameById(r.gameId)} with <strong>${other.displayName}</strong></span>`
      );
      const btns = document.createElement('div');
      btns.className = 'btn-row';
      const rejoin = document.createElement('button');
      rejoin.type = 'button';
      rejoin.className = 'btn btn-gold btn-sm';
      rejoin.textContent = 'Join Table';
      rejoin.addEventListener('click', async () => {
        try {
          const res = await apiFetch(`/api/multiplayer/room/${encodeURIComponent(r.id)}`);
          if (res.room.status === 'ended' || res.room.status === 'declined') {
            toast('That multiplayer table has ended.');
            refreshFriends();
            return;
          }
          openMultiplayerRoom(res.room);
        } catch (err) {
          toast(err.message, true);
          refreshFriends();
        }
      });
      const leave = document.createElement('button');
      leave.type = 'button';
      leave.className = 'btn btn-ghost btn-sm';
      leave.textContent = 'Leave';
      leave.addEventListener('click', async () => {
        await apiFetch(`/api/multiplayer/room/${encodeURIComponent(r.id)}/leave`, { method: 'POST', body: {} }).catch(() => {});
        refreshFriends();
      });
      btns.append(rejoin, leave);
      row.append(left, btns);
      mpList.appendChild(row);
    }

    for (const inv of multiplayerInvites) {
      const row = document.createElement('div');
      row.className = 'social-row';
      const left = document.createElement('div');
      left.className = 'social-row-info';
      left.appendChild(createTierBadgePill(inv.host.vip));
      left.insertAdjacentHTML(
        'beforeend',
        `<span><strong>${inv.host.displayName}</strong> invited you to <strong>${getGameNameById(inv.gameId)}</strong></span>`
      );
      const btns = document.createElement('div');
      btns.className = 'btn-row';
      const acc = document.createElement('button');
      acc.type = 'button';
      acc.className = 'btn btn-gold btn-sm';
      acc.textContent = 'Accept & Play';
      acc.addEventListener('click', async () => {
        try {
          const res = await apiFetch('/api/multiplayer/respond', {
            method: 'POST',
            body: { roomId: inv.id, action: 'accept' },
          });
          openMultiplayerRoom(res.room);
        } catch (err) {
          toast(err.message, true);
          refreshFriends();
        }
      });
      const dec = document.createElement('button');
      dec.type = 'button';
      dec.className = 'btn btn-ghost btn-sm';
      dec.textContent = 'Decline';
      dec.addEventListener('click', async () => {
        await apiFetch('/api/multiplayer/respond', {
          method: 'POST',
          body: { roomId: inv.id, action: 'decline' },
        }).catch(() => {});
        refreshFriends();
      });
      btns.append(acc, dec);
      row.append(left, btns);
      mpList.appendChild(row);
    }

    for (const out of outgoingInvites) {
      const row = document.createElement('div');
      row.className = 'social-row';
      const left = document.createElement('div');
      left.className = 'social-row-info';
      left.appendChild(createTierBadgePill(out.guest.vip));
      left.insertAdjacentHTML(
        'beforeend',
        `<span>Waiting for <strong>${out.guest.displayName}</strong> — ${getGameNameById(out.gameId)}</span>`
      );
      const btns = document.createElement('div');
      btns.className = 'btn-row';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-outline btn-sm';
      openBtn.textContent = 'Open Waiting Room';
      openBtn.addEventListener('click', async () => {
        try {
          const res = await apiFetch(`/api/multiplayer/room/${encodeURIComponent(out.id)}`);
          if (res.room.status === 'ended' || res.room.status === 'declined') {
            toast('That invitation has ended.');
            refreshFriends();
            return;
          }
          openMultiplayerRoom(res.room);
        } catch (err) {
          toast(err.message, true);
          refreshFriends();
        }
      });
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-ghost btn-sm';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', async () => {
        await apiFetch('/api/multiplayer/respond', {
          method: 'POST',
          body: { roomId: out.id, action: 'cancel' },
        }).catch(() => {});
        refreshFriends();
      });
      btns.append(openBtn, cancelBtn);
      row.append(left, btns);
      mpList.appendChild(row);
    }
  }

  const incWrap = document.getElementById('friends-incoming-wrap');
  const incList = document.getElementById('friends-incoming-list');
  incList.textContent = '';
  incWrap.classList.toggle('hidden', incomingRequests.length === 0);
  for (const req of incomingRequests) {
    const row = document.createElement('div');
    row.className = 'social-row';
    const left = document.createElement('div');
    left.className = 'social-row-info';
    left.appendChild(createTierBadgePill(req.player.vip));
    const nm = document.createElement('span');
    nm.innerHTML = `<strong>${req.player.displayName}</strong> <span class="muted">@${req.player.username}</span>`;
    left.appendChild(nm);

    const btns = document.createElement('div');
    btns.className = 'btn-row';
    const acc = document.createElement('button');
    acc.type = 'button';
    acc.className = 'btn btn-gold btn-sm';
    acc.textContent = 'Accept';
    acc.addEventListener('click', () => handleRespondFriend(req.requestId, 'accept'));
    const dec = document.createElement('button');
    dec.type = 'button';
    dec.className = 'btn btn-ghost btn-sm';
    dec.textContent = 'Decline';
    dec.addEventListener('click', () => handleRespondFriend(req.requestId, 'decline'));
    btns.append(acc, dec);

    row.append(left, btns);
    incList.appendChild(row);
  }

  const outWrap = document.getElementById('friends-outgoing-wrap');
  const outList = document.getElementById('friends-outgoing-list');
  outList.textContent = '';
  outWrap.classList.toggle('hidden', outgoingRequests.length === 0);
  for (const req of outgoingRequests) {
    const row = document.createElement('div');
    row.className = 'social-row';
    const left = document.createElement('div');
    left.className = 'social-row-info';
    left.appendChild(createTierBadgePill(req.player.vip));
    const nm = document.createElement('span');
    nm.textContent = `${req.player.displayName} (@${req.player.username})`;
    left.appendChild(nm);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-ghost btn-sm';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => handleRespondFriend(req.requestId, 'cancel'));

    row.append(left, cancelBtn);
    outList.appendChild(row);
  }

  const grid = document.getElementById('friends-grid');
  grid.textContent = '';
  if (friends.length === 0) {
    const empty = document.createElement('article');
    empty.className = 'glass-card';
    empty.innerHTML = '<h3>No friends yet</h3><p class="muted">Visit the Leaderboard to send friend requests and unlock point gifting!</p>';
    grid.appendChild(empty);
    return;
  }

  for (const f of friends) {
    const card = document.createElement('article');
    card.className = 'glass-card friend-card';

    const head = document.createElement('div');
    head.className = 'vip-tier-card-head';
    head.appendChild(createTierCrestEl(f.vip.id, 48));
    const info = document.createElement('div');
    const h3 = document.createElement('h3');
    h3.textContent = f.displayName;
    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.style.fontSize = '0.8rem';
    sub.textContent = `@${f.username}`;
    info.append(h3, sub);
    head.appendChild(info);

    const tierRow = document.createElement('div');
    tierRow.style.display = 'flex';
    tierRow.style.flexWrap = 'wrap';
    tierRow.style.gap = '6px';
    tierRow.style.alignItems = 'center';
    tierRow.appendChild(createTierBadgePill(f.vip));

    const actPill = document.createElement('span');
    actPill.className = `friend-live-pill${f.liveActivity?.gameId ? ' live' : ''}`;
    actPill.textContent = f.liveActivity?.gameId
      ? `● Playing ${getGameNameById(f.liveActivity.gameId)}`
      : 'In Lounge';
    tierRow.appendChild(actPill);

    const stats = document.createElement('div');
    stats.className = 'vip-tier-perks tabular';
    stats.innerHTML = `<div>Net Worth: <b>${fmtPP(f.netWorth)}</b></div><div>Active: <b>${fmtPP(f.balance)}</b></div>`;

    const actions = document.createElement('div');
    actions.className = 'btn-row';
    const inviteBtn = document.createElement('button');
    inviteBtn.type = 'button';
    inviteBtn.className = 'btn btn-gold btn-sm';
    inviteBtn.textContent = '🎮 Invite';
    inviteBtn.addEventListener('click', () => openInviteModal(f));

    const spectateBtn = document.createElement('button');
    spectateBtn.type = 'button';
    spectateBtn.className = 'btn btn-outline btn-sm';
    spectateBtn.textContent = '👁 Spectate';
    spectateBtn.addEventListener('click', () => openSpectatorView(f));

    const donateBtn = document.createElement('button');
    donateBtn.type = 'button';
    donateBtn.className = 'btn btn-outline btn-sm';
    donateBtn.textContent = 'Donate';
    donateBtn.addEventListener('click', () => openDonateModal(f));

    const remBtn = document.createElement('button');
    remBtn.type = 'button';
    remBtn.className = 'btn btn-ghost btn-sm';
    remBtn.textContent = 'Remove';
    remBtn.addEventListener('click', () => handleRemoveFriend(f.id));

    actions.append(inviteBtn, spectateBtn, donateBtn, remBtn);
    card.append(head, tierRow, stats, actions);
    grid.appendChild(card);
  }
}

function openInviteModal(friend) {
  state.inviteTarget = friend;
  const box = document.getElementById('im-friend-card');
  box.textContent = '';
  box.appendChild(createTierBadgePill(friend.vip));
  const txt = document.createElement('div');
  txt.innerHTML = `<strong>${friend.displayName}</strong> <span class="muted">@${friend.username}</span>`;
  box.appendChild(txt);
  document.getElementById('invite-modal').classList.remove('hidden');
}

function closeInviteModal() {
  state.inviteTarget = null;
  document.getElementById('invite-modal').classList.add('hidden');
}

async function handleSendMpInvite(gameId) {
  if (!state.inviteTarget) return;
  const friend = state.inviteTarget;
  closeInviteModal();
  try {
    const res = await apiFetch('/api/multiplayer/invite', {
      method: 'POST',
      body: { friendId: friend.id, gameId },
    });
    toast(`Invite sent to ${friend.displayName}!`);
    openMultiplayerRoom(res.room);
  } catch (err) {
    toast(err.message, true);
  }
}

async function handleSendFriendRequest(targetUserId) {
  try {
    const res = await apiFetch('/api/friends/request', { method: 'POST', body: { targetUserId } });
    if (res.friendsData) state.friendsData = res.friendsData;
    updateFriendsBadge();
    await refreshLeaderboard();
    toast(res.status === 'accepted' ? 'Friend request accepted!' : 'Friend request sent!');
  } catch (err) {
    toast(err.message, true);
  }
}

async function handleRespondFriend(requestId, action) {
  try {
    const res = await apiFetch('/api/friends/respond', { method: 'POST', body: { requestId, action } });
    if (res.friendsData) state.friendsData = res.friendsData;
    renderFriends();
    updateFriendsBadge();
    if (state.activeView === 'leaderboard') await refreshLeaderboard();
    toast(action === 'accept' ? 'Friend added!' : 'Friend request updated.');
  } catch (err) {
    toast(err.message, true);
  }
}

async function handleRemoveFriend(friendId) {
  try {
    const res = await apiFetch('/api/friends/remove', { method: 'POST', body: { friendId } });
    if (res.friendsData) state.friendsData = res.friendsData;
    renderFriends();
    updateFriendsBadge();
    toast('Friend removed.');
  } catch (err) {
    toast(err.message, true);
  }
}

function openDonateModal(player) {
  state.donateTarget = player;
  const box = document.getElementById('dm-recipient-card');
  box.textContent = '';
  box.appendChild(createTierBadgePill(player.vip));
  const txt = document.createElement('div');
  txt.innerHTML = `<strong>${player.displayName}</strong> <span class="muted">@${player.username}</span>`;
  box.appendChild(txt);
  document.getElementById('donate-modal').classList.remove('hidden');
}

function closeDonateModal() {
  state.donateTarget = null;
  document.getElementById('donate-modal').classList.add('hidden');
}

function openAuthModal(tab = 'login') {
  const isSignup = tab === 'signup';
  document.getElementById('auth-tab-login').classList.toggle('active', !isSignup);
  document.getElementById('auth-tab-signup').classList.toggle('active', isSignup);
  document.getElementById('auth-login-form').classList.toggle('hidden', isSignup);
  document.getElementById('auth-signup-form').classList.toggle('hidden', !isSignup);
  document.getElementById('am-title').textContent = isSignup ? 'Create Vegas Paradise Account' : 'Sign In to Play';
  document.getElementById('auth-modal').classList.remove('hidden');
}

function renderProfileModal() {
  const snap = state.snapshot;
  if (!snap) return;
  document.getElementById('pm-display-name').value = snap.profile.displayName;
  document.getElementById('pm-storage-badge').textContent =
    state.storageMode === 'cloud' ? 'CLOUD DATABASE (SUPABASE)' : 'LOCAL MULTI-USER ACCOUNT';
  const isSignedIn = state.authenticated && snap.profile.id !== 'guest';
  document.getElementById('pm-auth-status').textContent = isSignedIn
    ? `Signed in as @${snap.profile.username || snap.profile.id}`
    : 'Demo Guest Session';
  document.getElementById('pm-logout-btn').classList.toggle('hidden', !isSignedIn);
}

function renderAll() {
  renderHeaderAndSidebar();
  if (state.activeView === 'lobby') renderLobby();
  else if (state.activeView === 'games') renderGamesView();
  else if (state.activeView === 'cashier') renderCashier();
  else if (state.activeView === 'vip') renderVip();
  else if (state.activeView === 'ledger') renderLedger();
  renderProfileModal();
  if (state.selectedGame) {
    const fresh = state.games.find((g) => g.id === state.selectedGame.id);
    if (fresh) updateGameModalContent(fresh);
  }
}

function updateGameModalContent(game) {
  state.selectedGame = game;
  const waitlisted = state.snapshot?.profile?.waitlistedGames?.includes(game.id);
  document.getElementById('gm-status').textContent = waitlisted ? 'WAITLISTED · COMING SOON' : 'COMING SOON';
  document.getElementById('gm-title').textContent = game.name;
  document.getElementById('gm-tagline').textContent = game.tagline;
  document.getElementById('gm-category').textContent = game.category;
  document.getElementById('gm-limits').textContent = `${game.minBet.toLocaleString('en-US')} – ${game.maxBet.toLocaleString('en-US')} PP`;
  document.getElementById('gm-rtp').textContent = game.plannedRtp;
  document.getElementById('gm-volatility').textContent = game.volatility;
  document.getElementById('gm-module').textContent = game.modulePath;
  document.getElementById('gm-waitlist-btn').textContent = waitlisted
    ? 'Remove from Waitlist'
    : 'Notify Me When Live';
}

function openGameModal(game) {
  updateGameModalContent(game);
  document.getElementById('game-modal').classList.remove('hidden');
}

function closeGameModal() {
  state.selectedGame = null;
  document.getElementById('game-modal').classList.add('hidden');
}

async function handleClaimDaily() {
  try {
    const res = await apiFetch('/api/points/daily', { method: 'POST' });
    applyStatePayload(res);
    renderAll();
    toast(`Claimed +${fmtPP(res.reward)} Daily Paradise Drop!`);
  } catch (err) {
    toast(err.message, true);
  }
}

async function handleToggleTierBuff() {
  if (!state.snapshot) return;
  const nextVal = !Boolean(state.snapshot.profile.tierBuffActive);
  state.snapshot.profile.tierBuffActive = nextVal;
  renderHeaderAndSidebar();
  if (state.activeView === 'vip') renderVip();
  try {
    const res = await apiFetch('/api/profile/tier-buff', {
      method: 'POST',
      body: { active: nextVal },
    });
    applyStatePayload(res);
    renderAll();
    const mult = state.snapshot.vip.current.dailyMultiplier;
    if (res.tierBuffActive) {
      soundEngine.playGemChime(3);
      toast(
        mult > 1
          ? `⚡ Tier Buff ACTIVE! Wins ×${mult} (losses stay 1x)`
          : '⚡ Tier Buff armed! Reach Silver (5,000 XP) for 1.25x win boost'
      );
    } else {
      toast('Tier Buff turned OFF.');
    }
  } catch (err) {
    state.snapshot.profile.tierBuffActive = !nextVal;
    renderHeaderAndSidebar();
    toast(err.message, true);
  }
}

async function handleRedeemPromo(code) {
  const trimmed = String(code || '').trim();
  if (!trimmed) return;
  try {
    const res = await apiFetch('/api/points/promo', { method: 'POST', body: { code: trimmed } });
    applyStatePayload(res);
    renderAll();
    toast(`Redeemed ${res.code} for +${fmtPP(res.amount)}!`);
  } catch (err) {
    toast(err.message, true);
  }
}

async function handleSwitchProfile(id, displayName = null) {
  try {
    const res = await apiFetch('/api/profile/switch', {
      method: 'POST',
      body: displayName ? { id, displayName } : { id },
    });
    applyStatePayload(res);
    renderAll();
    toast(`Active profile: ${res.profile.displayName}`);
  } catch (err) {
    toast(err.message, true);
  }
}

function bindEvents() {
  document.querySelectorAll('.nav-item, .phone-nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  const openSettingsModal = () => {
    document.getElementById('sidebar').classList.remove('open');
    applyDeviceMode(devicePreference);
    document.getElementById('settings-modal').classList.remove('hidden');
  };
  document.getElementById('settings-modal-btn')?.addEventListener('click', openSettingsModal);
  document.getElementById('sidebar-settings-btn')?.addEventListener('click', openSettingsModal);
  document.getElementById('phone-settings-btn')?.addEventListener('click', openSettingsModal);
  document.getElementById('pm-open-settings-btn')?.addEventListener('click', () => {
    document.getElementById('profile-modal').classList.add('hidden');
    openSettingsModal();
  });
  document.getElementById('sm-close')?.addEventListener('click', () => {
    document.getElementById('settings-modal').classList.add('hidden');
  });
  document.getElementById('settings-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'settings-modal') document.getElementById('settings-modal').classList.add('hidden');
  });
  document.querySelectorAll('#device-mode-grid [data-device-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyDeviceMode(btn.dataset.deviceChoice, true);
      toast(`UI adjusted for ${btn.querySelector('strong')?.textContent || btn.dataset.deviceChoice} mode`);
    });
  });
  window.addEventListener('resize', () => {
    if (devicePreference === 'auto') applyDeviceMode('auto');
  });

  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });

  document.getElementById('hdr-cashier-btn').addEventListener('click', () => switchView('cashier'));
  document.getElementById('mobile-nav-btn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  document.getElementById('hdr-daily-btn').addEventListener('click', handleClaimDaily);
  document.getElementById('hdr-tier-buff-btn')?.addEventListener('click', handleToggleTierBuff);
  document.getElementById('vip-tier-buff-btn')?.addEventListener('click', handleToggleTierBuff);
  document.getElementById('lobby-claim-daily').addEventListener('click', handleClaimDaily);
  document.getElementById('card-daily-btn').addEventListener('click', handleClaimDaily);

  document.getElementById('lobby-promo-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('lobby-promo-input');
    await handleRedeemPromo(input.value);
    input.value = '';
  });

  document.getElementById('cashier-promo-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('cashier-promo-input');
    await handleRedeemPromo(input.value);
    input.value = '';
  });

  document.querySelectorAll('[data-fill-promo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('cashier-promo-input').value = btn.dataset.fillPromo;
    });
  });

  document.querySelectorAll('[data-vault-pct]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bal = state.snapshot?.profile?.balance || 0;
      const pct = Number(btn.dataset.vaultPct);
      document.getElementById('vault-amount-input').value = Math.max(1, Math.floor(bal * pct));
    });
  });

  document.querySelector('[data-vault-withdraw-all]').addEventListener('click', () => {
    const vault = state.snapshot?.profile?.vaultBalance || 0;
    document.getElementById('vault-amount-input').value = Math.max(1, vault);
  });

  document.getElementById('vault-deposit-btn').addEventListener('click', async () => {
    const amount = Number(document.getElementById('vault-amount-input').value);
    try {
      const res = await apiFetch('/api/vault/deposit', { method: 'POST', body: { amount } });
      applyStatePayload(res);
      renderAll();
      toast(`Secured ${fmtPP(amount)} into Paradise Vault.`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('vault-withdraw-btn').addEventListener('click', async () => {
    const amount = Number(document.getElementById('vault-amount-input').value);
    try {
      const res = await apiFetch('/api/vault/withdraw', { method: 'POST', body: { amount } });
      applyStatePayload(res);
      renderAll();
      toast(`Withdrew ${fmtPP(amount)} to Active Chips.`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('faucet-claim-btn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/points/faucet', { method: 'POST' });
      applyStatePayload(res);
      renderAll();
      toast(`Emergency Reload granted +${fmtPP(res.grant)}!`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.querySelectorAll('[data-pack]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/points/package', {
          method: 'POST',
          body: { packageId: btn.dataset.pack },
        });
        applyStatePayload(res);
        renderAll();
        toast(`Granted ${res.package.label}!`);
      } catch (err) {
        toast(err.message, true);
      }
    });
  });

  document.querySelectorAll('#game-category-filters .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.gameCategory = btn.dataset.cat;
      renderGamesView();
    });
  });

  document.getElementById('gm-close').addEventListener('click', closeGameModal);
  document.getElementById('gm-close-secondary').addEventListener('click', closeGameModal);
  document.getElementById('gm-waitlist-btn').addEventListener('click', async () => {
    if (!state.selectedGame) return;
    try {
      const res = await apiFetch(`/api/games/${encodeURIComponent(state.selectedGame.id)}/waitlist`, {
        method: 'POST',
      });
      applyStatePayload(res);
      renderAll();
      toast(
        res.waitlisted
          ? `Added ${state.selectedGame.name} to your waitlist.`
          : `Removed ${state.selectedGame.name} from your waitlist.`
      );
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('profile-modal-btn').addEventListener('click', () => {
    renderProfileModal();
    document.getElementById('profile-modal').classList.remove('hidden');
  });
  document.getElementById('pm-close').addEventListener('click', () => {
    document.getElementById('profile-modal').classList.add('hidden');
  });

  document.getElementById('rename-profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const displayName = document.getElementById('pm-display-name').value;
    try {
      const res = await apiFetch('/api/profile/rename', { method: 'POST', body: { displayName } });
      applyStatePayload(res);
      renderAll();
      toast('Display name updated.');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('pm-open-auth-btn').addEventListener('click', () => {
    document.getElementById('profile-modal').classList.add('hidden');
    openAuthModal('login');
  });

  document.getElementById('pm-logout-btn').addEventListener('click', async () => {
    setAuthToken('');
    state.authenticated = false;
    document.getElementById('profile-modal').classList.add('hidden');
    const fresh = await apiFetch('/api/state');
    applyStatePayload(fresh);
    renderAll();
    if (!state.snapshot) openAuthModal('login');
    toast('Signed out.');
  });

  document.getElementById('am-close').addEventListener('click', () => {
    document.getElementById('auth-modal').classList.add('hidden');
  });
  document.getElementById('auth-tab-login').addEventListener('click', () => openAuthModal('login'));
  document.getElementById('auth-tab-signup').addEventListener('click', () => openAuthModal('signup'));

  document.getElementById('auth-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: {
          identifier: document.getElementById('auth-login-id').value,
          password: document.getElementById('auth-login-pass').value,
        },
      });
      setAuthToken(res.token);
      state.authenticated = true;
      applyStatePayload(res);
      renderAll();
      await refreshFriends();
      if (state.activeView === 'leaderboard') await refreshLeaderboard();
      document.getElementById('auth-modal').classList.add('hidden');
      toast(`Welcome back, ${res.profile.displayName}!`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('auth-signup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/auth/signup', {
        method: 'POST',
        body: {
          username: document.getElementById('auth-su-user').value,
          displayName: document.getElementById('auth-su-name').value,
          email: document.getElementById('auth-su-email').value,
          password: document.getElementById('auth-su-pass').value,
        },
      });
      setAuthToken(res.token);
      state.authenticated = true;
      applyStatePayload(res);
      renderAll();
      await refreshFriends();
      if (state.activeView === 'leaderboard') await refreshLeaderboard();
      document.getElementById('auth-modal').classList.add('hidden');
      toast(`Account created! Welcome to Vegas Paradise, ${res.profile.displayName}!`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('lb-refresh-btn').addEventListener('click', refreshLeaderboard);
  document.getElementById('lb-search').addEventListener('input', refreshLeaderboard);

  document.getElementById('dm-close').addEventListener('click', closeDonateModal);
  document.getElementById('dm-cancel').addEventListener('click', closeDonateModal);
  document.getElementById('im-close')?.addEventListener('click', closeInviteModal);
  document.getElementById('invite-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'invite-modal') closeInviteModal();
  });
  document.getElementById('invite-pick-baccarat')?.addEventListener('click', () => handleSendMpInvite('golden-baccarat'));
  document.getElementById('invite-pick-blackjack')?.addEventListener('click', () => handleSendMpInvite('royal-blackjack'));
  document.querySelectorAll('[data-donate-amt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('dm-amount').value = btn.dataset.donateAmt;
    });
  });

  document.getElementById('donate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.donateTarget) return;
    const amount = Number(document.getElementById('dm-amount').value);
    try {
      const res = await apiFetch('/api/friends/donate', {
        method: 'POST',
        body: { toUserId: state.donateTarget.id, amount },
      });
      applyStatePayload(res);
      renderAll();
      await refreshFriends();
      if (state.activeView === 'leaderboard') await refreshLeaderboard();
      soundEngine.playWinFanfare();
      toast(`Donated ${fmtPP(amount)} to ${res.recipient.displayName}!`);
      closeDonateModal();
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('pm-reset-btn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/profile/reset', { method: 'POST' });
      applyStatePayload(res);
      renderAll();
      toast('Active bankroll reset to 10,000 PP.');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('ledger-search').addEventListener('input', renderLedger);
  document.getElementById('ledger-filter').addEventListener('change', renderLedger);

  document.getElementById('close-stage-btn').addEventListener('click', leaveGameStage);
  document.querySelector('.brand').addEventListener('click', (e) => {
    e.preventDefault();
    switchView('lobby');
  });

  document.getElementById('game-modal').addEventListener('click', (e) => {
    if (e.target.id === 'game-modal') closeGameModal();
  });
  document.getElementById('profile-modal').addEventListener('click', (e) => {
    if (e.target.id === 'profile-modal') document.getElementById('profile-modal').classList.add('hidden');
  });
  document.getElementById('auth-modal').addEventListener('click', (e) => {
    if (e.target.id === 'auth-modal' && state.snapshot) document.getElementById('auth-modal').classList.add('hidden');
  });
  document.getElementById('donate-modal').addEventListener('click', (e) => {
    if (e.target.id === 'donate-modal') closeDonateModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeGameModal();
      closeDonateModal();
      document.getElementById('profile-modal').classList.add('hidden');
      document.getElementById('settings-modal')?.classList.add('hidden');
      closeInviteModal();
      if (state.snapshot) document.getElementById('auth-modal').classList.add('hidden');
    }
  });
  window.addEventListener('hashchange', () => {
    const hashView = window.location.hash.replace('#', '');
    if (VALID_VIEWS.has(hashView)) switchView(hashView, false);
  });

  const syncAudioButtons = () => {
    const mBtn = document.getElementById('music-toggle-btn');
    const sBtn = document.getElementById('sfx-toggle-btn');
    const fBtn = document.getElementById('fx-toggle-btn');
    const smM = document.getElementById('sm-music-toggle');
    const smS = document.getElementById('sm-sfx-toggle');
    const smF = document.getElementById('sm-fx-toggle');
    const mLabel = soundEngine.musicEnabled ? '♪ Music: ON' : '♪ Music: OFF';
    const sLabel = soundEngine.sfxEnabled ? 'SFX: ON' : 'SFX: OFF';
    const fLabel = fxEnabled ? 'FX: ON' : 'FX: OFF';
    mBtn.textContent = mLabel;
    mBtn.classList.toggle('off', !soundEngine.musicEnabled);
    sBtn.textContent = sLabel;
    sBtn.classList.toggle('off', !soundEngine.sfxEnabled);
    fBtn.textContent = fLabel;
    fBtn.classList.toggle('off', !fxEnabled);
    if (smM) smM.textContent = mLabel;
    if (smS) smS.textContent = sLabel;
    if (smF) smF.textContent = fLabel;
    document.body.classList.toggle('fx-off', !fxEnabled);
  };

  const trackSelect = document.getElementById('music-track-select');
  const smTrackSelect = document.getElementById('sm-music-track');
  [trackSelect, smTrackSelect].filter(Boolean).forEach((sel) => {
    sel.textContent = '';
    for (const tr of MUSIC_TRACKS) {
      const opt = document.createElement('option');
      opt.value = tr.id;
      opt.textContent = tr.name;
      if (tr.id === soundEngine.trackId) opt.selected = true;
      sel.appendChild(opt);
    }
  });
  const handleTrackChange = (trackId) => {
    soundEngine.setTrack(trackId);
    if (trackSelect) trackSelect.value = trackId;
    if (smTrackSelect) smTrackSelect.value = trackId;
    const chosen = MUSIC_TRACKS.find((t) => t.id === trackId);
    if (chosen) toast(`Now playing: ${chosen.name} (${chosen.tempoLabel})`);
    syncAudioButtons();
  };
  trackSelect.addEventListener('change', () => handleTrackChange(trackSelect.value));
  smTrackSelect?.addEventListener('change', () => handleTrackChange(smTrackSelect.value));

  const toggleMusic = () => {
    soundEngine.toggleMusic();
    syncAudioButtons();
  };
  const toggleSfx = () => {
    soundEngine.toggleSfx();
    syncAudioButtons();
  };
  const toggleFx = () => {
    fxEnabled = !fxEnabled;
    localStorage.setItem('vp_fx', fxEnabled ? 'on' : 'off');
    syncAudioButtons();
  };
  document.getElementById('music-toggle-btn').addEventListener('click', toggleMusic);
  document.getElementById('sm-music-toggle')?.addEventListener('click', toggleMusic);
  document.getElementById('sfx-toggle-btn').addEventListener('click', toggleSfx);
  document.getElementById('sm-sfx-toggle')?.addEventListener('click', toggleSfx);
  document.getElementById('fx-toggle-btn').addEventListener('click', toggleFx);
  document.getElementById('sm-fx-toggle')?.addEventListener('click', toggleFx);
  syncAudioButtons();

  // Start lounge music cleanly on first user interaction
  const unlockOnce = () => {
    soundEngine.unlockFromGesture();
    window.removeEventListener('pointerdown', unlockOnce);
    window.removeEventListener('keydown', unlockOnce);
  };
  window.addEventListener('pointerdown', unlockOnce, { passive: true });
  window.addEventListener('keydown', unlockOnce, { passive: true });
}

function startVegasAmbientCanvas() {
  const canvas = document.getElementById('vegasCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const glyphs = ['♠', '♥', '♦', '♣', '★'];
  const palette = ['#f5c542', '#ff2e93', '#00f0ff', '#fff0a8', '#a855f7'];
  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  window.addEventListener('resize', resize);
  resize();

  const particles = Array.from({ length: 32 }, (_, i) => {
    const isSuit = i % 5 === 0;
    return {
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: isSuit ? 13 + Math.random() * 8 : 1.6 + Math.random() * 3.2,
      vy: -(0.22 + Math.random() * 0.55),
      vx: (Math.random() - 0.5) * 0.3,
      alpha: 0.14 + Math.random() * 0.4,
      pulse: Math.random() * Math.PI * 2,
      color: palette[i % palette.length],
      suit: isSuit ? glyphs[i % glyphs.length] : null,
    };
  });

  function frame() {
    if (fxEnabled) {
      const isPhone = document.body.dataset.device === 'phone';
      const limit = isPhone ? 16 : particles.length;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.shadowBlur = 0;
      for (let i = 0; i < limit; i++) {
        const p = particles[i];
        p.y += p.vy;
        p.x += p.vx;
        p.pulse += 0.03;
        if (p.y < -30) {
          p.y = canvas.height + 20;
          p.x = Math.random() * canvas.width;
        }
        if (p.x < -30) p.x = canvas.width + 20;
        if (p.x > canvas.width + 30) p.x = -20;
        ctx.globalAlpha = p.alpha * (0.6 + 0.4 * Math.sin(p.pulse));
        ctx.fillStyle = p.color;
        if (p.suit) {
          ctx.font = `bold ${p.r}px serif`;
          ctx.fillText(p.suit, p.x, p.y);
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

async function init() {
  applyDeviceMode(devicePreference);
  startVegasAmbientCanvas();
  bindEvents();
  const initialHash = window.location.hash.replace('#', '');
  if (VALID_VIEWS.has(initialHash)) {
    switchView(initialHash, false);
  }
  try {
    const initial = await apiFetch('/api/state');
    applyStatePayload(initial);
    if (!state.snapshot) {
      openAuthModal('login');
    } else {
      renderAll();
      refreshFriends();
      if (state.activeView === 'leaderboard') refreshLeaderboard();
    }
  } catch (err) {
    toast(`Failed to load Vegas Paradise: ${err.message}`, true);
  }

  // Keep daily cooldown timer fresh every second
  setInterval(() => {
    if (state.snapshot && !state.snapshot.daily.canClaim && state.snapshot.daily.cooldownRemainingMs > 0) {
      state.snapshot.daily.cooldownRemainingMs = Math.max(0, state.snapshot.daily.cooldownRemainingMs - 1000);
      if (state.snapshot.daily.cooldownRemainingMs === 0) {
        state.snapshot.daily.canClaim = true;
      }
      renderHeaderAndSidebar();
      renderLobby();
    }
  }, 1000);

  // Periodic background check for incoming friend requests, multiplayer invites & friend live activity
  setInterval(() => {
    if (state.snapshot && state.activeView !== 'play') {
      refreshFriends(true);
    }
  }, 4500);

  window.addEventListener('pagehide', () => {
    const sess = state.stageSession;
    if (!sess) return;
    const token = getAuthToken();
    const hdrs = { 'Content-Type': 'application/json' };
    if (token) hdrs.Authorization = `Bearer ${token}`;
    if (sess.mode === 'multiplayer' && sess.roomId) {
      fetch(`/api/multiplayer/room/${encodeURIComponent(sess.roomId)}/leave`, {
        method: 'POST',
        headers: hdrs,
        body: '{}',
        keepalive: true,
      }).catch(() => {});
    } else if (sess.mode === 'solo') {
      fetch('/api/spectate/clear', {
        method: 'POST',
        headers: hdrs,
        body: '{}',
        keepalive: true,
      }).catch(() => {});
    }
  });
}

init();
