/**
 * Vegas Paradise — Game Registry
 *
 * Central catalog for all platform games. Right now every entry is in
 * `coming_soon` status with no playable game implementation, keeping the
 * architecture ready for future game modules to register and mount cleanly.
 */

export const GAME_STATUS = Object.freeze({
  COMING_SOON: 'coming_soon',
  BETA: 'beta',
  ACTIVE: 'active',
  MAINTENANCE: 'maintenance',
});

export const INITIAL_GAMES = [
  {
    id: 'velvet-slots',
    name: 'Velvet Jackpot Slots',
    category: 'Slots',
    status: GAME_STATUS.ACTIVE,
    minBet: 25,
    maxBet: 5000,
    plannedRtp: '96.5%',
    volatility: 'High',
    tagline: '5-reel neon progressive jackpots with multiplier wilds.',
    accent: '#d4af37',
    icon: 'slot',
    modulePath: '/games/velvet-slots/index.js',
  },
  {
    id: 'royal-blackjack',
    name: 'Royal Strip Blackjack',
    category: 'Table Games',
    status: GAME_STATUS.ACTIVE,
    minBet: 50,
    maxBet: 10000,
    plannedRtp: '99.4%',
    volatility: 'Low-Medium',
    tagline: 'Classic 6-deck Vegas rules with double-down and 3:2 Blackjack.',
    accent: '#2ecc71',
    icon: 'cards',
    modulePath: '/games/royal-blackjack/index.js',
  },
  {
    id: 'emerald-roulette',
    name: 'Emerald Wheel Roulette',
    category: 'Table Games',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 25000,
    plannedRtp: '97.3%',
    volatility: 'Medium',
    tagline: 'Single-zero European wheel with inside & outside multi-bets.',
    accent: '#1abc9c',
    icon: 'wheel',
    modulePath: '/games/emerald-roulette/index.js',
  },
  {
    id: 'skyline-crash',
    name: 'Skyline Crash',
    category: 'Arcade',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 15000,
    plannedRtp: '97.0%',
    volatility: 'Very High',
    tagline: 'Cash out before the penthouse multiplier plunges.',
    accent: '#ff4d6d',
    icon: 'rocket',
    modulePath: '/games/skyline-crash/index.js',
  },
  {
    id: 'paradise-holdem',
    name: 'Paradise Hold’em',
    category: 'Poker',
    status: GAME_STATUS.COMING_SOON,
    minBet: 100,
    maxBet: 50000,
    plannedRtp: '98.2%',
    volatility: 'Medium-High',
    tagline: 'High-stakes heads-up and ring-table poker lounge.',
    accent: '#9b59b6',
    icon: 'chips',
    modulePath: '/games/paradise-holdem/index.js',
  },
  {
    id: 'golden-baccarat',
    name: 'Royal Vegas Baccarat',
    category: 'Table Games',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 100000,
    plannedRtp: '98.9%',
    volatility: 'Low',
    tagline: 'Punto Banco high-roller table with 3D chip stacks, Pairs, and Live Road.',
    accent: '#f39c12',
    icon: 'crown',
    modulePath: '/games/golden-baccarat/index.js',
  },
  {
    id: 'fortune-wheel',
    name: 'Wheel of Fortune',
    category: 'Wheel & Shows',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 25000,
    plannedRtp: '96.8%',
    volatility: 'High',
    tagline: '24-segment Vegas prize wheel with flapper ticks and up to 25x multipliers.',
    accent: '#f59e0b',
    icon: 'fortune',
    modulePath: '/games/fortune-wheel/index.js',
  },
  {
    id: 'vegas-craps',
    name: 'Vegas Strip Craps',
    category: 'Table Games',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 25000,
    plannedRtp: '98.6%',
    volatility: 'Medium',
    tagline: 'Authentic Come-Out & Point phases with Pass, Don’t Pass, Field & Prop bets.',
    accent: '#e11d48',
    icon: 'dice',
    modulePath: '/games/vegas-craps/index.js',
  },
  {
    id: 'paradise-mines',
    name: 'Paradise Mines',
    category: 'Arcade',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 15000,
    plannedRtp: '97.0%',
    volatility: 'Custom',
    tagline: 'Uncover vault diamonds across a 5×5 grid and cash out before hitting a mine.',
    accent: '#06b6d4',
    icon: 'gem',
    modulePath: '/games/paradise-mines/index.js',
  },
  {
    id: 'neon-plinko',
    name: 'Neon Plinko',
    category: 'Arcade',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 10000,
    plannedRtp: '97.5%',
    volatility: 'Custom',
    tagline: 'Drop glowing chips down a 12-row peg pyramid toward up to 50x multipliers.',
    accent: '#ec4899',
    icon: 'plinko',
    modulePath: '/games/neon-plinko/index.js',
  },
  {
    id: 'diamond-keno',
    name: 'Diamond Keno',
    category: 'Lottery & Keno',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 10000,
    plannedRtp: '96.4%',
    volatility: 'High',
    tagline: 'Pick up to 10 lucky numbers on a 40-spot board as 10 golden balls drop.',
    accent: '#38bdf8',
    icon: 'keno',
    modulePath: '/games/diamond-keno/index.js',
  },
  {
    id: 'paradise-hilo',
    name: 'Paradise Hi-Lo',
    category: 'Card Games',
    status: GAME_STATUS.ACTIVE,
    minBet: 10,
    maxBet: 15000,
    plannedRtp: '97.5%',
    volatility: 'Medium',
    tagline: 'Predict Higher or Lower card streaks with live probability multipliers.',
    accent: '#22c55e',
    icon: 'hilo',
    modulePath: '/games/paradise-hilo/index.js',
  },
];

export class GameRegistry {
  constructor(initialGames = INITIAL_GAMES) {
    this.games = new Map();
    for (const game of initialGames) {
      this.register(game);
    }
  }

  /**
   * Register or update a game slot in the catalog.
   * Future game modules can call this during server boot or plugin discovery.
   */
  register(definition) {
    if (!definition || !definition.id || !definition.name) {
      throw new Error('Game definition requires id and name');
    }
    const normalized = {
      status: GAME_STATUS.COMING_SOON,
      minBet: 10,
      maxBet: 10000,
      plannedRtp: 'TBD',
      volatility: 'Medium',
      tagline: '',
      accent: '#d4af37',
      icon: 'chips',
      modulePath: `/games/${definition.id}/index.js`,
      ...definition,
    };
    this.games.set(normalized.id, normalized);
    return normalized;
  }

  list(category = null) {
    const all = Array.from(this.games.values());
    if (!category || category === 'All') {
      return all;
    }
    return all.filter((g) => g.category.toLowerCase() === category.toLowerCase());
  }

  get(gameId) {
    return this.games.get(gameId) || null;
  }

  isPlayable(gameId) {
    const game = this.get(gameId);
    return Boolean(game && (game.status === GAME_STATUS.ACTIVE || game.status === GAME_STATUS.BETA));
  }
}
