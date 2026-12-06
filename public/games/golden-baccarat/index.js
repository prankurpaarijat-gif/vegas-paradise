import {
  createCardEl,
  createChipRack,
  formatCompact,
  formatPP,
  launchFlyingChip,
  spawnWinConfetti,
} from '../shared/ui.js';

const SPOTS = [
  { id: 'pPair', title: 'P PAIR', odds: '11 : 1', color: '#e9d5ff' },
  { id: 'player', title: 'PLAYER', odds: '1 : 1', color: '#60a5fa' },
  { id: 'tie', title: 'TIE', odds: '8 : 1', color: '#4ade80' },
  { id: 'banker', title: 'BANKER', odds: '0.95 : 1', color: '#fb7185' },
  { id: 'bPair', title: 'B PAIR', odds: '11 : 1', color: '#fde68a' },
];

const SPEED_MS = { slow: 1050, normal: 600, fast: 280 };

function chipColorForAmount(amt) {
  if (amt >= 5000) return '#18181b';
  if (amt >= 1000) return '#d97706';
  if (amt >= 500) return '#9333ea';
  if (amt >= 100) return '#16a34a';
  if (amt >= 50) return '#dc2626';
  return '#2563eb';
}

function baccaratCardVal(rank) {
  if (rank === 'A') return 1;
  if (['10', 'J', 'Q', 'K'].includes(rank)) return 0;
  return parseInt(rank, 10);
}

