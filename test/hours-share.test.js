import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOpen, parseHours } from '../src/hours.js';
import { encodeState, decodeState } from '../src/share.js';

// 2026-12-07 is a Monday
const at = (day, hh, mm = 0) => new Date(2026, 11, 7 + ((day + 6) % 7), hh, mm);
const MON = 1, SAT = 6, SUN = 0, TUE = 2;

test('simple weekday ranges', () => {
  const h = 'Mo-Fr 08:00-18:00; Sa 10:00-17:00; Su off';
  assert.equal(isOpen(h, at(MON, 9)), true);
  assert.equal(isOpen(h, at(MON, 18)), false);
  assert.equal(isOpen(h, at(SAT, 9, 59)), false);
  assert.equal(isOpen(h, at(SAT, 10)), true);
  assert.equal(isOpen(h, at(SUN, 12)), false);
});

test('24/7, no days, split times', () => {
  assert.equal(isOpen('24/7', at(SUN, 3)), true);
  assert.equal(isOpen('09:00-17:00', at(SUN, 10)), true);
  const h = 'Mo-Sa 11:00-14:00,17:00-22:00';
  assert.equal(isOpen(h, at(TUE, 15)), false);
  assert.equal(isOpen(h, at(TUE, 18)), true);
});

test('past midnight carries into the next day', () => {
  const h = 'Tu-Sa 17:00-02:00';
  assert.equal(isOpen(h, at(TUE, 23)), true);
  assert.equal(isOpen(h, at(TUE + 1, 1, 30)), true); // Wed 01:30, from Tue
  assert.equal(isOpen(h, at(TUE, 1)), false); // Tue 01:00, Mon closed
  assert.equal(isOpen(h, at(SUN, 1)), true); // Sun 01:00, from Sat
});

test('later rules override, wrap-around day ranges, comma between rules', () => {
  assert.equal(isOpen('Mo-Su 10:00-22:00; We off', at(3, 12)), false);
  assert.equal(isOpen('Fr-Mo 10:00-12:00', at(SUN, 11)), true);
  assert.equal(isOpen('Fr-Mo 10:00-12:00', at(TUE, 11)), false);
  assert.equal(isOpen('Mo-Fr 09:00-17:00, Sa 10:00-14:00', at(SAT, 11)), true);
});

test('unknown or exotic formats give null', () => {
  assert.equal(isOpen(null), null);
  assert.equal(isOpen('Jan-Mar Mo-Fr 08:00-12:00'), null);
  assert.equal(isOpen('by appointment'), null);
  assert.equal(parseHours('PH off'), null);
  assert.notEqual(parseHours('Mo-Fr 08:00-18:00; PH off'), null);
});

test('share link round-trips', () => {
  const s = {
    obj: 'sum', kinds: new Set(['cafe', 'restaurant']), anywhere: false, openNow: true,
    friends: [{ lat: 51.84123, lon: 5.85, mode: 'walk', name: 'Anna, the 1st' }, { lat: 51.8, lon: 5.9, mode: 'car', name: '' }],
  };
  const d = decodeState('#' + encodeState(s));
  assert.equal(d.obj, 'sum');
  assert.deepEqual([...d.kinds].sort(), ['cafe', 'restaurant']);
  assert.equal(d.openNow, true);
  assert.equal(d.anywhere, false);
  assert.deepEqual(d.friends, s.friends);
  const any = decodeState('#' + encodeState({ ...s, anywhere: true }));
  assert.equal(any.anywhere, true);
});

test('bad share links are cleaned up', () => {
  const d = decodeState('#f=999,5,bike,X&f=51,5,plane,Y&o=evil&m=casino');
  assert.equal(d.friends.length, 1);
  assert.equal(d.friends[0].mode, 'bike');
  assert.equal(d.obj, 'max');
  assert.equal(d.kinds.size, 3);
});
