const MONTHS = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11
}

const SHORT_DAYS = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6
}

const LONG_DAYS = {
  Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3,
  Thursday: 4, Friday: 5, Saturday: 6
}

// IMF-fixdate: Sun, 06 Nov 1994 08:49:37 GMT
const IMF_RE = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/

// RFC850: Sunday, 06-Nov-94 08:49:37 GMT
const RFC850_RE = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/

// asctime: Sun Nov  6 08:49:37 1994  (day may be 1 or 2 digits, single-digit padded with space)
const ASCTIME_RE = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/

function validTime (h, m, s) {
  return h >= 0 && h <= 23 && m >= 0 && m <= 59 && s >= 0 && s <= 59
}

function validDay (d) {
  return d >= 1 && d <= 31
}

function parseHttpDate (date) {
  if (typeof date !== 'string') return undefined
  if (date.length === 0) return undefined

  let m = IMF_RE.exec(date)
  if (m !== null) {
    const day = parseInt(m[2], 10)
    const month = MONTHS[m[3]]
    const year = parseInt(m[4], 10)
    const h = parseInt(m[5], 10)
    const mi = parseInt(m[6], 10)
    const s = parseInt(m[7], 10)
    if (!validDay(day) || !validTime(h, mi, s)) return undefined
    return new Date(Date.UTC(year, month, day, h, mi, s))
  }

  m = RFC850_RE.exec(date)
  if (m !== null) {
    const day = parseInt(m[2], 10)
    const month = MONTHS[m[3]]
    let year = parseInt(m[4], 10)
    year = year <= 69 ? 2000 + year : 1900 + year
    const h = parseInt(m[5], 10)
    const mi = parseInt(m[6], 10)
    const s = parseInt(m[7], 10)
    if (!validDay(day) || !validTime(h, mi, s)) return undefined
    return new Date(Date.UTC(year, month, day, h, mi, s))
  }

  m = ASCTIME_RE.exec(date)
  if (m !== null) {
    const day = parseInt(m[3], 10)
    const month = MONTHS[m[2]]
    const h = parseInt(m[4], 10)
    const mi = parseInt(m[5], 10)
    const s = parseInt(m[6], 10)
    const year = parseInt(m[7], 10)
    if (!validDay(day) || !validTime(h, mi, s)) return undefined
    return new Date(Date.UTC(year, month, day, h, mi, s))
  }

  return undefined
}

module.exports = { parseHttpDate }