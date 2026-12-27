import { AppLayout } from "@/components/layout";

export default function CollectionsLoading() {
  return (
    <AppLayout>
      <div role="status" aria-live="polite" aria-label="Loading collections" className="space-y-6 py-4">
        <div className="h-8 w-48 animate-pulse rounded bg-hairline" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-48 animate-pulse rounded-lg border border-hairline bg-surface" />
          ))}
        </div>
      </div>
    </AppLayout>
  );
}
