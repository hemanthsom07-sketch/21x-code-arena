/** Release times for "Schedule all": challenge `day_number` n opens at start + (n - 1) * stepHours (default 24 h). Pure, so it is unit-tested. */
export function releaseTimes(startIso: string, days: number[], stepHours = 24): Map<number, string> {
  const t0 = Date.parse(startIso)
  if (!Number.isFinite(t0)) throw new Error('Enter a valid start date and time.')
  if (!Number.isFinite(stepHours) || stepHours <= 0 || stepHours > 24 * 31) throw new Error('Hours between questions must be between 1 and 744.')
  const out = new Map<number, string>()
  for (const d of days) {
    if (!Number.isInteger(d) || d < 1) throw new Error(`Invalid day number: ${d}`)
    out.set(d, new Date(t0 + (d - 1) * stepHours * 3_600_000).toISOString())
  }
  return out
}
