import {
  createCardEl,
  createChipRack,
  formatCompact,
  formatPP,
  launchFlyingChip,
  spawnWinConfetti,
} from '../shared/ui.js';

function chipColorForAmount(amt) {
  if (amt >= 5000) return '#18181b';
  if (amt >= 1000) return '#d97706';
  if (amt >= 500) return '#9333ea';
  if (amt >= 100) return '#16a34a';
  if (amt >= 50) return '#dc2626';
  return '#2563eb';
}

function createCoinTowerEl(amount) {
  const discColor = chipColorForAmount(amount);
  const discCount = amount >= 5000 ? 5 : amount >= 1000 ? 4 : amount >= 500 ? 3 : amount >= 100 ? 2 : 1;

  const tower = document.createElement('div');
  tower.className = 'chip-tower';

  const stack = document.createElement('div');
  stack.className = 'disc-stack';
  for (let d = 0; d < discCount; d++) {
    const disc = document.createElement('div');
    disc.className = 'mini-disc';
    disc.style.bottom = `${d * 4}px`;
    disc.style.background = discColor;
    disc.style.borderColor = amount >= 5000 ? '#f5c542' : 'rgba(255, 255, 255, 0.88)';
    stack.appendChild(disc);
  }

  const lbl = document.createElement('span');
  lbl.className = 'tower-label';
  lbl.textContent = formatCompact(amount);

  tower.append(stack, lbl);
  return tower;
}

