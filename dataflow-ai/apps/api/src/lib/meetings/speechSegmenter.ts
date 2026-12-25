/**
 * Splits a live 16 kHz mono stream into spoken sentences by energy.
 *
 * The noise floor is tracked from the stream itself, so it adapts to a quiet
 * room or a noisy meeting. A sentence ends after a pause (default 0.6 s), after
 * a short breath-pause (0.3 s) once it is 5 s long, or, if someone talks
 * without pausing at all, at the quietest moment once it reaches maxSeconds
 * (10 s). Shorter lines reach the translation sooner. Silence before speech is
 * discarded so the buffer stays small.
 */
export const RATE = 16000;
const FRAME = 480; // 30 ms

export interface SegmentCut {
  /** Absolute sample positions since the stream started. */
  start: number;
  end: number;
  audio: Int16Array;
}

export class SpeechSegmenter {
  private buffer = new Int16Array(RATE * 30);
  private length = 0;
  /** Absolute sample index of buffer[0]. */
  private base = 0;
  private framePos = 0;
  private floor = -60;
  private speechFrames = 0;
  private trailingSilence = 0;
  private lastSpeechEnd = 0;
  private frameDb: number[] = [];

  constructor(
    private options: {
      pauseSeconds?: number;
      shortPauseSeconds?: number;
      shortPauseAfterSeconds?: number;
      maxSeconds?: number;
      minSpeechSeconds?: number;
    } = {},
  ) {}

  get hasSpeech() {
    return this.speechFrames > 0;
  }
  /** Absolute sample index of the end of everything received. */
  get position() {
    return this.base + this.length;
  }

  /** The audio of the sentence still being spoken (for a live preview). */
  current(maxSeconds = 15): SegmentCut {
    const from = Math.max(0, this.length - maxSeconds * RATE);
    return { start: this.base + from, end: this.base + this.length, audio: this.buffer.slice(from, this.length) };
  }

  /** Adds audio; returns every sentence that ended in it. */
  push(chunk: Int16Array): SegmentCut[] {
    this.append(chunk);
    const cuts: SegmentCut[] = [];
    const pause = Math.round(((this.options.pauseSeconds ?? 0.6) * RATE) / FRAME);
    const shortPause = Math.round(((this.options.shortPauseSeconds ?? 0.3) * RATE) / FRAME);
    const shortPauseAfter = Math.round(((this.options.shortPauseAfterSeconds ?? 5) * RATE) / FRAME);
    const maxFrames = Math.round(((this.options.maxSeconds ?? 10) * RATE) / FRAME);
    const minSpeech = Math.round(((this.options.minSpeechSeconds ?? 0.3) * RATE) / FRAME);
    while (this.framePos + FRAME <= this.length) {
      const db = this.frameLevel(this.framePos);
      // Fall fast to quiet frames, rise slowly, so speech does not raise the floor.
      this.floor = db < this.floor ? db * 0.3 + this.floor * 0.7 : this.floor + 0.02;
      const speech = db > Math.max(this.floor + 12, -50);
      this.frameDb.push(db);
      this.framePos += FRAME;
      if (speech) {
        this.speechFrames++;
        this.trailingSilence = 0;
        this.lastSpeechEnd = this.framePos;
      } else if (this.speechFrames) this.trailingSilence++;

      if (!this.speechFrames) {
        // Nothing said yet: keep only the last 0.3 s before speech.
        const keep = Math.round(0.3 * RATE);
        if (this.framePos > RATE) this.drop(this.framePos - keep);
        continue;
      }
      const ended =
        this.speechFrames >= minSpeech &&
        (this.trailingSilence >= pause ||
          // Long enough already: a breath between phrases ends the line.
          (this.frameDb.length >= shortPauseAfter && this.trailingSilence >= shortPause));
      const tooLong = this.frameDb.length >= maxFrames;
      if (ended) {
        cuts.push(this.cut(Math.min(this.framePos, this.lastSpeechEnd + Math.round(0.25 * RATE))));
      } else if (tooLong) {
        // Cut at the quietest frame of the last 2 s so a word is not split.
        const window = Math.round((2 * RATE) / FRAME);
        const from = Math.max(0, this.frameDb.length - window);
        let quietest = from;
        for (let i = from; i < this.frameDb.length; i++) if (this.frameDb[i] < this.frameDb[quietest]) quietest = i;
        cuts.push(this.cut((quietest + 1) * FRAME));
      } else if (this.speechFrames < minSpeech && this.trailingSilence >= pause) {
        // A click or cough, not speech: forget it.
        this.speechFrames = 0;
        this.trailingSilence = 0;
      }
    }
    return cuts;
  }

  /** Ends the stream: returns the last sentence if anything was said. */
  flush(): SegmentCut | null {
    if (!this.speechFrames) return null;
    return this.cut(Math.min(this.length, this.lastSpeechEnd + Math.round(0.25 * RATE)));
  }

  private frameLevel(at: number) {
    let sum = 0;
    for (let i = at; i < at + FRAME; i++) sum += this.buffer[i] * this.buffer[i];
    return 20 * Math.log10(Math.sqrt(sum / FRAME) / 32768 + 1e-9);
  }

  private cut(end: number): SegmentCut {
    const piece = { start: this.base, end: this.base + end, audio: this.buffer.slice(0, end) };
    this.drop(end);
    return piece;
  }

  /** Forgets the first `count` buffered samples. */
  private drop(count: number) {
    if (count <= 0) return;
    this.buffer.copyWithin(0, count, this.length);
    this.length -= count;
    this.base += count;
    this.framePos = Math.max(0, this.framePos - count);
    this.lastSpeechEnd = Math.max(0, this.lastSpeechEnd - count);
    const dropFrames = Math.floor(count / FRAME);
    this.frameDb = this.frameDb.slice(dropFrames);
    // What remains after a cut starts a new sentence.
    if (this.frameDb.length === 0 || this.framePos === 0 || count >= FRAME) {
      this.speechFrames = 0;
      this.trailingSilence = 0;
      this.frameDb = [];
      // Re-scan the kept audio from the start on the next push.
      this.framePos = 0;
    }
  }

  private append(chunk: Int16Array) {
    if (this.length + chunk.length > this.buffer.length) {
      const grown = new Int16Array(Math.max(this.buffer.length * 2, this.length + chunk.length));
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
    }
    this.buffer.set(chunk, this.length);
    this.length += chunk.length;
  }
}
