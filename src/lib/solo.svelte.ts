// A game against bots, all in the page: the rules and the bots (server/rules.mjs, server/bots.mjs) run
// here, so it plays with no server and works offline (the service worker keeps the page). The game is
// kept on the device as it goes (`yksi:solo`), so a reload or a locked phone carries on where it was;
// finished games go into the record (`yksi:record`): games played and won, for the start page. From
// Würfle's src/lib/solo.svelte.ts; the bots' timing is the rooms' (server/rooms.mjs).

import { act, cleanRules, COLOURS, createGame, makeDeck, moves, PLAYERS, standings, totals, view as ruleView } from '../../server/rules.mjs';
import { botMove, botReflex } from '../../server/bots.mjs';
import type { Level, MatchState, Move, Rules, TableEvent } from './api';
import { isAvatar, randomAvatar, type Avatar } from './avatar';
import type { Driver, MatchView, Person } from './match';

const GAME = 'yksi:solo';
const RECORD = 'yksi:record';
/** As on the server (server/rooms.mjs): a card lands before a bot moves on; bots think a moment. */
const PLAY_SHOW = 450;
const BOT_THINK = [650, 1250];
/** Someone sits at one card without the call: the next bot waits this long, so you can catch them. */
const CATCH_WINDOW = 1800;
const REFLEX: Record<Level, [number, number]> = { apprentice: [2200, 3600], journeyman: [1300, 2400], master: [700, 1400] };
const EVENTS_KEPT = 24;
export const BOT_NAMES = ['Aino', 'Eero', 'Lumi', 'Otso', 'Ilona', 'Kalle', 'Saga', 'Veikko', 'Helmi'];

export interface SoloSetup {
  /** How many bots at the table (1 to 9). */
  bots: number;
  level: Level;
  rules: Rules;
}

export interface SoloRecord {
  played: number;
  won: number;
}

interface Saved {
  setup: SoloSetup;
  people: Person[];
  state: unknown;
  events: TableEvent[];
  seq: number;
  id: string;
}

/** A fair random integer below n from the browser's crypto, without modulo bias. */
function randomInt(n: number) {
  const a = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / n) * n;
  do crypto.getRandomValues(a);
  while (a[0] >= limit);
  return a[0] % n;
}

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // not kept
  }
}

/** The record as it's kept now, or null: a damaged one counts from nothing again, never as NaN. */
function savedRecord(): SoloRecord | null {
  const r = read<SoloRecord>(RECORD);
  if (!r || typeof r !== 'object') return null;
  const count = (n: unknown) => (Number.isSafeInteger(n) && (n as number) > 0 ? (n as number) : 0);
  return { played: Math.max(count(r.played), count(r.won)), won: count(r.won) };
}

export const record = $state<SoloRecord>(savedRecord() ?? { played: 0, won: 0 });

/** Can this save be played on? Every card of the deck exactly once, and all the rest the rules read. */
function playable(s: Saved | null): s is Saved {
  try {
    const g = s!.state as any;
    if (g.phase !== 'play' && g.phase !== 'scored') return false;
    if (!Number.isInteger(g.players) || g.players < PLAYERS.min || g.players > PLAYERS.max) return false;
    const seat = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < g.players;
    const each = (x: unknown, ok: (one: any) => boolean) => Array.isArray(x) && x.length === g.players && x.every(ok);
    if (!seat(g.turn) || !seat(g.dealer) || (g.dir !== 1 && g.dir !== -1) || !Number.isInteger(g.round) || !Number.isInteger(g.stuck)) return false;
    if (!each(g.hands, Array.isArray) || !each(g.lacked, Array.isArray) || !each(g.totals, Number.isFinite) || !each(g.fours, (f) => Number.isInteger(f.played))) return false;
    const cards = [...g.hands.flat(), ...g.stock, ...g.pile];
    const deck = new Set(makeDeck());
    if (!g.pile.length || cards.length !== deck.size || new Set(cards).size !== deck.size || !cards.every((c) => deck.has(c))) return false;
    if (!(COLOURS as readonly unknown[]).includes(g.colour) && !(g.colour === null && g.pile.at(-1).startsWith('w'))) return false;
    if (g.open !== null && !seat(g.open)) return false;
    if (g.pending && !(seat(g.pending.seat) && seat(g.pending.victim) && Number.isInteger(g.pending.count))) return false;
    if (g.phase === 'scored' ? !each(g.result?.hands, Array.isArray) || !each(g.result.points, Number.isFinite) || !seat(g.winner) : g.hands.some((h: unknown[]) => !h.length)) return false;
    if (!g.history.every((h: any) => seat(h.winner) && each(h.points, Number.isFinite))) return false;
    cleanRules(g.rules);
    cleanRules({ ...s!.setup.rules });
    if (typeof s!.id !== 'string' || typeof s!.setup.bots !== 'number' || s!.people.length !== g.players) return false;
    return s!.people.every((p, i) => typeof p.name === 'string' && isAvatar(p.avatar) && p.bot === i > 0);
  } catch {
    return false;
  }
}

/** A solo game left unfinished on this device, if any. */
export const savedSolo = () => {
  const s = read<Saved>(GAME);
  return playable(s) ? s : null;
};

export class Solo implements Driver {
  view: MatchView = $state.raw(null as unknown as MatchView);
  /** This game was won. */
  won = $state(false);

  #setup: SoloSetup;
  #people: Person[];
  #state: any;
  #events: TableEvent[] = [];
  #seq = 0;
  #id: string;
  #timers = new Set<number>();
  #move = 0;
  #holdUntil = 0;
  #closed = false;

