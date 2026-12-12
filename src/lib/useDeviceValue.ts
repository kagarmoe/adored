"use client";

import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

export function useDeviceValue<T extends string | number | boolean | null>(
  read: () => T,
  serverValue: T,
): T {
  return useSyncExternalStore(noSubscribe, read, () => serverValue);
}
