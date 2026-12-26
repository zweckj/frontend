import { css, html, LitElement, nothing } from "lit";
import { customElement, query, state } from "lit/decorators";
import { keyed } from "lit/directives/keyed";
import { consumeLocalize } from "../../common/decorators/consume-context-entry";
import type {
  LocalizeFunc,
  LocalizeKeys,
} from "../../common/translations/localize";
import { nextRender } from "../../common/util/render-status";
import "../../components/ha-alert";
import "../../components/ha-button";
import "../../components/ha-dialog";
import "../../components/ha-dialog-footer";
import "../../components/input/ha-input";
import type { HaInput } from "../../components/input/ha-input";
import {
  hasErrorCode,
  startPasskeyStepUp,
  startPasswordStepUp,
  stepUp,
} from "../../data/step-up";
import { getWebAuthnCredential, isWebAuthnAborted } from "../../util/webauthn";
import { DialogMixin } from "../dialog-mixin";
import type { StepUpDialogParams } from "./show-dialog-step-up";

@customElement("dialog-step-up")
export class DialogStepUp extends DialogMixin<StepUpDialogParams>(LitElement) {
  @state() @consumeLocalize() private _localize!: LocalizeFunc;
  @query("ha-input") private _input?: HaInput;
  @state() private _usePassword = false;
  @state() private _passwordAttempt = 0;
  @state() private _loading = false;
  @state() private _error?: LocalizeKeys;
  private _verified = false;
  private readonly _controller = new AbortController();

  public disconnectedCallback(): void {
    this._controller.abort();
    this.params?.resolve(this._verified);
    super.disconnectedCallback();
  }

  public closeDialog() {
    this._controller.abort();
    return super.closeDialog();
  }

  private get _passwordMode(): boolean {
    return this._usePassword || !this.params?.passkey;
  }

  protected render() {
    if (!this.params || !this._localize) return nothing;
    const { password, passkey } = this.params;
    const passwordMode = this._passwordMode;
    const canConfirm = Boolean(password || passkey);
    return html`
      <ha-dialog
        open
        width="small"
        header-title=${this._localize("ui.dialogs.step_up.title")}
        @wa-hide=${this._cancelPending}
      >
        <div class="content">
          ${
            this._error
              ? html`<ha-alert role="alert" alert-type="error"
                  >${this._localize(this._error)}</ha-alert
                >`
              : nothing
          }
          ${
            !canConfirm
              ? this._localize("ui.dialogs.step_up.sign_in_again")
              : passwordMode
                ? html` ${this._localize("ui.dialogs.step_up.password_intro")}
                  ${keyed(
                    this._passwordAttempt,
                    html`<ha-input
                      autofocus
                      type="password"
                      autocomplete="current-password"
                      .label=${this._localize("ui.dialogs.step_up.password")}
                      .disabled=${this._loading}
                      @input=${this._passwordChanged}
                      @keydown=${this._handleKeyDown}
                    ></ha-input>`
                  )}`
                : this._localize("ui.dialogs.step_up.passkey_intro", {
                    domain: location.hostname,
                  })
          }
          ${
            passkey && password
              ? html`<ha-button
                  appearance="plain"
                  .disabled=${this._loading}
                  @click=${this._switchMethod}
                >
                  ${this._localize(passwordMode ? "ui.dialogs.step_up.switch_passkey" : "ui.dialogs.step_up.switch_password")}
                </ha-button>`
              : nothing
          }
        </div>
        <ha-dialog-footer slot="footer">
          <ha-button
            slot="secondaryAction"
            appearance="plain"
            @click=${this.closeDialog}
          >
            ${this._localize(canConfirm ? "ui.common.cancel" : "ui.common.close")}
          </ha-button>
          ${
            canConfirm
              ? html`<ha-button
                  slot="primaryAction"
                  ?autofocus=${!passwordMode}
                  .disabled=${this._loading}
                  .loading=${this._loading}
                  @click=${this._verify}
                >
                  ${this._localize(passwordMode ? "ui.dialogs.step_up.verify" : "ui.dialogs.step_up.use_passkey")}
                </ha-button>`
              : nothing
          }
        </ha-dialog-footer>
      </ha-dialog>
    `;
  }

  private _cancelPending(): void {
    this._controller.abort();
  }

  private async _switchMethod(): Promise<void> {
    if (this._loading) return;
    this._usePassword = !this._usePassword;
    this._error = undefined;
    if (this._passwordMode) await this._focusPassword();
  }

  private async _focusPassword(): Promise<void> {
    await this.updateComplete;
    const input = this._input;
    if (!input) return;
    await input.updateComplete;
    await nextRender();
    if (!this._controller.signal.aborted && input.isConnected) input.focus();
  }

  private _passwordChanged(): void {
    this._error = undefined;
  }

  private _handleKeyDown(ev: KeyboardEvent): void {
    if (ev.key === "Enter" && !ev.isComposing) {
      ev.preventDefault();
      this._verify();
    }
  }

  private async _verify(): Promise<void> {
    const { signal } = this._controller;
    if (!this.params || signal.aborted || this._loading) return;
    const { callWS, password, passkey } = this.params;
    const passwordMode = this._passwordMode;
    this._loading = true;
    this._error = undefined;
    try {
      if (passwordMode) {
        const input = this._input;
        if (!password || !input) return;
        // An untouched field has no value yet. Core decides whether an empty
        // password is valid for this account.
        const value = input.value ?? "";
        await startPasswordStepUp(callWS, password);
        if (signal.aborted) return;
        await stepUp(callWS, password, { password: value });
      } else {
        if (!passkey) return;
        const options = await startPasskeyStepUp(callWS, passkey);
        if (signal.aborted) return;
        const assertion = await getWebAuthnCredential(options, signal);
        if (signal.aborted) return;
        await stepUp(callWS, passkey, { authentication_credential: assertion });
      }
      if (signal.aborted) return;
      this._verified = true;
      this.closeDialog();
    } catch (err) {
      if (signal.aborted || isWebAuthnAborted(err)) return;
      if (hasErrorCode(err, "invalid_step_up")) {
        this._error = passwordMode
          ? "ui.dialogs.step_up.wrong_password"
          : "ui.dialogs.step_up.invalid_passkey";
      } else if (hasErrorCode(err, "too_many_attempts")) {
        this._error = "ui.dialogs.step_up.too_many_attempts";
      } else if (
        hasErrorCode(err, "step_up_unavailable") ||
        hasErrorCode(err, "invalid_provider")
      ) {
        this._error = "ui.dialogs.step_up.unavailable";
      } else {
        this._error = "ui.dialogs.step_up.failed";
      }
    } finally {
      if (this._input) this._input.value = "";
      this._loading = false;
      if (passwordMode && this._error && !signal.aborted) {
        // A delayed change event on blur can restore the old password.
        // Start each retry with a fresh control.
        this._passwordAttempt++;
        await this._focusPassword();
      }
    }
  }

  static styles = css`
    .content {
      display: flex;
      flex-direction: column;
      gap: var(--ha-space-4);
      overflow-wrap: anywhere;
    }
    .content ha-button {
      align-self: flex-start;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "dialog-step-up": DialogStepUp;
  }
}