export function mount(container, host, game) {
  let betAmount = 100;
  let lastBet = 100;
  let currentRound = null;
  let busy = false;
  let animating = false;
  let dealEpoch = 0;
  let timers = [];

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">6-DECK SHOE · SMOOTH CO-OP STYLE DEAL</span><h3>${game.name}</h3></div>`;
  const statusPill = document.createElement('div');
  statusPill.className = 'stage-status-pill tabular';
  statusPill.textContent = 'Stake: 100 PP';
  header.appendChild(statusPill);

  const felt = document.createElement('div');
  felt.className = 'royal-felt-stage';

  // Dealer Row
  const dealerArea = document.createElement('div');
  dealerArea.className = 'royal-hand-box';
  const dealerHdr = document.createElement('div');
  dealerHdr.className = 'royal-hand-header';
  const dealerScorePill = document.createElement('span');
  dealerScorePill.className = 'royal-score-pill tabular';
  dealerScorePill.textContent = '-';
  dealerHdr.append('DEALER ', dealerScorePill);
  const dealerCards = document.createElement('div');
  dealerCards.className = 'royal-cards-row';
  dealerArea.append(dealerHdr, dealerCards);

  // Clean Result Strip between Dealer & Player (never covers cards!)
  const resultStrip = document.createElement('div');
  resultStrip.className = 'game-result-banner muted bj-result-strip';
  resultStrip.textContent = 'Stack 3D coins on your Betting Circle and click DEAL!';

  // Player Row + Interactive 3D Coin Circle
  const playerArea = document.createElement('div');
  playerArea.className = 'royal-hand-box';
  const playerHdr = document.createElement('div');
  playerHdr.className = 'royal-hand-header';
  const playerScorePill = document.createElement('span');
  playerScorePill.className = 'royal-score-pill tabular';
  playerScorePill.textContent = '-';
  playerHdr.append('YOUR HAND ', playerScorePill);
  const playerCards = document.createElement('div');
  playerCards.className = 'royal-cards-row';

  const betCircle = document.createElement('div');
  betCircle.className = 'bj-coin-circle clickable';
  const circleCoins = document.createElement('div');
  circleCoins.className = 'royal-spot-chips';
  const circleHint = document.createElement('span');
  circleHint.className = 'bj-circle-hint';
  circleHint.textContent = 'Tap to +coin';
  betCircle.append(circleCoins, circleHint);

  playerArea.append(playerHdr, playerCards, betCircle);
  felt.append(dealerArea, resultStrip, playerArea);

  // Co-op Controls Rack
  const controls = document.createElement('div');
  controls.className = 'royal-controls';

  const chipRack = createChipRack({ initialVal: 100, soundEngine: host.sound });

  const betBtns = document.createElement('div');
  betBtns.className = 'btn-row';
  const rebetBtn = document.createElement('button');
  rebetBtn.type = 'button';
  rebetBtn.className = 'btn btn-outline';
  rebetBtn.textContent = 'Rebet (R)';
  const dblBetBtn = document.createElement('button');
  dblBetBtn.type = 'button';
  dblBetBtn.className = 'btn btn-outline';
  dblBetBtn.textContent = '2× Double (D)';
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn btn-ghost';
  clearBtn.textContent = 'Clear (C)';
  const dealBtn = document.createElement('button');
  dealBtn.type = 'button';
  dealBtn.className = 'btn btn-gold btn-lg';
  dealBtn.textContent = 'DEAL (Enter)';
  betBtns.append(rebetBtn, dblBetBtn, clearBtn, dealBtn);

  const playBtns = document.createElement('div');
  playBtns.className = 'btn-row hidden';
  const hitBtn = document.createElement('button');
  hitBtn.type = 'button';
  hitBtn.className = 'btn btn-gold btn-lg';
  hitBtn.textContent = 'Hit';
  const standBtn = document.createElement('button');
  standBtn.type = 'button';
  standBtn.className = 'btn btn-outline btn-lg';
  standBtn.textContent = 'Stand';
  const doubleDownBtn = document.createElement('button');
  doubleDownBtn.type = 'button';
  doubleDownBtn.className = 'btn btn-ghost';
  doubleDownBtn.textContent = 'Double Down';
  playBtns.append(hitBtn, standBtn, doubleDownBtn);

  controls.append(chipRack.el, betBtns, playBtns);
  root.append(header, felt, controls);
  container.appendChild(root);

  function clearTimers() {
    dealEpoch += 1;
    timers.forEach((t) => clearTimeout(t));
    timers = [];
  }

  function renderCircleAndControls() {
    const inProgress = Boolean(currentRound && !currentRound.settled);
    const displayBet = inProgress ? currentRound.bet : betAmount;

    circleCoins.textContent = '';
    if (displayBet > 0) {
      circleCoins.appendChild(createCoinTowerEl(displayBet));
      circleHint.textContent = inProgress ? 'Active Bet' : 'Tap to +coin';
    } else {
      circleHint.textContent = 'TAP TO BET';
    }
    betCircle.classList.toggle('clickable', !inProgress && !busy && !animating);

    statusPill.textContent = inProgress
      ? `Active Bet: ${formatPP(currentRound.bet)}`
      : `Stake: ${formatPP(betAmount)}`;

    chipRack.el.classList.toggle('hidden', inProgress);
    betBtns.classList.toggle('hidden', inProgress);
    playBtns.classList.toggle('hidden', !inProgress);

    if (!inProgress) {
      dealBtn.disabled = busy || animating || betAmount < game.minBet;
      dblBetBtn.disabled = busy || animating || betAmount <= 0;
      clearBtn.disabled = busy || animating || betAmount === 0;
      rebetBtn.disabled = busy || animating || !lastBet;
    } else {
      hitBtn.disabled = busy || animating;
      standBtn.disabled = busy || animating;
      doubleDownBtn.disabled = busy || animating || !currentRound.canDouble;
    }
  }

  function showOutcome() {
    if (!currentRound) return;
    dealerScorePill.textContent = `${currentRound.dealerScore.total}${currentRound.settled ? '' : '+'}`;
    playerScorePill.textContent = `${currentRound.playerScore.total}${currentRound.playerScore.isSoft ? 's' : ''}`;

    if (currentRound.settled) {
      const outcomeMap = {
        blackjack: { title: '★ BLACKJACK! ★', sub: `+${formatPP(currentRound.payout)}`, cls: 'win' },
        win: { title: '★ YOU WIN! ★', sub: `+${formatPP(currentRound.payout)}`, cls: 'win' },
        push: { title: 'PUSH', sub: `Returned ${formatPP(currentRound.payout)}`, cls: 'muted' },
        bust: { title: 'BUST', sub: 'Over 21', cls: 'loss' },
        dealer_blackjack: { title: 'DEALER BLACKJACK', sub: 'House wins', cls: 'loss' },
        lose: { title: 'DEALER WINS', sub: 'Place new chips to deal again', cls: 'loss' },
      };
      const info = outcomeMap[currentRound.outcome] || { title: 'SETTLED', sub: '', cls: 'muted' };
      const buffTag = currentRound.tierBuffApplied ? ` · ⚡ ${currentRound.tierMultiplier}x BUFF` : '';
      resultStrip.className = `game-result-banner bj-result-strip ${info.cls}`;
      resultStrip.textContent = `${info.title} — ${info.sub}${buffTag}`;

      if (currentRound.payout > currentRound.bet) {
        host.sound?.playWinFanfare();
        spawnWinConfetti(felt);
        host.toast(`Blackjack win! +${formatPP(currentRound.payout)}${buffTag}`);
      }
    } else {
      resultStrip.className = 'game-result-banner bj-result-strip muted';
      resultStrip.textContent = 'Your Move — Choose Hit, Stand, or Double Down.';
    }
    renderCircleAndControls();
  }

  async function startHand() {
    if (busy || animating) return;
    if (betAmount < game.minBet || betAmount > game.maxBet) {
      host.toast(`Bet must be ${formatPP(game.minBet)}–${formatPP(game.maxBet)}`, true);
      return;
    }
    if (betAmount > host.getBalance()) {
      host.toast('Insufficient active chips for that bet.', true);
      return;
    }

    clearTimers();
    const myEpoch = dealEpoch;
    busy = true;
    animating = true;
    lastBet = betAmount;
    dealBtn.textContent = 'DEALING...';
    resultStrip.className = 'game-result-banner bj-result-strip muted';
    resultStrip.textContent = 'Dealing cards...';
    dealerCards.textContent = '';
    playerCards.textContent = '';
    dealerScorePill.textContent = '-';
    playerScorePill.textContent = '-';
    renderCircleAndControls();

    try {
      const res = await host.request('/api/play/royal-blackjack/start', {
        method: 'POST',
        body: { bet: betAmount },
      });
      if (myEpoch !== dealEpoch) return;
      currentRound = res.round;

      const seq = [
        { target: playerCards, card: currentRound.player[0] },
        { target: dealerCards, card: currentRound.dealer[0] },
        { target: playerCards, card: currentRound.player[1] },
        { target: dealerCards, card: currentRound.dealer[1] },
      ];
      seq.forEach((step, idx) => {
        const t = setTimeout(() => {
          if (myEpoch !== dealEpoch) return;
          host.sound?.playCardSound();
          step.target.appendChild(createCardEl(step.card, { dealAnim: true }));
          if (idx === seq.length - 1) {
            animating = false;
            dealBtn.textContent = 'DEAL (Enter)';
            showOutcome();
          }
        }, idx * 140);
        timers.push(t);
      });
    } catch (err) {
      animating = false;
      dealBtn.textContent = 'DEAL (Enter)';
      host.toast(err.message, true);
    } finally {
      busy = false;
      renderCircleAndControls();
    }
  }

  async function takeAction(action) {
    if (busy || animating || !currentRound || currentRound.settled) return;
    const prevPlayerLen = currentRound.player.length;
    const prevDealerWasHidden = !currentRound.settled;
    const myEpoch = dealEpoch;

    busy = true;
    renderCircleAndControls();
    try {
      const res = await host.request('/api/play/royal-blackjack/action', {
        method: 'POST',
        body: { roundId: currentRound.roundId, action },
      });
      if (myEpoch !== dealEpoch) return;
      currentRound = res.round;

      // Render player's cards (animate only newly added hit/double card)
      playerCards.textContent = '';
      currentRound.player.forEach((c, idx) => {
        const isNew = idx >= prevPlayerLen;
        if (isNew) host.sound?.playCardSound();
        playerCards.appendChild(createCardEl(c, { dealAnim: isNew }));
      });

      if (currentRound.settled && currentRound.dealer.length >= 2) {
        animating = true;
        dealerCards.textContent = '';
        dealerCards.appendChild(createCardEl(currentRound.dealer[0], { dealAnim: false }));
        const hole = createCardEl(currentRound.dealer[1], { dealAnim: false });
        if (prevDealerWasHidden) hole.classList.add('flip-reveal');
        dealerCards.appendChild(hole);
        host.sound?.playCardSound();

        const extraDealer = currentRound.dealer.slice(2);
        if (extraDealer.length === 0) {
          const t = setTimeout(() => {
            if (myEpoch !== dealEpoch) return;
            animating = false;
            showOutcome();
          }, 260);
          timers.push(t);
        } else {
          extraDealer.forEach((dc, idx) => {
            const t = setTimeout(() => {
              if (myEpoch !== dealEpoch) return;
              host.sound?.playCardSound();
              dealerCards.appendChild(createCardEl(dc, { dealAnim: true }));
              if (idx === extraDealer.length - 1) {
                animating = false;
                showOutcome();
              }
            }, (idx + 1) * 240);
            timers.push(t);
          });
        }
      } else {
        showOutcome();
      }
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      renderCircleAndControls();
    }
  }

  betCircle.addEventListener('click', () => {
    if (busy || animating || (currentRound && !currentRound.settled)) return;
    const chipVal = chipRack.getValue();
    if (betAmount + chipVal > host.getBalance()) {
      host.toast('Insufficient active chips for that coin.', true);
      return;
    }
    if (betAmount + chipVal > game.maxBet) {
      host.toast(`Max bet is ${formatPP(game.maxBet)}.`, true);
      return;
    }
    betAmount += chipVal;
    launchFlyingChip(chipRack.getActiveButton(), betCircle, chipVal, host.sound);
    renderCircleAndControls();
  });

  rebetBtn.addEventListener('click', () => {
    if (busy || animating || (currentRound && !currentRound.settled) || !lastBet) return;
    if (lastBet > host.getBalance()) {
      host.toast('Insufficient active chips to rebet.', true);
      return;
    }
    betAmount = lastBet;
    host.sound?.playChipClack(true);
    renderCircleAndControls();
  });

  dblBetBtn.addEventListener('click', () => {
    if (busy || animating || (currentRound && !currentRound.settled) || betAmount <= 0) return;
    if (betAmount * 2 > host.getBalance()) {
      host.toast('Insufficient active chips to double.', true);
      return;
    }
    if (betAmount * 2 > game.maxBet) {
      host.toast(`Max bet is ${formatPP(game.maxBet)}.`, true);
      return;
    }
    betAmount *= 2;
    host.sound?.playChipClack(true);
    renderCircleAndControls();
  });

  clearBtn.addEventListener('click', () => {
    if (busy || animating || (currentRound && !currentRound.settled)) return;
    betAmount = 0;
    host.sound?.playChipClack(false);
    renderCircleAndControls();
  });

  dealBtn.addEventListener('click', startHand);
  hitBtn.addEventListener('click', () => takeAction('hit'));
  standBtn.addEventListener('click', () => takeAction('stand'));
  doubleDownBtn.addEventListener('click', () => takeAction('double'));

  const onKeyDown = (e) => {
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    const inProgress = Boolean(currentRound && !currentRound.settled);
    if (!inProgress) {
      if (e.code === 'Enter') {
        if (!dealBtn.disabled) {
          e.preventDefault();
          startHand();
        }
      } else if (e.key === 'r' || e.key === 'R') {
        rebetBtn.click();
      } else if (e.key === 'd' || e.key === 'D') {
        dblBetBtn.click();
      } else if (e.key === 'c' || e.key === 'C') {
        clearBtn.click();
      } else if (['1', '2', '3', '4', '5', '6'].includes(e.key)) {
        chipRack.selectByIndex(parseInt(e.key, 10) - 1);
      }
    }
  };
  window.addEventListener('keydown', onKeyDown);

  renderCircleAndControls();
  return () => {
    clearTimers();
    window.removeEventListener('keydown', onKeyDown);
  };
}
