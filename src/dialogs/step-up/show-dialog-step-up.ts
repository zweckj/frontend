import { fireEvent } from "../../common/dom/fire_event";
import { WEBAUTHN_AUTH_PROVIDER } from "../../data/auth";
import type { StepUpHandler } from "../../data/step-up";
import { getStepUpStatus, hasErrorCode } from "../../data/step-up";
import type { HomeAssistant } from "../../types";
import { isWebAuthnUsable } from "../../util/webauthn";

export interface StepUpDialogParams {
  callWS: HomeAssistant["callWS"];
  passkey?: StepUpHandler;
  password?: StepUpHandler;
  resolve: (verified: boolean) => void;
}

const confirmStepUp = async (
  element: HTMLElement,
  callWS: HomeAssistant["callWS"]
): Promise<boolean> => {
  const { handlers, expires_at } = await getStepUpStatus(callWS);
  if (!element.isConnected) return false;
  if (expires_at) return true;
  return new Promise<boolean>((resolve, reject) => {
    const params: StepUpDialogParams = {
      callWS,
      passkey: isWebAuthnUsable()
        ? handlers.find(([type]) => type === WEBAUTHN_AUTH_PROVIDER)
        : undefined,
      password: handlers.find(([type]) => type === "homeassistant"),
      resolve,
    };
    fireEvent(element, "show-dialog", {
      dialogTag: "dialog-step-up",
      dialogImport: () =>
        import("./dialog-step-up").catch((err) => {
          reject(err);
          throw err;
        }),
      dialogParams: params,
    });
  });
};

// Retry only a command that Core explicitly refused before it ran.
export const withStepUp = async <T>(
  element: HTMLElement,
  callWS: HomeAssistant["callWS"],
  action: () => Promise<T>
): Promise<T> => {
  try {
    return await action();
  } catch (err) {
    if (!hasErrorCode(err, "step_up_required")) throw err;
  }
  if (!(await confirmStepUp(element, callWS)) || !element.isConnected) {
    throw new DOMException("Confirmation canceled", "AbortError");
  }
  return action();
};
