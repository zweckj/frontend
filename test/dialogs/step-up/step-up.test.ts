import { ContextProvider } from "@lit/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internationalizationContext } from "../../../src/data/context";
import type { StepUpHandler } from "../../../src/data/step-up";
import "../../../src/dialogs/step-up/dialog-step-up";
import type { StepUpDialogParams } from "../../../src/dialogs/step-up/show-dialog-step-up";
import { withStepUp } from "../../../src/dialogs/step-up/show-dialog-step-up";
import type { HomeAssistantInternationalization } from "../../../src/types";
import {
  getWebAuthnCredential,
  isWebAuthnUsable,
} from "../../../src/util/webauthn";

vi.mock("../../../src/components/ha-alert", () => ({}));
vi.mock("../../../src/components/ha-button", () => ({}));
vi.mock("../../../src/components/ha-dialog", () => ({}));
vi.mock("../../../src/components/ha-dialog-footer", () => ({}));
vi.mock("../../../src/components/input/ha-input", () => ({}));
vi.mock(import("../../../src/util/webauthn"), async (importOriginal) => ({
  ...(await importOriginal()),
  getWebAuthnCredential: vi.fn(),
  isWebAuthnUsable: vi.fn(() => true),
}));

const password: StepUpHandler = ["homeassistant", null];
const passkey: StepUpHandler = ["webauthn", "my-provider"];
const required = { code: "step_up_required" };
const options = { challenge: "challenge" };
const assertion = {
  id: "key",
  rawId: "key",
  type: "public-key",
  response: {
    clientDataJSON: "client",
    authenticatorData: "auth",
    signature: "signature",
  },
  clientExtensionResults: {},
} satisfies AuthenticationResponseJSON;

