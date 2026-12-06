/**
 * Vegas Paradise — Custom Vector Casino Art & VIP Lounge Tier Crests
 */

const TIER_PALETTES = {
  bronze: { c1: '#e6a87c', c2: '#8c4a1c', gem: '#fb923c', ring: '#cd7f32', motif: 'shield' },
  silver: { c1: '#f1f5f9', c2: '#64748b', gem: '#cbd5e1', ring: '#94a3b8', motif: 'star' },
  gold: { c1: '#fef08a', c2: '#b45309', gem: '#facc15', ring: '#d4af37', motif: 'crown' },
  platinum: { c1: '#e0f2fe', c2: '#0284c7', gem: '#38bdf8', ring: '#7dd3fc', motif: 'wings' },
  diamond: { c1: '#ede9fe', c2: '#6d28d9', gem: '#c084fc', ring: '#a78bfa', motif: 'diamond' },
  royal: { c1: '#ffe4e6', c2: '#be123c', gem: '#fb7185', ring: '#f43f5e', motif: 'imperial' },
};

export function createTierCrestEl(tierId, size = 54) {
  const p = TIER_PALETTES[tierId] || TIER_PALETTES.bronze;
  const uid = `t-${tierId}-${Math.random().toString(36).slice(2, 7)}`;
  const wrap = document.createElement('div');
  wrap.className = `tier-crest tier-${tierId}`;
  wrap.style.width = `${size}px`;
  wrap.style.height = `${size}px`;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));

  svg.innerHTML = `
    <defs>
      <linearGradient id="${uid}-metal" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${p.c1}"/>
        <stop offset="100%" stop-color="${p.c2}"/>
      </linearGradient>
      <radialGradient id="${uid}-gem" cx="35%" cy="30%" r="70%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="45%" stop-color="${p.gem}"/>
        <stop offset="100%" stop-color="${p.c2}"/>
      </radialGradient>
    </defs>
    <circle cx="32" cy="32" r="29" fill="rgba(10,12,20,0.9)" stroke="url(#${uid}-metal)" stroke-width="3"/>
    <circle cx="32" cy="32" r="23" fill="none" stroke="${p.ring}" stroke-width="1" stroke-dasharray="3 2" opacity="0.7"/>
    <path d="M13 38 C11 28, 16 18, 22 15 M51 38 C53 28, 48 18, 42 15" fill="none" stroke="url(#${uid}-metal)" stroke-width="2.2" stroke-linecap="round" opacity="0.85"/>
    <polygon points="32,12 45,25 39,47 25,47 19,25" fill="url(#${uid}-metal)" opacity="0.24"/>
    <polygon points="32,16 42,27 32,48 22,27" fill="url(#${uid}-gem)" stroke="#ffffff" stroke-opacity="0.5" stroke-width="1"/>
    ${p.motif === 'imperial' || p.motif === 'crown' ? `<path d="M22 20 L26 13 L32 18 L38 13 L42 20 Z" fill="url(#${uid}-metal)"/>` : ''}
  `;
  wrap.appendChild(svg);
  return wrap;
}

