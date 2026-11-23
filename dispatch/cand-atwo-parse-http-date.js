'use strict';

const MONTHS = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11
};

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (m === 1 && isLeapYear(y)) return 29;
  return days[m];
}

function validTime(h, mi, s) {
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 && s >= 0 && s <= 59;
}

function validDate(y, m, d) {
  if (m < 0 || m > 11) return false;
  if (d < 1 || d > daysInMonth(y, m)) return false;
  return true;
}

function makeDate(y, m, d, h, mi, s) {
  if (!validDate(y, m, d)) return undefined;
  if (!validTime(h, mi, s)) return undefined;
  const ms = Date.UTC(y, m, d, h, mi, s);
  const dt = new Date(ms);
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m ||
    dt.getUTCDate() !== d ||
    dt.getUTCHours() !== h ||
    dt.getUTCMinutes() !== mi ||
    dt.getUTCSeconds() !== s
  ) {
    return undefined;
  }
  return dt;
}

function parseImfFixdate(str) {
  const re = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
  const m = re.exec(str);
  if (!m) return undefined;
  const dayName = m[1];
  const day = Number(m[2]);
  const month = MONTHS[m[3]];
  const year = Number(m[4]);
  const h = Number(m[5]);
  const mi = Number(m[6]);
  const s = Number(m[7]);
  const dt = makeDate(year, month, day, h, mi, s);
  if (!dt) return undefined;
  if (SHORT_DAYS[dt.getUTCDay()] !== dayName) return undefined;
  return dt;
}

function parseRfc850(str) {
  const re = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
  const m = re.exec(str);
  if (!m) return undefined;
  const dayName = m[1];
  const day = Number(m[2]);
  const month = MONTHS[m[3]];
  const yy = Number(m[4]);
  const year = yy <= 69 ? 2000 + yy : 1900 + yy;
  const h = Number(m[5]);
  const mi = Number(m[6]);
  const s = Number(m[7]);
  const dt = makeDate(year, month, day, h, mi, s);
  if (!dt) return undefined;
  if (LONG_DAYS[dt.getUTCDay()] !== dayName) return undefined;
  return dt;
}

function parseAsctime(str) {
  const re = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;
  const m = re.exec(str);
  if (!m) return undefined;
  const dayName = m[1];
  const month = MONTHS[m[2]];
  const day = Number(m[3].trim());
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = Number(m[6]);
  const year = Number(m[7]);
  const dt = makeDate(year, month, day, h, mi, s);
  if (!dt) return undefined;
  if (SHORT_DAYS[dt.getUTCDay()] !== dayName) return undefined;
  return dt;
}

function parseHttpDate(str) {
  if (typeof str !== 'string' || str.length === 0) return undefined;
  try {
    return parseImfFixdate(str) || parseRfc850(str) || parseAsctime(str);
  } catch (e) {
    return undefined;
  }
}

module.exports = { parseHttpDate };
