import { createBetControls, formatPP, spawnWinConfetti } from '../shared/ui.js';

const SYMBOL_DEFS = [
  { id: 'CHERRY', label: '🍒', title: 'Cherries', color: '#fb7185', p3: '1.5x', p4: '4x', p5: '10x' },
  { id: 'SPADE', label: '♠', title: 'Royal Spade', color: '#94a3b8', p3: '2x', p4: '5x', p5: '14x' },
  { id: 'BELL', label: '🔔', title: 'Liberty Bell', color: '#fbbf24', p3: '3x', p4: '8x', p5: '22x' },
  { id: 'CROWN', label: '♛', title: 'Vegas Crown', color: '#f59e0b', p3: '5x', p4: '14x', p5: '40x' },
  { id: 'DIAMOND', label: '💎', title: 'Diamond', color: '#38bdf8', p3: '8x', p4: '24x', p5: '75x' },
  { id: 'SEVEN', label: '777', title: 'Triple 777', color: '#f43f5e', p3: '15x', p4: '45x', p5: '150x' },
  { id: 'WILD', label: '★', title: 'Wild Star', color: '#facc15', p3: '20x', p4: '60x', p5: '200x' },
];

const PAYLINE_COLORS = [
  '#f5c542', '#22ff88', '#38bdf8', '#ff2e93', '#a855f7',
  '#fb923c', '#14b8a6', '#e879f9', '#facc15',
];

const CELL_H = 88; // px height of each visible slot symbol cell

function makeSlotTile(sym) {
  const tile = document.createElement('div');
  tile.className = `reel-tile sym-${sym.id.toLowerCase()}`;
  const glyph = document.createElement('span');
  glyph.className = 'reel-glyph';
  glyph.textContent = sym.label;
  const tag = document.createElement('span');
  tag.className = 'reel-sym-tag';
  tag.textContent = sym.id === 'WILD' ? 'WILD' : sym.id === 'SEVEN' ? 'JACKPOT' : '';
  tile.append(glyph, tag);
  return tile;
}