export function createGameCardBanner(game) {
  const banner = document.createElement('div');
  banner.className = 'game-card-art';
  banner.style.setProperty('--game-accent', game.accent || '#d4af37');

  const artworkMap = {
    'velvet-slots': `<svg viewBox="0 0 220 76"><rect x="26" y="12" width="168" height="52" rx="10" fill="rgba(0,0,0,0.45)" stroke="${game.accent}" stroke-width="1.5"/><text x="64" y="47" text-anchor="middle" font-size="24" font-weight="900" fill="#f5c542">7</text><text x="110" y="47" text-anchor="middle" font-size="24" font-weight="900" fill="#fb7185">7</text><text x="156" y="47" text-anchor="middle" font-size="24" font-weight="900" fill="#f5c542">7</text><line x1="86" y1="14" x2="86" y2="62" stroke="rgba(255,255,255,0.14)"/><line x1="134" y1="14" x2="134" y2="62" stroke="rgba(255,255,255,0.14)"/></svg>`,
    'royal-blackjack': `<svg viewBox="0 0 220 76"><rect x="74" y="14" width="38" height="50" rx="6" transform="rotate(-10 93 39)" fill="#f8fafc" stroke="#cbd5e1"/><text x="84" y="34" font-size="14" font-weight="900" fill="#111827">A♠</text><rect x="104" y="12" width="38" height="50" rx="6" transform="rotate(8 123 37)" fill="#f8fafc" stroke="#f5c542" stroke-width="1.5"/><text x="114" y="34" font-size="14" font-weight="900" fill="#dc2626">K♥</text></svg>`,
    'emerald-roulette': `<svg viewBox="0 0 220 76"><circle cx="110" cy="38" r="29" fill="#0d3b28" stroke="#d4af37" stroke-width="2.5"/><circle cx="110" cy="38" r="20" fill="#b91c1c" stroke="#fff" stroke-opacity="0.3" stroke-dasharray="6 4"/><circle cx="110" cy="38" r="10" fill="#d4af37"/><circle cx="131" cy="24" r="3.5" fill="#fff"/></svg>`,
    'skyline-crash': `<svg viewBox="0 0 220 76"><path d="M25 60 Q95 56 175 16" fill="none" stroke="#ff4d6d" stroke-width="3.5" stroke-linecap="round"/><circle cx="177" cy="15" r="6" fill="#fff0a8"/><text x="40" y="32" font-size="15" font-weight="900" fill="#22ff88">4.85x</text></svg>`,
    'golden-baccarat': `<svg viewBox="0 0 220 76"><circle cx="80" cy="38" r="18" fill="#1d4ed8" stroke="#fff" stroke-dasharray="4 3" stroke-width="2"/><circle cx="110" cy="34" r="18" fill="#15803d" stroke="#f5c542" stroke-width="2"/><circle cx="140" cy="38" r="18" fill="#b91c1c" stroke="#fff" stroke-dasharray="4 3" stroke-width="2"/></svg>`,
    'fortune-wheel': `<svg viewBox="0 0 220 76"><circle cx="110" cy="40" r="28" fill="#7c3aed" stroke="#f59e0b" stroke-width="3"/><path d="M110 40 L110 12 A28 28 0 0 1 134 26 Z" fill="#f59e0b"/><path d="M110 40 L134 26 A28 28 0 0 1 134 54 Z" fill="#db2777"/><path d="M110 40 L86 26 A28 28 0 0 1 110 12 Z" fill="#059669"/><polygon points="110,6 105,15 115,15" fill="#fff0a8"/></svg>`,
    'vegas-craps': `<svg viewBox="0 0 220 76"><rect x="70" y="18" width="34" height="34" rx="7" transform="rotate(-12 87 35)" fill="#e11d48" stroke="#fda4af"/><circle cx="80" cy="28" r="2.5" fill="#fff"/><circle cx="94" cy="42" r="2.5" fill="#fff"/><rect x="114" y="20" width="34" height="34" rx="7" transform="rotate(10 131 37)" fill="#e11d48" stroke="#fda4af"/><circle cx="123" cy="29" r="2.5" fill="#fff"/><circle cx="131" cy="37" r="2.5" fill="#fff"/><circle cx="139" cy="45" r="2.5" fill="#fff"/></svg>`,
    'paradise-mines': `<svg viewBox="0 0 220 76"><polygon points="110,12 136,34 110,64 84,34" fill="#06b6d4" stroke="#e0f2fe" stroke-width="1.5"/><circle cx="62" cy="42" r="10" fill="#1e293b" stroke="#fb7185"/><circle cx="158" cy="42" r="10" fill="#1e293b" stroke="#22ff88"/></svg>`,
    'neon-plinko': `<svg viewBox="0 0 220 76"><circle cx="110" cy="14" r="3" fill="#fff0a8"/><circle cx="96" cy="30" r="3" fill="#fff0a8"/><circle cx="124" cy="30" r="3" fill="#fff0a8"/><circle cx="82" cy="46" r="3" fill="#fff0a8"/><circle cx="110" cy="46" r="3" fill="#fff0a8"/><circle cx="138" cy="46" r="3" fill="#fff0a8"/><circle cx="105" cy="24" r="5" fill="#ec4899"/></svg>`,
    'diamond-keno': `<svg viewBox="0 0 220 76"><circle cx="64" cy="38" r="16" fill="#0284c7" stroke="#bae6fd" stroke-width="1.5"/><text x="64" y="43" text-anchor="middle" font-size="13" font-weight="900" fill="#fff">7</text><circle cx="110" cy="32" r="16" fill="#d4af37" stroke="#fff0a8" stroke-width="1.5"/><text x="110" y="37" text-anchor="middle" font-size="13" font-weight="900" fill="#111">21</text><circle cx="156" cy="40" r="16" fill="#059669" stroke="#a7f3d0" stroke-width="1.5"/><text x="156" y="45" text-anchor="middle" font-size="13" font-weight="900" fill="#fff">35</text></svg>`,
    'paradise-hilo': `<svg viewBox="0 0 220 76"><rect x="91" y="13" width="38" height="50" rx="6" fill="#f8fafc" stroke="#22c55e" stroke-width="2"/><text x="110" y="43" text-anchor="middle" font-size="16" font-weight="900" fill="#111827">Q♠</text><polygon points="56,30 68,18 80,30" fill="#22c55e"/><polygon points="140,44 152,56 164,44" fill="#fb7185"/></svg>`,
    'paradise-holdem': `<svg viewBox="0 0 220 76"><circle cx="110" cy="38" r="24" fill="rgba(155,89,182,0.22)" stroke="#a855f7" stroke-width="2" stroke-dasharray="5 3"/><text x="110" y="44" text-anchor="middle" font-size="22" fill="#e9d5ff">♠ ♥</text></svg>`,
  };

  banner.innerHTML = artworkMap[game.id] || artworkMap['golden-baccarat'];
  return banner;
}