export function mount(container, host, game) {
  let bets = {};
  let lastBets = null;
  let dealing = false;
  let speedMode = localStorage.getItem('vp_bacc_speed') || 'normal';
  if (!SPEED_MS[speedMode]) speedMode = 'normal';
  const timers = [];

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  // Header + 3 Speed Modes
  const header = document.createElement('div');
  header.className = 'game-stage-header';
  const titleBox = document.createElement('div');
  titleBox.innerHTML = `<span class="eyebrow">ROYAL VEGAS PUNTO BANCO · 8-DECK SHOE</span><h3>${game.name}</h3>`;

  const metaPills = document.createElement('div');
  metaPills.className = 'btn-row';
  const speedGroup = document.createElement('div');
  speedGroup.className = 'filter-pills bacc-speed-pills';
  for (const [key, label] of [
    ['slow', '🐢 Slow'],
    ['normal', '⚖ Normal'],
    ['fast', '⚡ Fast'],
  ]) {
    const sb = document.createElement('button');
    sb.type = 'button';
    sb.className = `pill${speedMode === key ? ' active' : ''}`;
    sb.textContent = label;
    sb.addEventListener('click', () => {
      speedMode = key;
      localStorage.setItem('vp_bacc_speed', key);
      speedGroup.querySelectorAll('.pill').forEach((p, idx) => {
        p.classList.toggle('active', ['slow', 'normal', 'fast'][idx] === key);
      });
    });
    speedGroup.appendChild(sb);
  }
  const shoePill = document.createElement('div');
  shoePill.className = 'stage-status-pill tabular';
  shoePill.textContent = 'Shoe: 416';
  const stakePill = document.createElement('div');
  stakePill.className = 'stage-status-pill tabular';
  stakePill.textContent = 'Total Bet: 0 PP';
  metaPills.append(speedGroup, shoePill, stakePill);
  header.append(titleBox, metaPills);

  // Felt Stage
  const feltStage = document.createElement('div');
  feltStage.className = 'royal-felt-stage';

  const handsArea = document.createElement('div');
  handsArea.className = 'royal-hands-area';

  const pBox = document.createElement('div');
  pBox.className = 'royal-hand-box';
  const pHeader = document.createElement('div');
  pHeader.className = 'royal-hand-header';
  const pScore = document.createElement('span');
  pScore.className = 'royal-score-pill tabular';
  pScore.textContent = '-';
  pHeader.append('PLAYER ', pScore);
  const pCards = document.createElement('div');
  pCards.className = 'royal-cards-row';
  pBox.append(pHeader, pCards);

  const bBox = document.createElement('div');
  bBox.className = 'royal-hand-box';
  const bHeader = document.createElement('div');
  bHeader.className = 'royal-hand-header';
  const bScore = document.createElement('span');
  bScore.className = 'royal-score-pill tabular';
  bScore.textContent = '-';
  bHeader.append('BANKER ', bScore);
  const bCards = document.createElement('div');
  bCards.className = 'royal-cards-row';
  bBox.append(bHeader, bCards);

  const banner = document.createElement('div');
  banner.className = 'royal-banner hidden';
  const bannerTitle = document.createElement('h4');
  const bannerSub = document.createElement('p');
  banner.append(bannerTitle, bannerSub);

  handsArea.append(pBox, bBox, banner);

  const peelPrompt = document.createElement('div');
  peelPrompt.className = 'game-result-banner muted hidden';

  // 5 Betting Spots with 3D Stacked Chip Towers
  const betGrid = document.createElement('div');
  betGrid.className = 'royal-bet-grid';
  const spotEls = {};
  const spotChipContainers = {};

  for (const sp of SPOTS) {
    const el = document.createElement('div');
    el.className = 'royal-spot';
    el.dataset.spot = sp.id;
    el.innerHTML = `<div><div class="royal-spot-title" style="color:${sp.color};">${sp.title}</div><div class="royal-spot-odds">${sp.odds}</div></div>`;
    const chipsZone = document.createElement('div');
    chipsZone.className = 'royal-spot-chips';
    el.appendChild(chipsZone);

    el.addEventListener('click', () => placeChip(sp.id));
    spotEls[sp.id] = el;
    spotChipContainers[sp.id] = chipsZone;
    betGrid.appendChild(el);
  }

  feltStage.append(handsArea, peelPrompt, betGrid);

  // Controls Rack (3D chips + Rebet / Double / Clear / Deal)
  const controls = document.createElement('div');
  controls.className = 'royal-controls';

  const chipRack = createChipRack({ initialVal: 100, soundEngine: host.sound });

  const actionBtns = document.createElement('div');
  actionBtns.className = 'btn-row';
  const rebetBtn = document.createElement('button');
  rebetBtn.type = 'button';
  rebetBtn.className = 'btn btn-outline';
  rebetBtn.textContent = 'Rebet (R)';

  const doubleBetBtn = document.createElement('button');
  doubleBetBtn.type = 'button';
  doubleBetBtn.className = 'btn btn-outline';
  doubleBetBtn.textContent = '2× Double (D)';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn btn-ghost';
  clearBtn.textContent = 'Clear (C)';

  const dealBtn = document.createElement('button');
  dealBtn.type = 'button';
  dealBtn.className = 'btn btn-gold btn-lg';
  dealBtn.textContent = 'DEAL (Enter)';

  actionBtns.append(rebetBtn, doubleBetBtn, clearBtn, dealBtn);
  controls.append(chipRack.el, actionBtns);

  // Live Road Bead Scoreboard
  const roadmap = document.createElement('div');
  roadmap.className = 'royal-roadmap';
  const roadLabel = document.createElement('span');
  roadLabel.className = 'royal-roadmap-label';
  roadLabel.textContent = 'LIVE ROAD:';
  const beads = document.createElement('div');
  beads.className = 'royal-beads';
  roadmap.append(roadLabel, beads);

  root.append(header, feltStage, controls, roadmap);
  container.appendChild(root);

  function totalStake() {
    return Object.values(bets).reduce((sum, v) => sum + v, 0);
  }

  function renderBets() {
    const stake = totalStake();
    stakePill.textContent = `Total Bet: ${formatPP(stake)}`;
    dealBtn.disabled = dealing || stake < game.minBet;
    rebetBtn.disabled = dealing || !lastBets;
    doubleBetBtn.disabled = dealing || stake <= 0;
    clearBtn.disabled = dealing || stake === 0;

    for (const sp of SPOTS) {
      const amt = bets[sp.id] || 0;
      const zone = spotChipContainers[sp.id];
      zone.textContent = '';
      if (amt > 0) {
        const discColor = chipColorForAmount(amt);
        const discCount = amt >= 5000 ? 5 : amt >= 1000 ? 4 : amt >= 500 ? 3 : amt >= 100 ? 2 : 1;
        const tower = document.createElement('div');
        tower.className = 'chip-tower';

        const stack = document.createElement('div');
        stack.className = 'disc-stack';
        for (let d = 0; d < discCount; d++) {
          const disc = document.createElement('div');
          disc.className = 'mini-disc';
          disc.style.bottom = `${d * 4}px`;
          disc.style.background = discColor;
          disc.style.borderColor = amt >= 5000 ? '#f5c542' : 'rgba(255,255,255,0.88)';
          stack.appendChild(disc);
        }

        const lbl = document.createElement('span');
        lbl.className = 'tower-label';
        lbl.textContent = formatCompact(amt);
        tower.append(stack, lbl);
        zone.appendChild(tower);
      }
    }
  }

  function placeChip(spotId) {
    if (dealing) return;
    const chipVal = chipRack.getValue();
    const nextTotal = totalStake() + chipVal;
    if (nextTotal > host.getBalance()) {
      host.toast('Insufficient active chips for that bet.', true);
      return;
    }
    if (nextTotal > game.maxBet) {
      host.toast(`Max table stake is ${formatPP(game.maxBet)}.`, true);
      return;
    }
    bets[spotId] = (bets[spotId] || 0) + chipVal;
    launchFlyingChip(chipRack.getActiveButton(), spotEls[spotId], chipVal, host.sound);
    renderBets();
  }

  function schedule(fn, ms) {
    const id = setTimeout(fn, ms);
    timers.push(id);
    return id;
  }

  async function dealHand() {
    if (dealing) return;
    const stake = totalStake();
    if (stake < game.minBet) {
      host.toast(`Place at least ${formatPP(game.minBet)} on the felt first.`, true);
      return;
    }
    if (stake > host.getBalance()) {
      host.toast('Not enough chips for your stacked bets.', true);
      return;
    }

    dealing = true;
    const roundBets = { ...bets };
    lastBets = { ...bets };
    dealBtn.textContent = 'DEALING...';
    renderBets();

    pCards.textContent = '';
    bCards.textContent = '';
    pScore.textContent = '0';
    bScore.textContent = '0';
    banner.classList.add('hidden');
    peelPrompt.classList.add('hidden');
    Object.values(spotEls).forEach((el) => el.classList.remove('win-glow'));

    try {
      // Request outcome while keeping balance update held until cards/peel finish for pure suspense
      const res = await host._apiFetch('/api/play/golden-baccarat/deal', {
        method: 'POST',
        body: { bets: roundBets },
      });

      shoePill.textContent = `Shoe: ${res.cardsLeft}`;
      if (res.reshuffled) host.toast('Fresh 8-deck shoe shuffled!');

      const interval = SPEED_MS[speedMode] || 600;
      const baseSteps = [
        { side: 'p', card: res.playerCards[0] },
        { side: 'b', card: res.bankerCards[0] },
        { side: 'p', card: res.playerCards[1] },
        { side: 'b', card: res.bankerCards[1] },
      ];

      let pSum = 0;
      let bSum = 0;
      baseSteps.forEach((step, idx) => {
        schedule(() => {
          host.sound?.playCardSound();
          if (step.side === 'p') {
            pCards.appendChild(createCardEl(step.card, { isThird: false }));
            pSum = (pSum + baccaratCardVal(step.card.rank)) % 10;
            pScore.textContent = String(pSum);
          } else {
            bCards.appendChild(createCardEl(step.card, { isThird: false }));
            bSum = (bSum + baccaratCardVal(step.card.rank)) % 10;
            bScore.textContent = String(bSum);
          }
        }, idx * interval);
      });

      const finalizeOutcome = () => {
        peelPrompt.classList.add('hidden');
        if (res.snapshot) host.applySnapshot(res.snapshot);
        spotEls[res.outcome]?.classList.add('win-glow');
        if (res.playerPair) spotEls.pPair?.classList.add('win-glow');
        if (res.bankerPair) spotEls.bPair?.classList.add('win-glow');

        const titleMap = { player: 'PLAYER WINS', banker: 'BANKER WINS', tie: 'TIE GAME' };
        bannerTitle.textContent = `${res.natural ? '★ NATURAL • ' : '★ '}${titleMap[res.outcome]} ★`;

        if (res.net > 0) {
          const buffTag = res.tierBuffApplied ? ` · ⚡ ${res.tierMultiplier}x BUFF` : '';
          bannerSub.style.color = '#22ff88';
          bannerSub.textContent = `JACKPOT! +${formatPP(res.net)} net (+${formatPP(res.payout)} return${buffTag})`;
          host.sound?.playWinFanfare();
          spawnWinConfetti(feltStage);
          host.toast(`Baccarat win! +${formatPP(res.payout)}${buffTag}`);
        } else if (res.net === 0) {
          bannerSub.style.color = '#fff0a8';
          bannerSub.textContent = 'Push — Bet Returned';
          host.sound?.playChipClack(false);
        } else {
          bannerSub.style.color = '#ff6b8b';
          bannerSub.textContent = `-${formatPP(Math.abs(res.net))}`;
        }

        banner.classList.remove('hidden');
        const bead = document.createElement('div');
        bead.className = `royal-bead ${res.outcome}`;
        bead.textContent = res.outcome[0].toUpperCase();
        beads.appendChild(bead);

        bets = {};
        dealing = false;
        dealBtn.textContent = 'DEAL (Enter)';
        renderBets();
      };

      const thirdTargets = [];
      if (res.playerCards[2]) thirdTargets.push({ side: 'p', card: res.playerCards[2], row: pCards, scoreEl: pScore });
      if (res.bankerCards[2]) thirdTargets.push({ side: 'b', card: res.bankerCards[2], row: bCards, scoreEl: bScore });

      if (thirdTargets.length === 0) {
        schedule(finalizeOutcome, baseSteps.length * interval + 200);
      } else {
        // Place backside 3rd card(s) smoothly, then await tap to flip-reveal!
        let remainingPeels = thirdTargets.length;
        thirdTargets.forEach((t, k) => {
          schedule(() => {
            host.sound?.playCardSound();
            const backEl = createCardEl({ hidden: true }, { isThird: true, dealAnim: true, backLabel: '' });
            backEl.classList.add('peel-card-back', 'my-peel-turn');
            const tapTag = document.createElement('span');
            tapTag.className = 'peel-tap-tag';
            tapTag.textContent = 'TAP';
            backEl.appendChild(tapTag);
            t.row.appendChild(backEl);

            if (k === thirdTargets.length - 1) {
              peelPrompt.classList.remove('hidden');
              peelPrompt.className = 'game-result-banner win';
              peelPrompt.textContent = '👆 Tap the glowing face-down 3rd card(s) to peel & reveal!';
            }

            let peeled = false;
            backEl.addEventListener('click', () => {
              if (peeled) return;
              peeled = true;
              host.sound?.playCardSound();
              const faceEl = createCardEl(t.card, { isThird: true, dealAnim: false });
              faceEl.classList.add('peel-flip-reveal');
              backEl.replaceWith(faceEl);
              if (t.side === 'p') {
                pSum = (pSum + baccaratCardVal(t.card.rank)) % 10;
                t.scoreEl.textContent = String(pSum);
              } else {
                bSum = (bSum + baccaratCardVal(t.card.rank)) % 10;
                t.scoreEl.textContent = String(bSum);
              }
              remainingPeels -= 1;
              if (remainingPeels === 0) {
                schedule(finalizeOutcome, 320);
              }
            });
          }, (baseSteps.length + k) * interval);
        });
      }
    } catch (err) {
      dealing = false;
      dealBtn.textContent = 'DEAL (Enter)';
      renderBets();
      host.toast(err.message, true);
    }
  }

  rebetBtn.addEventListener('click', () => {
    if (dealing || !lastBets) return;
    const needed = Object.values(lastBets).reduce((s, v) => s + v, 0);
    if (needed > host.getBalance()) {
      host.toast('Insufficient active chips to rebet.', true);
      return;
    }
    bets = { ...lastBets };
    host.sound?.playChipClack(true);
    renderBets();
  });

  doubleBetBtn.addEventListener('click', () => {
    if (dealing) return;
    const stake = totalStake();
    if (stake <= 0) return;
    const doubledTotal = stake * 2;
    if (doubledTotal > host.getBalance()) {
      host.toast('Insufficient active chips to double bet.', true);
      return;
    }
    if (doubledTotal > game.maxBet) {
      host.toast(`Doubled stake exceeds max bet (${formatPP(game.maxBet)}).`, true);
      return;
    }
    for (const k of Object.keys(bets)) bets[k] *= 2;
    host.sound?.playChipClack(true);
    renderBets();
  });

  clearBtn.addEventListener('click', () => {
    if (dealing) return;
    bets = {};
    host.sound?.playChipClack(false);
    renderBets();
  });

  dealBtn.addEventListener('click', dealHand);

  const onKeyDown = (e) => {
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.code === 'Enter' || e.code === 'Space') {
      if (!dealBtn.disabled) {
        e.preventDefault();
        dealHand();
      }
    } else if (e.key === 'r' || e.key === 'R') {
      rebetBtn.click();
    } else if (e.key === 'd' || e.key === 'D') {
      doubleBetBtn.click();
    } else if (e.key === 'c' || e.key === 'C') {
      clearBtn.click();
    } else if (['1', '2', '3', '4', '5', '6'].includes(e.key)) {
      chipRack.selectByIndex(parseInt(e.key, 10) - 1);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  renderBets();

  return () => {
    timers.forEach((id) => clearTimeout(id));
    window.removeEventListener('keydown', onKeyDown);
  };
}
