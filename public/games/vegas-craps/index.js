import {
  createChipRack,
  formatCompact,
  formatPP,
  launchFlyingChip,
  spawnWinConfetti,
} from '../shared/ui.js';

const CRAPS_SPOTS = [
  { id: 'pass', title: 'PASS LINE', odds: '1 : 1' },
  { id: 'dontPass', title: "DON'T PASS", odds: '1 : 1' },
  { id: 'field', title: 'FIELD (2,3,4,9,10,11,12)', odds: '1:1 / 2:1' },
  { id: 'any7', title: 'ANY 7', odds: '4 : 1' },
  { id: 'anyCraps', title: 'ANY CRAPS (2,3,12)', odds: '7 : 1' },
];

const PIP_MAP = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function renderDieFace(el, val) {
  el.textContent = '';
  const active = new Set(PIP_MAP[val] || [4]);
  for (let i = 0; i < 9; i++) {
    const pip = document.createElement('span');
    pip.className = `die-pip${active.has(i) ? ' on' : ''}`;
    el.appendChild(pip);
  }
}

export function mount(container, host, game) {
  let bets = {};
  let lastBets = null;
  let rolling = false;
  let rollTimer = null;

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">COME-OUT &amp; POINT PUCK · ANIMATED TWIN DICE</span><h3>${game.name}</h3></div>`;
  const puckPill = document.createElement('div');
  puckPill.className = 'stage-status-pill tabular';
  puckPill.textContent = 'PUCK: OFF (Come-Out)';
  header.appendChild(puckPill);

  const felt = document.createElement('div');
  felt.className = 'royal-felt-stage';

  const diceTray = document.createElement('div');
  diceTray.className = 'craps-dice-tray';
  const die1 = document.createElement('div');
  die1.className = 'casino-die';
  const die2 = document.createElement('div');
  die2.className = 'casino-die';
  renderDieFace(die1, 3);
  renderDieFace(die2, 4);
  const sumReadout = document.createElement('div');
  sumReadout.className = 'craps-sum-badge tabular';
  sumReadout.textContent = '7';
  diceTray.append(die1, die2, sumReadout);

  const betGrid = document.createElement('div');
  betGrid.className = 'royal-bet-grid';
  const spotEls = {};
  const chipLabels = {};

  for (const sp of CRAPS_SPOTS) {
    const el = document.createElement('div');
    el.className = 'royal-spot';
    el.innerHTML = `<div><div class="royal-spot-title">${sp.title}</div><div class="royal-spot-odds">${sp.odds}</div></div>`;
    const badge = document.createElement('div');
    badge.className = 'tower-label hidden';
    el.appendChild(badge);
    el.addEventListener('click', () => addBet(sp.id));
    spotEls[sp.id] = el;
    chipLabels[sp.id] = badge;
    betGrid.appendChild(el);
  }

  felt.append(diceTray, betGrid);

  const banner = document.createElement('div');
  banner.className = 'game-result-banner muted';
  banner.textContent = 'Stack chips on Pass Line, Field, or Props and roll the dice!';

  const controls = document.createElement('div');
  controls.className = 'royal-controls';
  const chipRack = createChipRack({ initialVal: 50, soundEngine: host.sound });

  const btns = document.createElement('div');
  btns.className = 'btn-row';
  const rebetBtn = document.createElement('button');
  rebetBtn.type = 'button';
  rebetBtn.className = 'btn btn-outline';
  rebetBtn.textContent = 'Rebet';
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn btn-ghost';
  clearBtn.textContent = 'Clear';
  const rollBtn = document.createElement('button');
  rollBtn.type = 'button';
  rollBtn.className = 'btn btn-gold btn-lg';
  rollBtn.textContent = 'ROLL DICE';
  btns.append(rebetBtn, clearBtn, rollBtn);
  controls.append(chipRack.el, btns);

  root.append(header, felt, banner, controls);
  container.appendChild(root);

  function totalStake() {
    return Object.values(bets).reduce((s, v) => s + v, 0);
  }

  function renderBets() {
    const stake = totalStake();
    for (const sp of CRAPS_SPOTS) {
      const amt = bets[sp.id] || 0;
      const lbl = chipLabels[sp.id];
      if (amt > 0) {
        lbl.textContent = formatCompact(amt);
        lbl.classList.remove('hidden');
      } else {
        lbl.classList.add('hidden');
      }
    }
    rollBtn.disabled = rolling || stake < game.minBet;
    rebetBtn.disabled = rolling || !lastBets;
    clearBtn.disabled = rolling || stake === 0;
  }

  function addBet(spotId) {
    if (rolling) return;
    const chip = chipRack.getValue();
    if (totalStake() + chip > host.getBalance()) {
      host.toast('Insufficient active chips.', true);
      return;
    }
    bets[spotId] = (bets[spotId] || 0) + chip;
    launchFlyingChip(chipRack.getActiveButton(), spotEls[spotId], chip, host.sound);
    renderBets();
  }

  rebetBtn.addEventListener('click', () => {
    if (rolling || !lastBets) return;
    bets = { ...lastBets };
    host.sound?.playChipClack(true);
    renderBets();
  });

  clearBtn.addEventListener('click', () => {
    if (rolling) return;
    bets = {};
    host.sound?.playChipClack(false);
    renderBets();
  });

  rollBtn.addEventListener('click', async () => {
    if (rolling || totalStake() < game.minBet) return;
    rolling = true;
    const roundBets = { ...bets };
    lastBets = { ...bets };
    renderBets();

    die1.classList.add('rolling');
    die2.classList.add('rolling');
    host.sound?.playDiceClatter();
    rollTimer = setInterval(() => {
      const a = Math.floor(Math.random() * 6) + 1;
      const b = Math.floor(Math.random() * 6) + 1;
      renderDieFace(die1, a);
      renderDieFace(die2, b);
      sumReadout.textContent = String(a + b);
    }, 70);

    try {
      const [res] = await Promise.all([
        host.request('/api/play/vegas-craps/roll', {
          method: 'POST',
          body: { bets: roundBets },
        }),
        new Promise((r) => setTimeout(r, 320)),
      ]);
      clearInterval(rollTimer);
      rollTimer = null;
      die1.classList.remove('rolling');
      die2.classList.remove('rolling');

      renderDieFace(die1, res.dice[0]);
      renderDieFace(die2, res.dice[1]);
      sumReadout.textContent = String(res.sum);
      puckPill.textContent = res.point ? `PUCK: ON (${res.point})` : 'PUCK: OFF (Come-Out)';

      const details = res.lineResults?.length ? ` (${res.lineResults.join(', ')})` : '';
      if (res.payout > res.totalStake) {
        banner.className = 'game-result-banner win';
        banner.textContent = `${res.phaseOutcome}${details} — Won ${formatPP(res.payout)}!`;
        host.sound?.playWinFanfare();
        spawnWinConfetti(felt);
        host.toast(`Craps win! +${formatPP(res.payout)}`);
      } else if (res.payout === res.totalStake) {
        banner.className = 'game-result-banner muted';
        banner.textContent = `${res.phaseOutcome}${details} — Stake returned.`;
      } else {
        banner.className = 'game-result-banner loss';
        banner.textContent = `${res.phaseOutcome}${details}`;
      }
      bets = {};
    } catch (err) {
      if (rollTimer) clearInterval(rollTimer);
      die1.classList.remove('rolling');
      die2.classList.remove('rolling');
      host.toast(err.message, true);
    } finally {
      rolling = false;
      renderBets();
    }
  });

  host
    .request('/api/play/vegas-craps/state', { method: 'GET' })
    .then((s) => {
      puckPill.textContent = s.point ? `PUCK: ON (${s.point})` : 'PUCK: OFF (Come-Out)';
    })
    .catch(() => {});

  renderBets();
  return () => {
    if (rollTimer) clearInterval(rollTimer);
  };
}
