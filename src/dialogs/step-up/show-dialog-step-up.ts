import type { MessageBase } from "home-assistant-js-websocket";
import { fireEvent } from "../../common/dom/fire_event";
import type { StepUpHandler } from "../../data/auth";
import { ERR_STEP_UP_REQUIRED, getStepUpStatus } from "../../data/auth";
import type { HomeAssistant } from "../../types";
import { isWsErrorCode } from "../../util/ws-error";

// The provider the dialog knows how to ask a proof from.
const PASSWORD_PROVIDER = "homeassistant";

export interface StepUpDialogParams {
  /** Where to send the proof, or none when the user has to log in again. */
  handler?: StepUpHandler;
  resolve: (verified: boolean) => void;
}

const showStepUpDialog = (
  element: HTMLElement,
  handler: StepUpHandler | undefined
): Promise<boolean> =>
  new Promise((resolve) => {
    fireEvent(element, "show-dialog", {
      dialogTag: "dialog-step-up",
      dialogImport: () => import("./dialog-step-up"),
      dialogParams: { handler, resolve },
    });
  });

/**
 * Make sure the session may make sensitive changes before starting one, so
 * nothing the user enters is lost to a refused command. Resolves false when
 * they didn't prove who they are.
 */
export const confirmStepUp = async (
  element: HTMLElement,
  callWS: HomeAssistant["callWS"]
): Promise<boolean> => {
  const status = await getStepUpStatus(callWS);
  // Core only reports an expiry while the window is open.
  if (status.expires_at) {
    return true;
  }
  return showStepUpDialog(
    element,
    status.handlers.find(([type]) => type === PASSWORD_PROVIDER)
  );
};

/**
 * Call a command that may need a step up, asking the user to prove who they
 * are and retrying once when it does.
 */
export const callWSWithStepUp = async <T>(
  element: HTMLElement,
  callWS: HomeAssistant["callWS"],
  msg: MessageBase
): Promise<T> => {
  try {
    return await callWS<T>(msg);
  } catch (err: unknown) {
    if (
      !isWsErrorCode(err, ERR_STEP_UP_REQUIRED) ||
      !(await confirmStepUp(element, callWS))
    ) {
      throw err;
    }
  }
  return callWS<T>(msg);
};
