import { createBetControls, createCardEl, formatPP, spawnWinConfetti } from '../shared/ui.js';

export function mount(container, host, game) {
  let currentRound = null;
  let busy = false;
  let prevPlayerCount = 0;
  let prevDealerHidden = true;
  const timers = [];

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">6-DECK SHOE · ANIMATED DEAL &amp; HOLE FLIP</span><h3>${game.name}</h3></div>`;
  const statusPill = document.createElement('div');
  statusPill.className = 'stage-status-pill tabular';
  statusPill.textContent = 'Place a bet & Deal';
  header.appendChild(statusPill);

  const felt = document.createElement('div');
  felt.className = 'royal-felt-stage';

  const handsBox = document.createElement('div');
  handsBox.className = 'royal-hands-area';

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

  const playerArea = document.createElement('div');
  playerArea.className = 'royal-hand-box';
  const playerHdr = document.createElement('div');
  playerHdr.className = 'royal-hand-header';
  const playerScorePill = document.createElement('span');
  playerScorePill.className = 'royal-score-pill tabular';
  playerScorePill.textContent = '-';
  playerHdr.append('PLAYER ', playerScorePill);
  const playerCards = document.createElement('div');
  playerCards.className = 'royal-cards-row';
  playerArea.append(playerHdr, playerCards);

  const popBanner = document.createElement('div');
  popBanner.className = 'royal-banner hidden';
  const popTitle = document.createElement('h4');
  const popSub = document.createElement('p');
  popBanner.append(popTitle, popSub);

  handsBox.append(dealerArea, playerArea, popBanner);
  felt.appendChild(handsBox);

  const banner = document.createElement('div');
  banner.className = 'game-result-banner muted';
  banner.textContent = 'Dealer stands on all 17s. Natural Blackjack pays 3:2.';

  const actionsRow = document.createElement('div');
  actionsRow.className = 'game-controls-row';

  const betCtrl = createBetControls({
    minBet: game.minBet,
    maxBet: game.maxBet,
    initialBet: 100,
    host,
  });

  const btnGroup = document.createElement('div');
  btnGroup.className = 'btn-row';

  const dealBtn = document.createElement('button');
  dealBtn.type = 'button';
  dealBtn.className = 'btn btn-gold';
  dealBtn.textContent = 'Deal Hand';

  const hitBtn = document.createElement('button');
  hitBtn.type = 'button';
  hitBtn.className = 'btn btn-outline';
  hitBtn.textContent = 'Hit';

  const standBtn = document.createElement('button');
  standBtn.type = 'button';
  standBtn.className = 'btn btn-outline';
  standBtn.textContent = 'Stand';

  const doubleBtn = document.createElement('button');
  doubleBtn.type = 'button';
  doubleBtn.className = 'btn btn-ghost';
  doubleBtn.textContent = 'Double';

  btnGroup.append(dealBtn, hitBtn, standBtn, doubleBtn);
  actionsRow.append(betCtrl.el, btnGroup);
  root.append(header, felt, banner, actionsRow);
  container.appendChild(root);

  function renderButtons() {
    const inProgress = Boolean(currentRound && !currentRound.settled);
    dealBtn.disabled = busy || inProgress;
    betCtrl.setDisabled(busy || inProgress);
    hitBtn.disabled = busy || !inProgress;
    standBtn.disabled = busy || !inProgress;
    doubleBtn.disabled = busy || !inProgress || !currentRound.canDouble;
  }

  function renderCardsAnimated(animateInitial = false) {
    dealerCards.textContent = '';
    playerCards.textContent = '';

    if (!currentRound) {
      dealerScorePill.textContent = '-';
      playerScorePill.textContent = '-';
      popBanner.classList.add('hidden');
      renderButtons();
      return;
    }

    if (animateInitial) {
      popBanner.classList.add('hidden');
      const dealSeq = [
        { target: playerCards, card: currentRound.player[0] },
        { target: dealerCards, card: currentRound.dealer[0] },
        { target: playerCards, card: currentRound.player[1] },
        { target: dealerCards, card: currentRound.dealer[1] },
      ];
      dealSeq.forEach((step, idx) => {
        const t = setTimeout(() => {
          host.sound?.playCardSound();
          step.target.appendChild(createCardEl(step.card));
          if (idx === dealSeq.length - 1) {
            finalizeRoundRender();
          }
        }, idx * 210);
        timers.push(t);
      });
    } else {
      currentRound.dealer.forEach((c, idx) => {
        const shouldFlip = idx === 1 && prevDealerHidden && currentRound.settled;
        const el = createCardEl(c, { dealAnim: idx >= 2 || shouldFlip });
        if (shouldFlip) el.classList.add('flip-reveal');
        dealerCards.appendChild(el);
      });
      currentRound.player.forEach((c, idx) => {
        const el = createCardEl(c, { dealAnim: idx >= prevPlayerCount });
        playerCards.appendChild(el);
      });
      finalizeRoundRender();
    }

    prevPlayerCount = currentRound.player.length;
    prevDealerHidden = !currentRound.settled;
  }

  function finalizeRoundRender() {
    dealerScorePill.textContent = `${currentRound.dealerScore.total}${currentRound.settled ? '' : '+'}`;
    playerScorePill.textContent = `${currentRound.playerScore.total}${currentRound.playerScore.isSoft ? 's' : ''}`;
    renderButtons();

    if (currentRound.settled) {
      const outcomeMap = {
        blackjack: { title: '★ BLACKJACK! ★', sub: `+${formatPP(currentRound.payout)}`, cls: 'win' },
        win: { title: '★ YOU WIN! ★', sub: `+${formatPP(currentRound.payout)}`, cls: 'win' },
        push: { title: 'PUSH', sub: `Returned ${formatPP(currentRound.payout)}`, cls: 'muted' },
        bust: { title: 'BUST', sub: 'Over 21', cls: 'loss' },
        dealer_blackjack: { title: 'DEALER BLACKJACK', sub: 'House wins', cls: 'loss' },
        lose: { title: 'DEALER WINS', sub: 'Better luck next hand', cls: 'loss' },
      };
      const info = outcomeMap[currentRound.outcome] || { title: 'SETTLED', sub: '', cls: 'muted' };

      popTitle.textContent = info.title;
      popSub.textContent = info.sub;
      popSub.style.color = info.cls === 'win' ? '#22ff88' : info.cls === 'loss' ? '#ff6b8b' : '#fff0a8';
      popBanner.classList.remove('hidden');

      statusPill.textContent = `${info.title} ${info.sub}`;
      banner.className = `game-result-banner ${info.cls}`;
      banner.textContent = `${info.title} — ${info.sub}`;

      if (currentRound.payout > currentRound.bet) {
        host.sound?.playWinFanfare();
        spawnWinConfetti(felt);
        host.toast(`Blackjack win! +${formatPP(currentRound.payout)}`);
      }
    } else {
      popBanner.classList.add('hidden');
      statusPill.textContent = `Active Bet: ${formatPP(currentRound.bet)}`;
      banner.className = 'game-result-banner muted';
      banner.textContent = 'Choose Hit, Stand, or Double Down.';
    }
  }

  async function startHand() {
    if (busy) return;
    const bet = betCtrl.getBet();
    busy = true;
    prevPlayerCount = 0;
    prevDealerHidden = true;
    renderButtons();
    try {
      const res = await host.request('/api/play/royal-blackjack/start', {
        method: 'POST',
        body: { bet },
      });
      currentRound = res.round;
      renderCardsAnimated(true);
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      renderButtons();
    }
  }

  async function takeAction(action) {
    if (busy || !currentRound || currentRound.settled) return;
    busy = true;
    renderButtons();
    try {
      host.sound?.playCardSound();
      const res = await host.request('/api/play/royal-blackjack/action', {
        method: 'POST',
        body: { roundId: currentRound.roundId, action },
      });
      currentRound = res.round;
      renderCardsAnimated(false);
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      renderButtons();
    }
  }

  dealBtn.addEventListener('click', startHand);
  hitBtn.addEventListener('click', () => takeAction('hit'));
  standBtn.addEventListener('click', () => takeAction('stand'));
  doubleBtn.addEventListener('click', () => takeAction('double'));

  renderCardsAnimated(false);
  return () => timers.forEach((t) => clearTimeout(t));
}
