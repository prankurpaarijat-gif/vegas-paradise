import { createBetControls, formatPP, spawnWinConfetti } from '../shared/ui.js';

export function mount(container, host, game) {
  const picks = new Set([7, 14, 21, 28, 35]);
  let drawing = false;
  const timers = [];

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">40 NUMBERS · PICK 1–10 SPOTS · 10 BALL DRAW</span><h3>${game.name}</h3></div>`;
  const picksPill = document.createElement('div');
  picksPill.className = 'stage-status-pill tabular';
  picksPill.textContent = '5 / 10 Selected';
  header.appendChild(picksPill);

  const board = document.createElement('div');
  board.className = 'keno-board';
  const numBtns = new Map();

  for (let n = 1; n <= 40; n++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `keno-cell${picks.has(n) ? ' picked' : ''}`;
    btn.textContent = String(n);
    btn.addEventListener('click', () => {
      if (drawing) return;
      if (picks.has(n)) {
        picks.delete(n);
      } else {
        if (picks.size >= 10) {
          host.toast('Maximum 10 numbers can be selected.', true);
          return;
        }
        picks.add(n);
      }
      host.sound?.playChipClack(false);
      renderBoard();
    });
    numBtns.set(n, btn);
    board.appendChild(btn);
  }

  const banner = document.createElement('div');
  banner.className = 'game-result-banner muted';
  banner.textContent = 'Pick 1–10 lucky numbers (or Quick Pick) and start the 10-ball draw!';

  const controls = document.createElement('div');
  controls.className = 'game-controls-row';
  const betCtrl = createBetControls({
    minBet: game.minBet,
    maxBet: game.maxBet,
    initialBet: 100,
    host,
  });

  const btns = document.createElement('div');
  btns.className = 'btn-row';
  const quickBtn = document.createElement('button');
  quickBtn.type = 'button';
  quickBtn.className = 'btn btn-outline';
  quickBtn.textContent = 'Quick Pick';
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn btn-ghost';
  clearBtn.textContent = 'Clear';
  const drawBtn = document.createElement('button');
  drawBtn.type = 'button';
  drawBtn.className = 'btn btn-gold btn-lg';
  drawBtn.textContent = 'DRAW BALLS';
  btns.append(quickBtn, clearBtn, drawBtn);
  controls.append(betCtrl.el, btns);

  root.append(header, board, banner, controls);
  container.appendChild(root);

  function renderBoard(drawnSet = new Set(), hitSet = new Set()) {
    picksPill.textContent = `${picks.size} / 10 Selected`;
    drawBtn.disabled = drawing || picks.size === 0;
    quickBtn.disabled = drawing;
    clearBtn.disabled = drawing;
    betCtrl.setDisabled(drawing);

    numBtns.forEach((btn, n) => {
      btn.className = 'keno-cell';
      if (picks.has(n)) btn.classList.add('picked');
      if (drawnSet.has(n)) btn.classList.add('drawn');
      if (hitSet.has(n)) btn.classList.add('hit');
    });
  }

  quickBtn.addEventListener('click', () => {
    if (drawing) return;
    picks.clear();
    while (picks.size < 6) {
      picks.add(Math.floor(Math.random() * 40) + 1);
    }
    host.sound?.playChipClack(false);
    renderBoard();
  });

  clearBtn.addEventListener('click', () => {
    if (drawing) return;
    picks.clear();
    renderBoard();
  });

  drawBtn.addEventListener('click', async () => {
    if (drawing || picks.size === 0) return;
    drawing = true;
    const drawnSet = new Set();
    const hitSet = new Set();
    banner.className = 'game-result-banner muted';
    banner.textContent = 'Drawing 10 Winning Numbers...';
    host.sound?.playChipClack(false);
    renderBoard(drawnSet, hitSet);

    try {
      const res = await host.request('/api/play/diamond-keno/draw', {
        method: 'POST',
        body: { bet: betCtrl.getBet(), picks: Array.from(picks) },
      });

      res.drawn.forEach((num, idx) => {
        const t = setTimeout(() => {
          drawnSet.add(num);
          if (picks.has(num)) {
            hitSet.add(num);
            host.sound?.playGemChime(hitSet.size);
          } else {
            host.sound?.playPlinkoPeg(idx);
          }
          renderBoard(drawnSet, hitSet);

          if (idx === res.drawn.length - 1) {
            drawing = false;
            renderBoard(drawnSet, hitSet);
            if (res.payout > 0) {
              banner.className = 'game-result-banner win';
              banner.textContent = `Matched ${res.hits.length}/${res.picks.length} (${res.multiplier}x) — Won ${formatPP(res.payout)}!`;
              host.sound?.playWinFanfare();
              spawnWinConfetti(board);
              host.toast(`Keno ${res.hits.length} hits! +${formatPP(res.payout)}`);
            } else {
              banner.className = 'game-result-banner loss';
              banner.textContent = `Matched ${res.hits.length}/${res.picks.length}. Draw again!`;
            }
          }
        }, idx * 45);
        timers.push(t);
      });
    } catch (err) {
      drawing = false;
      renderBoard();
      host.toast(err.message, true);
    }
  });

  renderBoard();
  return () => timers.forEach((t) => clearTimeout(t));
}
