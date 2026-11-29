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

// asctime: Sun Nov  6 08:49:37 1994  (day may be 1 or 2 digits, 1-digit padded with space)
const ASCTIME_RE = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/

function buildDate (year, month, day, hour, minute, second) {
  if (month === undefined) return undefined
  if (day < 1 || day > 31) return undefined
  if (hour > 23 || minute > 59 || second > 59) return undefined
  const d = new Date(Date.UTC(year, month, day, hour, minute, second))
  // Validate that the date components didn't roll over (e.g. Feb 30)
  if (d.getUTCFullYear() !== year ||
      d.getUTCMonth() !== month ||
      d.getUTCDate() !== day ||
      d.getUTCHours() !== hour ||
      d.getUTCMinutes() !== minute ||
      d.getUTCSeconds() !== second) {
    return undefined
  }
  return d
}

function parseHttpDate (date) {
  if (typeof date !== 'string') return undefined
  if (date.length === 0) return undefined

  let m = IMF_RE.exec(date)
  if (m !== null) {
    const month = MONTHS[m[3]]
    const day = parseInt(m[2], 10)
    const year = parseInt(m[4], 10)
    const hour = parseInt(m[5], 10)
    const minute = parseInt(m[6], 10)
    const second = parseInt(m[7], 10)
    return buildDate(year, month, day, hour, minute, second)
  }

  m = RFC850_RE.exec(date)
  if (m !== null) {
    const month = MONTHS[m[3]]
    const day = parseInt(m[2], 10)
    let year = parseInt(m[4], 10)
    year = year <= 69 ? 2000 + year : 1900 + year
    const hour = parseInt(m[5], 10)
    const minute = parseInt(m[6], 10)
    const second = parseInt(m[7], 10)
    return buildDate(year, month, day, hour, minute, second)
  }

  m = ASCTIME_RE.exec(date)
  if (m !== null) {
    const month = MONTHS[m[2]]
    const day = parseInt(m[3], 10)
    const hour = parseInt(m[4], 10)
    const minute = parseInt(m[5], 10)
    const second = parseInt(m[6], 10)
    const year = parseInt(m[7], 10)
    return buildDate(year, month, day, hour, minute, second)
  }

  return undefined
}

module.exports = { parseHttpDate }