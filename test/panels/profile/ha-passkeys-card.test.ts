import { afterEach, describe, expect, it, vi } from "vitest";
import { relativeTime } from "../../../src/common/datetime/relative_time";
import {
  showAlertDialog,
  showConfirmationDialog,
  showPromptDialog,
} from "../../../src/dialogs/generic/show-dialog-box";
import { withStepUp } from "../../../src/dialogs/step-up/show-dialog-step-up";
import "../../../src/panels/profile/ha-passkeys-card";
import type { HomeAssistant } from "../../../src/types";
import { createWebAuthnCredential } from "../../../src/util/webauthn";

vi.mock("../../../src/components/ha-alert", () => ({}));
vi.mock("../../../src/components/ha-button", () => ({}));
vi.mock("../../../src/components/ha-card", () => ({}));
vi.mock("../../../src/components/ha-icon-button", () => ({}));
vi.mock("../../../src/components/ha-settings-row", () => ({}));
vi.mock("../../../src/common/datetime/relative_time", () => ({
  relativeTime: vi.fn(() => "time"),
}));
vi.mock("../../../src/dialogs/generic/show-dialog-box", () => ({
  showAlertDialog: vi.fn(),
  showConfirmationDialog: vi.fn(),
  showPromptDialog: vi.fn(),
}));
vi.mock("../../../src/dialogs/step-up/show-dialog-step-up", () => ({
  withStepUp: vi.fn((_element, _callWS, action) => action()),
}));
vi.mock(import("../../../src/util/webauthn"), async (importOriginal) => ({
  ...(await importOriginal()),
  createWebAuthnCredential: vi.fn(),
  isWebAuthnOriginSecure: () => true,
  isWebAuthnUsable: () => true,
}));

