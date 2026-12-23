'use strict';

/**
 * Game rules. All money values are integers in LAKH (1 crore = 100 lakh)
 * so we never suffer floating point errors.
 */
module.exports = {
  MIN_PLAYERS: 2,
  MAX_PLAYERS: 8,
  PLAYER_SOURCE: 'ipl',   // 'ipl' = real IPL data (data/ipl-players.json); 'legacy' = old fictional ratings
  BUDGET: 10000,          // Rs 100 crore
  INCREMENT: 25,          // fixed bid increment: Rs 25 lakh
  FIRST_TIMER_MS: 15000,  // time on the clock when a player comes up
  BID_TIMER_MS: 10000,    // clock resets to this after every valid bid
  MAX_SQUAD: 15,
  MIN_SQUAD: 11,          // a purse reserve is enforced so every team can reach this
  MIN_BASE: 50,           // cheapest base price in the pool (used for the reserve)
  POOL_SIZE: 0,           // 0 = whole pool (override in tests)
  HOST_GRACE_MS: 45000,   // host disconnected this long -> host passes to someone else
  ROOM_TTL_MS: 6 * 60 * 60 * 1000
};
