import {
  createChipRack,
  formatCompact,
  formatPP,
  launchFlyingChip,
  spawnWinConfetti,
} from '../shared/ui.js';

// Authentic European Single-Zero Wheel Sequence (clockwise)
const WHEEL_ORDER = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
];
const RED_SET = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

const OUTSIDE_BETS = [
  { type: 'red', label: 'RED (2x)' },
  { type: 'black', label: 'BLACK (2x)' },
  { type: 'even', label: 'EVEN (2x)' },
  { type: 'odd', label: 'ODD (2x)' },
  { type: 'low', label: '1–18 (2x)' },
  { type: 'high', label: '19–36 (2x)' },
  { type: 'dozen1', label: '1st 12 (3x)' },
  { type: 'dozen2', label: '2nd 12 (3x)' },
  { type: 'dozen3', label: '3rd 12 (3x)' },
];

function pocketColorHex(num) {
  if (num === 0) return '#15803d';
  return RED_SET.has(num) ? '#b91c1c' : '#141620';
}

export function mount(container, host, game) {
  let betSlip = [];
  let lastSlip = null;
  let spinning = false;
  let rafId = null;
  let wheelAngle = 0;
  let ballAngle = -Math.PI / 2;
  let ballRadius = 122;
  let ballVisible = false;
  let highlightedPocket = null;
  let recentNumbers = [];

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  // Header
  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">EUROPEAN SINGLE-ZERO · ANIMATED WHEEL &amp; BALL PHYSICS</span><h3>${game.name}</h3></div>`;
  const wheelResultPill = document.createElement('div');
  wheelResultPill.className = 'stage-status-pill tabular';
  wheelResultPill.textContent = 'Place chips & spin';
  header.appendChild(wheelResultPill);

  // Main Layout: Animated Wheel + Felt Betting Board
  const layout = document.createElement('div');
  layout.className = 'roulette-layout';

  const wheelBox = document.createElement('div');
  wheelBox.className = 'roulette-wheel-box';
  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 300;
  canvas.className = 'roulette-canvas';
  const centerReadout = document.createElement('div');
  centerReadout.className = 'roulette-center-badge';
  centerReadout.textContent = 'VP';
  wheelBox.append(canvas, centerReadout);

  const tableBox = document.createElement('div');
  tableBox.className = 'roulette-table-box';

  const board = document.createElement('div');
  board.className = 'roulette-board';
  const numButtons = new Map();
  for (let n = 0; n <= 36; n++) {
    const cell = document.createElement('button');
    cell.type = 'button';
    const color = n === 0 ? 'green' : RED_SET.has(n) ? 'red' : 'black';
    cell.className = `roul-num ${color}${n === 0 ? ' zero' : ''}`;
    cell.dataset.num = String(n);

    const numTxt = document.createElement('span');
    numTxt.textContent = String(n);
    const chipTag = document.createElement('span');
    chipTag.className = 'roul-chip-badge hidden';
    cell.append(numTxt, chipTag);

    cell.addEventListener('click', () => addBet({ type: 'straight', value: n, label: `#${n}` }, cell));
    numButtons.set(n, cell);
    board.appendChild(cell);
  }

  const outsideRow = document.createElement('div');
  outsideRow.className = 'roulette-outside';
  const outsideButtons = new Map();
  for (const ob of OUTSIDE_BETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pill roul-outside-btn';
    btn.textContent = ob.label;
    btn.addEventListener('click', () => addBet({ type: ob.type, value: ob.type, label: ob.label }, btn));
    outsideButtons.set(ob.type, btn);
    outsideRow.appendChild(btn);
  }

  const historyStrip = document.createElement('div');
  historyStrip.className = 'roul-history-strip';

  tableBox.append(board, outsideRow, historyStrip);
  layout.append(wheelBox, tableBox);

  const slipSummary = document.createElement('div');
  slipSummary.className = 'game-result-banner muted';

  const controls = document.createElement('div');
  controls.className = 'royal-controls';
  const chipRack = createChipRack({ initialVal: 50, soundEngine: host.sound });

  const actionRow = document.createElement('div');
  actionRow.className = 'btn-row';
  const rebetBtn = document.createElement('button');
  rebetBtn.type = 'button';
  rebetBtn.className = 'btn btn-outline';
  rebetBtn.textContent = 'Rebet';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn btn-ghost';
  clearBtn.textContent = 'Clear';

  const spinBtn = document.createElement('button');
  spinBtn.type = 'button';
  spinBtn.className = 'btn btn-gold btn-lg';
  spinBtn.textContent = 'SPIN WHEEL';

  actionRow.append(rebetBtn, clearBtn, spinBtn);
  controls.append(chipRack.el, actionRow);

  root.append(header, layout, slipSummary, controls);
  container.appendChild(root);

  function drawWheel() {
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const cx = W / 2;
    const cy = H / 2;
    const slice = (Math.PI * 2) / 37;

    ctx.clearRect(0, 0, W, H);

    // Outer mahogany bowl & brass rim
    ctx.beginPath();
    ctx.arc(cx, cy, 144, 0, Math.PI * 2);
    ctx.fillStyle = '#2d140c';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#d4af37';
    ctx.stroke();

    // Ball track groove
    ctx.beginPath();
    ctx.arc(cx, cy, 126, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 240, 168, 0.25)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 37 rotating pockets
    for (let i = 0; i < 37; i++) {
      const num = WHEEL_ORDER[i];
      const a0 = wheelAngle + i * slice - slice / 2;
      const a1 = a0 + slice;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 114, a0, a1);
      ctx.closePath();
      ctx.fillStyle = pocketColorHex(num);
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = highlightedPocket === num ? '#fff0a8' : 'rgba(212, 175, 55, 0.55)';
      ctx.stroke();

      if (highlightedPocket === num) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, 114, a0, a1);
        ctx.closePath();
        ctx.fillStyle = 'rgba(245, 197, 66, 0.35)';
        ctx.fill();
        ctx.restore();
      }

      // Pocket number label
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a0 + slice / 2);
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 9.5px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(num), 97, 0);
      ctx.restore();
    }

    // Inner gold turret cone
    const hubGrad = ctx.createRadialGradient(cx - 10, cy - 10, 6, cx, cy, 62);
    hubGrad.addColorStop(0, '#fff0a8');
    hubGrad.addColorStop(0.55, '#b68924');
    hubGrad.addColorStop(1, '#2a1d08');
    ctx.beginPath();
    ctx.arc(cx, cy, 62, 0, Math.PI * 2);
    ctx.fillStyle = hubGrad;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#f5da88';
    ctx.stroke();

    // Turret spokes
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(wheelAngle);
    ctx.strokeStyle = 'rgba(255, 240, 168, 0.65)';
    ctx.lineWidth = 2.5;
    for (let s = 0; s < 4; s++) {
      const sa = (s * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(sa) * 20, Math.sin(sa) * 20);
      ctx.lineTo(Math.cos(sa) * 58, Math.sin(sa) * 58);
      ctx.stroke();
    }
    ctx.restore();

    // Ivory ball
    if (ballVisible) {
      const bx = cx + Math.cos(ballAngle) * ballRadius;
      const by = cy + Math.sin(ballAngle) * ballRadius;
      ctx.save();
      ctx.shadowColor = 'rgba(255, 255, 255, 0.9)';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(bx, by, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }
  }

  function addBet(betDef, targetEl) {
    if (spinning) return;
    const chipVal = chipRack.getValue();
    const total = betSlip.reduce((s, b) => s + b.amount, 0) + chipVal;
    if (total > host.getBalance()) {
      host.toast('Insufficient active chips for that bet.', true);
      return;
    }
    if (total > game.maxBet) {
      host.toast(`Max roulette stake is ${formatPP(game.maxBet)}.`, true);
      return;
    }
    const existing = betSlip.find((b) => b.type === betDef.type && b.value === betDef.value);
    if (existing) existing.amount += chipVal;
    else betSlip.push({ ...betDef, amount: chipVal });

    launchFlyingChip(chipRack.getActiveButton(), targetEl, chipVal, host.sound);
    renderSlip();
  }

  function renderSlip() {
    numButtons.forEach((btn) => {
      btn.querySelector('.roul-chip-badge').classList.add('hidden');
    });
    outsideButtons.forEach((btn, type) => {
      const found = betSlip.find((b) => b.type === type);
      const baseLabel = OUTSIDE_BETS.find((o) => o.type === type).label;
      btn.textContent = found ? `${baseLabel} · ${formatCompact(found.amount)}` : baseLabel;
      btn.classList.toggle('active', Boolean(found));
    });

    for (const b of betSlip) {
      if (b.type === 'straight') {
        const badge = numButtons.get(b.value)?.querySelector('.roul-chip-badge');
        if (badge) {
          badge.textContent = formatCompact(b.amount);
          badge.classList.remove('hidden');
        }
      }
    }

    const total = betSlip.reduce((s, b) => s + b.amount, 0);
    if (betSlip.length === 0) {
      slipSummary.className = 'game-result-banner muted';
      slipSummary.textContent = `Tap numbers or outside bets to stack ${chipRack.getValue()} PP chips (Min ${formatPP(game.minBet)}).`;
      spinBtn.disabled = true;
    } else {
      slipSummary.className = 'game-result-banner muted';
      slipSummary.textContent = `Active Bets (${formatPP(total)}): ${betSlip.map((b) => `${b.label} (${formatPP(b.amount)})`).join(', ')}`;
      spinBtn.disabled = spinning || total < game.minBet;
    }
    rebetBtn.disabled = spinning || !lastSlip;
    clearBtn.disabled = spinning || betSlip.length === 0;
  }

  function pushHistory(num, color) {
    recentNumbers.unshift({ num, color });
    recentNumbers = recentNumbers.slice(0, 14);
    historyStrip.textContent = '';
    for (const item of recentNumbers) {
      const b = document.createElement('span');
      b.className = `roul-hist-bead ${item.color}`;
      b.textContent = String(item.num);
      historyStrip.appendChild(b);
    }
  }

  function startPreSpinLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    ballVisible = true;
    ballRadius = 124;
    highlightedPocket = null;
    let lastTick = performance.now();
    function loop(now) {
      wheelAngle += 0.095;
      ballAngle -= 0.16;
      if (now - lastTick > 95) {
        lastTick = now;
        host.sound?.playRouletteTick(0.8);
      }
      drawWheel();
      rafId = requestAnimationFrame(loop);
    }
    rafId = requestAnimationFrame(loop);
  }

  function animateWheelSpin(targetPocket) {
    if (rafId) cancelAnimationFrame(rafId);
    return new Promise((resolve) => {
      const idx = WHEEL_ORDER.indexOf(targetPocket);
      const slice = (Math.PI * 2) / 37;
      const startWheel = wheelAngle;
      const wheelDelta = Math.PI * 3 + (Math.random() * 0.5 + 0.25);
      const endWheel = startWheel + wheelDelta;

      const finalPocketAngle = endWheel + idx * slice;
      const startBall = ballAngle;
      const twoPi = Math.PI * 2;
      const normalizedTarget = ((finalPocketAngle % twoPi) + twoPi) % twoPi;
      const normalizedStart = ((startBall % twoPi) + twoPi) % twoPi;
      let diff = normalizedTarget - normalizedStart;
      if (diff > 0) diff -= twoPi;
      const endBall = startBall + diff - twoPi * 4;

      const duration = 2100;
      const t0 = performance.now();
      let lastTickStep = -1;
      ballVisible = true;
      highlightedPocket = null;

      function step(now) {
        const p = Math.min(1, (now - t0) / duration);
        const ease = 1 - Math.pow(1 - p, 4);
        wheelAngle = startWheel + wheelDelta * ease;
        ballAngle = startBall + (endBall - startBall) * ease;

        if (p < 0.55) {
          ballRadius = 124;
        } else if (p < 0.88) {
          const dp = (p - 0.55) / 0.33;
          const bounce = Math.sin(dp * Math.PI * 3) * (1 - dp) * 5;
          ballRadius = 124 - 41 * dp + bounce;
        } else {
          ballRadius = 83;
        }

        const relAngle = (((ballAngle - wheelAngle) % twoPi) + twoPi) % twoPi;
        const tickStep = Math.floor(relAngle / slice);
        if (tickStep !== lastTickStep && p < 0.92) {
          lastTickStep = tickStep;
          host.sound?.playRouletteTick(1 - p * 0.7);
        }

        drawWheel();
        if (p < 1) {
          rafId = requestAnimationFrame(step);
        } else {
          highlightedPocket = targetPocket;
          drawWheel();
          resolve();
        }
      }

      rafId = requestAnimationFrame(step);
    });
  }

  rebetBtn.addEventListener('click', () => {
    if (spinning || !lastSlip) return;
    const total = lastSlip.reduce((s, b) => s + b.amount, 0);
    if (total > host.getBalance()) {
      host.toast('Insufficient active chips to rebet.', true);
      return;
    }
    betSlip = lastSlip.map((b) => ({ ...b }));
    host.sound?.playChipClack(true);
    renderSlip();
  });

  clearBtn.addEventListener('click', () => {
    if (spinning) return;
    betSlip = [];
    numButtons.forEach((c) => c.classList.remove('hit'));
    host.sound?.playChipClack(false);
    renderSlip();
  });

  spinBtn.addEventListener('click', async () => {
    if (spinning || betSlip.length === 0) return;
    spinning = true;
    lastSlip = betSlip.map((b) => ({ ...b }));
    renderSlip();
    wheelResultPill.textContent = 'Spinning wheel...';
    centerReadout.textContent = '•••';
    centerReadout.className = 'roulette-center-badge';
    numButtons.forEach((c) => c.classList.remove('hit'));
    startPreSpinLoop();

    try {
      const res = await host.request('/api/play/emerald-roulette/spin', {
        method: 'POST',
        body: { bets: betSlip.map((b) => ({ type: b.type, value: b.value, amount: b.amount })) },
      });

      await animateWheelSpin(res.pocket);

      numButtons.get(res.pocket)?.classList.add('hit');
      centerReadout.textContent = String(res.pocket);
      centerReadout.className = `roulette-center-badge ${res.color}`;
      pushHistory(res.pocket, res.color);

      const colorTag = res.color.toUpperCase();
      wheelResultPill.textContent = `Ball landed: ${res.pocket} (${colorTag})`;

      if (res.payout > 0) {
        slipSummary.className = 'game-result-banner win';
        slipSummary.textContent = `Pocket ${res.pocket} ${colorTag}! Won ${formatPP(res.payout)} on ${formatPP(res.totalStake)} stake.`;
        host.sound?.playWinFanfare();
        spawnWinConfetti(wheelBox);
        host.toast(`Roulette hit ${res.pocket} ${colorTag}! +${formatPP(res.payout)}`);
      } else {
        slipSummary.className = 'game-result-banner loss';
        slipSummary.textContent = `Pocket ${res.pocket} ${colorTag}. No winning bets this spin.`;
      }
    } catch (err) {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
      ballVisible = false;
      drawWheel();
      wheelResultPill.textContent = 'Spin blocked';
      host.toast(err.message, true);
    } finally {
      spinning = false;
      renderSlip();
    }
  });

  drawWheel();
  renderSlip();

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
  };
}
