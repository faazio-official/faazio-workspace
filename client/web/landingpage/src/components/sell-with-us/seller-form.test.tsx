import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StepAccount } from "@/components/sell-with-us/step-account";
import { StepShop } from "@/components/sell-with-us/step-shop";
import { newAccountDraft, newShopDraft } from "@/lib/seller-registration";

/**
 * The two steps are where a public visitor's answers are gated, so their contracts are tested here:
 * step 1 refuses to advance until the account is complete and correct, and step 2 asks for the licence
 * that matches the chosen app. The pickers and the taxonomy fetch are stubbed — Google Maps and the
 * gateway are not part of what this suite proves.
 */

const fetchCategories = vi.fn();

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    fetchCategories: (...args: unknown[]) => fetchCategories(...args),
  };
});

vi.mock("@/lib/google-maps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/google-maps")>();
  return { ...actual, mapsKey: () => "test-key" };
});

vi.mock("@/components/sell-with-us/map-location-picker", () => ({
  MapLocationPicker: () => <div data-testid="map" />,
}));

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const noop = () => undefined;
const token = async () => "id-token";

describe("seller registration step 1", () => {
  it("does not advance while the account is incomplete", () => {
    const onNext = vi.fn();
    render(
      <StepAccount form={newAccountDraft()} onChange={noop} onNext={onNext} getToken={token} ownerId="seller-pending" />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Continue to shop details" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/Please fill in/);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("rejects a malformed PAN once the required fields are filled", () => {
    const onNext = vi.fn();
    const filled = {
      ...newAccountDraft(),
      ownerName: "Ravi Kumar",
      contactPhone: "9876543210",
      contactEmail: "ravi@example.com",
      pan: "ABCDE",
    };
    render(<StepAccount form={filled} onChange={noop} onNext={onNext} getToken={token} ownerId="seller-pending" />);

    fireEvent.click(screen.getByRole("button", { name: "Continue to shop details" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/valid PAN/);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("advances once the account is complete", () => {
    const onNext = vi.fn();
    const filled = {
      ...newAccountDraft(),
      ownerName: "Ravi Kumar",
      contactPhone: "9876543210",
      contactEmail: "ravi@example.com",
      pan: "ABCDE1234F",
      bankName: "HDFC Bank",
      bankAccountNumber: "123456789012",
      bankIfsc: "HDFC0001234",
      bankBeneficiary: "Ravi Kumar",
      passbook: { key: "media/bb/passbook.pdf", assetId: "img_passbook" },
    };
    render(<StepAccount form={filled} onChange={noop} onNext={onNext} getToken={token} ownerId="seller-pending" />);

    fireEvent.click(screen.getByRole("button", { name: "Continue to shop details" }));

    expect(onNext).toHaveBeenCalledTimes(1);
  });
});

describe("seller registration step 2", () => {
  it("asks for the licence that matches the app, loaded from the live taxonomy", async () => {
    fetchCategories.mockResolvedValue([
      { id: "cat_1", app: "PHARMA", name: "Medicines", slug: "medicines", parentId: null, isActive: true },
    ]);

    render(
      <StepShop
        form={{ ...newShopDraft(), app: "PHARMA" }}
        pin={null}
        onChange={noop}
        onPin={noop}
        onSubmit={noop}
        submitting={false}
        error=""
        getToken={token}
        ownerId="seller-pending"
      />,
    );

    expect(screen.getByLabelText("Pharma drug licence number")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Category")).toHaveTextContent("Medicines"));
  });

  it("submits through the orchestrator and shows its error", () => {
    const onSubmit = vi.fn();
    render(
      <StepShop
        form={newShopDraft()}
        pin={null}
        onChange={noop}
        onPin={noop}
        onSubmit={onSubmit}
        submitting={false}
        error="Pin the shop on the map so its location is shared with Faazio and customers."
        getToken={token}
        ownerId="seller-pending"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Submit application" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/Pin the shop/);
  });
});
