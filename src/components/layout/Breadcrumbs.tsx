import Link from "next/link";

interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface BreadcrumbsProps {
  items: BreadcrumbItem[];
}

function BackChevron() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      <path
        d="M15 6l-6 6 6 6"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}

export function Breadcrumbs({ items }: BreadcrumbsProps) {
  const parent = items.length >= 2 ? items[items.length - 2] : undefined;
  const backHref = parent?.href;

  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-ink-soft mb-6">
      {parent && backHref && (
        <>
          <Link
            href={backHref}
            aria-hidden="true"
            tabIndex={-1}
            className="hidden sm:flex h-11 w-11 -my-3 -ml-4 items-center justify-center text-primary hover:text-primary-hover"
          >
            <BackChevron />
          </Link>
          <Link
            href={backHref}
            aria-label={`Back to ${parent.label}`}
            className="flex sm:hidden min-h-11 -my-3 -ml-2 items-center gap-1 rounded-control text-primary hover:text-primary-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-primary"
          >
            <BackChevron />
            <span className="truncate max-w-[70vw] pr-2">{parent.label}</span>
          </Link>
        </>
      )}
      <div
        className={`${backHref ? "hidden sm:flex" : "flex"} items-center gap-2 overflow-x-auto`}
      >
        {items.map((item, index) => (
          <div key={index} className="flex items-center gap-2 whitespace-nowrap">
            {index > 0 && <span className="text-ink-soft">/</span>}
            {item.href ? (
              <Link
                href={item.href}
                className="text-primary hover:text-primary-hover hover:underline"
              >
                {item.label}
              </Link>
            ) : (
              <span className="text-ink font-medium">{item.label}</span>
            )}
          </div>
        ))}
      </div>
    </nav>
  );
}
