'use strict';

/**
 * Room storage. Today: in-memory Map. To add persistence later, implement the
 * same small interface (get / set / delete / has / values / size) on top of
 * Redis or a database, using Room#serialize() as the snapshot format.
 */
class MemoryStore {
  constructor() { this.rooms = new Map(); }
  get(code) { return this.rooms.get(code); }
  set(code, room) { this.rooms.set(code, room); return room; }
  has(code) { return this.rooms.has(code); }
  delete(code) { return this.rooms.delete(code); }
  values() { return [...this.rooms.values()]; }
  get size() { return this.rooms.size; }
}

module.exports = { MemoryStore };
