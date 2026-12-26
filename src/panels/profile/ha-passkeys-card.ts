import { mdiDelete, mdiPencil } from "@mdi/js";
import type { CSSResultGroup } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import { relativeTime } from "../../common/datetime/relative_time";
import type { HASSDomCurrentTargetEvent } from "../../common/dom/fire_event";
import { fireEvent } from "../../common/dom/fire_event";
import "../../components/ha-alert";
import "../../components/ha-button";
import "../../components/ha-card";
import "../../components/ha-icon-button";
import type { HaIconButton } from "../../components/ha-icon-button";
import "../../components/ha-settings-row";
import type { WebAuthnCredentialMeta } from "../../data/auth_provider_webauthn";
import {
  deleteWebAuthnCredential,
  fetchWebAuthnCredentials,
  renameWebAuthnCredential,
  startWebAuthnRegistration,
  verifyWebAuthnRegistration,
} from "../../data/auth_provider_webauthn";
import { hasErrorCode } from "../../data/step-up";
import {
  showAlertDialog,
  showConfirmationDialog,
  showPromptDialog,
} from "../../dialogs/generic/show-dialog-box";
import { withStepUp } from "../../dialogs/step-up/show-dialog-step-up";
import { haStyle } from "../../resources/styles";
import type { HomeAssistant } from "../../types";
import {
  createWebAuthnCredential,
  isWebAuthnAborted,
  isWebAuthnOriginSecure,
  isWebAuthnUsable,
} from "../../util/webauthn";

type CredentialButtonEvent = HASSDomCurrentTargetEvent<
  HaIconButton & { credential: WebAuthnCredentialMeta }
>;

type PasskeyAction = "add" | "rename" | "delete";

const PASSKEY_ERRORS = [
  "credential_already_registered",
  "credential_not_found",
  "last_login_method",
  "invalid_auth",
  "too_many_passkeys",
  "step_up_required",
  "unauthorized",
] as const;

