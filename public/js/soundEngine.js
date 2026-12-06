/**
 * Vegas Paradise — Multi-Track Casino Music & Foley Audio Engine
 *
 * 5 selectable procedural casino soundtracks + tactile Web Audio foley.
 */

export const MUSIC_TRACKS = Object.freeze([
  {
    id: 'velvet-jazz',
    name: 'Velvet Jazz Lounge',
    tempoLabel: '96 BPM · Late-Night Rhodes',
    stepMs: 312,
  },
  {
    id: 'strip-synth',
    name: 'Strip Neon Synthwave',
    tempoLabel: '114 BPM · Retro Vegas Arp',
    stepMs: 263,
  },
  {
    id: 'monte-carlo',
    name: 'Monte Carlo Bossa',
    tempoLabel: '108 BPM · Riviera Swing',
    stepMs: 278,
  },
  {
    id: 'midnight-lofi',
    name: 'Midnight Lo-Fi Chill',
    tempoLabel: '78 BPM · Velvet Study',
    stepMs: 384,
  },
  {
    id: 'vip-house',
    name: 'VIP Champagne House',
    tempoLabel: '122 BPM · Penthouse Groove',
    stepMs: 245,
  },
]);

const JAZZ_BARS = [
  { bass: [73.42, 110.0], chord: [293.66, 349.23, 440.0, 523.25, 659.25] },
  { bass: [98.0, 146.83], chord: [246.94, 349.23, 440.0, 493.88, 659.25] },
  { bass: [65.41, 98.0], chord: [261.63, 329.63, 392.0, 493.88, 587.33] },
  { bass: [110.0, 82.41], chord: [220.0, 392.0, 554.37, 698.46] },
];

const SYNTH_BARS = [
  { bass: 55.0, arp: [220.0, 261.63, 329.63, 392.0], pad: [220.0, 329.63, 440.0] },
  { bass: 43.65, arp: [174.61, 220.0, 261.63, 349.23], pad: [174.61, 261.63, 349.23] },
  { bass: 65.41, arp: [261.63, 329.63, 392.0, 493.88], pad: [261.63, 392.0, 493.88] },
  { bass: 49.0, arp: [196.0, 246.94, 293.66, 392.0], pad: [196.0, 293.66, 392.0] },
];

const BOSSA_BARS = [
  { bass: [65.41, 98.0], chord: [261.63, 329.63, 392.0, 493.88] },
  { bass: [73.42, 110.0], chord: [293.66, 349.23, 440.0, 523.25] },
  { bass: [98.0, 73.42], chord: [246.94, 349.23, 440.0, 587.33] },
  { bass: [65.41, 82.41], chord: [261.63, 329.63, 440.0, 523.25] },
];

const HOUSE_BARS = [
  { bass: 65.41, chord: [261.63, 311.13, 392.0, 466.16] },
  { bass: 58.27, chord: [233.08, 293.66, 349.23, 440.0] },
  { bass: 51.91, chord: [207.65, 261.63, 311.13, 392.0] },
  { bass: 58.27, chord: [233.08, 277.18, 349.23, 415.3] },
];

