/* A small reader for the common forms of OpenStreetMap opening_hours, e.g.
   "Mo-Fr 08:00-18:00; Sa 10:00-17:00; Su off", "24/7", "Tu-Su 17:00-01:00".
   Anything more exotic (months, holidays only, week numbers, comments) gives null = unknown. */

const DAY = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };
const DAY_RE = '(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)';

function parseDays(spec) {
  const days = new Set();
  let holidayOnly = true;
  for (const tok of spec.split(',')) {
    const t = tok.trim();
    if (t === 'PH' || t === 'SH') continue;
    holidayOnly = false;
    const m = t.match(/^(Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su))?$/);
    if (!m) return null;
    const a = DAY[m[1]], b = m[2] ? DAY[m[2]] : a;
    for (let d = a; ; d = (d + 1) % 7) { days.add(d); if (d === b) break; }
  }
  return holidayOnly ? 'holiday' : days;
}

function parseTimes(spec) {
  if (/^(off|closed)$/i.test(spec)) return [];
  const out = [];
  for (const tok of spec.split(',')) {
    const t = tok.trim();
    let m = t.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\+?$/);
    if (m) {
      const s = +m[1] * 60 + +m[2];
      let e = +m[3] * 60 + +m[4];
      if (e <= s) e += 1440;
      out.push([s, e]);
      continue;
    }
    m = t.match(/^(\d{1,2}):(\d{2})\+$/);
    if (m) { out.push([+m[1] * 60 + +m[2], 1440]); continue; }
    return null;
  }
  return out;
}

/** Weekly schedule: week[day] = [[startMin, endMin], ...] (end may pass 1440), or null. */
export function parseHours(str) {
  if (!str) return null;
  const s = str.trim();
  if (s === '24/7') return Array.from({ length: 7 }, () => [[0, 1440]]);
  const week = Array.from({ length: 7 }, () => []);
  const rules = s.split(new RegExp(`;|,\\s*(?=${DAY_RE}\\b)|\\|\\|`));
  let any = false;
  for (const r of rules) {
    const rule = r.trim();
    if (!rule) continue;
    const m = rule.match(new RegExp(`^(${DAY_RE}(?:\\s*[-,]\\s*${DAY_RE})*)(?:\\s+(.*))?$`));
    let days, timeSpec;
    if (m) { days = parseDays(m[1]); timeSpec = (m[2] || '').trim(); }
    else { days = new Set([0, 1, 2, 3, 4, 5, 6]); timeSpec = rule; }
    if (days === null) return null;
    if (days === 'holiday') continue;
    const times = timeSpec === '' ? [[0, 1440]] : parseTimes(timeSpec);
    if (times === null) return null;
    for (const d of days) week[d] = times;
    any = true;
  }
  return any ? week : null;
}

/** true / false, or null when the hours are missing or not understood. */
export function isOpen(str, date = new Date()) {
  const week = parseHours(str);
  if (!week) return null;
  const d = date.getDay(), t = date.getHours() * 60 + date.getMinutes();
  if (week[d].some(([s, e]) => s <= t && t < e)) return true;
  const prev = week[(d + 6) % 7];
  return prev.some(([s, e]) => e > 1440 && s <= t + 1440 && t + 1440 < e);
}
