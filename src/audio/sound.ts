/**
 * Suoni del gioco, tutti sintetizzati con Web Audio (nessun file audio):
 * motore del motocarro, stridio delle gomme, urti, clacson e jingle delle missioni.
 * L'AudioContext nasce al primo gesto dell'utente (regola dei browser sull'autoplay).
 */
const MUTE_KEY = "terrasini-drive:muted";

type Jingle = "new" | "picked" | "delivered" | "failed" | "poi";

const JINGLES: Record<Jingle, { notes: number[]; step: number; type: OscillatorType; gain: number }> = {
  new: { notes: [784, 988], step: 0.09, type: "sine", gain: 0.12 },
  picked: { notes: [659, 880], step: 0.1, type: "triangle", gain: 0.16 },
  delivered: { notes: [523, 659, 784, 1047], step: 0.11, type: "triangle", gain: 0.17 },
  failed: { notes: [392, 330, 262], step: 0.17, type: "triangle", gain: 0.15 },
  poi: { notes: [1047, 1319, 1568], step: 0.07, type: "sine", gain: 0.1 },
};

export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engine: { a: OscillatorNode; b: OscillatorNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private skid: { filter: BiquadFilterNode; gain: GainNode } | null = null;
  private horn: { oscs: OscillatorNode[]; gain: GainNode; minEnd: number } | null = null;
  private lastImpact = 0;
  private load = 0;
  muted: boolean;

  constructor() {
    let m = false;
    try { m = localStorage.getItem(MUTE_KEY) === "1"; } catch { /* niente */ }
    this.muted = m;
    // pausa quando la scheda non è visibile
    document.addEventListener("visibilitychange", () => {
      if (!this.ctx) return;
      if (document.hidden) void this.ctx.suspend();
      else void this.ctx.resume();
    });
    // il primo gesto qualsiasi sblocca l'audio
    const unlock = () => this.unlock();
    addEventListener("pointerdown", unlock, { once: true });
    addEventListener("keydown", unlock, { once: true });
  }

  /** Crea o riprende l'AudioContext: va chiamato dentro un gesto dell'utente. */
  unlock(): void {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
      } catch {
        return;
      }
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.8;
      // compressore leggero: evita picchi quando suonano più cose insieme
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master.connect(comp).connect(this.ctx.destination);
      this.buildEngine();
      this.buildSkid();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    try { localStorage.setItem(MUTE_KEY, m ? "1" : "0"); } catch { /* niente */ }
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  private buildEngine(): void {
    const ctx = this.ctx!;
    // monocilindrico a due tempi: dente di sega alla frequenza di scoppio + un'armonica quadra, filtrati
    const a = ctx.createOscillator();
    a.type = "sawtooth";
    const b = ctx.createOscillator();
    b.type = "square";
    const bGain = ctx.createGain();
    bGain.gain.value = 0.35;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 3;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    a.connect(filter);
    b.connect(bGain).connect(filter);
    filter.connect(gain).connect(this.master!);
    a.frequency.value = 40;
    b.frequency.value = 80;
    filter.frequency.value = 500;
    a.start();
    b.start();
    this.engine = { a, b, filter, gain };
  }

  private noiseBuffer(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  private buildSkid(): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(1.5);
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1900;
    filter.Q.value = 6;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.master!);
    src.start();
    this.skid = { filter, gain };
  }

  /**
   * Da chiamare ogni frame. `speedFrac` 0..1 rispetto alla velocità massima, `throttle` se si accelera,
   * `slip` 0..1 quanto le gomme slittano, `active` falso nel menu (motore al minimo, quasi muto).
   */
  update(dt: number, s: { speedFrac: number; throttle: boolean; slip: number; impact: number; horn: boolean; active: boolean }): void {
    const ctx = this.ctx;
    if (!ctx || !this.engine || !this.skid) return;
    const t = ctx.currentTime;
    this.load += ((s.throttle ? 1 : 0) - this.load) * Math.min(1, dt * 6);
    const v = Math.min(1, Math.abs(s.speedFrac));
    const f = 34 + 95 * v + 22 * this.load;
    const e = this.engine;
    e.a.frequency.setTargetAtTime(f, t, 0.05);
    e.b.frequency.setTargetAtTime(f * 2.02, t, 0.05);
    e.filter.frequency.setTargetAtTime(320 + 900 * this.load + 700 * v, t, 0.05);
    e.gain.gain.setTargetAtTime(s.active ? 0.07 + 0.07 * this.load + 0.03 * v : 0.02, t, 0.08);

    const skid = s.active ? Math.min(1, Math.max(0, s.slip)) : 0;
    this.skid.gain.gain.setTargetAtTime(skid * 0.12, t, 0.06);
    this.skid.filter.frequency.setTargetAtTime(1500 + 900 * skid, t, 0.06);

    if (s.active && s.impact > 0.15 && t - this.lastImpact > 0.3) {
      this.lastImpact = t;
      this.thud(Math.min(1, s.impact));
    }
    this.hornUpdate(s.active && s.horn);
  }

  /** Colpo sordo: rumore filtrato basso + tonfo sinusoidale che scende. */
  private thud(strength: number): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(0.3);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5 * strength, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    src.connect(lp).connect(g).connect(this.master!);
    src.start(t);
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.2);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.4 * strength, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(og).connect(this.master!);
    o.start(t);
    o.stop(t + 0.25);
  }

  jingle(kind: Jingle): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const j = JINGLES[kind];
    const t0 = ctx.currentTime + 0.02;
    j.notes.forEach((freq, i) => {
      const t = t0 + i * j.step;
      const last = i === j.notes.length - 1;
      const dur = last ? 0.45 : j.step * 1.6;
      const o = ctx.createOscillator();
      o.type = j.type;
      o.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(j.gain, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g).connect(this.master!);
      o.start(t);
      o.stop(t + dur + 0.05);
    });
  }

  /** Colpo di clacson breve (da evento: tasto o pulsante). */
  beep(): void {
    if (!this.horn) this.hornStart();
  }

  private hornUpdate(held: boolean): void {
    if (held && !this.horn) this.hornStart();
    else if (!held && this.horn && this.ctx && this.ctx.currentTime > this.horn.minEnd) this.hornStop();
  }

  /** Clacson: due onde quadre leggermente stonate, filtrate. */
  private hornStart(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.16, t + 0.02);
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 1800;
    filter.Q.value = 2;
    const oscs = [415, 523].map((f) => {
      const o = ctx.createOscillator();
      o.type = "square";
      o.frequency.value = f;
      o.connect(filter);
      o.start(t);
      return o;
    });
    filter.connect(gain).connect(this.master);
    this.horn = { oscs, gain, minEnd: t + 0.25 };
  }

  private hornStop(): void {
    if (!this.ctx || !this.horn) return;
    const t = this.ctx.currentTime;
    const { oscs, gain } = this.horn;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(0, t + 0.06);
    for (const o of oscs) o.stop(t + 0.08);
    this.horn = null;
  }
}