class CasinoSoundEngine {
  constructor() {
    this.ctx = null;
    this.sfxEnabled = localStorage.getItem('vp_sfx') !== 'off';
    this.musicEnabled = localStorage.getItem('vp_music') !== 'off';
    const savedTrack = localStorage.getItem('vp_track');
    this.trackId = MUSIC_TRACKS.some((t) => t.id === savedTrack) ? savedTrack : MUSIC_TRACKS[0].id;
    this.musicPlaying = false;
    this.musicBus = null;
    this.delayNode = null;
    this.stepTimer = null;
    this.barIndex = 0;
    this.beatIndex = 0;
    this.listeners = new Set();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of this.listeners) fn(this);
  }

  _ensureCtx() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = this.musicEnabled ? 0.22 : 0;

      this.delayNode = this.ctx.createDelay(0.5);
      this.delayNode.delayTime.value = 0.28;
      const fb = this.ctx.createGain();
      fb.gain.value = 0.25;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1800;

      this.musicBus.connect(this.ctx.destination);
      this.musicBus.connect(this.delayNode);
      this.delayNode.connect(lp);
      lp.connect(fb);
      fb.connect(this.delayNode);
      lp.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlockFromGesture() {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    if (this.musicEnabled && !this.musicPlaying) {
      this.startMusic();
    }
  }

  setTrack(trackId) {
    if (!MUSIC_TRACKS.some((t) => t.id === trackId)) return;
    this.trackId = trackId;
    localStorage.setItem('vp_track', trackId);
    this.barIndex = 0;
    this.beatIndex = 0;
    if (this.musicPlaying) {
      this.stopMusic();
      this.startMusic();
    } else if (this.musicEnabled) {
      this.startMusic();
    }
    this._notify();
  }

  toggleMusic() {
    this.musicEnabled = !this.musicEnabled;
    localStorage.setItem('vp_music', this.musicEnabled ? 'on' : 'off');
    const ctx = this._ensureCtx();
    if (ctx && this.musicBus) {
      this.musicBus.gain.setTargetAtTime(this.musicEnabled ? 0.22 : 0, ctx.currentTime, 0.08);
    }
    if (this.musicEnabled && !this.musicPlaying) {
      this.startMusic();
    }
    this._notify();
    return this.musicEnabled;
  }

  toggleSfx() {
    this.sfxEnabled = !this.sfxEnabled;
    localStorage.setItem('vp_sfx', this.sfxEnabled ? 'on' : 'off');
    this._notify();
    return this.sfxEnabled;
  }

  startMusic() {
    if (this.musicPlaying) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const track = MUSIC_TRACKS.find((t) => t.id === this.trackId) || MUSIC_TRACKS[0];
    this.musicPlaying = true;

    const tick = () => {
      if (!this.musicPlaying) return;
      if (this.musicEnabled && this.ctx.state === 'running') {
        this._scheduleTrackStep(this.ctx.currentTime, this.barIndex, this.beatIndex);
      }
      this.beatIndex = (this.beatIndex + 1) % 8;
      if (this.beatIndex === 0) {
        this.barIndex = (this.barIndex + 1) % 4;
      }
    };

    tick();
    this.stepTimer = setInterval(tick, track.stepMs);
    this._notify();
  }

  stopMusic() {
    this.musicPlaying = false;
    if (this.stepTimer) {
      clearInterval(this.stepTimer);
      this.stepTimer = null;
    }
    this._notify();
  }

  _noiseBurst(now, dur, cutoff, isHighpass, gainAmt) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.22));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filt = ctx.createBiquadFilter();
    filt.type = isHighpass ? 'highpass' : 'bandpass';
    filt.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainAmt, now);
    src.connect(filt).connect(g).connect(this.musicBus);
    src.start(now);
  }

  _scheduleTrackStep(now, barIdx, stepIdx) {
    const ctx = this.ctx;

    if (this.trackId === 'velvet-jazz') {
      const bar = JAZZ_BARS[barIdx];
      if (stepIdx === 0 || stepIdx === 3) {
        const dur = stepIdx === 0 ? 1.1 : 0.72;
        bar.chord.forEach((f, i) => this._rhodesNote(now + i * 0.016, f, dur, stepIdx === 0 ? 0.052 : 0.034));
      }
      if (stepIdx % 2 === 0) {
        this._bassNote(now, stepIdx >= 4 ? bar.bass[1] : bar.bass[0], 0.44, 0.17);
      }
      const hatT = stepIdx % 2 === 1 ? now + 0.045 : now;
      this._noiseBurst(hatT, 0.04, 5400, true, stepIdx === 2 || stepIdx === 6 ? 0.045 : 0.024);
      return;
    }

    if (this.trackId === 'strip-synth') {
      const bar = SYNTH_BARS[barIdx];
      // Pulsing 8th-note synth bass
      this._synthBass(now, bar.bass * (stepIdx % 2 === 1 ? 2 : 1), 0.2, 0.15);
      // Sparkling arpeggio
      const arpFreq = bar.arp[stepIdx % bar.arp.length];
      this._synthPluck(now, arpFreq * 2, 0.22, 0.06);
      // Warm analog pad on beat 0
      if (stepIdx === 0) {
        bar.pad.forEach((f) => this._rhodesNote(now, f, 1.8, 0.036));
      }
      if (stepIdx % 4 === 0) this._softKick(now, 0.18);
      if (stepIdx === 2 || stepIdx === 6) this._noiseBurst(now, 0.08, 1800, false, 0.055);
      return;
    }

    if (this.trackId === 'monte-carlo') {
      const bar = BOSSA_BARS[barIdx];
      // Clave bossa comping pattern: steps 0, 3, 6
      if (stepIdx === 0 || stepIdx === 3 || stepIdx === 6) {
        bar.chord.forEach((f, i) => this._rhodesNote(now + i * 0.012, f, 0.45, 0.045));
      }
      if (stepIdx === 0 || stepIdx === 3 || stepIdx === 4 || stepIdx === 7) {
        this._bassNote(now, stepIdx >= 4 ? bar.bass[1] : bar.bass[0], 0.36, 0.16);
      }
      this._noiseBurst(now, 0.032, 6800, true, stepIdx % 2 === 0 ? 0.025 : 0.04);
      return;
    }

    if (this.trackId === 'midnight-lofi') {
      const bar = JAZZ_BARS[barIdx];
      if (stepIdx === 0 || stepIdx === 5) {
        bar.chord.slice(0, 4).forEach((f, i) => this._rhodesNote(now + i * 0.025, f * 0.5, 1.35, 0.05));
      }
      if (stepIdx === 0 || stepIdx === 4) {
        this._bassNote(now, bar.bass[0], 0.7, 0.18);
      }
      if (stepIdx === 0 || stepIdx === 5) this._softKick(now, 0.15);
      if (stepIdx === 2 || stepIdx === 6) this._noiseBurst(now, 0.07, 2200, false, 0.04);
      return;
    }

    // vip-house (122 BPM)
    const bar = HOUSE_BARS[barIdx];
    if (stepIdx % 2 === 0) this._softKick(now, 0.22);
    if (stepIdx % 2 === 1) this._noiseBurst(now, 0.06, 6200, true, 0.048);
    if (stepIdx === 0 || stepIdx === 3 || stepIdx === 6) {
      bar.chord.forEach((f) => this._synthPluck(now, f, 0.28, 0.045));
    }
    this._synthBass(now, stepIdx % 2 === 1 ? bar.bass * 2 : bar.bass, 0.18, 0.13);
  }

  _rhodesNote(now, freq, dur, vol) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400, now);
    lp.frequency.exponentialRampToValueAtTime(500, now + dur);
    osc.type = 'sine';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.0008, now + dur);
    osc.connect(lp).connect(g).connect(this.musicBus);
    osc.start(now);
    osc.stop(now + dur + 0.03);
  }

  _bassNote(now, freq, dur, vol) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 320;
    osc.type = 'triangle';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(lp).connect(g).connect(this.musicBus);
    osc.start(now);
    osc.stop(now + dur + 0.03);
  }

  _synthBass(now, freq, dur, vol) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(680, now);
    lp.frequency.exponentialRampToValueAtTime(190, now + dur);
    osc.type = 'sawtooth';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(lp).connect(g).connect(this.musicBus);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  _synthPluck(now, freq, dur, vol) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2600, now);
    lp.frequency.exponentialRampToValueAtTime(520, now + dur);
    osc.type = 'triangle';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(lp).connect(g).connect(this.musicBus);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  _softKick(now, vol) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g).connect(this.musicBus);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  // -------------------------------------------------------------------------
  // Casino Foley SFX
  // -------------------------------------------------------------------------
  playChipClack(heavy = false) {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const pitchShift = 0.94 + Math.random() * 0.12;

    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.025), ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / 140);
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3400 * pitchShift;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(heavy ? 0.32 : 0.22, now);
    noise.connect(bp).connect(ng).connect(ctx.destination);
    noise.start(now);

    const freqs = heavy ? [2200, 3400, 5100] : [2850, 4450];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f * pitchShift, now + idx * 0.018);
      g.gain.setValueAtTime(heavy ? 0.14 : 0.09, now + idx * 0.018);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.018 + (heavy ? 0.09 : 0.055));
      osc.connect(g).connect(ctx.destination);
      osc.start(now + idx * 0.018);
      osc.stop(now + idx * 0.018 + 0.1);
    });
  }

  playCardSound() {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.085), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / 620);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32, now);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(now);
  }

  playSlotTick() {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(420 + Math.random() * 140, now);
    g.gain.setValueAtTime(0.032, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.03);
  }

  playReelStop(col = 0) {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(175 + col * 38, now);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.1);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  playRouletteTick(intensity = 1) {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1500 + intensity * 450, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.026);
    g.gain.setValueAtTime(0.08 * Math.max(0.35, intensity), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.035);
  }

  playDiceClatter() {
    if (!this.sfxEnabled) return;
    [0, 55, 115, 195].forEach((delay, idx) => {
      setTimeout(() => this.playChipClack(idx === 3), delay);
    });
  }

  playGemChime(step = 0) {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33 * Math.pow(1.06, step), now);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  playPlinkoPeg(row = 0) {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(720 + row * 45, now);
    g.gain.setValueAtTime(0.055, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  playCrashBoom() {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.36);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.4);
  }

  playWinFanfare() {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    for (let i = 0; i < 6; i++) setTimeout(() => this.playChipClack(i === 5), i * 65);
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.075);
      g.gain.setValueAtTime(0.1, now + i * 0.075);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.075 + 0.42);
      osc.connect(g).connect(ctx.destination);
      osc.start(now + i * 0.075);
      osc.stop(now + i * 0.075 + 0.45);
    });
  }
}

export const soundEngine = new CasinoSoundEngine();
