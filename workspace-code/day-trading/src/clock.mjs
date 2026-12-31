/** The NYSE regular session (9:30 AM to 4:00 PM Eastern), its holidays and 1:00 PM early closes. */
const HOLIDAYS = {
  2026: ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03',
    '2026-09-07', '2026-11-26', '2026-12-25'],
  2027: ['2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05',
    '2027-09-06', '2027-11-25', '2027-12-24']
};
const EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);
export const OPEN_MINUTE = 9 * 60 + 30;
export const MINUTE = 60_000;

const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

const HOUR = 60 * MINUTE;
const hours = new Map(); // the slow formatter runs once per hour of prices, since Eastern time only shifts on the hour

/** The Eastern date (YYYY-MM-DD) and minutes since midnight of a moment. */
export function easternClock(ms) {
  const hour = Math.floor(ms / HOUR);
  if (!hours.has(hour)) {
    const p = Object.fromEntries(eastern.formatToParts(new Date(hour * HOUR)).map(part => [part.type, part.value]));
    hours.set(hour, { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) });
  }
  const { date, minutes } = hours.get(hour);
  return { date, minutes: minutes + Math.floor((ms - hour * HOUR) / MINUTE) };
}

export function isSession(date) {
  const holidays = HOLIDAYS[Number(date.slice(0, 4))];
  if (!holidays) throw new Error(`No NYSE holiday calendar for ${date.slice(0, 4)}; add it to src/clock.mjs`);
  return ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) && !holidays.includes(date);
}

export const closeMinute = date => (EARLY_CLOSES.has(date) ? 13 * 60 : 16 * 60);

/** Where a moment falls in the trading day. `phase` is closed, before, open or after. */
export function session(ms) {
  const { date, minutes } = easternClock(ms);
  if (!isSession(date)) return { date, minutes, phase: 'closed' };
  const close = closeMinute(date);
  const phase = minutes < OPEN_MINUTE ? 'before' : minutes < close ? 'open' : 'after';
  return { date, minutes, phase, sinceOpen: minutes - OPEN_MINUTE, untilClose: close - minutes };
}

/** "10:42 AM ET" */
export function clockText(ms) {
  const { minutes } = easternClock(ms);
  const hour = Math.floor(minutes / 60);
  return `${(hour + 11) % 12 + 1}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'} ET`;
}
