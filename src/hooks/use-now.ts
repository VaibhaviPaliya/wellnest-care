import { useEffect, useState } from "react";

/** The current time, refreshed every `everyMs` so time-based choices (like booking slots) drop off as they pass. */
export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
