export function formatPP(n) {
  return `${Number(n || 0).toLocaleString('en-US')} PP`;
}

export function formatCompact(n) {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return Number(n || 0).toLocaleString('en-US');
}

export function createCardEl(card, { isThird = false, dealAnim = true, backLabel = 'VP' } = {}) {
  const el = document.createElement('div');
  if (card?.hidden) {
    el.className = `playing-card back${isThird ? ' third' : ''}${dealAnim ? ' deal-in' : ''}`;
    if (backLabel) el.textContent = backLabel;
    return el;
  }
  const isRed = card.suit === '♥' || card.suit === '♦';
  el.className = `playing-card${isRed ? ' red' : ''}${isThird ? ' third' : ''}${dealAnim ? ' deal-in' : ''}`;

  const top = document.createElement('span');
  top.className = 'card-corner';
  top.textContent = `${card.rank}${card.suit}`;

  const mid = document.createElement('span');
  mid.className = 'card-suit';
  mid.textContent = card.suit;

  const bot = document.createElement('span');
  bot.className = 'card-corner bottom';
  bot.textContent = `${card.rank}${card.suit}`;

  el.append(top, mid, bot);
  return el;
}

export function spawnSparks(x, y, count = 12, colors = ['#f5c542', '#fff0a8', '#ff2e93', '#22ff88']) {
  for (let i = 0; i < count; i++) {
    const s = document.createElement('div');
    s.className = 'spark';
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
    const dist = 30 + Math.random() * 60;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist;
    const col = colors[i % colors.length];
    s.style.left = `${x}px`;
    s.style.top = `${y}px`;
    s.style.background = col;
    s.style.boxShadow = `0 0 10px ${col}`;
    document.body.appendChild(s);

    s.animate(
      [
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.1)`, opacity: 0 },
      ],
      { duration: 480 + Math.random() * 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
    );
    setTimeout(() => s.remove(), 700);
  }
}

export function spawnWinConfetti(anchorEl = null) {
  const rect = anchorEl ? anchorEl.getBoundingClientRect() : null;
  const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
  const cy = rect ? rect.top + rect.height * 0.4 : window.innerHeight * 0.38;
  spawnSparks(cx, cy, 32, ['#f5c542', '#fff0a8', '#22ff88', '#ff2e93', '#00f0ff']);
  setTimeout(() => spawnSparks(cx - 120, cy + 20, 16), 120);
  setTimeout(() => spawnSparks(cx + 120, cy + 20, 16), 220);
}

export function launchFlyingChip(fromBtn, targetEl, amount, soundEngine) {
  if (!fromBtn || !targetEl) return;
  const from = fromBtn.getBoundingClientRect();
  const to = targetEl.getBoundingClientRect();

  const startX = from.left + from.width / 2 - 24;
  const startY = from.top + from.height / 2 - 24;
  const endX = to.left + to.width / 2 - 24 + (Math.random() - 0.5) * 18;
  const endY = to.top + to.height * 0.58 - 24 + (Math.random() - 0.5) * 10;

  const fly = document.createElement('div');
  fly.className = 'flying-chip';
  fly.style.left = `${startX}px`;
  fly.style.top = `${startY}px`;
  fly.style.background = fromBtn.dataset.color || '#d97706';
  if (amount >= 5000) {
    fly.style.borderColor = '#f5c542';
    fly.style.color = '#fff0a8';
  }
  fly.textContent = fromBtn.dataset.label || formatCompact(amount);
  document.body.appendChild(fly);

  requestAnimationFrame(() => {
    fly.style.transform = `translate(${endX - startX}px, ${endY - startY}px) scale(0.75) rotate(260deg)`;
  });

  setTimeout(() => {
    fly.remove();
    soundEngine?.playChipClack(amount >= 1000);

    const rip = document.createElement('div');
    rip.className = 'impact-ripple';
    targetEl.appendChild(rip);
    setTimeout(() => rip.remove(), 560);

    const fl = document.createElement('div');
    fl.className = 'float-amt';
    fl.style.left = `${to.left + to.width / 2}px`;
    fl.style.top = `${to.top + to.height * 0.45}px`;
    fl.textContent = `+${formatCompact(amount)}`;
    document.body.appendChild(fl);
    setTimeout(() => fl.remove(), 760);

    spawnSparks(to.left + to.width / 2, to.top + to.height * 0.58, amount >= 1000 ? 14 : 7);
  }, 210);
}

export const CHIP_DEFS = [
  { val: 10, label: '10', cls: 'c10', color: '#2563eb' },
  { val: 50, label: '50', cls: 'c50', color: '#dc2626' },
  { val: 100, label: '100', cls: 'c100', color: '#16a34a' },
  { val: 500, label: '500', cls: 'c500', color: '#9333ea' },
  { val: 1000, label: '1K', cls: 'c1000', color: '#d97706' },
  { val: 5000, label: '5K', cls: 'c5000', color: '#18181b' },
];

export function createChipRack({ initialVal = 100, soundEngine, onChange } = {}) {
  let selected = initialVal;
  const rack = document.createElement('div');
  rack.className = 'chips-rack';

  const buttons = CHIP_DEFS.map((chip) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `casino-chip-btn ${chip.cls}${chip.val === selected ? ' active' : ''}`;
    btn.dataset.val = String(chip.val);
    btn.dataset.label = chip.label;
    btn.dataset.color = chip.color;
    btn.textContent = chip.label;
    btn.addEventListener('click', () => {
      selected = chip.val;
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      soundEngine?.playChipClack(chip.val >= 1000);
      onChange?.(selected, btn);
    });
    rack.appendChild(btn);
    return btn;
  });

  return {
    el: rack,
    getValue: () => selected,
    getActiveButton: () => buttons.find((b) => Number(b.dataset.val) === selected) || buttons[0],
    selectByIndex: (idx) => buttons[idx]?.click(),
  };
}

export function createBetControls({ minBet, maxBet, initialBet, host }) {
  const wrap = document.createElement('div');
  wrap.className = 'bet-controls-bar';

  const label = document.createElement('label');
  label.textContent = `Wager (${minBet.toLocaleString('en-US')} – ${maxBet.toLocaleString('en-US')} PP)`;

  const row = document.createElement('div');
  row.className = 'bet-input-row';

  const input = document.createElement('input');
  input.type = 'number';
  input.min = String(minBet);
  input.max = String(maxBet);
  input.step = String(minBet >= 50 ? 25 : 10);
  input.value = String(Math.min(maxBet, Math.max(minBet, initialBet)));

  const chips = document.createElement('div');
  chips.className = 'quick-chips';
  for (const preset of [minBet, minBet * 2, minBet * 5, minBet * 10]) {
    if (preset > maxBet) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-btn tabular';
    btn.textContent = preset.toLocaleString('en-US');
    btn.addEventListener('click', () => {
      input.value = String(preset);
      host.sound?.playChipClack(preset >= 1000);
    });
    chips.appendChild(btn);
  }

  const halfBtn = document.createElement('button');
  halfBtn.type = 'button';
  halfBtn.className = 'chip-btn';
  halfBtn.textContent = '1/2';
  halfBtn.addEventListener('click', () => {
    const next = Math.max(minBet, Math.floor((Number(input.value) || minBet) / 2));
    input.value = String(next);
    host.sound?.playChipClack(false);
  });

  const dblBtn = document.createElement('button');
  dblBtn.type = 'button';
  dblBtn.className = 'chip-btn';
  dblBtn.textContent = '2x';
  dblBtn.addEventListener('click', () => {
    const cap = Math.min(maxBet, Math.max(minBet, host.getBalance()));
    const next = Math.min(cap, Math.max(minBet, (Number(input.value) || minBet) * 2));
    input.value = String(next);
    host.sound?.playChipClack(true);
  });

  chips.append(halfBtn, dblBtn);
  row.append(input, chips);
  wrap.append(label, row);

  return {
    el: wrap,
    getBet: () => Math.floor(Number(input.value) || 0),
    setDisabled: (disabled) => {
      input.disabled = disabled;
      chips.querySelectorAll('button').forEach((b) => {
        b.disabled = disabled;
      });
    },
  };
}