const credential = {
  credential_id: "existing-key",
  rp_id: "home.example",
  name: "Security key",
  created_at: 1,
  last_used_at: 2,
};
const options = {
  challenge: "challenge",
  rp: { id: "home.example", name: "Home Assistant" },
  user: { id: "dXNlcg", name: "User", displayName: "User" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
} satisfies PublicKeyCredentialCreationOptionsJSON;
const registration = {
  id: "new-key",
  rawId: "new-key",
  type: "public-key",
  response: {
    clientDataJSON: "client-data",
    attestationObject: "attestation",
    authenticatorData: "authenticator-data",
    publicKeyAlgorithm: -7,
    transports: ["internal"],
  },
  clientExtensionResults: {},
} satisfies RegistrationResponseJSON;

describe("passkey management", () => {
  let card: HTMLElementTagNameMap["ha-passkeys-card"];
  let callWS: ReturnType<typeof vi.fn>;

  const addButton = () => card.shadowRoot!.querySelector("ha-button")!;
  const renameButton = () =>
    card.shadowRoot!.querySelectorAll("ha-icon-button")[0];
  const deleteButton = () =>
    card.shadowRoot!.querySelectorAll("ha-icon-button")[1];

  const mountCard = async (
    lastUsedAt: number | null = credential.last_used_at
  ) => {
    callWS = vi.fn(async ({ type }: { type: string }) => {
      if (type === "config/auth_provider/webauthn/list") {
        return [{ ...credential, last_used_at: lastUsedAt }];
      }
      if (type === "config/auth_provider/webauthn/register") {
        return options;
      }
      return undefined;
    });
    vi.mocked(showPromptDialog).mockResolvedValue("New key");
    vi.mocked(showConfirmationDialog).mockResolvedValue(true);
    vi.mocked(createWebAuthnCredential).mockResolvedValue(registration);
    card = document.createElement("ha-passkeys-card");
    card.hass = {
      callWS,
      localize: (key: string) => key,
    } as unknown as HomeAssistant;
    document.body.append(card);
    await vi.waitFor(() =>
      expect(card.shadowRoot?.querySelector("ha-icon-button")).not.toBeNull()
    );
    callWS.mockClear();
  };

  afterEach(() => {
    card.remove();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("does not format a missing last use as the Unix epoch", async () => {
    await mountCard(null);
    const dates = vi.mocked(relativeTime).mock.calls.map(([date]) => date);
    expect(dates).toContainEqual(new Date(credential.created_at * 1000));
    expect(dates).not.toContainEqual(new Date(0));
  });

  it("formats the last sign-in time in seconds", async () => {
    await mountCard();
    const dates = vi.mocked(relativeTime).mock.calls.map(([date]) => date);
    expect(dates).toContainEqual(new Date(credential.last_used_at * 1000));
  });

  it("does not start a registration when naming is canceled", async () => {
    await mountCard();
    vi.mocked(showPromptDialog).mockResolvedValue(null);

    addButton().click();
    await card.updateComplete;

    expect(showPromptDialog).toHaveBeenCalledOnce();
    expect(callWS).not.toHaveBeenCalled();
    expect(createWebAuthnCredential).not.toHaveBeenCalled();
  });

  it("registers once using Core's options and refreshes the current user", async () => {
    await mountCard();
    vi.stubGlobal("navigator", { userActivation: { isActive: true } });
    vi.mocked(showPromptDialog).mockResolvedValue("  New key  ");
    const refresh = vi.fn();
    card.addEventListener("hass-refresh-current-user", refresh);
    addButton().click();
    addButton().click();

    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(showPromptDialog).toHaveBeenCalledOnce();
    expect(showConfirmationDialog).not.toHaveBeenCalled();
    expect(withStepUp).toHaveBeenCalledExactlyOnceWith(
      card,
      callWS,
      expect.any(Function)
    );
    expect(createWebAuthnCredential).toHaveBeenCalledExactlyOnceWith(options);
    expect(callWS).toHaveBeenCalledWith({
      type: "config/auth_provider/webauthn/register_verify",
      credential: registration,
      name: "New key",
    });
    expect(callWS).toHaveBeenLastCalledWith({
      type: "config/auth_provider/webauthn/list",
    });
  });

  it("refreshes passkey usage if the user declines to continue after step-up", async () => {
    await mountCard(null);
    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    vi.mocked(showConfirmationDialog).mockResolvedValue(false);
    callWS.mockResolvedValueOnce(options).mockResolvedValueOnce([credential]);
    addButton().click();

    await vi.waitFor(() =>
      expect(card.shadowRoot!.textContent).toContain(
        "ui.panel.profile.passkeys.created_last_used"
      )
    );
    expect(showConfirmationDialog).toHaveBeenCalledOnce();
    expect(callWS.mock.calls).toEqual([
      [{ type: "config/auth_provider/webauthn/register" }],
      [{ type: "config/auth_provider/webauthn/list" }],
    ]);
    expect(createWebAuthnCredential).not.toHaveBeenCalled();
    expect(showAlertDialog).not.toHaveBeenCalled();
  });

  it("refreshes the existing passkey after the browser cancels creation", async () => {
    await mountCard(null);
    vi.stubGlobal("navigator", { userActivation: { isActive: true } });
    callWS.mockResolvedValueOnce(options).mockResolvedValueOnce([credential]);
    vi.mocked(createWebAuthnCredential).mockRejectedValueOnce(
      new DOMException("Canceled", "NotAllowedError")
    );
    const refresh = vi.fn();
    card.addEventListener("hass-refresh-current-user", refresh);
    addButton().click();

    await vi.waitFor(() =>
      expect(card.shadowRoot!.textContent).toContain(
        "ui.panel.profile.passkeys.created_last_used"
      )
    );
    expect(callWS.mock.calls).toEqual([
      [{ type: "config/auth_provider/webauthn/register" }],
      [{ type: "config/auth_provider/webauthn/list" }],
    ]);
    expect(createWebAuthnCredential).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(showAlertDialog).not.toHaveBeenCalled();
  });

  it("does not prompt for a passkey after leaving the profile", async () => {
    await mountCard();
    callWS.mockImplementationOnce(async () => {
      card.remove();
      return options;
    });
    addButton().click();

    await vi.waitFor(() => expect(callWS).toHaveBeenCalledOnce());
    expect(showConfirmationDialog).not.toHaveBeenCalled();
    expect(createWebAuthnCredential).not.toHaveBeenCalled();
  });

  it.each(["too_many_passkeys", "step_up_required", "unauthorized"])(
    "reports %s before starting the authenticator",
    async (code) => {
      await mountCard();
      callWS.mockRejectedValueOnce({ code });
      addButton().click();

      await vi.waitFor(() =>
        expect(showAlertDialog).toHaveBeenCalledWith(
          card,
          expect.objectContaining({
            text: `ui.panel.profile.passkeys.errors.${code}`,
          })
        )
      );
      expect(createWebAuthnCredential).not.toHaveBeenCalled();
    }
  );

  it("does not repeat registration if verification requires step-up", async () => {
    await mountCard();
    callWS
      .mockResolvedValueOnce(options)
      .mockRejectedValueOnce({ code: "step_up_required" });
    addButton().click();

    await vi.waitFor(() => expect(showAlertDialog).toHaveBeenCalledOnce());
    expect(withStepUp).toHaveBeenCalledOnce();
    expect(createWebAuthnCredential).toHaveBeenCalledOnce();
    expect(callWS.mock.calls.map(([message]) => message.type)).toEqual([
      "config/auth_provider/webauthn/register",
      "config/auth_provider/webauthn/register_verify",
      "config/auth_provider/webauthn/list",
    ]);
  });

  it.each(["  ", "🔑".repeat(65)])(
    "rejects invalid names before starting registration or renaming (%#)",
    async (name) => {
      await mountCard();
      vi.mocked(showPromptDialog).mockResolvedValue(name);
      addButton().click();
      await vi.waitFor(() => expect(showAlertDialog).toHaveBeenCalledOnce());
      renameButton().click();
      await vi.waitFor(() => expect(showAlertDialog).toHaveBeenCalledTimes(2));
      expect(callWS).not.toHaveBeenCalled();
      expect(withStepUp).not.toHaveBeenCalled();
    }
  );

  it("renames once without step-up and remembers the trimmed Unicode name", async () => {
    await mountCard();
    const name = "🔑".repeat(64);
    vi.mocked(showPromptDialog).mockResolvedValue(` ${name} `);
    renameButton().click();
    renameButton().click();
    await vi.waitFor(() =>
      expect(callWS).toHaveBeenCalledExactlyOnceWith({
        type: "config/auth_provider/webauthn/rename",
        credential_id: credential.credential_id,
        name,
      })
    );
    renameButton().click();
    await card.updateComplete;
    expect(showPromptDialog).toHaveBeenCalledTimes(2);
    expect(showPromptDialog).toHaveBeenLastCalledWith(
      card,
      expect.objectContaining({ defaultValue: name })
    );
    expect(callWS).toHaveBeenCalledOnce();
    expect(withStepUp).not.toHaveBeenCalled();
  });

  it("cancels a step-up without deleting or refreshing and unlocks the card", async () => {
    await mountCard();
    const refresh = vi.fn();
    card.addEventListener("hass-refresh-tokens", refresh);
    vi.mocked(withStepUp).mockRejectedValueOnce(
      new DOMException("Canceled", "AbortError")
    );
    deleteButton().click();
    deleteButton().click();
    addButton().click();

    await vi.waitFor(() => expect(withStepUp).toHaveBeenCalledOnce());
    expect(showConfirmationDialog).toHaveBeenCalledOnce();
    expect(showPromptDialog).not.toHaveBeenCalled();
    expect(callWS).not.toHaveBeenCalled();
    expect(showAlertDialog).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    vi.mocked(showPromptDialog).mockResolvedValue(null);
    renameButton().click();
    expect(showPromptDialog).toHaveBeenCalledOnce();
  });

  it("never starts step-up if the user declines deletion", async () => {
    await mountCard();
    vi.mocked(showConfirmationDialog).mockResolvedValue(false);
    deleteButton().click();
    await card.updateComplete;
    expect(showConfirmationDialog).toHaveBeenCalledOnce();
    expect(withStepUp).not.toHaveBeenCalled();
    expect(callWS).not.toHaveBeenCalled();
  });

  it("refreshes account and session state after deleting a passkey", async () => {
    await mountCard();
    const refresh = vi.fn();
    const refreshTokens = vi.fn();
    card.addEventListener("hass-refresh-current-user", refresh);
    card.addEventListener("hass-refresh-tokens", refreshTokens);
    callWS
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Disconnected"));
    deleteButton().click();
    deleteButton().click();

    await vi.waitFor(() => expect(refreshTokens).toHaveBeenCalledOnce());
    expect(refresh).toHaveBeenCalledOnce();
    expect(withStepUp).toHaveBeenCalledExactlyOnceWith(
      card,
      callWS,
      expect.any(Function)
    );
    expect(callWS).toHaveBeenCalledWith({
      type: "config/auth_provider/webauthn/delete",
      credential_id: credential.credential_id,
    });
    expect(deleteButton()).toBeUndefined();
  });

  it("refreshes the list when another session already deleted the passkey", async () => {
    await mountCard();
    callWS
      .mockRejectedValueOnce({ code: "credential_not_found" })
      .mockResolvedValueOnce([]);
    deleteButton().click();

    await vi.waitFor(() => expect(showAlertDialog).toHaveBeenCalledOnce());
    expect(callWS).toHaveBeenLastCalledWith({
      type: "config/auth_provider/webauthn/list",
    });
    expect(deleteButton()).toBeUndefined();
  });

  it("retains credentials and reports Core's last-login-method refusal", async () => {
    await mountCard();
    const refresh = vi.fn();
    card.addEventListener("hass-refresh-current-user", refresh);
    callWS.mockRejectedValueOnce({
      code: "last_login_method",
      message: "Last login method",
    });
    deleteButton().click();

    await vi.waitFor(() => expect(showAlertDialog).toHaveBeenCalledOnce());
    expect(showAlertDialog).toHaveBeenCalledWith(
      card,
      expect.objectContaining({
        text: "ui.panel.profile.passkeys.errors.last_login_method",
      })
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(callWS).toHaveBeenCalledTimes(1);
  });
});
