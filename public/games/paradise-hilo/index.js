import { createBetControls, createCardEl, formatPP, spawnWinConfetti } from '../shared/ui.js';

export function mount(container, host, game) {
  let round = null;
  let busy = false;

  const root = document.createElement('div');
  root.className = 'game-stage-inner';

  const header = document.createElement('div');
  header.className = 'game-stage-header';
  header.innerHTML = `<div><span class="eyebrow">DYNAMIC DECK ODDS · STREAK MULTIPLIER</span><h3>${game.name}</h3></div>`;
  const multPill = document.createElement('div');
  multPill.className = 'stage-status-pill tabular';
  multPill.textContent = '1.00x';
  header.appendChild(multPill);

  const felt = document.createElement('div');
  felt.className = 'royal-felt-stage';

  const centerStage = document.createElement('div');
  centerStage.className = 'hilo-center';
  const cardSlot = document.createElement('div');
  cardSlot.className = 'hilo-card-slot';
  const historyRibbon = document.createElement('div');
  historyRibbon.className = 'hilo-history';
  centerStage.append(cardSlot, historyRibbon);

  const choiceRow = document.createElement('div');
  choiceRow.className = 'hilo-choices';
  const higherBtn = document.createElement('button');
  higherBtn.type = 'button';
  higherBtn.className = 'btn btn-gold';
  higherBtn.textContent = '▲ Higher';

  const sameBtn = document.createElement('button');
  sameBtn.type = 'button';
  sameBtn.className = 'btn btn-outline';
  sameBtn.textContent = '= Same (11.5x)';

  const lowerBtn = document.createElement('button');
  lowerBtn.type = 'button';
  lowerBtn.className = 'btn btn-gold';
  lowerBtn.textContent = '▼ Lower';
  choiceRow.append(higherBtn, sameBtn, lowerBtn);

  felt.append(centerStage, choiceRow);

  const banner = document.createElement('div');
  banner.className = 'game-result-banner muted';
  banner.textContent = 'Start a hand, then predict whether the next card is Higher, Lower, or Same.';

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
  const startBtn = document.createElement('button');
  startBtn.type = 'button';
  startBtn.className = 'btn btn-gold';
  startBtn.textContent = 'Deal Card';
  const cashoutBtn = document.createElement('button');
  cashoutBtn.type = 'button';
  cashoutBtn.className = 'btn btn-outline';
  cashoutBtn.textContent = 'Cash Out';
  btns.append(startBtn, cashoutBtn);
  controls.append(betCtrl.el, btns);

  root.append(header, felt, banner, controls);
  container.appendChild(root);

  function render() {
    const active = Boolean(round && round.status === 'active');
    startBtn.disabled = busy || active;
    betCtrl.setDisabled(busy || active);
    cashoutBtn.disabled = busy || !active || round.history.length < 2;

    if (!round) {
      cardSlot.textContent = '';
      cardSlot.appendChild(createCardEl({ hidden: true }));
      higherBtn.disabled = true;
      lowerBtn.disabled = true;
      sameBtn.disabled = true;
      return;
    }

    cardSlot.textContent = '';
    const cardEl = createCardEl(round.currentCard, { dealAnim: true });
    cardEl.classList.add('flip-reveal');
    cardSlot.appendChild(cardEl);

    historyRibbon.textContent = '';
    round.history.slice(-8).forEach((c) => {
      const tag = document.createElement('span');
      tag.className = `hilo-mini-card${c.suit === '♥' || c.suit === '♦' ? ' red' : ''}`;
      tag.textContent = `${c.rank}${c.suit}`;
      historyRibbon.appendChild(tag);
    });

    multPill.textContent = `${round.multiplier.toFixed(2)}x`;
    higherBtn.disabled = busy || !active || !round.odds.higherMult;
    lowerBtn.disabled = busy || !active || !round.odds.lowerMult;
    sameBtn.disabled = busy || !active;

    higherBtn.textContent = round.odds.higherMult ? `▲ Higher (${round.odds.higherMult}x)` : '▲ Higher (—)';
    lowerBtn.textContent = round.odds.lowerMult ? `▼ Lower (${round.odds.lowerMult}x)` : '▼ Lower (—)';
    cashoutBtn.textContent =
      active && round.history.length >= 2
        ? `Cash Out (${formatPP(round.potentialPayout)})`
        : 'Cash Out';
  }

  startBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    startBtn.textContent = 'Dealing...';
    render();
    host.sound?.playCardSound();
    try {
      const res = await host.request('/api/play/paradise-hilo/start', {
        method: 'POST',
        body: { bet: betCtrl.getBet() },
      });
      round = res.round;
      banner.className = 'game-result-banner muted';
      banner.textContent = 'Predict Higher, Lower, or Same!';
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      startBtn.textContent = 'Deal Card';
      render();
    }
  });

  async function makeGuess(choice) {
    if (busy || !round || round.status !== 'active') return;
    busy = true;
    banner.className = 'game-result-banner muted';
    banner.textContent = 'Flipping next card...';
    render();
    host.sound?.playCardSound();
    try {
      const res = await host.request('/api/play/paradise-hilo/guess', {
        method: 'POST',
        body: { roundId: round.roundId, choice },
      });
      round = res.round;
      if (round.status === 'lost') {
        host.sound?.playCrashBoom();
        banner.className = 'game-result-banner loss';
        banner.textContent = `Missed! Card was ${round.currentCard.rank}${round.currentCard.suit}.`;
      } else {
        host.sound?.playGemChime(round.history.length);
        banner.className = 'game-result-banner win';
        banner.textContent = `Streak ${round.history.length - 1}! Current payout: ${formatPP(round.potentialPayout)}`;
      }
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      render();
    }
  }

  higherBtn.addEventListener('click', () => makeGuess('higher'));
  lowerBtn.addEventListener('click', () => makeGuess('lower'));
  sameBtn.addEventListener('click', () => makeGuess('same'));

  cashoutBtn.addEventListener('click', async () => {
    if (busy || !round || round.status !== 'active') return;
    busy = true;
    try {
      const res = await host.request('/api/play/paradise-hilo/cashout', {
        method: 'POST',
        body: { roundId: round.roundId },
      });
      round = res.round;
      banner.className = 'game-result-banner win';
      banner.textContent = `Cashed out at ${round.multiplier.toFixed(2)}x — Won ${formatPP(round.payout)}!`;
      host.sound?.playWinFanfare();
      spawnWinConfetti(felt);
      host.toast(`Hi-Lo cashout! +${formatPP(round.payout)}`);
    } catch (err) {
      host.toast(err.message, true);
    } finally {
      busy = false;
      render();
    }
  });

  render();
  return () => {};
}
