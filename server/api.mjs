// The rooms over HTTP, on Folio's shared room API (vendor/ewo/server/room-api.mjs): the routes, body
// limits, errors and the event stream are there; here is what's Yksi's.
//
// The actions a page posts to /api/rooms/:code/<action>, with its token in `x-yksi-token`: settings, sit,
// move, next, order, shuffle, start, stop, rematch, bot, avatar, kick, leave. In a game, `move` carries a
// move for your seat, your turn or not: {move: {type: 'play', card, colour?, call?}}, {move: {type: 'draw'}},
// {move: {type: 'catch'}} …
//
// The stream's one event: `view` (the room as this page may see it, on every change).

import { GameError, CLOCKS, DEFAULT_SETTINGS, LIMITS, MOVE_SECONDS } from './rooms.mjs';
import { PLAYERS, RULES, TARGETS } from './rules.mjs';
import { LEVELS } from './bots.mjs';
import { createRoomApi } from '../vendor/ewo/server/room-api.mjs';

/**
 * @param {{ games: ReturnType<typeof import('./rooms.mjs').createRooms> }} options
 */
export function createApi({ games }) {
  return createRoomApi({
    games,
    token: 'x-yksi-token',
    errors: [GameError],
    config: () => ({
      clocks: CLOCKS,
      moveSeconds: MOVE_SECONDS,
      players: PLAYERS,
      seats: LIMITS.seats,
      targets: TARGETS,
      levels: LEVELS,
      defaults: { ...DEFAULT_SETTINGS, rules: RULES },
    }),
  });
}