describe("step-up confirmation", () => {
  let host: HTMLElement;
  let dialog: HTMLElementTagNameMap["dialog-step-up"];
  const callWS = vi.fn();
  const action = vi.fn();
  const run = () => withStepUp(host, callWS, action);
  const primary = () =>
    dialog.shadowRoot!.querySelector<HTMLElement>('[slot="primaryAction"]')!;
  const alternate = () =>
    dialog.shadowRoot!.querySelector<HTMLElement>(".content ha-button");
  const input = () => dialog.shadowRoot!.querySelector("ha-input")!;
  const enterPassword = (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event("input"));
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  };
  const waitForDialog = async () => {
    await vi.waitFor(() =>
      expect(host.querySelector("dialog-step-up")).toBeTruthy()
    );
    await dialog.updateComplete;
  };
  const status = (...handlers: StepUpHandler[]) =>
    callWS.mockResolvedValueOnce({ expires_at: null, handlers });

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    const provider = new ContextProvider(host, {
      context: internationalizationContext,
      initialValue: {
        localize: (key: string) => key,
      } as HomeAssistantInternationalization,
    });
    provider.hostConnected();
    host.addEventListener("show-dialog", (ev) => {
      dialog = document.createElement("dialog-step-up");
      dialog.params = ev.detail.dialogParams as StepUpDialogParams;
      host.append(dialog);
      // Emulate ha-dialog finishing its close animation.
      dialog.updateComplete.then(() => {
        Object.defineProperty(
          dialog.shadowRoot!.querySelector("ha-dialog")!,
          "open",
          {
            set(open) {
              if (!open) {
                this.dispatchEvent(
                  new Event("closed", { bubbles: true, composed: true })
                );
              }
            },
          }
        );
      });
    });
    action.mockRejectedValueOnce(required).mockResolvedValue("done");
  });

  afterEach(() => {
    host.remove();
    vi.resetAllMocks();
  });

  it("does not ask for confirmation on success or an unrelated failure", async () => {
    action
      .mockReset()
      .mockResolvedValueOnce("done")
      .mockRejectedValueOnce({ code: "unauthorized" });
    await expect(run()).resolves.toBe("done");
    await expect(run()).rejects.toEqual({ code: "unauthorized" });
    expect(callWS).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("uses a confirmation completed while checking status and retries only once", async () => {
    callWS.mockResolvedValue({
      expires_at: "2030-01-01T00:00:00Z",
      handlers: [],
    });
    action.mockRejectedValueOnce(required);
    await expect(run()).rejects.toEqual(required);
    expect(action).toHaveBeenCalledTimes(2);
    expect(callWS).toHaveBeenCalledExactlyOnceWith({
      type: "auth/step_up/status",
    });
  });

  it("uses the selected provider and sends the assertion as an object, even on a double click", async () => {
    status(password, passkey).mockResolvedValueOnce(options);
    vi.mocked(getWebAuthnCredential).mockResolvedValue(assertion);
    const result = run();
    await waitForDialog();
    primary().click();
    primary().click();
    await expect(result).resolves.toBe("done");
    expect(callWS.mock.calls).toEqual([
      [{ type: "auth/step_up/status" }],
      [{ type: "auth/step_up/start", handler: passkey }],
      [
        {
          type: "auth/step_up",
          handler: passkey,
          data: { authentication_credential: assertion },
        },
      ],
    ]);
    expect(getWebAuthnCredential).toHaveBeenCalledExactlyOnceWith(
      options,
      expect.any(AbortSignal)
    );
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("lets the user switch to password after dismissing the passkey prompt", async () => {
    status(passkey, password).mockResolvedValueOnce(options);
    vi.mocked(getWebAuthnCredential).mockRejectedValue(
      new DOMException("Canceled", "NotAllowedError")
    );
    const result = run();
    await waitForDialog();
    primary().click();
    await vi.waitFor(() =>
      expect(getWebAuthnCredential).toHaveBeenCalledOnce()
    );
    expect(dialog.shadowRoot!.querySelector("ha-alert")).toBeNull();
    expect(callWS).toHaveBeenCalledTimes(2);
    alternate()!.click();
    await dialog.updateComplete;
    enterPassword("test-password");
    await expect(result).resolves.toBe("done");
    expect(callWS).toHaveBeenNthCalledWith(3, {
      type: "auth/step_up/start",
      handler: password,
    });
    expect(callWS).toHaveBeenLastCalledWith({
      type: "auth/step_up",
      handler: password,
      data: { password: "test-password" },
    });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("submits an untouched empty password only after explicit confirmation", async () => {
    status(password).mockResolvedValueOnce({});
    const result = run();
    await waitForDialog();
    expect(callWS).toHaveBeenCalledOnce();
    expect(primary()).toHaveProperty("disabled", false);
    primary().click();
    primary().click();
    await expect(result).resolves.toBe("done");
    expect(callWS).toHaveBeenCalledTimes(3);
    expect(callWS).toHaveBeenLastCalledWith({
      type: "auth/step_up",
      handler: password,
      data: { password: "" },
    });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it.each(["", "  pass word  "])(
    "sends the exact password on Enter (%#)",
    async (value) => {
      status(password).mockResolvedValueOnce({});
      const result = run();
      await waitForDialog();
      enterPassword(value);
      await expect(result).resolves.toBe("done");
      expect(callWS).toHaveBeenLastCalledWith({
        type: "auth/step_up",
        handler: password,
        data: { password: value },
      });
    }
  );

  it("does not send an empty password when the control is missing", async () => {
    status(password);
    const result = run();
    await waitForDialog();
    input().remove();
    primary().click();
    await dialog.updateComplete;
    expect(callWS).toHaveBeenCalledOnce();
    dialog.closeDialog();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(action).toHaveBeenCalledOnce();
  });

  it.each([
    ["invalid_step_up", "wrong_password", ""],
    ["invalid_step_up", "wrong_password", "incorrect"],
    ["too_many_attempts", "too_many_attempts", "incorrect"],
    ["step_up_unavailable", "unavailable", "incorrect"],
    ["invalid_provider", "unavailable", "incorrect"],
    ["unknown", "failed", "incorrect"],
  ])(
    "clears the password and keeps the dialog open on %s (%#)",
    async (code, key, value) => {
      status(password)
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce({ code });
      const result = run();
      await waitForDialog();
      const previous = input();
      enterPassword(value);
      await vi.waitFor(() =>
        expect(
          dialog.shadowRoot!.querySelector("ha-alert")?.textContent
        ).toContain("ui.dialogs.step_up." + key)
      );
      expect(input()).not.toBe(previous);
      expect(input().value ?? "").toBe("");
      expect(action).toHaveBeenCalledOnce();
      dialog.closeDialog();
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
    }
  );

  it("falls back to password in browsers without WebAuthn", async () => {
    vi.mocked(isWebAuthnUsable).mockReturnValue(false);
    status(passkey, password);
    const result = run();
    await waitForDialog();
    expect(alternate()).toBeNull();
    enterPassword("password");
    await expect(result).resolves.toBe("done");
    expect(getWebAuthnCredential).not.toHaveBeenCalled();
  });

  it("offers no verification when no supported provider is available", async () => {
    vi.mocked(isWebAuthnUsable).mockReturnValue(false);
    status(passkey, ["custom", null]);
    const result = run();
    await waitForDialog();
    expect(primary()).toBeNull();
    expect(input()).toBeNull();
    expect(dialog.shadowRoot!.textContent).toContain(
      "ui.dialogs.step_up.sign_in_again"
    );
    dialog.closeDialog();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(action).toHaveBeenCalledOnce();
  });

  it("aborts pending WebAuthn and ignores a late result on dismissal", async () => {
    status(passkey).mockResolvedValueOnce(options);
    let finish!: (value: AuthenticationResponseJSON) => void;
    const pending = new Promise<AuthenticationResponseJSON>((resolve) => {
      finish = resolve;
    });
    vi.mocked(getWebAuthnCredential).mockReturnValue(pending);
    const result = run();
    await waitForDialog();
    primary().click();
    await vi.waitFor(() =>
      expect(getWebAuthnCredential).toHaveBeenCalledOnce()
    );
    const signal = vi.mocked(getWebAuthnCredential).mock.calls[0][1]!;
    dialog.closeDialog();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(signal.aborted).toBe(true);
    finish(assertion);
    await pending;
    expect(callWS).toHaveBeenCalledTimes(2);
    expect(action).toHaveBeenCalledOnce();
  });

  it("does not retry after navigation away from the calling element", async () => {
    status(password);
    const result = run();
    host.remove();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(action).toHaveBeenCalledOnce();
  });
});
