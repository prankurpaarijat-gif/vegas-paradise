import { createBetControls, formatPP, spawnSparks, spawnWinConfetti } from '../shared/ui.js';

export function mount(container, host, game) {
  let round = null;
  let busy = false;
  let processingQueue = false;
  const pickQueue = [];
  const pendingIndices = new Set();

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">5×5 VAULT GRID · PROGRESSIVE MULTIPLIER</span><h3>${game.name}</h3></div>`;
  const multPill = document.createElement('div');
  multPill.className = 'stage-status-pill tabular';
  multPill.textContent = '1.00x';
  header.appendChild(multPill);

  const grid = document.createElement('div');
  grid.className = 'mines-grid';
  const tiles = [];
  for (let i = 0; i < 25; i++) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'mine-tile';
    tile.textContent = '?';
    tile.disabled = true;
    tile.addEventListener('click', () => pickTile(i, tile));
    tiles.push(tile);
    grid.appendChild(tile);
  }

  const banner = document.createElement('div');
  banner.className = 'game-result-banner muted';
  banner.textContent = 'Select mine count, start a round, and uncover Vault Diamonds!';

  const controls = document.createElement('div');
  controls.className = 'game-controls-row';
  const betCtrl = createBetControls({
    minBet: game.minBet,
    maxBet: game.maxBet,
    initialBet: 100,
    host,
  });

  const mineWrap = document.createElement('div');
  mineWrap.className = 'field-group';
  mineWrap.style.minWidth = '130px';
  const mineLbl = document.createElement('label');
  mineLbl.textContent = 'Mines (1–20)';
  const mineSelect = document.createElement('select');
  for (const m of [1, 3, 5, 8, 12, 16, 20]) {
    const opt = document.createElement('option');
    opt.value = String(m);
    opt.textContent = `${m} Mine${m === 1 ? '' : 's'}`;
    if (m === 3) opt.selected = true;
    mineSelect.appendChild(opt);
  }
  mineWrap.append(mineLbl, mineSelect);

  const btns = document.createElement('div');
  btns.className = 'btn-row';
  const startBtn = document.createElement('button');
  startBtn.type = 'button';
  startBtn.className = 'btn btn-gold';
  startBtn.textContent = 'Start Round';

  const cashoutBtn = document.createElement('button');
  cashoutBtn.type = 'button';
  cashoutBtn.className = 'btn btn-outline';
  cashoutBtn.textContent = 'Cash Out';
  cashoutBtn.disabled = true;
  btns.append(startBtn, cashoutBtn);

  controls.append(betCtrl.el, mineWrap, btns);
  root.append(header, grid, banner, controls);
  container.appendChild(root);

  function renderGrid() {
    const active = Boolean(round && round.status === 'active');
    startBtn.disabled = busy || active;
    betCtrl.setDisabled(busy || active);
    mineSelect.disabled = busy || active;
    cashoutBtn.disabled = busy || processingQueue || !active || round.revealed.length === 0;

    if (!round) {
      tiles.forEach((t) => {
        t.className = 'mine-tile';
        t.textContent = '?';
        t.disabled = true;
      });
      return;
    }

    const revealedSet = new Set(round.revealed);
    const mineSet = new Set(round.minePositions || []);
    tiles.forEach((t, idx) => {
      if (revealedSet.has(idx)) {
        t.className = 'mine-tile gem';
        t.textContent = '💎';
        t.disabled = true;
      } else if (mineSet.has(idx)) {
        t.className = 'mine-tile bomb';
        t.textContent = '💣';
        t.disabled = true;
      } else if (pendingIndices.has(idx)) {
        t.className = 'mine-tile revealing';
        t.textContent = '◈';
        t.disabled = true;
      } else {
        t.className = 'mine-tile';
        t.textContent = active ? '◆' : '·';
        t.disabled = busy || !active;
      }
    });

    if (active) {
      multPill.textContent = `${round.multiplier.toFixed(2)}x (Next ${round.nextMultiplier.toFixed(2)}x)`;
      cashoutBtn.textContent =
        round.revealed.length > 0
          ? `Cash Out (${formatPP(Math.round(round.bet * round.multiplier))})`
          : 'Cash Out';
    }
  }

  startBtn.addEventListener('click', async () => {
    if (busy || processingQueue) return;
    busy = true;
    pickQueue.length = 0;
    pendingIndices.clear();
    startBtn.textContent = 'Opening...';
    renderGrid();
    host.sound?.playChipClack(true);
    try {
      const res = await host.request('/api/play/paradise-mines/start', {
        method: 'POST',
        body: { bet: betCtrl.getBet(), mines: Number(mineSelect.value) },
      });
      round = res.round;
      banner.className = 'game-result-banner muted';
      banner.textContent = `Vault open with ${round.mines} mines! Tap tiles to collect diamonds.`;
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      startBtn.textContent = 'Start Round';
      renderGrid();
    }
  });

  function pickTile(idx, tileEl) {
    if (busy || !round || round.status !== 'active') return;
    if (pendingIndices.has(idx) || round.revealed.includes(idx)) return;
    pendingIndices.add(idx);
    pickQueue.push({ idx, tileEl });
    host.sound?.playChipClack(false);
    renderGrid();
    if (!processingQueue) {
      drainPickQueue();
    }
  }

  async function drainPickQueue() {
    processingQueue = true;
    renderGrid();
    try {
      while (pickQueue.length > 0 && round && round.status === 'active') {
        const { idx, tileEl } = pickQueue.shift();
        try {
          const res = await host.request('/api/play/paradise-mines/pick', {
            method: 'POST',
            body: { roundId: round.roundId, tileIndex: idx },
          });
          round = res.round;
          pendingIndices.delete(idx);
          const r = tileEl.getBoundingClientRect();
          if (round.hitMine) {
            pickQueue.length = 0;
            pendingIndices.clear();
            host.sound?.playCrashBoom();
            spawnSparks(r.left + r.width / 2, r.top + r.height / 2, 18, ['#fb7185', '#f59e0b']);
            multPill.textContent = 'BOOM! 0.00x';
            banner.className = 'game-result-banner loss';
            banner.textContent = 'Hit a mine! All vault mines revealed.';
          } else {
            host.sound?.playGemChime(round.revealed.length);
            spawnSparks(r.left + r.width / 2, r.top + r.height / 2, 10, ['#38bdf8', '#22ff88', '#fff0a8']);
            if (round.status === 'cashed_out') {
              pickQueue.length = 0;
              pendingIndices.clear();
              multPill.textContent = `CLEARED ${round.multiplier.toFixed(2)}x`;
              banner.className = 'game-result-banner win';
              banner.textContent = `Cleared the board! Won ${formatPP(round.payout)}!`;
              host.sound?.playWinFanfare();
              spawnWinConfetti(grid);
            } else {
              banner.className = 'game-result-banner win';
              banner.textContent = `Diamond! Current payout: ${formatPP(Math.round(round.bet * round.multiplier))}`;
            }
          }
          renderGrid();
        } catch (err) {
          pickQueue.length = 0;
          pendingIndices.clear();
          host.toast(err.message, true);
          renderGrid();
          break;
        }
      }
    } finally {
      pendingIndices.clear();
      processingQueue = false;
      renderGrid();
    }
  }

  cashoutBtn.addEventListener('click', async () => {
    if (busy || processingQueue || !round || round.status !== 'active') return;
    busy = true;
    cashoutBtn.textContent = 'Cashing Out...';
    renderGrid();
    try {
      const res = await host.request('/api/play/paradise-mines/cashout', {
        method: 'POST',
        body: { roundId: round.roundId },
      });
      round = res.round;
      multPill.textContent = `CASHED ${round.multiplier.toFixed(2)}x`;
      banner.className = 'game-result-banner win';
      banner.textContent = `Cashed out at ${round.multiplier.toFixed(2)}x — Won ${formatPP(round.payout)}!`;
      host.sound?.playWinFanfare();
      spawnWinConfetti(grid);
      host.toast(`Mines cashout! +${formatPP(round.payout)}`);
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      renderGrid();
    }
  });

  renderGrid();
  return () => {};
}
