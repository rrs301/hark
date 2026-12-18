/**
 * Decides when the user has finished one instruction. It uses the microphone level rather than
 * transcript updates, because recogniser updates arrive in bursts about a second apart.
 * One instance serves a whole listening session, so it keeps what it learned about room noise.
 */
export class Endpoint {
  private floor = 0.2;
  private spoke = false;
  private loudSince = 0;
  private lastLoud: number;
  private lastText = "";
  private lastChange = 0;

  constructor(private silenceMs: number, start: number) { this.lastLoud = start; }

  /** Starts waiting for the next instruction. */
  next(now: number) {
    this.spoke = false; this.loudSince = 0; this.lastLoud = now; this.lastText = ""; this.lastChange = 0;
  }

  text(t: string, now: number) {
    if (t && t !== this.lastText) {
      if (!this.spoke) this.lastLoud = now;
      this.spoke = true;
      this.lastChange = now;
    }
    this.lastText = t;
  }

  /** Feed one level sample from 0 to 1. */
  level(v: number, now: number): "wait" | "done" {
    // The floor falls quickly and rises slowly, so it follows room noise, not speech.
    this.floor += (v - this.floor) * (v < this.floor ? 0.2 : 0.002);
    if (v > this.floor + 0.14) {
      this.loudSince ||= now;
      if (now - this.loudSince >= 120) { this.spoke = true; this.lastLoud = now; }
    } else this.loudSince = 0;
    if (!this.spoke) return "wait";
    // In a noisy room the level never drops, so also end when no new words come.
    if (this.lastText && now - this.lastChange > 3500) return "done";
    const quiet = now - this.lastLoud;
    if (isStop(this.lastText)) return quiet > 300 ? "done" : "wait";
    // A trailing joining word means that more is coming.
    const open = /\b(and|then|to|the|a|with|of|for|in|on|or|but|that|says?)[,\s]*$/i.test(this.lastText);
    return quiet > this.silenceMs * (open ? 2 : 1) ? "done" : "wait";
  }
}

const bare = (t: string) => t.toLowerCase().replace(/[.,!?।'’]/g, "").replace(/^(hey |ok |okay )?(hark |please )*/, "").replace(/( please| now| hark)+$/, "").replace(/\s+/g, " ").trim();

/** The whole instruction is "stop". "Stop the music" is a normal instruction. */
export const isStop = (t: string) => /^((stop|cancel|wait|no)( (stop|cancel|no|it|that|this))*|never ?mind|dont( do (it|that))?|ruko|ruk jao|band karo|रुको|रुक जाओ|बंद करो|थांब|थांबा)$/.test(bare(t));
/** A spoken answer to "Allow this?". */
export const isYes = (t: string) => /^(yes|yeah|yep|sure|allow|ok|okay|go ahead|do it|send it|delete it|confirm|haan|ha|हाँ|हां|हो)( (yes|allow|it|sure|do it|go ahead|please))*$/.test(bare(t) || t.toLowerCase().replace(/[^a-z]/g, ""));
/** Words that interrupt a spoken answer. */
export const interrupts = (heard: string, spoken: string) => {
  const words = /\b(stop|hark|enough|quiet|cancel|shut up|ruko)\b|रुको|थांब/gi;
  const said = spoken.toLowerCase();
  return (heard.match(words) ?? []).some((w) => !said.includes(w.toLowerCase()));
};
export const isMicOff = (t: string) => /^(stop listening|(turn|switch) off( the)? (mic|microphone)|(turn|switch)( the)? (mic|microphone) off|mute( the)? (mic|microphone)|go to sleep)$/.test(bare(t));
