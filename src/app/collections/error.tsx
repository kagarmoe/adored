"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AppLayout } from "@/components/layout";
import { Button, buttonVariants } from "@/components/ui";

export default function CollectionsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Collections route error", error);
  }, [error]);

  return (
    <AppLayout>
      <div role="alert" className="mx-auto max-w-md space-y-4 py-12 text-center">
        <h1 className="text-xl font-semibold text-ink">Something went wrong</h1>
        <p className="text-sm text-ink-soft">
          We couldn&apos;t load this page right now. You can try again or return to your collections.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Button type="button" onClick={reset}>
            Try again
          </Button>
          <Link href="/collections" className={buttonVariants({ variant: "secondary" })}>
            All collections
          </Link>
        </div>
      </div>
    </AppLayout>
  );
}
