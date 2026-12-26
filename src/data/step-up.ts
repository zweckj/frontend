import type { HomeAssistant } from "../types";

type CallWS = HomeAssistant["callWS"];
export type StepUpHandler = [string, string | null];

interface StepUpStatus {
  expires_at: string | null;
  handlers: StepUpHandler[];
}

export const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

export const getStepUpStatus = (callWS: CallWS) =>
  callWS<StepUpStatus>({ type: "auth/step_up/status" });

export const startPasskeyStepUp = (callWS: CallWS, handler: StepUpHandler) =>
  callWS<PublicKeyCredentialRequestOptionsJSON>({
    type: "auth/step_up/start",
    handler,
  });

export const startPasswordStepUp = (callWS: CallWS, handler: StepUpHandler) =>
  callWS<Record<string, never>>({ type: "auth/step_up/start", handler });

export const stepUp = (
  callWS: CallWS,
  handler: StepUpHandler,
  data:
    | { password: string }
    | { authentication_credential: AuthenticationResponseJSON }
) => callWS<null>({ type: "auth/step_up", handler, data });
