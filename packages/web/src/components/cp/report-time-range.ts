function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function localMinute(date: Date): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function recentRange(days: number) {
  const now = new Date();
  const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: localMinute(start), to: localMinute(now) };
}

// Audit, metering and export all use inclusive timestamps. A datetime-local
// control specifies a whole minute, including when the two inputs are equal.
export function reportBoundary(value: string, edge: "from" | "to"): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  if (edge === "to") date.setSeconds(59, 999);
  return date.toISOString();
}