@customElement("ha-passkeys-card")
class HaPasskeysCard extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @state() private _credentials?: WebAuthnCredentialMeta[];

  // Hide the card entirely only when the auth provider is disabled in YAML.
  @state() private _providerEnabled = true;

  @state() private _error?: string;

  @state() private _pending?: PasskeyAction | "load" = "load";

  protected async firstUpdated() {
    await this._fetchCredentials();
    this._pending = undefined;
  }

  protected render() {
    if (!this._providerEnabled) {
      return nothing;
    }

    const secureOrigin = isWebAuthnOriginSecure();
    const canRegister = isWebAuthnUsable();
    const busy = this._pending !== undefined;

    return html`
      <ha-card
        .header=${this.hass.localize("ui.panel.profile.passkeys.header")}
      >
        <div class="card-content">
          ${this.hass.localize("ui.panel.profile.passkeys.description")}
          ${
            this._error
              ? html`<ha-alert alert-type="error">${this._error}</ha-alert>`
              : !secureOrigin
                ? html`<ha-alert alert-type="warning">
                    ${this.hass.localize(
                      "ui.panel.profile.passkeys.requires_https"
                    )}
                  </ha-alert>`
                : !canRegister
                  ? html`<ha-alert alert-type="info">
                      ${this.hass.localize(
                        "ui.panel.profile.passkeys.not_supported"
                      )}
                    </ha-alert>`
                  : nothing
          }
          ${
            this._credentials === undefined
              ? nothing
              : this._credentials.length
                ? this._credentials.map(
                    (credential) =>
                      html`<ha-settings-row three-line wrap-heading>
                        <span slot="heading">${credential.name}</span>
                        <div slot="description">
                          <div>
                            ${this.hass.localize(
                              "ui.panel.profile.passkeys.registered_for",
                              { domain: credential.rp_id }
                            )}
                          </div>
                          ${this._formatUsage(credential)}
                        </div>
                        <ha-icon-button
                          .credential=${credential}
                          .label=${this.hass.localize("ui.common.rename")}
                          .path=${mdiPencil}
                          .disabled=${busy}
                          @click=${this._renameCredential}
                        ></ha-icon-button>
                        <ha-icon-button
                          .credential=${credential}
                          .label=${this.hass.localize("ui.common.delete")}
                          .path=${mdiDelete}
                          .disabled=${busy}
                          @click=${this._deleteCredential}
                        ></ha-icon-button>
                      </ha-settings-row>`
                  )
                : html`<p>
                    ${this.hass.localize(
                      "ui.panel.profile.passkeys.empty_state"
                    )}
                  </p>`
          }
        </div>
        <div class="card-actions">
          <ha-button
            .disabled=${!canRegister || busy}
            .loading=${this._pending === "add"}
            @click=${this._addCredential}
          >
            ${this.hass.localize("ui.panel.profile.passkeys.add")}
          </ha-button>
        </div>
      </ha-card>
    `;
  }

  private _formatUsage(credential: WebAuthnCredentialMeta): string {
    const created = relativeTime(
      new Date(credential.created_at * 1000),
      this.hass.locale
    );
    if (credential.last_used_at === null) {
      return this.hass.localize(
        "ui.panel.profile.passkeys.created_never_used",
        {
          created,
        }
      );
    }
    return this.hass.localize("ui.panel.profile.passkeys.created_last_used", {
      created,
      last_used: relativeTime(
        new Date(credential.last_used_at * 1000),
        this.hass.locale
      ),
    });
  }

  private async _fetchCredentials(): Promise<void> {
    try {
      this._credentials = await fetchWebAuthnCredentials(this.hass);
      this._error = undefined;
    } catch (err) {
      if (hasErrorCode(err, "not_enabled")) {
        this._providerEnabled = false;
        return;
      }
      this._error = this.hass.localize("ui.panel.profile.passkeys.load_failed");
    }
  }

  private async _runAction(
    action: PasskeyAction,
    run: () => Promise<void>
  ): Promise<void> {
    // Keep the lock across dialogs, step-up and refresh, including double clicks
    // arriving before Lit updates the disabled state.
    if (this._pending) {
      return;
    }
    this._pending = action;
    this._error = undefined;
    try {
      await run();
    } catch (err) {
      if (!this.isConnected || isWebAuthnAborted(err)) {
        return;
      }
      if (hasErrorCode(err, "invalid_origin")) {
        this._error = this.hass.localize(
          "ui.panel.profile.passkeys.invalid_origin"
        );
        return;
      }
      const code = PASSKEY_ERRORS.find((key) => hasErrorCode(err, key));
      if (code === "credential_not_found") {
        await this._fetchCredentials();
      }
      await showAlertDialog(this, {
        title: this.hass.localize(`ui.panel.profile.passkeys.${action}_failed`),
        text: code
          ? this.hass.localize(`ui.panel.profile.passkeys.errors.${code}`)
          : undefined,
      });
    } finally {
      this._pending = undefined;
    }
  }

  private async _promptName(currentName?: string): Promise<string | undefined> {
    const rename = currentName !== undefined;
    const input = await showPromptDialog(this, {
      title: this.hass.localize(
        rename
          ? "ui.panel.profile.passkeys.rename_title"
          : "ui.panel.profile.passkeys.name_title"
      ),
      inputLabel: this.hass.localize("ui.panel.profile.passkeys.name"),
      defaultValue: currentName,
      confirmText: this.hass.localize(
        rename ? "ui.common.rename" : "ui.common.save"
      ),
    });
    if (input === null || !this.isConnected) {
      return undefined;
    }
    const name = input.trim();
    // Core counts Unicode code points, not UTF-16 code units.
    if (!name || Array.from(name).length > 64) {
      await showAlertDialog(this, {
        title: this.hass.localize(
          "ui.panel.profile.passkeys.errors.invalid_name"
        ),
      });
      return undefined;
    }
    return name;
  }

  private async _addCredential(): Promise<void> {
    if (!isWebAuthnUsable()) {
      return;
    }
    await this._runAction("add", async () => {
      const name = await this._promptName();
      if (!name) {
        return;
      }
      const options = await withStepUp(this, this.hass.callWS, () =>
        startWebAuthnRegistration(this.hass)
      );
      if (!this.isConnected) {
        return;
      }
      try {
        // Step-up or a slow connection can consume the original user gesture.
        if (!navigator.userActivation?.isActive) {
          const confirmed = await showConfirmationDialog(this, {
            title: this.hass.localize(
              "ui.panel.profile.passkeys.continue_registration"
            ),
            confirmText: this.hass.localize("ui.common.continue"),
          });
          if (!confirmed || !this.isConnected) {
            return;
          }
        }
        const credential = await createWebAuthnCredential(options);
        await verifyWebAuthnRegistration(this.hass, credential, name);
        fireEvent(this, "hass-refresh-current-user");
      } finally {
        // Step-up can update an existing passkey's last use even if creation is canceled.
        if (this.isConnected) {
          await this._fetchCredentials();
        }
      }
    });
  }

  private async _renameCredential(ev: CredentialButtonEvent): Promise<void> {
    const credential = ev.currentTarget.credential;
    await this._runAction("rename", async () => {
      const name = await this._promptName(credential.name);
      if (!name || name === credential.name) {
        return;
      }
      await renameWebAuthnCredential(this.hass, credential.credential_id, name);
      this._credentials = this._credentials?.map((item) =>
        item.credential_id === credential.credential_id
          ? { ...item, name }
          : item
      );
    });
  }

  private async _deleteCredential(ev: CredentialButtonEvent): Promise<void> {
    const credential = ev.currentTarget.credential;
    await this._runAction("delete", async () => {
      if (
        !(await showConfirmationDialog(this, {
          title: this.hass.localize(
            "ui.panel.profile.passkeys.confirm_delete_title"
          ),
          text: this.hass.localize(
            "ui.panel.profile.passkeys.confirm_delete_text",
            { name: credential.name }
          ),
          confirmText: this.hass.localize("ui.common.delete"),
          destructive: true,
        }))
      ) {
        return;
      }
      await withStepUp(this, this.hass.callWS, () =>
        deleteWebAuthnCredential(this.hass, credential.credential_id)
      );
      // Deleting a passkey can revoke this session before the next request.
      this._credentials = this._credentials?.filter(
        (item) => item.credential_id !== credential.credential_id
      );
      fireEvent(this, "hass-refresh-current-user");
      fireEvent(this, "hass-refresh-tokens");
      await this._fetchCredentials();
    });
  }

  static get styles(): CSSResultGroup {
    return [
      haStyle,
      css`
        ha-settings-row {
          padding: 0;
        }
        ha-icon-button {
          color: var(--primary-text-color);
        }
        .card-actions {
          display: flex;
          justify-content: flex-end;
        }
      `,
    ];
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ha-passkeys-card": HaPasskeysCard;
  }
}
