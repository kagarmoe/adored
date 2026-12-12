"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui";
import { AsyncActionButton } from "@/features/sorting/AsyncActionButton";
import { isIdShaped } from "@/lib/id";

interface ArchivedNoticeProps {
  kind: "item" | "collection";
  id: string;
}

export function ArchivedNotice({ kind, id }: ArchivedNoticeProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    containerRef.current?.focus();
  }, []);

  function hrefWithoutRemoved() {
    const params = new URLSearchParams(searchParams);
    params.delete("removed");
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }

  function leave() {
    router.replace(hrefWithoutRemoved());
    document.querySelector<HTMLElement>("main h1")?.focus();
  }

  async function restore() {
    const safe = encodeURIComponent(id);
    const res =
      kind === "item"
        ? await fetch(`/api/items/${safe}/restore`, { method: "POST" })
        : await fetch(`/api/collections/${safe}/restore`, { method: "POST" });
    if (!res.ok) throw new Error("restore failed");
    leave();
  }

  if (!isIdShaped(id)) return null;

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      role="status"
      className="flex flex-col gap-3 rounded-card bg-glass p-4 ring-1 ring-rim focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 sm:flex-row sm:items-center sm:justify-between"
    >
      <span className="text-sm text-ink">
        Archived. You&rsquo;ll find it under Archived.
      </span>
      <div className="flex items-center gap-2">
        <AsyncActionButton
          action={restore}
          label="Undo"
          busyLabel="Bringing it back…"
        />
        <Button variant="ghost" onClick={leave}>
          Done
        </Button>
      </div>
    </div>
  );
}
