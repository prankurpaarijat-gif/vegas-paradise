/**
 * Vegas Paradise — Frontend Game Host SDK
 *
 * Mounts active game modules (`public/games/<id>/index.js`) into `#game-stage-mount`
 * and bridges authenticated point transactions, snapshots, and notifications.
 */

export class VegasGameHost {
  constructor({ apiFetch, onStateUpdate, getSnapshot, notify, sound }) {
    this._apiFetch = apiFetch;
    this._onStateUpdate = onStateUpdate;
    this._getSnapshot = getSnapshot;
    this._notify = notify || (() => {});
    this.sound = sound || null;
    this._activeCleanup = null;
    this._activeGameId = null;
    this._moduleCache = new Map();
    this._mountSeq = 0;
  }

  prefetchGame(game) {
    if (!game?.modulePath || (game.status !== 'active' && game.status !== 'beta')) return;
    if (!this._moduleCache.has(game.modulePath)) {
      const p = import(game.modulePath).catch(() => {
        this._moduleCache.delete(game.modulePath);
        return null;
      });
      this._moduleCache.set(game.modulePath, p);
    }
  }

  getBalance() {
    const snap = this._getSnapshot();
    return snap ? snap.profile.balance : 0;
  }

  getProfile() {
    const snap = this._getSnapshot();
    return snap ? snap.profile : null;
  }

  getActiveGameId() {
    return this._activeGameId;
  }

  toast(message, isError = false) {
    this._notify(message, isError);
  }

  applySnapshot(snapshot) {
    if (snapshot) {
      this._onStateUpdate(snapshot);
    }
  }

  async request(url, { method = 'POST', body = null } = {}) {
    const res = await this._apiFetch(url, { method, body });
    if (res.snapshot) {
      this._onStateUpdate(res.snapshot);
    }
    return res;
  }

  async wager(gameId, amount, roundId = null) {
    return this.request(`/api/games/${encodeURIComponent(gameId)}/wager`, {
      method: 'POST',
      body: { amount, roundId },
    });
  }

  async payout(gameId, amount, roundId = null) {
    return this.request(`/api/games/${encodeURIComponent(gameId)}/payout`, {
      method: 'POST',
      body: { amount, roundId },
    });
  }

  unmount() {
    this._mountSeq += 1;
    if (typeof this._activeCleanup === 'function') {
      try {
        this._activeCleanup();
      } finally {
        this._activeCleanup = null;
        this._activeGameId = null;
      }
    }
  }

  async mountGame(game, container) {
    this.unmount();
    const seq = this._mountSeq;
    if (!game || (game.status !== 'active' && game.status !== 'beta')) {
      throw new Error(`${game?.name || 'Game'} is not active yet (${game?.status || 'unknown'}).`);
    }
    this.prefetchGame(game);
    const mod = await this._moduleCache.get(game.modulePath);
    if (this._mountSeq !== seq) return;
    if (!mod || typeof mod.mount !== 'function') {
      throw new Error(`Game module ${game.modulePath} must export a mount(container, host) function.`);
    }
    container.textContent = '';
    this._activeGameId = game.id;
    this._activeCleanup = await mod.mount(container, this, game);
  }
}
