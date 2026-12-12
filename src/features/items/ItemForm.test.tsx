// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const push = vi.fn();
const back = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, back, refresh: vi.fn() }),
}));

import { ItemForm } from "./ItemForm";

function controlFor(labelText: string): HTMLElement {
  const label = screen.getByText(labelText, { selector: "label" });
  const control = label.parentElement?.querySelector("input, textarea");
  if (!control) throw new Error(`no control for label ${labelText}`);
  return control as HTMLElement;
}

function type(labelText: string, value: string) {
  fireEvent.change(controlFor(labelText), { target: { value } });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn());
});

describe("ItemForm", () => {
  it("create: POSTs the typed fields to the collection items route, then redirects to the assigned catalog number", async () => {
    (fetch as any).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ id: "itm_01ULID", number: 42 }),
    });

    render(<ItemForm collectionId="coll_01ULID" />);

    type("Item name", "Hobo Bag");
    type("Brand", "Coach");
    type("Color", "Tan");
    expect(screen.queryByRole("button", { name: "Add Item" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));

    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/collections/coll_01ULID/items/42"),
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = (fetch as any).mock.calls[0];
    expect(url).toBe("/api/collections/coll_01ULID/items");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body);
    expect(body.name).toBe("Hobo Bag");
    expect(body.brand).toBe("Coach");
    expect(body.color).toBe("Tan");
    expect(body.style).toBe("");
  });

  it("create: a blank required name blocks submission — no fetch, no navigation", async () => {
    (fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) });

    render(<ItemForm collectionId="coll_01ULID" />);
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));

    expect((controlFor("Item name") as HTMLInputElement).validity.valueMissing).toBe(true);
    await waitFor(() => expect(fetch).not.toHaveBeenCalled());
    expect(push).not.toHaveBeenCalled();
  });

  it("create: a failing API response surfaces the server error and does NOT navigate", async () => {
    (fetch as any).mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: "Item already exists" }),
    });

    render(<ItemForm collectionId="coll_01ULID" />);
    type("Item name", "Hobo Bag");
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));

    await waitFor(() =>
      expect(screen.getByText("Item already exists")).toBeInTheDocument(),
    );
    expect(push).not.toHaveBeenCalled();
  });
});
