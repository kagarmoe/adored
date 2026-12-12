"use client";

import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui";

export function AsyncActionButton({
  action,
  label,
  busyLabel = "Just a moment…",
  variant = "ghost",
  align = "start",
  title,
  ariaLabel,
  fullWidth = false,
  className,
}: {
  action: () => Promise<void>;
  label: string;
  busyLabel?: string;
  variant?: "primary" | "secondary" | "ghost";
  align?: "start" | "end";
  title?: string;
  ariaLabel?: string;
  /** Full width below `md` (the phone action bar), natural width above. */
  fullWidth?: boolean;
  className?: string;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  async function run() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError("That didn't go through — give it another try in a moment.");
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <div className={`flex flex-col gap-1 ${align === "end" ? "items-end" : "items-start"}${fullWidth ? " w-full md:w-auto" : ""}`}>
      <Button
        type="button"
        variant={variant}
        className={[fullWidth && "w-full md:w-auto", className].filter(Boolean).join(" ") || undefined}
        onClick={run}
        disabled={busy}
        title={title}
        aria-busy={busy}
        aria-label={busy ? undefined : ariaLabel}
      >
        {busy ? busyLabel : label}
      </Button>
      {error && (
        <span role="status" className="text-sm text-ink-soft">
          {error}
        </span>
      )}
    </div>
  );
}
