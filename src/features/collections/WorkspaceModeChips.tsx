import { buttonVariants } from "@/components/ui";
import Link from "next/link";

export type WorkspaceMode = "build" | "sort" | "decide";

const MODES: { mode: WorkspaceMode; label: string; path: string }[] = [
  { mode: "build", label: "Build", path: "" },
  { mode: "sort", label: "Sort", path: "/sort" },
  { mode: "decide", label: "Decide", path: "/results" },
];

interface WorkspaceModeChipsProps {
  base: string;
  activeMode: WorkspaceMode;
  /** False on section pages (Pool/Items) where the active chip links to the
   *  section root, not this page: aria-current becomes "true", not "page". */
  activeExact?: boolean;
}

export function WorkspaceModeChips({ base, activeMode, activeExact = true }: WorkspaceModeChipsProps) {
  return (
    <nav aria-label="Workspace mode" className="flex flex-wrap gap-2">
      {MODES.map(({ mode, label, path }) => {
        const isActive = mode === activeMode;
        return (
          <Link
            key={mode}
            href={`${base}${path}`}
            aria-current={isActive ? (activeExact ? "page" : "true") : undefined}
            className={
              isActive
                ?
                  `${buttonVariants({ variant: "ghost", size: "md" })} bg-content-mid text-ink ring-1 ring-primary hover:bg-content-mid`
                : buttonVariants({ variant: "ghost", size: "md" })
            }
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
