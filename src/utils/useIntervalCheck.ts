import { useEffect, useRef, useState } from "react";

/**
 * Poll checkFn every intervalMs and return its latest value.
 * checkFn lives in a ref: an inline arrow at the call site would otherwise
 * get a new identity every render, tearing down and recreating the interval
 * (and running check() synchronously per render). Deps are [intervalMs].
 */
export function useIntervalCheck<T>(checkFn: () => T, intervalMs: number = 10000): T {
  const [value, setValue] = useState<T>(() => checkFn());
  const checkFnRef = useRef(checkFn);
  checkFnRef.current = checkFn;

  useEffect(() => {
    const check = () => setValue(checkFnRef.current());
    check();
    const interval = setInterval(check, intervalMs);
    return () => clearInterval(interval);
  }, [intervalMs]);

  return value;
}
