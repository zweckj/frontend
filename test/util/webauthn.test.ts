import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createWebAuthnCredential,
  getWebAuthnCredential,
  isWebAuthnAborted,
  isWebAuthnOriginSecure,
  isWebAuthnSupported,
  isWebAuthnUsable,
} from "../../src/util/webauthn";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WebAuthn availability", () => {
  const api = {
    parseCreationOptionsFromJSON: vi.fn(),
    parseRequestOptionsFromJSON: vi.fn(),
    prototype: { toJSON: vi.fn() },
  };
  const credentials = { create: vi.fn(), get: vi.fn() };

  beforeEach(() => {
    vi.stubGlobal("location", new URL("https://home.example"));
    vi.stubGlobal("PublicKeyCredential", api);
    vi.stubGlobal("navigator", { credentials });
  });

  it.each([
    ["https://home.example:8123", true],
    ["http://home.example:8123", false],
    ["http://localhost:8123", false],
    ["https://192.0.2.1:8123", false],
    ["https://[2001:db8::1]:8123", false],
  ] as const)("checks the relying party origin %s", (url, allowed) => {
    vi.stubGlobal("location", new URL(url));

    expect(isWebAuthnSupported()).toBe(true);
    expect(isWebAuthnOriginSecure()).toBe(allowed);
    expect(isWebAuthnUsable()).toBe(allowed);
  });

  it.each([
    ["PublicKeyCredential", undefined, credentials],
    [
      "parseCreationOptionsFromJSON",
      { ...api, parseCreationOptionsFromJSON: undefined },
      credentials,
    ],
    [
      "parseRequestOptionsFromJSON",
      { ...api, parseRequestOptionsFromJSON: undefined },
      credentials,
    ],
    ["toJSON", { ...api, prototype: {} }, credentials],
    ["credentials", api, undefined],
    ["credentials.create", api, { get: vi.fn() }],
    ["credentials.get", api, { create: vi.fn() }],
  ] as const)(
    "disables WebAuthn on HTTPS when %s is missing",
    (_, credentialClass, container) => {
      vi.stubGlobal("PublicKeyCredential", credentialClass);
      vi.stubGlobal("navigator", { credentials: container });

      expect(isWebAuthnSupported()).toBe(false);
      expect(isWebAuthnUsable()).toBe(false);
    }
  );
});

describe("WebAuthn cancellation", () => {
  it.each(["AbortError", "NotAllowedError"])("recognizes %s", (name) => {
    expect(isWebAuthnAborted(new DOMException("", name))).toBe(true);
  });

  it("does not suppress security or non-DOM errors", () => {
    expect(isWebAuthnAborted(new DOMException("", "SecurityError"))).toBe(
      false
    );
    expect(isWebAuthnAborted({ name: "AbortError" })).toBe(false);
  });
});

describe("WebAuthn credentials", () => {
  const creation = {
    challenge: "AQID",
    rp: { name: "Home Assistant" },
    user: { id: "BAUG", name: "User", displayName: "User" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  } satisfies PublicKeyCredentialCreationOptionsJSON;
  const request = { challenge: "AQID", rpId: "home.example" };

  it("passes the login cancellation signal to the browser and preserves its error", async () => {
    const controller = new AbortController();
    const get = vi.fn(async ({ signal }: CredentialRequestOptions) => {
      signal?.throwIfAborted();
      return null;
    });
    vi.stubGlobal("PublicKeyCredential", {
      parseRequestOptionsFromJSON: vi.fn(),
    });
    vi.stubGlobal("navigator", { credentials: { get } });

    controller.abort();
    await expect(
      getWebAuthnCredential(request, controller.signal)
    ).rejects.toBe(controller.signal.reason);
    expect(get).toHaveBeenCalledOnce();
  });

  const ceremonies = [
    {
      method: "create",
      parser: "parseCreationOptionsFromJSON",
      options: creation,
      run: () => createWebAuthnCredential(creation),
    },
    {
      method: "get",
      parser: "parseRequestOptionsFromJSON",
      options: request,
      run: () => getWebAuthnCredential(request),
    },
  ];

  it.each(ceremonies)(
    "passes parsed options to credentials.$method and returns the serialized result",
    async ({ method, parser, options, run }) => {
      const parsed = { challenge: new Uint8Array([1, 2, 3]) };
      const parse = vi.fn(() => parsed);
      const result = { id: "credential" };
      const authenticate = vi.fn(async () => ({ toJSON: () => result }));
      vi.stubGlobal("PublicKeyCredential", { [parser]: parse });
      vi.stubGlobal("navigator", { credentials: { [method]: authenticate } });

      expect(await run()).toBe(result);
      expect(parse).toHaveBeenCalledExactlyOnceWith(options);
      expect(authenticate).toHaveBeenCalledExactlyOnceWith({
        publicKey: parsed,
      });
    }
  );

  it.each(ceremonies)(
    "rejects a null result from credentials.$method",
    async ({ method, parser, run }) => {
      vi.stubGlobal("PublicKeyCredential", { [parser]: vi.fn() });
      vi.stubGlobal("navigator", {
        credentials: { [method]: async () => null },
      });

      await expect(run()).rejects.toThrow("did not return a credential");
    }
  );
});
