// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { InviteForm } from "./InviteForm";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function emailField(): HTMLInputElement {
  return screen.getByPlaceholderText("curator@example.com") as HTMLInputElement;
}

describe("InviteForm", () => {
  it("POSTs only the email to the invitations route, then shows success and calls onSuccess", async () => {
    (fetch as any).mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });
    const onSuccess = vi.fn();

    render(<InviteForm collectionId="coll_01ULID" onSuccess={onSuccess} />);

    fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe("/api/collections/coll_01ULID/invitations");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body);
    expect(body.email).toBe("curator@example.com");
    expect(Object.keys(body)).toEqual(["email"]);

    await waitFor(() =>
      expect(screen.getByText("Invitation sent successfully!")).toBeInTheDocument(),
    );
    expect(onSuccess).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("button", { name: "Send invite" })).toBeInTheDocument();
    expect(emailField()).toBeInTheDocument();
    expect(emailField().value).toBe("");
  });

  it("a malformed email blocks submission — no fetch (native type=email guard fires before zod)", async () => {
    (fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    expect(emailField().validity.typeMismatch).toBe(true);
    await waitFor(() => expect(fetch).not.toHaveBeenCalled());
    expect(screen.queryByText("Invitation sent successfully!")).not.toBeInTheDocument();
  });

  it("an email the native guard accepts but zod rejects renders the inline error — no fetch (regression: zod 4 removed ZodError.errors)", async () => {
    (fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "a@b" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    expect(emailField().validity.typeMismatch).toBe(false);
    await waitFor(() => expect(screen.getByText("Invalid email address")).toBeInTheDocument());
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText("Invitation sent successfully!")).not.toBeInTheDocument();
  });

  it("announces a sent invitation via role=status", async () => {
    (fetch as any).mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    expect(screen.getByRole("status")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/sent/i));
  });

  it("clears the success timer on unmount (no leaked timer)", async () => {
    vi.useFakeTimers();
    try {
      (fetch as any).mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });

      const { unmount } = render(<InviteForm collectionId="coll_01ULID" />);
      fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
      fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole("status")).toHaveTextContent(/sent/i);
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the email-not-sent notice when the response carries emailSent:false — invite is still saved", async () => {
    (fetch as any).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ emailSent: false }),
    });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    await waitFor(() =>
      expect(
        screen.getByText(
          "The invite is saved — the email didn't go out, so share the link yourself with Copy link.",
        ),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText(/didn't go out/i).closest('[role="status"]')).not.toBeNull();
  });

  it("does NOT show the email-not-sent notice when emailSent is true (or absent)", async () => {
    (fetch as any).mockResolvedValue({ ok: true, status: 201, json: async () => ({ emailSent: true }) });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    await waitFor(() =>
      expect(screen.getByText("Invitation sent successfully!")).toBeInTheDocument(),
    );
    expect(screen.queryByText(/didn't go out/i)).not.toBeInTheDocument();
  });

  it("a failing API response surfaces the server error and does NOT show success", async () => {
    (fetch as any).mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: "You cannot invite members" }),
    });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    await waitFor(() =>
      expect(screen.getByText("You cannot invite members")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Invitation sent successfully!")).not.toBeInTheDocument();
  });

  it("refreshes the route on a successful create, so the members page's new pending row appears", async () => {
    (fetch as any).mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it("keeps the email-not-sent notice visible past the 3s success auto-reset, clearing only when the next submit begins", async () => {
    vi.useFakeTimers();
    try {
      (fetch as any).mockResolvedValue({
        ok: true,
        status: 201,
        json: async () => ({ emailSent: false }),
      });

      render(<InviteForm collectionId="coll_01ULID" />);
      fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
      fireEvent.click(screen.getByRole("button", { name: "Send invite" }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText(/didn't go out/i)).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(screen.queryByText("Invitation sent successfully!")).not.toBeInTheDocument();
      expect(screen.getByText(/didn't go out/i)).toBeInTheDocument();

      fireEvent.change(emailField(), { target: { value: "another@example.com" } });
      fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
      expect(screen.queryByText(/didn't go out/i)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears a stale success message when the next submit begins", async () => {
    (fetch as any).mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });

    render(<InviteForm collectionId="coll_01ULID" />);
    fireEvent.change(emailField(), { target: { value: "curator@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
    await waitFor(() =>
      expect(screen.getByText("Invitation sent successfully!")).toBeInTheDocument(),
    );

    fireEvent.change(emailField(), { target: { value: "another@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect(screen.queryByText("Invitation sent successfully!")).not.toBeInTheDocument();
  });
});
