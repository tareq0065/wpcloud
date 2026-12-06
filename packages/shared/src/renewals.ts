import type { UserRecord } from "./schemas.js";

/**
 * Adds a whole number of calendar years in UTC, clamping the day of month
 * to the last valid day of the target month (e.g., 2024-02-29 + 1 year -> 2025-02-28).
 */
export function computeNextRenewalDate(baseIso: string, years: number): string {
  const baseDate = new Date(baseIso);
  if (Number.isNaN(baseDate.getTime())) {
    throw new Error(`Invalid renewal base date: ${baseIso}`);
  }
  if (!Number.isInteger(years) || years < 1) {
    throw new Error(
      `Billing cycle years must be an integer >= 1 (received: ${years})`
    );
  }

  const targetYear = baseDate.getUTCFullYear() + years;
  const month = baseDate.getUTCMonth();
  const day = baseDate.getUTCDate();
  const maxDayInMonth = new Date(
    Date.UTC(targetYear, month + 1, 0)
  ).getUTCDate();
  const clampedDay = Math.min(day, maxDayInMonth);

  return new Date(
    Date.UTC(
      targetYear,
      month,
      clampedDay,
      baseDate.getUTCHours(),
      baseDate.getUTCMinutes(),
      baseDate.getUTCSeconds(),
      baseDate.getUTCMilliseconds()
    )
  ).toISOString();
}

/**
 * Evaluates a customer's annual renewal status at nowMs.
 * When autoRenew is enabled and renewalDate <= nowMs, advances nextRenewalDate
 * in billingCycleYears increments until it is strictly after nowMs.
 */
export function evaluateUserRenewal(
  user: Pick<UserRecord, "renewalDate" | "billingCycleYears" | "autoRenew">,
  nowMs = Date.now()
): { expired: boolean; rolledOver: boolean; nextRenewalDate: string } {
  const initialMs = Date.parse(user.renewalDate);
  if (Number.isNaN(initialMs)) {
    throw new Error(`Invalid user renewalDate: ${user.renewalDate}`);
  }

  let currentIso = new Date(initialMs).toISOString();
  if (initialMs > nowMs) {
    return {
      expired: false,
      rolledOver: false,
      nextRenewalDate: currentIso,
    };
  }

  if (!user.autoRenew) {
    return {
      expired: true,
      rolledOver: false,
      nextRenewalDate: currentIso,
    };
  }

  const cycleYears =
    Number.isInteger(user.billingCycleYears) && user.billingCycleYears >= 1
      ? user.billingCycleYears
      : 1;

  let currentMs = initialMs;
  let rolledOver = false;
  while (currentMs <= nowMs) {
    currentIso = computeNextRenewalDate(currentIso, cycleYears);
    currentMs = Date.parse(currentIso);
    rolledOver = true;
  }

  return {
    expired: false,
    rolledOver,
    nextRenewalDate: currentIso,
  };
}

