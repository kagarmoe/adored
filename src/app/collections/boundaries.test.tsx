// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CollectionsLoading from "./loading";
import CollectionsError from "./error";

vi.mock("@/components/layout", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div data-testid="app-shell">{children}</div>,
}));

describe("collections route boundaries", () => {
  it("renders loading shell inside AppLayout with status role", () => {
    render(<CollectionsLoading />);
    expect(screen.getByTestId("app-shell")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading collections" })).toBeInTheDocument();
  });

  it("renders error boundary inside AppLayout and invokes reset on retry", async () => {
    const user = userEvent.setup();
    const reset = vi.fn();
    render(<CollectionsError error={new Error("boom")} reset={reset} />);
    expect(screen.getByTestId("app-shell")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledOnce();
  });
});
