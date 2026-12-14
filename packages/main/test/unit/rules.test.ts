import { describe, expect, it } from 'vitest';

import { roomRulesFrom } from '../../src/protocol/majsoul/rules.js';
import { STANDARD_RULES } from '../../src/protocol/room-rules.js';

/** The `gameConfig` a handshake carries, built from its room rules. */
const config = (detailRule: Record<string, number>) => ({
  mode: { detailRule: { disableAngangGuoshi: 0, xuezhandaodi: 0, ...detailRule } },
});

describe('reading the room rules', () => {
  it('allows a custom room to disable robbing a concealed kan with kokushi', () => {
    expect(roomRulesFrom(config({ disableAngangGuoshi: 1 }), 4).canRobClosedKan).toBe(false);
    expect(roomRulesFrom(config({}), 3).canRobClosedKan).toBe(true);
  });

  it('leaves a plain room alone', () => {
    expect(roomRulesFrom(config({}), 4)).toEqual(STANDARD_RULES);
    expect(roomRulesFrom({ mode: { detailRule: null } }, 4)).toEqual(STANDARD_RULES);
    expect(roomRulesFrom(null, 4)).toEqual(STANDARD_RULES);
    expect(roomRulesFrom({ mode: null }, 4)).toEqual(STANDARD_RULES);
  });

  it('answers sanma from the table, not from the room options', () => {
    expect(roomRulesFrom(config({}), 3).is3p).toBe(true);
    expect(roomRulesFrom(config({}), 4).is3p).toBe(false);
  });

  it('recognizes a blood-battle room', () => {
    expect(roomRulesFrom(config({ xuezhandaodi: 1 }), 4).riichiSurvivesRon).toBe(true);
  });
});
