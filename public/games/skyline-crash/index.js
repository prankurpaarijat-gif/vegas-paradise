import { createBetControls, formatPP, spawnWinConfetti } from '../shared/ui.js';

export function mount(container, host, game) {
  let activeRound = null;
  let rafId = null;
  let pollTimer = null;
  let history = [];
  let trailPoints = [];

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">REAL-TIME TRAJECTORY · SERVER CRASH POINT</span><h3>${game.name}</h3></div>`;
  const historyRow = document.createElement('div');
  historyRow.className = 'crash-history';
  header.appendChild(historyRow);

  const skyBox = document.createElement('div');
  skyBox.className = 'crash-canvas-shell';

  const canvas = document.createElement('canvas');
  canvas.width = 760;
  canvas.height = 240;
  canvas.className = 'crash-canvas';

  const overlay = document.createElement('div');
  overlay.className = 'crash-overlay';
  const multEl = document.createElement('div');
  multEl.className = 'crash-multiplier tabular';
  multEl.textContent = '1.00x';
  const subEl = document.createElement('div');
  subEl.className = 'muted';
  subEl.textContent = 'Launch to ride the penthouse multiplier and cash out before crash.';
  overlay.append(multEl, subEl);

  skyBox.append(canvas, overlay);

  const controls = document.createElement('div');
  controls.className = 'game-controls-row';

  const betCtrl = createBetControls({
    minBet: game.minBet,
    maxBet: game.maxBet,
    initialBet: 100,
    host,
  });

  const autoWrap = document.createElement('div');
  autoWrap.className = 'field-group';
  autoWrap.style.minWidth = '150px';
  const autoLbl = document.createElement('label');
  autoLbl.textContent = 'Auto Cashout (optional)';
  const autoInput = document.createElement('input');
  autoInput.type = 'number';
  autoInput.step = '0.1';
  autoInput.min = '1.05';
  autoInput.max = '100';
  autoInput.placeholder = 'e.g. 2.00';
  autoWrap.append(autoLbl, autoInput);

  const launchBtn = document.createElement('button');
  launchBtn.type = 'button';
  launchBtn.className = 'btn btn-gold btn-lg';
  launchBtn.textContent = 'LAUNCH';

  const cashoutBtn = document.createElement('button');
  cashoutBtn.type = 'button';
  cashoutBtn.className = 'btn btn-outline btn-lg';
  cashoutBtn.textContent = 'Cash Out';
  cashoutBtn.disabled = true;

  controls.append(betCtrl.el, autoWrap, launchBtn, cashoutBtn);
  root.append(header, skyBox, controls);
  container.appendChild(root);

  function stopLoops() {
    if (rafId) cancelAnimationFrame(rafId);
    if (pollTimer) clearTimeout(pollTimer);
    rafId = null;
    pollTimer = null;
  }

  function drawGraph(currentMult = 1.0, elapsedMs = 0, state = 'idle') {
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const padL = 46;
    const padR = 24;
    const padT = 18;
    const padB = 24;

    ctx.clearRect(0, 0, W, H);

    const maxT = Math.max(8000, elapsedMs * 1.15);
    const maxM = Math.max(2.2, currentMult * 1.2);

    // Subtle horizon grid
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.14)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#98a0b3';
    ctx.font = 'bold 11px Inter, sans-serif';
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const mVal = 1 + ((maxM - 1) * i) / 4;
      const y = H - padB - ((H - padT - padB) * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.fillText(`${mVal.toFixed(1)}x`, padL - 6, y + 4);
    }

    if (trailPoints.length < 2) return;

    const mapPt = (pt) => ({
      x: padL + ((W - padL - padR) * pt.t) / maxT,
      y: H - padB - ((H - padT - padB) * (pt.m - 1)) / (maxM - 1),
    });

    const mapped = trailPoints.map(mapPt);
    const lineColor = state === 'crashed' ? '#fb7185' : state === 'won' ? '#22ff88' : '#f5c542';

    const grad = ctx.createLinearGradient(0, padT, 0, H - padB);
    grad.addColorStop(0, state === 'crashed' ? 'rgba(251, 113, 133, 0.35)' : 'rgba(245, 197, 66, 0.35)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

    ctx.beginPath();
    ctx.moveTo(mapped[0].x, H - padB);
    mapped.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(mapped[mapped.length - 1].x, H - padB);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    mapped.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 4;
    ctx.shadowColor = lineColor;
    ctx.shadowBlur = 14;
    ctx.stroke();
    ctx.restore();

    // Glowing rocket tip
    const tip = mapped[mapped.length - 1];
    ctx.save();
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, state === 'crashed' ? 10 : 7, 0, Math.PI * 2);
    ctx.fillStyle = state === 'crashed' ? '#ff4d6d' : '#fff0a8';
    ctx.shadowColor = lineColor;
    ctx.shadowBlur = 20;
    ctx.fill();
    ctx.restore();
  }

  function pushHistory(mult, crashed) {
    history.unshift({ mult, crashed });
    history = history.slice(0, 7);
    historyRow.textContent = '';
    for (const h of history) {
      const tag = document.createElement('span');
      tag.className = `crash-pill tabular ${h.crashed ? 'crashed' : 'won'}`;
      tag.textContent = `${Number(h.mult).toFixed(2)}x`;
      historyRow.appendChild(tag);
    }
  }

  function finishRound(round) {
    stopLoops();
    const lastElapsed = activeRound ? Math.max(0, Date.now() - activeRound.clientStartMs) : 0;
    activeRound = null;
    launchBtn.disabled = false;
    cashoutBtn.disabled = true;
    cashoutBtn.textContent = 'Cash Out';
    betCtrl.setDisabled(false);
    autoInput.disabled = false;

    if (round.status === 'cashed_out') {
      multEl.className = 'crash-multiplier tabular won';
      multEl.textContent = `${Number(round.multiplier).toFixed(2)}x`;
      subEl.textContent = `Cashed out! Won ${formatPP(round.payout)} (Crash point was ${Number(round.crashPoint).toFixed(2)}x)`;
      drawGraph(round.multiplier, lastElapsed, 'won');
      pushHistory(round.multiplier, false);
      host.sound?.playWinFanfare();
      spawnWinConfetti(skyBox);
      host.toast(`Cashed out at ${Number(round.multiplier).toFixed(2)}x! +${formatPP(round.payout)}`);
    } else {
      multEl.className = 'crash-multiplier tabular crashed';
      multEl.textContent = `${Number(round.crashPoint).toFixed(2)}x`;
      subEl.textContent = `CRASHED at ${Number(round.crashPoint).toFixed(2)}x!`;
      drawGraph(round.crashPoint, lastElapsed, 'crashed');
      pushHistory(round.crashPoint, true);
      host.sound?.playCrashBoom();
    }
  }

  function animateMultiplier() {
    if (!activeRound) return;
    const elapsed = Math.max(0, Date.now() - activeRound.clientStartMs);
    const mult = Math.floor(Math.exp(activeRound.growthRate * elapsed) * 100) / 100;
    trailPoints.push({ t: elapsed, m: mult });
    drawGraph(mult, elapsed, 'flying');
    multEl.className = 'crash-multiplier tabular flying';
    multEl.textContent = `${mult.toFixed(2)}x`;
    cashoutBtn.textContent = `Cash Out (${formatPP(Math.floor(activeRound.bet * mult))})`;
    rafId = requestAnimationFrame(animateMultiplier);
  }

  async function pollServerStatus() {
    if (!activeRound) return;
    try {
      const res = await host.request(
        `/api/play/skyline-crash/status?roundId=${encodeURIComponent(activeRound.roundId)}`,
        { method: 'GET' }
      );
      if (res.round.status !== 'flying') {
        finishRound(res.round);
        return;
      }
      if (activeRound) {
        pollTimer = setTimeout(pollServerStatus, 650);
      }
    } catch {
      stopLoops();
    }
  }

  launchBtn.addEventListener('click', async () => {
    if (activeRound) return;
    const bet = betCtrl.getBet();
    const autoVal = autoInput.value.trim() ? Number(autoInput.value) : null;

    launchBtn.disabled = true;
    betCtrl.setDisabled(true);
    autoInput.disabled = true;

    try {
      const res = await host.request('/api/play/skyline-crash/start', {
        method: 'POST',
        body: { bet, autoCashout: autoVal },
      });
      activeRound = {
        ...res.round,
        clientStartMs: Date.now(),
      };
      trailPoints = [{ t: 0, m: 1.0 }];
      cashoutBtn.disabled = false;
      host.sound?.playChipClack(true);
      subEl.textContent = autoVal
        ? `Flying (Auto cashout @ ${autoVal.toFixed(2)}x)...`
        : 'Flying... Hit Cash Out before crash!';
      animateMultiplier();
      pollTimer = setTimeout(pollServerStatus, 650);
    } catch (err) {
      launchBtn.disabled = false;
      betCtrl.setDisabled(false);
      autoInput.disabled = false;
      host.toast(err.message, true);
    }
  });

  cashoutBtn.addEventListener('click', async () => {
    if (!activeRound) return;
    cashoutBtn.disabled = true;
    try {
      const res = await host.request('/api/play/skyline-crash/cashout', {
        method: 'POST',
        body: { roundId: activeRound.roundId },
      });
      finishRound(res.round);
    } catch (err) {
      host.toast(err.message, true);
      await pollServerStatus();
    }
  });

  drawGraph(1.0, 0, 'idle');
  return () => stopLoops();
}
