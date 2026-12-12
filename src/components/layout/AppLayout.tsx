"use client";

import React from "react";
import { Header } from "./Header";
import { Breadcrumbs } from "./Breadcrumbs";
import { PageContainer } from "./PageContainer";

interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface AppLayoutProps {
  breadcrumbs?: BreadcrumbItem[];
  actions?: React.ReactNode;
  /** The page renders an ActionBar: reserve room so it never covers the last row or footer. */
  reserveActionBar?: boolean;
  children: React.ReactNode;
}

export function AppLayout({ breadcrumbs, actions, reserveActionBar, children }: AppLayoutProps) {
  return (
    <div data-app-shell className={`flex min-h-screen flex-col ${reserveActionBar ? "pb-36 md:pb-0 [@media(max-height:500px)]:pb-0" : ""}`}>
      <Header />

      <main className="flex-1 pt-20">
        <PageContainer>
          {(breadcrumbs || actions) && (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              {breadcrumbs ? <Breadcrumbs items={breadcrumbs} /> : <span />}
              {actions && (
                <div className="mb-6 flex w-full shrink-0 justify-start sm:w-auto sm:justify-end">
                  {actions}
                </div>
              )}
            </div>
          )}
          {children}
        </PageContainer>
      </main>

      <footer className="border-t border-hairline py-4 text-center text-sm text-ink-soft">
        <p>Adored &middot; Find the things you love</p>
      </footer>
    </div>
  );
}
