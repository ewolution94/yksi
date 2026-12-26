// What Folio's browser-test runner needs to know about Yksi (folio/e2e/README.md). From development/:
//   node folio/e2e/run.mjs yksi            [--grep words] [--browser webkit]
// Local only, never in CI. The rules, the rooms and the bots are tested in tests/*.mjs, a whole game with
// pictures in tools/qa.mjs; here is what only shows in a browser.
import assert from 'node:assert/strict';
import { act as ruleAct, createGame, makeDeck } from '../../server/rules.mjs';

const json = { 'content-type': 'application/json' };
const api = async (base, path, body, token) => {
  const r = await fetch(`${base}/api/rooms${path}`, { method: 'POST', headers: { ...json, ...(token ? { 'x-yksi-token': token } : {}) }, body: JSON.stringify(body ?? {}) });
  const answer = r.status === 204 ? null : await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${answer?.error}`);
  return answer;
};

/** A table made on the server: `people` humans and `bots` bots, started if asked. */
async function table(base, { people = ['Anna'], bots = 0, start = false, settings } = {}) {
  const host = await api(base, '', { name: people[0], avatar: [1, 2, 3] });
  const seats = [host];
  const act = (action, body, seat = host) => api(base, `/${host.code}/${action}`, body, seat.token);
  for (const name of people.slice(1)) seats.push(await api(base, `/${host.code}/join`, { name, avatar: [4, 5, 6] }));
  for (let i = 0; i < bots; i++) await act('bot', { add: true });
  if (settings) await act('settings', settings);
  if (start) await act('start');
  return { code: host.code, seats, act };
}
/** Everyone's own view, kept open: a seat without a page would be played by the bot after 12 s. */
async function sit(base, tb) {
  const views = [];
  await Promise.all(
    tb.seats.map(async (seat, i) => {
      const r = await fetch(`${base}/api/rooms/${tb.code}/events?p=${encodeURIComponent(seat.player)}`);
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      const read = async () => {
        const { done, value } = await reader.read();
        if (done) return false;
        text += value;
        for (let end; (end = text.indexOf('\n\n')) >= 0; text = text.slice(end + 2)) {
          const data = /^event: view\ndata: (.*)$/m.exec(text.slice(0, end));
          if (data) views[i] = JSON.parse(data[1]);
        }
        return true;
      };
      while (!views[i]) await read();
      void (async () => { while (await read()); })().catch(() => {});
    }),
  );
  return views;
}
/** The move that keeps a round going for the seat in turn: draw and keep, never play. */
function dullMove(st) {
  if (st.colour === null) return { type: 'colour', colour: 'r' };
  return st.drawn ? { type: 'pass' } : { type: 'draw' };
}
/** Whoever's turn it is draws and keeps, over the API, until `stop(state of the seat in turn, seat)`. */
async function playUntil(tb, views, stop, step = dullMove) {
  for (const until = Date.now() + 25_000; Date.now() < until; await new Promise((r) => setTimeout(r, 15))) {
    if (views.some((v) => v.version !== views[0].version)) continue;
    const i = views.findIndex((v) => v.game.seat === v.game.state.turn);
    if (stop(views[Math.max(i, 0)].game.state, i)) return;
    if (i < 0) continue;
    await tb.act('move', { move: step(views[i].game.state) }, tb.seats[i]).catch(() => {});
  }
  throw new Error('the table for the pages did not get there');
}
/** A card that plays without a question, or null. */
const plain = (st) => (st.colour && !st.drawn && !st.pending ? (st.playable.find((c) => !c.startsWith('w')) ?? null) : null);
/** What a page keeps to come back to its seat. */
const seatOf = (seat) => ({ [`yksi:seat:${seat.code}`]: JSON.stringify({ player: seat.player, token: seat.token, at: Date.now() }) });
/** A started table of three where it's Anna's (the first seat's) turn, with a card that fits. */
async function myMove(t, more = {}) {
  const tb = await table(t.base, { people: ['Anna', 'Ben', 'Cem'], start: true, ...more });
  const views = await sit(t.base, tb);
  await playUntil(tb, views, (st, i) => i === 0 && Boolean(plain(st)));
  return { tb, views };
}
const kept = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), key);
/** A page of someone with a seat, at its table. */
async function at(t, tb, i = 0, options = {}) {
  const page = await t.page({ storage: seatOf(tb.seats[i]), ...options });
  await page.goto(`${options.base ?? t.base}/${tb.code}`);
  return page;
}

const RULES = { stack: false, jumpIn: false, sevenZero: false, drawToPlay: false, target: 0 };
/** A game alone as the page keeps it: `hands` and the top card given, the rest of the deck the stock. You're seat 0. */
function soloGame({ hands = [['r-1-0', 'r-2-0', 'b-3-0', 'g-4-0'], ['b-5-0', 'b-6-0', 'b-7-0'], ['g-5-0', 'g-6-0', 'g-8-0']], top = 'r-5-0', rules = {}, dealer = hands.length - 1 } = {}) {
  let seed = 7;
  const randomInt = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const dealt = new Set([...hands.flat(), top]);
  const setup = { bots: hands.length - 1, level: 'apprentice', rules: { ...RULES, ...rules } };
  const state = createGame({ players: hands.length, rules: setup.rules, dealer, randomInt, hands, top, stock: makeDeck().filter((c) => !dealt.has(c)) });
  return {
    setup, state, id: 'solo:e2e', events: [], seq: 0,
    people: [
      { name: 'Anna', avatar: [1, 2, 3], bot: false, online: true, gone: false },
      ...['Aino', 'Eero', 'Lumi', 'Otso', 'Ilona'].slice(0, setup.bots).map((name) => ({ name, avatar: [4, 5, 6], bot: true, level: 'apprentice', online: true, gone: false })),
    ],
  };
}
/** One card from winning. */
const oneLeft = (rules) => soloGame({ hands: [['r-1-0'], ['b-5-0', 'b-6-0'], ['g-5-0', 'g-6-0']], rules });
const NAME = { 'yksi:name': 'Anna' };
const solo = (game = soloGame()) => ({ ...NAME, 'yksi:solo': JSON.stringify(game) });
const settings = (page) => page.locator('ewo-settings-button button').first();
/** Two taps on the same spot, as a finger does by accident on a phone. */
const tapTwice = async (page, locator) => { const b = await locator.boundingBox(); await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2, { delay: 30 }); };
const HAND = '.hand .slot';
/** Your card, by its spoken name. */
const card = (page, name) => page.locator(HAND + `[aria-label="${name}"]`);
/** Plays a card from the keyboard. */
const enter = async (page, locator) => { await locator.focus(); await page.keyboard.press('Enter'); };
const middle = async (locator) => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

/** A move that gets a round on: play what fits, else draw. */
function playOn(st) {
  if (st.colour === null) return { type: 'colour', colour: 'r' };
  const c = st.pending?.kind === 'd4' ? null : st.playable[0];
  if (!c) return st.drawn ? { type: 'pass' } : { type: 'draw' };
  return { type: 'play', card: c, call: true, ...(c.startsWith('w') ? { colour: 'g' } : {}) };
}

export default {
  // Every page has a game alone left open, too.
  seed: { 'yksi:guide': '1', ...NAME, 'yksi:solo': JSON.stringify(soloGame()) },
  async setup({ base }) {
    const people = ['Anna', 'Benedikt der Gro', 'Christiane-Marie', 'Wilhelmine Weiß'];
    const rules = { rules: { target: 500 } };
    const [lobby, empty, play, end] = await Promise.all([
      table(base, { people: people.slice(0, 2), bots: 8 }),
      table(base),
      table(base, { people, start: true, settings: rules }),
      table(base, { people, start: true, settings: rules }),
    ]);
    const views = await Promise.all([lobby, empty, play, end].map((tb) => sit(base, tb)));
    // A few turns, so everyone holds some cards more, and it's Anna's turn.
    await Promise.all([
      playUntil(play, views[2], (st, i) => st.counts[0] > 9 && i === 0),
      playUntil(end, views[3], (st) => st.phase !== 'play', (st) => playOn(st)).then(() => end.act('stop')),
    ]);
    for (const tb of [lobby, play, end]) for (const [k, v] of Object.entries(seatOf(tb.seats[0]))) this.seed[k] = v;
    return { lobby, empty, play, end };
  },
  align: ['.bar', 'main'],
  pages: [
    { name: 'home', path: '/', ready: '.home h1' },
    { name: 'alone', align: 'the table fills the screen', path: '/solo', ready: '.hand .slot' },
    { name: 'join', path: (d) => `/${d.empty.code}`, ready: '.join h1', offline: false },
    { name: 'lobby', path: (d) => `/${d.lobby.code}`, ready: '.lobby .player', offline: false },
    { name: 'table', align: 'the table fills the screen', path: (d) => `/${d.play.code}`, ready: HAND, offline: false },
    { name: 'the end', path: (d) => `/${d.end.code}`, ready: '.final .standings tr', offline: false },
  ],
  storage: [
    { key: 'yksi:solo', value: soloGame(), precious: true },
    { key: 'yksi:record', value: { played: 12, won: 5 }, precious: true },
    { key: 'yksi:solo-setup', value: { bots: 4, level: 'master', rules: { ...RULES, stack: true, target: 200 } } },
    { key: 'yksi:avatar', value: [3, 4, 5], id: () => 'a seal' },
  ],
  sheets: [
    { name: 'settings', opener: settings },
    { name: 'how to play', opener: (page) => page.locator('.guide-row').first() },
    { name: 'your seal', page: 'lobby', opener: (page) => page.locator('.player.me') },
    { name: 'a player’s sheet', page: 'lobby', opener: (page) => page.locator('.player').nth(1) },
    { name: 'a bot’s sheet', page: 'lobby', opener: (page) => page.locator('.player').nth(2) },
    { name: 'settings at the table', page: 'table', opener: settings },
    { name: 'the scores', page: 'table', opener: (page) => page.locator('.top .scores') },
  ],
  sameWords: /^Benedikt der Gro$/,
  skip: { 'blocked storage': 'a seat lives in the storage, so tables ask for a name again; own test below' },
  tests: {
    'on a wide screen the lobby stands in two columns, Start in sight': async (t) => {
      const page = await t.page({ viewport: { width: 1440, height: 900 } });
      await page.goto(`${t.base}/${t.data.lobby.code}`);
      const box = (selector) => page.locator(`.lobby ${selector}`).boundingBox();
      await page.locator('.lobby .go .btn').waitFor();
      const [seats, setup, start] = [await box('.seats'), await box('.setup'), await box('.go .btn')];
      assert.ok(setup.x >= seats.x + seats.width, 'the settings stand beside the table');
      assert.ok(start.y + start.height <= 900, `Start ends at ${start.y + start.height} px`);
      await page.setViewportSize({ width: 1099, height: 900 });
      assert.equal((await box('.setup')).x, (await box('.seats')).x, 'one column below 1100 px');
    },
    'nobody else’s stream shows a hand': async (t) => {
      const { tb } = await myMove(t);
      const page = await at(t, tb, 1);
      await page.locator('.hand').waitFor();
      const seen = await page.evaluate(async (code) => {
        const view = (q) => new Promise((done) => {
          const es = new EventSource(`/api/rooms/${code}/events${q}`);
          es.addEventListener('view', (e) => (es.close(), done(JSON.parse(e.data))));
        });
        const out = [];
        for (const { id } of (await view('')).players) out.push((await view(`?p=${encodeURIComponent(id)}`)).game.state.hand);
        return out;
      }, tb.code);
      assert.deepEqual(seen, [null, null, null]);
    },
    'alone: a new game, a card by tapping it twice, the bots answer': async (t) => {
      const page = await t.page({ ...t.PHONE, storage: solo() });
      await page.goto(`${t.base}/solo`);
      await card(page, 'Red 1').waitFor();
      await t.still(page);
      const at = async () => { const b = await card(page, 'Red 1').boundingBox(); return [b.x + 12, b.y + 30]; };
      await page.touchscreen.tap(...(await at()));
      await page.locator('.slot.lifted').waitFor();
      await page.waitForTimeout(350);
      await page.touchscreen.tap(...(await at()));
      await t.until(async () => (await kept(page, 'yksi:solo')).state.hands[0].length === 3, 'the card gone');
      await t.until(async () => { const { state } = await kept(page, 'yksi:solo'); return state.turn === 0 && state.pile.length + state.hands.flat().length > 12; }, 'my turn again', 15_000);
      await page.reload();
      await page.locator(HAND).first().waitFor();
      assert.ok((await kept(page, 'yksi:solo')).state.pile.includes('r-1-0'), 'the game is still there after a reload');
    },
    'a new game from the start page': async (t) => {
      const page = await t.page(t.PHONE);
      await t.open(page, { path: '/', ready: '.home h1' });
      await page.locator('input[autocomplete=nickname]').fill('Anna');
      await page.getByRole('button', { name: /New game|Play|Start/ }).first().click();
      await page.locator(HAND).nth(6).waitFor();
    },
    'alone, after a reload: win, and play again': async (t) => {
      const page = await t.page({ storage: solo(oneLeft()) });
      await page.goto(`${t.base}/solo`);
      await enter(page, card(page, 'Red 1'));
      await page.locator('.final').waitFor();
      assert.deepEqual(await kept(page, 'yksi:record'), { played: 1, won: 1 });
      await page.locator('.final .btn.primary').click();
      await page.locator('.hand').waitFor({ timeout: 4000 });
    },
    'rounds to a target: the result, the next round, the end': async (t) => {
      const page = await t.page({ storage: solo(oneLeft({ target: 200 })) });
      await page.goto(`${t.base}/solo`);
      await enter(page, card(page, 'Red 1'));
      await page.locator('.result').waitFor();
      await page.reload();
      await page.locator('.result .btn.primary').click();
      await page.locator(HAND).nth(6).waitFor();
      assert.equal((await kept(page, 'yksi:solo')).state.round, 2);
    },
    'a damaged game alone opens the start page, not a broken table': async (t) => {
      const page = await t.page();
      const broken = [
        (g) => delete g.state.hands,
        (g) => (g.state.stock = null),
        (g) => g.state.stock.pop(),
        (g) => (g.state.turn = 9),
        (g) => (g.people = []),
        (g) => (g.people[1].avatar = 'x'),
        (g) => (g.state.phase = 'scored'),
        (g) => (g.state.colour = 'x'),
        (g) => delete g.state.fours,
        (g) => delete g.setup,
      ];
      for (const [i, harm] of broken.entries()) {
        const game = soloGame();
        harm(game);
        await t.store(page, { 'yksi:solo': JSON.stringify(game) });
        await page.goto(`${t.base}/solo`);
        await page.locator('.home h1').waitFor({ timeout: 2500 }).catch(() => assert.fail(`damage ${i}: ${harm}`));
      }
      // Without its events the game is whole.
      await t.store(page, { 'yksi:solo': JSON.stringify({ ...soloGame(), events: 'x', seq: null }) });
      await page.goto(`${t.base}/solo`);
      await page.locator(HAND).first().waitFor();
    },
    'two tabs keep one record': async (t) => {
      const page = await t.page({ storage: { ...solo(oneLeft()), 'yksi:record': JSON.stringify({ played: 3, won: 1 }) } });
      await page.goto(`${t.base}/solo`);
      await card(page, 'Red 1').waitFor();
      const other = await page.context().newPage();
      await other.goto(t.base);
      await other.evaluate(() => localStorage.setItem('yksi:record', JSON.stringify({ played: 7, won: 2 })));
      await enter(page, card(page, 'Red 1'));
      await page.locator('.final').waitFor();
      assert.deepEqual(await kept(page, 'yksi:record'), { played: 8, won: 3 });
    },
    'a game finished in another tab: no button that does nothing': async (t) => {
      const page = await t.page({ storage: solo() });
      await page.goto(t.base);
      const resume = page.locator('.home .btn.primary').first();
      const label = await resume.textContent();
      const other = await page.context().newPage();
      await other.goto(t.base);
      await other.evaluate(() => localStorage.removeItem('yksi:solo'));
      await t.until(async () => (await page.locator('.home .btn.primary').first().textContent()) !== label, 'the button gone', 3000);
    },
    'a wild asks for its colour, a 7 for whom to swap with': async (t) => {
      const page = await t.page({ storage: solo(soloGame({ hands: [['w-wild-0', 'r-7-0', 'r-1-0', 'b-1-0'], ['b-5-0', 'b-6-0', 'b-7-0']], rules: { sevenZero: true } })) });
      await page.goto(`${t.base}/solo`);
      await page.clock.install();
      await enter(page, card(page, 'Red 7'));
      await page.locator('.swaps .btn').first().click();
      await t.until(async () => (await kept(page, 'yksi:solo')).state.pile.at(-1) === 'r-7-0', 'the 7 on the pile');
      const { state } = await kept(page, 'yksi:solo');
      assert.ok(state.hands[1].includes('w-wild-0') && state.hands[0].includes('b-6-0'), 'the hands were swapped');
    },
    'jumping in with a 7 asks whom to swap with, and plays it': async (t) => {
      const page = await t.page({ storage: solo(soloGame({ hands: [['r-7-1', 'r-1-0', 'b-1-0'], ['b-5-0', 'b-6-0', 'b-8-0'], ['g-5-0', 'g-6-0', 'g-8-0']], top: 'r-7-0', rules: { sevenZero: true, jumpIn: true }, dealer: 0 })) });
      await page.clock.install(); // the bot in turn thinks for as long as the clock stands
      await page.clock.pauseAt(Date.now() + 1000);
      await page.goto(`${t.base}/solo`);
      await enter(page, card(page, 'Red 7'));
      await page.locator('.swaps .btn').first().click();
      await t.until(async () => (await kept(page, 'yksi:solo')).state.pile.at(-1) === 'r-7-1', 'the jump-in', 4000);
      assert.ok((await kept(page, 'yksi:solo')).state.hands[0].includes('b-5-0'));
    },
    'a double tap on the stock draws one card and leaves you the choice': async (t) => {
      const hands = [['b-1-0', 'b-3-0', 'g-4-0'], ['b-5-0', 'b-6-0', 'b-7-0']];
      const game = soloGame({ hands });
      game.state.stock = ['r-9-0', ...game.state.stock.filter((c) => c !== 'r-9-0')];
      for (const at of ['.stock', '.actions .btn']) {
        const page = await t.page({ storage: solo(game) });
        await page.goto(`${t.base}/solo`);
        await page.locator(at).dblclick();
        await page.waitForTimeout(300);
        const { state } = await kept(page, 'yksi:solo');
        assert.equal(state.drawn, 'r-9-0', `${at}: the drawn card was kept at once`);
        await page.waitForTimeout(500);
        await page.locator(at).click();
        await t.until(async () => (await kept(page, 'yksi:solo')).state.drawn === null, 'keeping it');
      }
    },
    'a Wild turns up first: naming the colour moves nothing': async (t) => {
      const page = await t.page({ ...t.PHONE, storage: solo(soloGame({ top: 'w-wild-0' })) });
      await page.goto(`${t.base}/solo`);
      await page.locator('.colourbtn').first().waitFor();
      await t.still(page);
      const at = () => page.locator('.middle').boundingBox();
      const before = await at();
      await page.locator('.colourbtn').first().click();
      await t.until(async () => (await kept(page, 'yksi:solo')).state.colour === 'r', 'the colour');
      await page.waitForTimeout(300);
      assert.deepEqual(await at(), before);
    },
    'the round’s end sounds once': async (t) => {
      const { tb, views } = await myMove(t, { people: ['Anna', 'Ben', 'Cem'], settings: { rules: { target: 500 } } });
      await playUntil(tb, views, (st, i) => i === 0 && st.counts[0] === 1 && Boolean(plain(st)), (st) => (st.turn === 0 || st.counts[st.turn] > 3 ? playOn(st) : dullMove(st)));
      const page = await t.page({ storage: { ...seatOf(tb.seats[0]), 'yksi:sound': 'on' } });
      await page.addInitScript(() => {
        window.notes = 0;
        const old = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function () { window.notes++; return old.call(this); };
      });
      await page.goto(`${t.base}/${tb.code}`);
      await page.locator(HAND).first().waitFor();
      await enter(page, page.locator(HAND).first());
      await page.locator('.result').waitFor();
      await page.waitForTimeout(300);
      const once = await page.evaluate(() => window.notes);
      assert.ok(once > 0, 'no sound at all');
      await tb.act('next', undefined, tb.seats[1]);
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => window.notes), once, 'the fanfare played again');
    },
    'a card held up closes with a tap beside it, not with one on it': async (t) => {
      const page = await t.page({ ...t.PHONE, storage: solo() });
      await page.goto(`${t.base}/solo`);
      await card(page, 'Red 1').waitFor();
      await t.still(page);
      const b = await middle(card(page, 'Red 1'));
      await page.mouse.move(b.x, b.y);
      await page.mouse.down();
      await page.locator('.stage').waitFor();
      await page.mouse.up();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.stage').count(), 1, 'the hold that opened it closed it');
      const big = await middle(page.locator('.stage .big'));
      await page.mouse.click(big.x, big.y);
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.stage').count(), 1, 'a tap on the card closed it');
      await page.mouse.click(12, big.y);
      await page.locator('.stage').waitFor({ state: 'detached' });
      assert.equal((await kept(page, 'yksi:solo')).state.hands[0].length, 4, 'the tap played a card');
    },
    'dragging a card onto the pile with the mouse': async (t) => {
      const page = await t.page({ storage: solo() });
      await page.goto(`${t.base}/solo`);
      await card(page, 'Red 1').waitFor();
      await t.still(page);
      const b = await card(page, 'Red 1').boundingBox();
      await t.drag(page, { x: b.x + 14, y: b.y + 40 }, await middle(page.locator('.middle .pile')));
      await t.until(async () => (await kept(page, 'yksi:solo')).state.pile.includes('r-1-0'), 'the card on the pile');
    },
    'a drag the system takes away, or a second finger, leaves no card in the air': {
      only: 'chromium',
      run: async (t) => {
        const page = await t.page({ ...t.PHONE, storage: solo() });
        await page.goto(`${t.base}/solo`);
        await card(page, 'Red 1').waitFor();
        await t.still(page);
        const b = await card(page, 'Red 1').boundingBox();
        const a = { x: b.x + 12, y: b.y + 40 };
        const touch = await t.touches(page);
        const up = async (id) => { await touch('touchStart', [{ ...a, id }]); for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: a.x, y: a.y - i * 20, id }]); await page.locator('.slot.dragging').waitFor(); };
        await up(0);
        await touch('touchCancel');
        await page.waitForTimeout(600);
        assert.equal(await page.locator('.slot.dragging, .slot.air').count(), 0);
        assert.equal((await kept(page, 'yksi:solo')).state.hands[0].length, 4, 'the card was played');
        await up(0);
        const first = { x: a.x, y: a.y - 160, id: 0 };
        await touch('touchStart', [first, { x: a.x + 120, y: a.y + 20, id: 1 }]);
        await touch('touchEnd', [first]);
        await touch('touchEnd', []);
        await page.waitForTimeout(600);
        assert.equal(await page.locator('.slot.dragging').count(), 0, 'the card still hangs in the air');
      },
    },
    'a slow server doesn’t cost you your seat': async (t) => {
      const { tb } = await myMove(t);
      const page = await t.page({ storage: seatOf(tb.seats[0]) });
      let times = 0;
      await page.route('**/join', (route) => (++times <= 2 ? route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' }) : route.continue()));
      t.quiet(/502/);
      await page.goto(`${t.base}/${tb.code}`);
      await page.locator(HAND).first().waitFor({ timeout: 12_000 });
    },
    'Back while a table opens stays on the page before': async (t) => {
      const { tb } = await myMove(t);
      const page = await t.page({ storage: seatOf(tb.seats[0]) });
      await page.goto(t.base);
      await page.locator('.home h1').waitFor();
      await page.route('**/join', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); });
      await page.locator('.input.code').fill(tb.code);
      await page.locator('.join .btn').click();
      await page.waitForTimeout(300);
      await page.goBack();
      await page.locator('.home h1').waitFor();
      await page.waitForTimeout(2600);
      assert.equal(new URL(page.url()).pathname, '/');
      assert.ok(await page.locator('.home h1').isVisible());
    },
    'Back, Forward and a reload at a table': async (t) => {
      const { tb } = await myMove(t);
      const page = await t.page({ storage: seatOf(tb.seats[0]) });
      await page.goto(t.base);
      await page.locator('.input.code').fill(tb.code);
      await page.locator('.join .btn').click();
      await page.locator(HAND).first().waitFor();
      await page.goBack();
      await page.locator('.home h1').waitFor();
      await page.goForward();
      await page.locator(HAND).first().waitFor();
      await page.reload();
      await page.locator(HAND).first().waitFor();
    },
    'the connection drops and comes back': async (t) => {
      const { tb } = await myMove(t);
      const gate = await t.gate();
      t.quiet(/^console: Failed to load resource/); // the cut stream itself
      const page = await at(t, tb, 0, { base: gate.base });
      await page.locator(HAND).first().waitFor();
      const card = await page.locator(HAND).first().getAttribute('aria-label');
      gate.cut();
      await page.locator('ewo-connection[state=reconnecting]').waitFor({ state: 'attached', timeout: 8000 });
      gate.restore();
      await page.locator('ewo-connection[state=online]').waitFor({ state: 'attached', timeout: 20_000 });
      assert.equal(await page.locator(HAND).first().getAttribute('aria-label'), card);
    },
    'a card back in the hand after a long gap can be played': async (t) => {
      const { tb, views } = await myMove(t);
      const gate = await t.gate();
      t.quiet(/^console: Failed to load resource/);
      const page = await at(t, tb, 0, { base: gate.base });
      await page.locator(HAND).first().waitFor();
      await page.waitForTimeout(400);
      const mine = views[0].game.state;
      // The server says yes, but the page never sees the hand without the card.
      await page.route('**/move', (route) => route.fulfill({ status: 204 }));
      await enter(page, page.locator(HAND).nth(mine.hand.indexOf(plain(mine))));
      await page.waitForTimeout(700);
      gate.cut();
      await page.locator('ewo-connection[state=reconnecting]').waitFor({ state: 'attached', timeout: 8000 });
      gate.restore();
      await page.locator('ewo-connection[state=online]').waitFor({ state: 'attached', timeout: 20_000 });
      await page.unroute('**/move');
      await t.until(async () => (await page.locator('.slot.air').count()) === 0, 'the card back in the fan', 4000);
      await enter(page, page.locator(HAND).nth(mine.hand.indexOf(plain(mine))));
      await t.until(() => views[0].game.state.pile.includes(plain(mine)), 'the card played');
    },
    'a refused move comes back into the hand': async (t) => {
      const { tb, views } = await myMove(t);
      const page = await at(t, tb);
      const { hand } = views[0].game.state;
      const mine = page.locator(HAND).nth(hand.indexOf(plain(views[0].game.state)));
      await mine.waitFor();
      t.quiet(/503/);
      let once = true;
      await page.route('**/move', (route) => (once ? ((once = false), route.fulfill({ status: 503, body: '' })) : route.continue()));
      await enter(page, mine);
      await page.locator('.status.toast').waitFor();
      await page.waitForTimeout(500);
      assert.equal(await page.locator(HAND).count(), hand.length);
      await enter(page, mine);
      await t.until(() => views[0].game.state.counts[0] < hand.length || views[0].game.state.turn !== 0, 'the second try');
    },
    'a table with the storage blocked': async (t) => {
      const page = await t.page({ prefs: false });
      await page.addInitScript(() => {
        for (const name of ['localStorage', 'sessionStorage', 'indexedDB']) Object.defineProperty(window, name, { get: () => { throw new DOMException('e2e', 'SecurityError'); } });
      });
      await page.goto(t.base);
      await page.locator('input[autocomplete=nickname]').fill('Anna');
      await page.locator('.home .btn.primary').last().click();
      await page.locator('.lobby').waitFor();
      await page.waitForTimeout(400); // src/lib/scrolling.ts: nothing to click while the page scrolls
      await page.getByRole('button', { name: /Bot/ }).last().click();
      await page.locator('.lobby .player').nth(1).waitFor();
      await page.locator('.go .btn.primary').click();
      await page.locator('.hand').waitFor();
    },
    'the host leaves, the table goes on': async (t) => {
      const { tb } = await myMove(t);
      const [anna, ben] = [await at(t, tb, 0, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), await at(t, tb, 1)];
      await ben.locator('.hand').waitFor();
      await anna.locator(HAND).first().waitFor();
      await settings(anna).click();
      // "Yes, end it" comes up where "End the game" was: a double tap only asks.
      await anna.waitForTimeout(600);
      await tapTwice(anna, anna.locator('ewo-sheet[open] .game .pair button').first());
      await anna.waitForTimeout(700);
      await anna.getByRole('button', { name: 'Keep playing' }).click();
      await anna.getByRole('button', { name: /Leave/ }).first().click();
      await anna.waitForTimeout(600);
      await anna.locator('.danger-fill').click();
      await anna.locator('.home h1').waitFor();
      assert.equal(await kept(anna, `yksi:seat:${tb.code}`), null);
      await settings(ben).click();
      await ben.getByRole('button', { name: /End/ }).first().click();
      await ben.waitForTimeout(600);
      await ben.locator('.danger-fill').click();
      await ben.locator('.final').waitFor();
    },
    'a table that is gone says so': async (t) => {
      const page = await t.page({ storage: seatOf({ code: 'BCDF', player: 'x', token: 'y' }) });
      t.quiet(/404/);
      await page.goto(`${t.base}/BCDF`);
      await page.locator('.gone .btn').click();
      await page.locator('.home h1').waitFor();
    },
  },
};
