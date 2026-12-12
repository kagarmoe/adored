"use client";

import { useCallback, useEffect, useState } from "react";
import { createAuthClient } from "better-auth/react";

interface ClientSession {
  user: {
    id: string;
    email: string;
    name?: string | null;
  };
}

const baseURL =
  typeof window !== "undefined"
    ? `${window.location.origin}/api/auth`
    : "http://localhost/api/auth";

export const authClient = createAuthClient({
  baseURL,
});

export function isClientDevAuthBypassEnabled(): boolean {
  return process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_AUTH_BYPASS === "1";
}

async function readDevSession(): Promise<ClientSession | null> {
  const response = await fetch("/api/users/me");
  if (!response.ok) return null;
  const user = await response.json();
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
    },
  };
}

function useDevSession() {
  const [data, setData] = useState<ClientSession | null>(null);
  const [isPending, setIsPending] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const refetch = useCallback(async () => {
    setIsPending(true);
    try {
      const session = await readDevSession();
      setData(session);
      setError(null);
      return { data: session, error: null };
    } catch (err) {
      const nextError = err instanceof Error ? err : new Error("Unable to read dev session");
      setData(null);
      setError(nextError);
      return { data: null, error: nextError };
    } finally {
      setIsPending(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readDevSession()
      .then((session) => {
        if (cancelled) return;
        setData(session);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setData(null);
        setError(err instanceof Error ? err : new Error("Unable to read dev session"));
      })
      .finally(() => {
        if (!cancelled) setIsPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { data, isPending, error, refetch };
}

export const useSession = isClientDevAuthBypassEnabled()
  ? useDevSession
  : authClient.useSession;
export const { signIn, signOut } = authClient;
