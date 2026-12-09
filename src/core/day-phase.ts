export type DayPhase = "morning" | "afternoon" | "evening" | "night";

export function currentDayPhase(now: Date = new Date()): DayPhase {
  const hour = now.getHours();
  if (hour >= 5 && hour < 11) return "morning";
  if (hour >= 11 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 22) return "evening";
  return "night";
}