  constructor(setup: SoloSetup, me: { name: string; avatar: Avatar }, saved: Saved | null = null) {
    if (saved) {
      this.#setup = saved.setup;
      this.#people = saved.people;
      this.#state = saved.state;
      this.#events = Array.isArray(saved.events) ? saved.events.filter((e) => Number.isInteger(e?.n)) : [];
      this.#seq = Math.max(Number.isInteger(saved.seq) ? saved.seq : 0, this.#events.at(-1)?.n ?? 0);
      this.#id = saved.id;
    } else {
      this.#setup = setup;
      this.#people = [
        { name: me.name, avatar: me.avatar, bot: false, online: true, gone: false },
        ...BOT_NAMES.slice(0, setup.bots).map((name) => ({ name, avatar: randomAvatar(), bot: true, level: setup.level, online: true, gone: false })),
      ];
      this.#state = createGame({ players: this.#people.length, rules: { ...setup.rules }, dealer: randomInt(this.#people.length), randomInt });
      this.#id = `solo:${Date.now().toString(36)}`;
    }
    this.#publish();
  }

  static resume(me: { name: string; avatar: Avatar }) {
    const saved = savedSolo();
    return saved ? new Solo(saved.setup, me, saved) : null;
  }

  get setup() {
    return this.#setup;
  }

  close() {
    this.#closed = true;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  /** Gives the game up: it's forgotten, and not counted. */
  abandon() {
    this.close();
    write(GAME, null);
  }

  async move(move: Move) {
    this.#apply(0, move);
  }

  async next() {
    if (this.#state.phase !== 'scored') return;
    this.#note(act(this.#state, 0, { type: 'next' }, { randomInt }) as TableEvent[]);
    this.#after();
  }

  left(at: number, now = Date.now()) {
    return Math.max(0, at - now);
  }

  #later(ms: number, fn: () => void) {
    const t = window.setTimeout(() => {
      this.#timers.delete(t);
      if (!this.#closed) fn();
    }, ms);
    this.#timers.add(t);
  }

  #note(events: TableEvent[]) {
    for (const e of events) this.#events.push({ ...e, n: ++this.#seq });
    if (this.#events.length > EVENTS_KEPT) this.#events.splice(0, this.#events.length - EVENTS_KEPT);
  }

  /** A move by any seat; the rules check it (and throw RuleError, which the table words). */
  #apply(seat: number, move: Move) {
    const events = act(this.#state, seat, move, { randomInt }) as TableEvent[];
    this.#note(events);
    if (events.some((e) => e.type === 'play')) this.#holdUntil = Date.now() + PLAY_SHOW;
    this.#after();
  }

  #after() {
    this.#move++;
    if (this.#state.phase === 'done') this.#finish();
    this.#publish();
  }

  #finish() {
    write(GAME, null);
    const first = (standings(this.#state) as { seat: number; place: number }[]).find((s) => s.seat === 0);
    this.won = first?.place === 1;
    // Another tab may have finished games since this page opened: count on from what's kept.
    const kept = savedRecord() ?? record;
    record.played = kept.played + 1;
    record.won = kept.won + (this.won ? 1 : 0);
    write(RECORD, { ...record });
  }

  #publish() {
    const s = this.#state;
    this.view = {
      id: this.#id,
      state: ruleView(s, 0) as MatchState,
      totals: totals(s) as number[],
      standings: standings(s) as MatchView['standings'],
      people: this.#people,
      me: 0,
      events: [...this.#events],
      autopilot: -1,
      endsAt: null,
      readyBy: null,
      ready: false,
      over: s.phase === 'done',
    };
    if (s.phase === 'done') return;
    write(GAME, { setup: this.#setup, people: this.#people, state: s, events: this.#events, seq: this.#seq, id: this.#id } satisfies Saved);
    if (s.phase === 'play') {
      this.#bots();
      this.#reflexes();
    }
  }

  /** A bot's turn: it thinks a moment once the last card has landed, then moves. */
  #bots() {
    const s = this.#state;
    const seat = s.turn as number;
    if (!this.#people[seat]?.bot) return;
    const at = this.#move;
    const think = BOT_THINK[0] + Math.random() * (BOT_THINK[1] - BOT_THINK[0]);
    const window = s.open !== null && s.open !== seat ? CATCH_WINDOW : 0;
    const wait = Math.max(think, window, this.#holdUntil - Date.now() + think / 2);
    this.#later(wait, () => {
      if (this.#move !== at || s.phase !== 'play' || s.turn !== seat) return;
      const move = botMove(s, seat, { level: this.#people[seat].level ?? 'journeyman' }) as Move | null;
      if (move) this.#apply(seat, move);
    });
  }

  /** Out of turn: a bot calls for itself, catches someone who didn't, or jumps in, after its rank's moment. */
  #reflexes() {
    const at = this.#move;
    this.#people.forEach((p, seat) => {
      if (!p.bot) return;
      const level = p.level ?? 'journeyman';
      const want = botReflex(this.#state, seat, { level }) as Move | null;
      if (!want) return;
      const [lo, hi] = REFLEX[level];
      this.#later(lo + Math.random() * (hi - lo), () => {
        const s = this.#state;
        if (this.#move !== at || s.phase !== 'play') return;
        const still = (moves(s, seat) as Move[]).some((m) => m.type === want.type && ('card' in m ? m.card : null) === ('card' in want ? want.card : null));
        if (still) this.#apply(seat, want);
      });
    });
  }
}
