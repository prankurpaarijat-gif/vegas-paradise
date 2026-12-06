import { createBetControls, formatPP, spawnWinConfetti } from '../shared/ui.js';

const CLASSIC_SEGMENTS = [
  0, 1.5, 0.5, 2, 0, 1.2, 3, 0, 1.5, 0.5, 5, 0,
  1.2, 2, 0, 1.5, 10, 0, 0.5, 2, 0, 1.5, 3, 25,
];

const HIGHROLLER_SEGMENTS = [
  0, 0, 2, 0, 3, 0, 0.5, 0, 5, 0, 1.5, 0,
  10, 0, 0, 2.5, 0, 3, 0, 0, 5, 0, 1.5, 40,
];

function segColor(mult) {
  if (mult === 0) return '#181a24';
  if (mult >= 25) return '#f59e0b';
  if (mult >= 10) return '#db2777';
  if (mult >= 5) return '#7c3aed';
  if (mult >= 2) return '#059669';
  if (mult >= 1.2) return '#2563eb';
  return '#475569';
}

export function mount(container, host, game) {
  let mode = 'classic';
  let spinning = false;
  let wheelAngle = 0;
  let flapperKick = 0;
  let rafId = null;

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">24-SEGMENT VEGAS PRIZE WHEEL · PEG FLAPPER PHYSICS</span><h3>${game.name}</h3></div>`;

  const modePills = document.createElement('div');
  modePills.className = 'btn-row';
  const classicBtn = document.createElement('button');
  classicBtn.type = 'button';
  classicBtn.className = 'pill active';
  classicBtn.textContent = 'Classic (Max 25x)';
  const hrBtn = document.createElement('button');
  hrBtn.type = 'button';
  hrBtn.className = 'pill';
  hrBtn.textContent = 'High Roller (Max 40x)';
  const statusPill = document.createElement('div');
  statusPill.className = 'stage-status-pill tabular';
  statusPill.textContent = 'Spin for multiplier';
  modePills.append(classicBtn, hrBtn, statusPill);
  header.appendChild(modePills);

  const wheelWrap = document.createElement('div');
  wheelWrap.className = 'fortune-wheel-stage';
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 360;
  canvas.className = 'fortune-canvas';
  const centerTag = document.createElement('div');
  centerTag.className = 'fortune-center-hub';
  centerTag.textContent = 'SPIN';
  wheelWrap.append(canvas, centerTag);

  const banner = document.createElement('div');
  banner.className = 'game-result-banner muted';
  banner.textContent = 'Pick Classic or High Roller mode and spin the glowing 24-segment wheel!';

  const controls = document.createElement('div');
  controls.className = 'game-controls-row';
  const betCtrl = createBetControls({
    minBet: game.minBet,
    maxBet: game.maxBet,
    initialBet: 100,
    host,
  });
  const spinBtn = document.createElement('button');
  spinBtn.type = 'button';
  spinBtn.className = 'btn btn-gold btn-lg';
  spinBtn.textContent = 'SPIN WHEEL';

  controls.append(betCtrl.el, spinBtn);
  root.append(header, wheelWrap, banner, controls);
  container.appendChild(root);

  function getSegments() {
    return mode === 'highroller' ? HIGHROLLER_SEGMENTS : CLASSIC_SEGMENTS;
  }

  function drawWheel(highlightIdx = null) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const cx = W / 2;
    const cy = H / 2 + 6;
    const segs = getSegments();
    const slice = (Math.PI * 2) / segs.length;

    ctx.clearRect(0, 0, W, H);

    // Outer marquee halo
    ctx.beginPath();
    ctx.arc(cx, cy, 162, 0, Math.PI * 2);
    ctx.fillStyle = '#0e1018';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#d4af37';
    ctx.stroke();

    for (let i = 0; i < segs.length; i++) {
      // Segment 0 centered at -PI/2 when wheelAngle = 0
      const a0 = wheelAngle - Math.PI / 2 + i * slice - slice / 2;
      const a1 = a0 + slice;
      const mult = segs[i];

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 152, a0, a1);
      ctx.closePath();
      ctx.fillStyle = segColor(mult);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = highlightIdx === i ? '#fff' : 'rgba(255, 240, 168, 0.42)';
      ctx.stroke();

      // Label
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a0 + slice / 2);
      ctx.fillStyle = mult >= 25 ? '#150e02' : '#ffffff';
      ctx.font = '900 12px Inter, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(mult === 0 ? '0x' : `${mult}x`, 140, 0);
      ctx.restore();

      // Gold perimeter pegs between segments
      const px = cx + Math.cos(a0) * 154;
      const py = cy + Math.sin(a0) * 154;
      ctx.beginPath();
      ctx.arc(px, py, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff0a8';
      ctx.fill();
    }

    // Center metallic hub
    ctx.beginPath();
    ctx.arc(cx, cy, 42, 0, Math.PI * 2);
    ctx.fillStyle = '#11131b';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#f5da88';
    ctx.stroke();

    // Top pointer flapper with spring kick
    ctx.save();
    ctx.translate(cx, cy - 158);
    ctx.rotate(flapperKick);
    ctx.beginPath();
    ctx.moveTo(-11, -12);
    ctx.lineTo(11, -12);
    ctx.lineTo(0, 18);
    ctx.closePath();
    ctx.fillStyle = '#fff0a8';
    ctx.strokeStyle = '#b68924';
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function startPreSpinLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    const segs = getSegments();
    const slice = (Math.PI * 2) / segs.length;
    let lastPeg = Math.floor(wheelAngle / slice);
    function loop() {
      wheelAngle += 0.14;
      const peg = Math.floor(wheelAngle / slice);
      if (peg !== lastPeg) {
        lastPeg = peg;
        flapperKick = -0.32;
        host.sound?.playRouletteTick(0.85);
      } else {
        flapperKick *= 0.84;
      }
      drawWheel();
      rafId = requestAnimationFrame(loop);
    }
    rafId = requestAnimationFrame(loop);
  }

  function animateToSegment(targetIdx) {
    if (rafId) cancelAnimationFrame(rafId);
    return new Promise((resolve) => {
      const segs = getSegments();
      const slice = (Math.PI * 2) / segs.length;
      const twoPi = Math.PI * 2;
      const desiredMod = ((-targetIdx * slice) % twoPi + twoPi) % twoPi;
      const currentMod = ((wheelAngle % twoPi) + twoPi) % twoPi;
      let delta = desiredMod - currentMod;
      if (delta <= 0) delta += twoPi;
      const jitter = (Math.random() - 0.5) * slice * 0.45;
      const totalDelta = delta + twoPi * 3 + jitter;
      const startAngle = wheelAngle;
      const duration = 2100;
      const t0 = performance.now();
      let lastPegStep = Math.floor(startAngle / slice);

      function frame(now) {
        const p = Math.min(1, (now - t0) / duration);
        const ease = 1 - Math.pow(1 - p, 4);
        wheelAngle = startAngle + totalDelta * ease;

        const pegStep = Math.floor(wheelAngle / slice);
        if (pegStep !== lastPegStep) {
          lastPegStep = pegStep;
          flapperKick = -0.34 * (1 - p * 0.6);
          host.sound?.playRouletteTick(1 - p * 0.6);
        } else {
          flapperKick *= 0.84;
        }

        drawWheel();
        if (p < 1) {
          rafId = requestAnimationFrame(frame);
        } else {
          flapperKick = 0;
          drawWheel(targetIdx);
          resolve();
        }
      }

      rafId = requestAnimationFrame(frame);
    });
  }

  classicBtn.addEventListener('click', () => {
    if (spinning) return;
    mode = 'classic';
    classicBtn.classList.add('active');
    hrBtn.classList.remove('active');
    drawWheel();
  });

  hrBtn.addEventListener('click', () => {
    if (spinning) return;
    mode = 'highroller';
    hrBtn.classList.add('active');
    classicBtn.classList.remove('active');
    drawWheel();
  });

  spinBtn.addEventListener('click', async () => {
    if (spinning) return;
    const bet = betCtrl.getBet();
    spinning = true;
    spinBtn.disabled = true;
    betCtrl.setDisabled(true);
    centerTag.textContent = '•••';
    statusPill.textContent = 'Wheel spinning...';
    banner.className = 'game-result-banner muted';
    banner.textContent = 'Good luck! Watching the flapper...';
    startPreSpinLoop();

    try {
      const res = await host.request('/api/play/fortune-wheel/spin', {
        method: 'POST',
        body: { bet, mode },
      });

      await animateToSegment(res.segmentIndex);

      centerTag.textContent = res.multiplier === 0 ? '0x' : `${res.multiplier}x`;
      if (res.payout > 0) {
        statusPill.textContent = `WON ${res.multiplier}x (+${formatPP(res.payout)})`;
        banner.className = 'game-result-banner win';
        banner.textContent = `Wheel landed on ${res.multiplier}x! Won ${formatPP(res.payout)}!`;
        host.sound?.playWinFanfare();
        if (res.multiplier >= 3) spawnWinConfetti(wheelWrap);
        host.toast(`Wheel of Fortune ${res.multiplier}x! +${formatPP(res.payout)}`);
      } else {
        statusPill.textContent = '0x — Try again';
        banner.className = 'game-result-banner loss';
        banner.textContent = 'Landed on 0x segment. Spin again!';
      }
    } catch (err) {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
      flapperKick = 0;
      drawWheel();
      centerTag.textContent = 'SPIN';
      statusPill.textContent = 'Error';
      host.toast(err.message, true);
    } finally {
      spinning = false;
      spinBtn.disabled = false;
      betCtrl.setDisabled(false);
    }
  });

  drawWheel();
  return () => {
    if (rafId) cancelAnimationFrame(rafId);
  };
}
