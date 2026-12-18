import { css, html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators";
import { consume } from "../../common/decorators/consume";
import { consumeLocalize } from "../../common/decorators/consume-context-entry";
import { fireEvent } from "../../common/dom/fire_event";
import type { LocalizeFunc } from "../../common/translations/localize";
import "../../components/ha-alert";
import "../../components/ha-button";
import "../../components/ha-dialog";
import "../../components/ha-dialog-footer";
import "../../components/input/ha-input";
import type { HaInput } from "../../components/input/ha-input";
import type { StepUpHandler } from "../../data/auth";
import { ERR_TOO_MANY_ATTEMPTS, startStepUp, stepUp } from "../../data/auth";
import { apiContext } from "../../data/context";
import type { HomeAssistantApi } from "../../types";
import { getWsErrorMessage, isWsErrorCode } from "../../util/ws-error";
import type { HassDialog } from "../make-dialog-manager";
import type { StepUpDialogParams } from "./show-dialog-step-up";

@customElement("dialog-step-up")
export class DialogStepUp
  extends LitElement
  implements HassDialog<StepUpDialogParams>
{
  @state() @consumeLocalize() private _localize!: LocalizeFunc;

  @consume({ context: apiContext, subscribe: true })
  private _api!: HomeAssistantApi;

  @state() private _params?: StepUpDialogParams;

  @state() private _open = false;

  @state() private _password = "";

  @state() private _loading = false;

  @state() private _errorMessage?: string;

  private _verified = false;

  public showDialog(params: StepUpDialogParams): void {
    this._params = params;
    this._verified = false;
    this._open = true;
  }

  public closeDialog(): boolean {
    this._open = false;
    return true;
  }

  private _dialogClosed(): void {
    this._params?.resolve(this._verified);
    this._params = undefined;
    this._password = "";
    this._errorMessage = undefined;
    this._loading = false;
    fireEvent(this, "dialog-closed", { dialog: this.localName });
  }

  private get _handler(): StepUpHandler | undefined {
    return this._params?.handler;
  }

  protected render() {
    if (!this._params) {
      return nothing;
    }
    const handler = this._handler;

    return html`
      <ha-dialog
        .open=${this._open}
        header-title=${this._localize("ui.dialogs.step_up.title")}
        @closed=${this._dialogClosed}
      >
        <div class="content">
          ${
            this._errorMessage
              ? html`<ha-alert alert-type="error"
                  >${this._errorMessage}</ha-alert
                >`
              : nothing
          }
          ${
            handler
              ? html`
                  <p>${this._localize("ui.dialogs.step_up.password_intro")}</p>
                  <ha-input
                    autofocus
                    type="password"
                    autocomplete="current-password"
                    .label=${this._localize("ui.dialogs.step_up.password")}
                    .value=${this._password}
                    required
                    @input=${this._passwordChanged}
                    @keydown=${this._handleKeyDown}
                  ></ha-input>
                `
              : html`<p>
                  ${this._localize("ui.dialogs.step_up.sign_in_again")}
                </p>`
          }
        </div>
        <ha-dialog-footer slot="footer">
          <ha-button
            slot="secondaryAction"
            appearance="plain"
            @click=${this.closeDialog}
          >
            ${this._localize("ui.common.cancel")}
          </ha-button>
          ${
            handler
              ? html`<ha-button
                  slot="primaryAction"
                  .disabled=${this._loading || !this._password}
                  @click=${this._verify}
                >
                  ${this._localize("ui.dialogs.step_up.verify")}
                </ha-button>`
              : nothing
          }
        </ha-dialog-footer>
      </ha-dialog>
    `;
  }

  private _passwordChanged(ev: Event): void {
    this._password = (ev.currentTarget as HaInput).value ?? "";
    this._errorMessage = undefined;
  }

  private _handleKeyDown(ev: KeyboardEvent): void {
    if (ev.key === "Enter") {
      ev.preventDefault();
      this._verify();
    }
  }

  private async _verify(): Promise<void> {
    const handler = this._handler;
    if (!handler || !this._password || this._loading) {
      return;
    }
    this._loading = true;
    this._errorMessage = undefined;
    try {
      await startStepUp(this._api.callWS, handler);
      await stepUp(this._api.callWS, handler, { password: this._password });
      this._verified = true;
      this.closeDialog();
    } catch (err: unknown) {
      this._errorMessage = isWsErrorCode(err, "invalid_step_up")
        ? this._localize("ui.dialogs.step_up.wrong_password")
        : isWsErrorCode(err, ERR_TOO_MANY_ATTEMPTS)
          ? this._localize("ui.dialogs.step_up.too_many_attempts")
          : (getWsErrorMessage(err) ??
            this._localize("ui.common.unknown_error"));
    } finally {
      this._loading = false;
    }
  }

  static styles = css`
    p {
      margin-top: 0;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "dialog-step-up": DialogStepUp;
  }
}