export function mount(container, host, game) {
  let spinning = false;
  let turbo = false;
  let autoRemaining = 0;
  let rafId = null;
  let autoTimer = null;

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  // Header
  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">9 PAYLINES · TRUE REEL STRIPS · WILD SCATTER</span><h3>${game.name}</h3></div>`;

  const topPills = document.createElement('div');
  topPills.className = 'btn-row';
  const turboBtn = document.createElement('button');
  turboBtn.type = 'button';
  turboBtn.className = 'pill';
  turboBtn.textContent = '⚡ Turbo: OFF';

  const paytableBtn = document.createElement('button');
  paytableBtn.type = 'button';
  paytableBtn.className = 'pill';
  paytableBtn.textContent = 'Paytable';

  const payoutPill = document.createElement('div');
  payoutPill.className = 'stage-status-pill tabular';
  payoutPill.textContent = 'Ready to spin';

  topPills.append(turboBtn, paytableBtn, payoutPill);
  header.appendChild(topPills);

  // Paytable Drawer
  const paytableBox = document.createElement('div');
  paytableBox.className = 'slots-paytable hidden';
  paytableBox.innerHTML = SYMBOL_DEFS.map(
    (s) =>
      `<div class="pt-item"><span class="pt-sym">${s.label}</span><div><b>${s.title}</b><div class="muted">3:${s.p3} · 4:${s.p4} · 5:${s.p5}</div></div></div>`
  ).join('');

  // 5-Reel Cabinet with real scrolling strips
  const cabinet = document.createElement('div');
  cabinet.className = 'slots-cabinet-pro';

  const machine = document.createElement('div');
  machine.className = 'slots-reels-frame';

  const reels = [];
  const defaultCols = [
    ['CHERRY', 'DIAMOND', 'SEVEN'],
    ['CROWN', 'WILD', 'BELL'],
    ['SEVEN', 'DIAMOND', 'CROWN'],
    ['BELL', 'WILD', 'SPADE'],
    ['DIAMOND', 'SEVEN', 'CHERRY'],
  ];

  for (let c = 0; c < 5; c++) {
    const win = document.createElement('div');
    win.className = 'reel-window';

    const strip = document.createElement('div');
    strip.className = 'reel-strip';
    const initialSyms = defaultCols[c].map((id) => SYMBOL_DEFS.find((s) => s.id === id));
    initialSyms.forEach((sym) => strip.appendChild(makeSlotTile(sym)));

    win.appendChild(strip);
    machine.appendChild(win);
    reels.push({
      win,
      strip,
      offset: 0,
      speed: 0,
      state: 'idle',
      targetStopTime: 0,
      finalSyms: initialSyms,
    });
  }

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'slots-payline-svg');
  svg.setAttribute('viewBox', '0 0 500 300');
  svg.setAttribute('preserveAspectRatio', 'none');

  const bigWinOverlay = document.createElement('div');
  bigWinOverlay.className = 'slots-win-overlay hidden';
  const bigWinTitle = document.createElement('div');
  bigWinTitle.className = 'slots-win-title';
  const bigWinAmt = document.createElement('div');
  bigWinAmt.className = 'slots-win-amt tabular';
  bigWinOverlay.append(bigWinTitle, bigWinAmt);

  cabinet.append(machine, svg, bigWinOverlay);

  const winLog = document.createElement('div');
  winLog.className = 'game-result-banner muted';
  winLog.textContent = '9 active paylines. Land 3+ ★ Wilds anywhere for instant Scatter bonus!';

  // Controls + Auto Spin
  const controlsRow = document.createElement('div');
  controlsRow.className = 'game-controls-row';
  const betCtrl = createBetControls({
    minBet: game.minBet,
    maxBet: game.maxBet,
    initialBet: 100,
    host,
  });

  const spinBtns = document.createElement('div');
  spinBtns.className = 'btn-row';

  const autoBtn = document.createElement('button');
  autoBtn.type = 'button';
  autoBtn.className = 'btn btn-outline';
  autoBtn.textContent = 'Auto ×5';

  const spinBtn = document.createElement('button');
  spinBtn.type = 'button';
  spinBtn.className = 'btn btn-gold btn-lg';
  spinBtn.textContent = 'SPIN REELS';

  spinBtns.append(autoBtn, spinBtn);
  controlsRow.append(betCtrl.el, spinBtns);

  root.append(header, paytableBox, cabinet, winLog, controlsRow);
  container.appendChild(root);

  turboBtn.addEventListener('click', () => {
    turbo = !turbo;
    turboBtn.classList.toggle('active', turbo);
    turboBtn.textContent = turbo ? '⚡ Turbo: ON' : '⚡ Turbo: OFF';
  });

  paytableBtn.addEventListener('click', () => {
    paytableBox.classList.toggle('hidden');
    paytableBtn.classList.toggle('active', !paytableBox.classList.contains('hidden'));
  });

  function clearVisuals() {
    svg.textContent = '';
    bigWinOverlay.classList.add('hidden');
    reels.forEach((r) => {
      r.win.classList.remove('anticipate');
      r.strip.querySelectorAll('.reel-tile').forEach((t) => t.classList.remove('win-cell'));
    });
  }

  function populateSpinStrip(reel, finalColSyms, fillerCount) {
    reel.strip.textContent = '';
    // Top 3 = final landing symbols (we scroll from bottom up so landing at translateY(0) lands cleanly!)
    finalColSyms.forEach((sym) => reel.strip.appendChild(makeSlotTile(sym)));
    for (let i = 0; i < fillerCount; i++) {
      const rnd = SYMBOL_DEFS[Math.floor(Math.random() * SYMBOL_DEFS.length)];
      reel.strip.appendChild(makeSlotTile(rnd));
    }
    reel.offset = -fillerCount * CELL_H;
    reel.strip.style.transform = `translateY(${reel.offset}px)`;
  }

  function drawWinningLines(wins) {
    svg.textContent = '';
    for (const w of wins) {
      if (w.paylineIndex < 0 || !w.rows) continue;
      const pts = w.rows
        .slice(0, w.count)
        .map((r, c) => `${c * 100 + 50},${r * 100 + 50}`)
        .join(' ');
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      poly.setAttribute('points', pts);
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', PAYLINE_COLORS[w.paylineIndex % PAYLINE_COLORS.length]);
      poly.setAttribute('stroke-width', '7');
      poly.setAttribute('stroke-linecap', 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('class', 'payline-laser');
      svg.appendChild(poly);
    }
  }

  function animateReels(res) {
    return new Promise((resolve) => {
      const baseMs = turbo ? 140 : 280;
      const staggerMs = turbo ? 70 : 140;
      const t0 = performance.now();
      let lastTickAt = t0;

      for (let c = 0; c < 5; c++) {
        const finalSyms = res.grid[c].map((cell) => SYMBOL_DEFS.find((s) => s.id === cell.id) || SYMBOL_DEFS[0]);
        const extraAnticipation = res.anticipation && c >= 2 && !turbo ? 240 * (c - 1) : 0;
        const duration = baseMs + c * staggerMs + extraAnticipation;
        const fillerCount = Math.max(8, Math.round(duration / 42));
        populateSpinStrip(reels[c], finalSyms, fillerCount);
        reels[c].finalSyms = finalSyms;
        reels[c].startOffset = reels[c].offset;
        reels[c].duration = duration;
        reels[c].state = 'spinning';
        reels[c].win.classList.add('spinning');
      }

      function frame(now) {
        const elapsed = now - t0;
        let allDone = true;

        if (now - lastTickAt > 75) {
          lastTickAt = now;
          host.sound?.playSlotTick();
        }

        for (let c = 0; c < 5; c++) {
          const r = reels[c];
          if (r.state === 'done') continue;
          allDone = false;

          const p = Math.min(1, elapsed / r.duration);
          // Ease out back (slight overshoot past 0 then spring settle)
          const c1 = 1.15;
          const c3 = c1 + 1;
          const eased = 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
          r.offset = r.startOffset * (1 - eased);
          r.strip.style.transform = `translateY(${r.offset}px)`;

          if (res.anticipation && c >= 2 && p > 0.45 && p < 1) {
            r.win.classList.add('anticipate');
          }

          if (p >= 1) {
            r.state = 'done';
            r.offset = 0;
            r.strip.style.transform = 'translateY(0px)';
            r.win.classList.remove('spinning', 'anticipate');
            // Trim strip to just the 3 visible tiles
            while (r.strip.children.length > 3) {
              r.strip.removeChild(r.strip.lastChild);
            }
            host.sound?.playReelStop(c);
          }
        }

        if (!allDone) {
          rafId = requestAnimationFrame(frame);
        } else {
          resolve();
        }
      }

      rafId = requestAnimationFrame(frame);
    });
  }

  function showBigWinRollup(payout, mult) {
    bigWinTitle.textContent = mult >= 10 ? '★ MEGA JACKPOT ★' : '★ BIG WIN ★';
    bigWinOverlay.classList.remove('hidden');
    const t0 = performance.now();
    const dur = 800;
    function tick(now) {
      const p = Math.min(1, (now - t0) / dur);
      const val = Math.round(payout * (1 - Math.pow(1 - p, 3)));
      bigWinAmt.textContent = `+${formatPP(val)}`;
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  async function onSpin() {
    if (spinning) return;
    const bet = betCtrl.getBet();
    if (bet < game.minBet || bet > game.maxBet) {
      autoRemaining = 0;
      updateAutoLabel();
      host.toast(`Bet must be between ${formatPP(game.minBet)} and ${formatPP(game.maxBet)}.`, true);
      return;
    }

    spinning = true;
    spinBtn.disabled = true;
    betCtrl.setDisabled(true);
    clearVisuals();
    payoutPill.textContent = 'Spinning...';
    winLog.className = 'game-result-banner muted';
    winLog.textContent = 'Reels rolling...';
    reels.forEach((r) => r.win.classList.add('spinning'));

    try {
      const res = await host.request('/api/play/velvet-slots/spin', {
        method: 'POST',
        body: { bet },
      });

      await animateReels(res);

      const winCoords = new Set();
      for (const w of res.wins || []) {
        if (w.paylineIndex >= 0 && w.rows) {
          for (let c = 0; c < w.count; c++) winCoords.add(`${c}-${w.rows[c]}`);
        } else if (w.symbol === 'WILD') {
          winCoords.add('WILD');
        }
      }

      for (let c = 0; c < 5; c++) {
        const tiles = reels[c].strip.querySelectorAll('.reel-tile');
        for (let r = 0; r < 3; r++) {
          const sym = res.grid[c][r];
          if (winCoords.has(`${c}-${r}`) || (sym.id === 'WILD' && winCoords.has('WILD'))) {
            tiles[r]?.classList.add('win-cell');
          }
        }
      }

      drawWinningLines(res.wins || []);

      if (res.payout > 0) {
        payoutPill.textContent = `WON +${formatPP(res.payout)} (${res.multiplier}x)`;
        winLog.className = 'game-result-banner win';
        winLog.textContent = res.wins.map((w) => `${w.payline}: ${w.count}× ${w.symbol} (${w.multiplier}x)`).join(' · ');
        host.sound?.playWinFanfare();
        if (res.multiplier >= 3) {
          showBigWinRollup(res.payout, res.multiplier);
          spawnWinConfetti(cabinet);
        }
        host.toast(`Slots win! +${formatPP(res.payout)}`);
      } else {
        payoutPill.textContent = 'No match';
        winLog.className = 'game-result-banner muted';
        winLog.textContent = 'No winning payline this spin — spin again!';
      }
    } catch (err) {
      autoRemaining = 0;
      updateAutoLabel();
      reels.forEach((r) => r.win.classList.remove('spinning', 'anticipate'));
      payoutPill.textContent = 'Ready';
      winLog.className = 'game-result-banner loss';
      winLog.textContent = err.message;
      host.toast(err.message, true);
    } finally {
      spinning = false;
      spinBtn.disabled = false;
      betCtrl.setDisabled(false);

      if (autoRemaining > 0) {
        autoRemaining--;
        updateAutoLabel();
        autoTimer = setTimeout(() => onSpin(), turbo ? 260 : 650);
      }
    }
  }

  function updateAutoLabel() {
    autoBtn.textContent = autoRemaining > 0 ? `Stop Auto (${autoRemaining})` : 'Auto ×5';
    autoBtn.classList.toggle('btn-danger', autoRemaining > 0);
  }

  spinBtn.addEventListener('click', onSpin);
  autoBtn.addEventListener('click', () => {
    if (autoRemaining > 0) {
      autoRemaining = 0;
      if (autoTimer) clearTimeout(autoTimer);
      updateAutoLabel();
    } else {
      autoRemaining = 4; // 1 immediate + 4 queued = 5 spins
      updateAutoLabel();
      onSpin();
    }
  });

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
    if (autoTimer) clearTimeout(autoTimer);
    autoRemaining = 0;
  };
}
