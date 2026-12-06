import { createBetControls, formatPP, spawnWinConfetti } from '../shared/ui.js';

const TABLES = {
  low: [8.5, 4, 2.2, 1.4, 1.1, 0.9, 0.6, 0.9, 1.1, 1.4, 2.2, 4, 8.5],
  medium: [22, 8, 3.5, 1.8, 1.1, 0.6, 0.4, 0.6, 1.1, 1.8, 3.5, 8, 22],
  high: [50, 14, 5, 2, 0.8, 0.3, 0.2, 0.3, 0.8, 2, 5, 14, 50],
};

export function mount(container, host, game) {
  let risk = 'medium';
  const activeBalls = [];
  let rafId = null;

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">12-ROW PEG PYRAMID · REAL-TIME BOUNCING CHIPS</span><h3>${game.name}</h3></div>`;

  const riskBar = document.createElement('div');
  riskBar.className = 'btn-row';
  for (const r of ['low', 'medium', 'high']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `pill${r === risk ? ' active' : ''}`;
    b.textContent = `${r[0].toUpperCase()}${r.slice(1)} Risk`;
    b.addEventListener('click', () => {
      risk = r;
      riskBar.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      renderBuckets();
    });
    riskBar.appendChild(b);
  }
  header.appendChild(riskBar);

  const stageWrap = document.createElement('div');
  stageWrap.className = 'plinko-stage';
  const canvas = document.createElement('canvas');
  canvas.width = 620;
  canvas.height = 360;
  canvas.className = 'plinko-canvas';
  const bucketsRow = document.createElement('div');
  bucketsRow.className = 'plinko-buckets';
  stageWrap.append(canvas, bucketsRow);

  const banner = document.createElement('div');
  banner.className = 'game-result-banner muted';
  banner.textContent = 'Drop chips rapidly! Each ball bounces along its server-verified peg path.';

  const controls = document.createElement('div');
  controls.className = 'game-controls-row';
  const betCtrl = createBetControls({
    minBet: game.minBet,
    maxBet: game.maxBet,
    initialBet: 100,
    host,
  });
  const dropBtn = document.createElement('button');
  dropBtn.type = 'button';
  dropBtn.className = 'btn btn-gold btn-lg';
  dropBtn.textContent = 'DROP CHIP';
  controls.append(betCtrl.el, dropBtn);

  root.append(header, stageWrap, banner, controls);
  container.appendChild(root);

  const bucketEls = [];
  function renderBuckets() {
    bucketsRow.textContent = '';
    bucketEls.length = 0;
    const mults = TABLES[risk];
    mults.forEach((m, idx) => {
      const b = document.createElement('div');
      b.className = `plinko-bucket${m >= 10 ? ' hot' : m >= 2 ? ' warm' : ''}`;
      b.textContent = `${m}x`;
      b.dataset.idx = String(idx);
      bucketsRow.appendChild(b);
      bucketEls.push(b);
    });
  }

  function pegPos(row, col) {
    const W = canvas.width;
    const dx = 38;
    const dy = 24;
    const topY = 26;
    const count = row + 3;
    const startX = W / 2 - ((count - 1) * dx) / 2;
    return { x: startX + col * dx, y: topY + row * dy };
  }

  function drawScene() {
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    // Draw 12 rows of pegs
    for (let r = 0; r < 12; r++) {
      for (let c = 0; c < r + 3; c++) {
        const p = pegPos(r, c);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 240, 168, 0.78)';
        ctx.fill();
      }
    }

    const now = performance.now();
    for (let i = activeBalls.length - 1; i >= 0; i--) {
      const ball = activeBalls[i];
      const elapsed = now - ball.t0;
      const stepDur = 115;
      const totalDur = 13 * stepDur;

      if (elapsed >= totalDur) {
        activeBalls.splice(i, 1);
        const bEl = bucketEls[ball.bucket];
        if (bEl) {
          bEl.classList.add('hit');
          setTimeout(() => bEl.classList.remove('hit'), 420);
        }
        ball.onLand();
        continue;
      }

      const stepIdx = Math.min(12, Math.floor(elapsed / stepDur));
      const localP = (elapsed - stepIdx * stepDur) / stepDur;
      const p0 = ball.waypoints[stepIdx];
      const p1 = ball.waypoints[stepIdx + 1] || p0;
      const x = p0.x + (p1.x - p0.x) * localP;
      const arc = Math.sin(localP * Math.PI) * 10;
      const y = p0.y + (p1.y - p0.y) * localP - arc;

      if (stepIdx > ball.lastPegSound) {
        ball.lastPegSound = stepIdx;
        host.sound?.playPlinkoPeg(stepIdx);
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#ff2e93';
      ctx.shadowColor = '#f5c542';
      ctx.shadowBlur = 14;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff0a8';
      ctx.stroke();
      ctx.restore();
    }

    if (activeBalls.length > 0) {
      rafId = requestAnimationFrame(drawScene);
    } else {
      rafId = null;
    }
  }

  dropBtn.addEventListener('click', async () => {
    const bet = betCtrl.getBet();
    try {
      const res = await host.request('/api/play/neon-plinko/drop', {
        method: 'POST',
        body: { bet, risk },
      });

      const waypoints = [{ x: canvas.width / 2, y: 8 }];
      let rightCount = 0;
      for (let r = 0; r < res.path.length; r++) {
        rightCount += res.path[r];
        const dx = 38;
        const dy = 24;
        const topY = 26;
        // Bucket offset relative to center
        const xOffset = (rightCount - (r + 1) / 2) * dx;
        waypoints.push({ x: canvas.width / 2 + xOffset, y: topY + r * dy + 12 });
      }
      const finalXOffset = (res.bucket - 6) * 38;
      waypoints.push({ x: canvas.width / 2 + finalXOffset, y: canvas.height - 14 });

      activeBalls.push({
        t0: performance.now(),
        waypoints,
        bucket: res.bucket,
        lastPegSound: -1,
        onLand: () => {
          banner.className = `game-result-banner ${res.payout >= bet ? 'win' : 'muted'}`;
          banner.textContent = `Landed in ${res.multiplier}x bucket — Returned ${formatPP(res.payout)}!`;
          if (res.multiplier >= 3) {
            host.sound?.playWinFanfare();
            spawnWinConfetti(stageWrap);
          } else {
            host.sound?.playChipClack(false);
          }
        },
      });

      if (!rafId) rafId = requestAnimationFrame(drawScene);
    } catch (err) {
      host.toast(err.message, true);
    }
  });

  renderBuckets();
  drawScene();

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
  };
}
