/** Tests for the attestation check that gates signing. */

import { describe, expect, it } from "vitest";

import { checkAttestation, enclaveOf, readBlock, signBlock } from "./attestation";
import type { Attestation } from "./types";

const toHex = (text: string) => Array.from(text, (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
const base: Attestation = {
  provider: "mock", enclave_address: "0x1", config_sha256: "a", tls_public_key_sha256: "b", bundle: "c", report_data: "d",
  quote: toHex("MOCK-ATTESTATION-NOT-A-TEE:") + "00",
};

describe("checkAttestation", () => {
  it("accepts the node's mock quote where the build allows it, with or without a 0x prefix", () => {
    expect(checkAttestation(base, true)).toEqual({ kind: "mock" });
    expect(checkAttestation({ ...base, quote: `0x${base.quote}` }, true)).toEqual({ kind: "mock" });
  });

  it("refuses a mock quote in a production build", () => {
    expect(checkAttestation(base, false)).toEqual({ kind: "unverified", reason: "The server is a test server that cannot be verified, so this version of the app does not connect to it." });
    expect(checkAttestation({ ...base, quote: `0x${base.quote}` }, false)?.kind).toBe("unverified");
  });

  it("refuses a mock provider without the marker and the marker under a hardware provider", () => {
    expect(checkAttestation({ ...base, quote: "00" }, true)?.kind).toBe("unverified");
    expect(checkAttestation({ ...base, provider: "sev_snp" }, true)?.kind).toBe("unverified");
  });

  it("leaves a hardware quote, and a malformed one under a hardware provider, to the verifier", () => {
    expect(checkAttestation({ ...base, provider: "sev_snp", quote: "ab".repeat(16) }, true)).toBeNull();
    expect(checkAttestation({ ...base, provider: "sev_snp", quote: "zz" }, false)).toBeNull();
    expect(checkAttestation({ ...base, quote: "zz" }, true)?.kind).toBe("unverified");
  });
});

describe("signBlock", () => {
  it("signs only for an attested node whose feed is arriving", () => {
    const verified = { kind: "verified", release: "r", config: "c", address: "0x1", pqKeyId: "0xp1" } as const;
    expect(signBlock({ kind: "mock" }, "live")).toBeNull();
    expect(signBlock(verified, "live")).toBeNull();
    for (const status of [{ kind: "checking" }, { kind: "reverifying" }, { kind: "clock", skewMs: 60_000 }, { kind: "unverified", reason: "x" }] as const) {
      expect(signBlock(status, "live")).not.toBeNull();
    }
    expect(signBlock(verified, "stale")).not.toBeNull();
    expect(signBlock(verified, "connecting")).not.toBeNull();
  });

  it("reads under a quote the vault has not judged, and signs nothing", () => {
    const attested = { kind: "attested", release: "r", address: "0x1", pqKeyId: "0xp1", why: "w" } as const;
    expect(readBlock(attested, "live")).toBeNull();
    expect(signBlock(attested, "live")).toBe("the server has not yet been checked against the vault");
    expect(signBlock(attested, "live")).not.toBeNull();
    expect(readBlock(attested, "stale")).toBe("live prices are not currently updating");
    for (const status of [{ kind: "checking" }, { kind: "reverifying" }, { kind: "clock", skewMs: 60_000 }, { kind: "unverified", reason: "x" }] as const) {
      expect(readBlock(status, "live")).not.toBeNull();
    }
  });

  it("says why it may not", () => {
    expect(signBlock({ kind: "mock" }, "stale")).toBe("live prices are not currently updating");
    expect(signBlock({ kind: "checking" }, "live")).toBe("the server has not yet been verified");
    expect(signBlock({ kind: "mock" }, "live")).toBeNull();
  });

  it("names a read-only account first, whatever else blocks", () => {
    expect(signBlock({ kind: "mock" }, "live", true)).toContain("read-only");
    expect(signBlock({ kind: "checking" }, "stale", true)).toContain("read-only");
    expect(signBlock({ kind: "mock" }, "live")).toBeNull();
  });
});

describe("enclaveOf", () => {
  it("names the verified signer by its lowercased pair, whether or not the vault's release was checked, and the mock node as mock", () => {
    const verified = { kind: "verified", release: "r", config: "c", address: "0xABCD", pqKeyId: "0xEF01" } as const;
    expect(enclaveOf(verified)).toBe("0xabcd 0xef01");
    expect(enclaveOf({ kind: "attested", release: "r", address: "0xabcd", pqKeyId: "0xef01", why: "w" })).toBe("0xabcd 0xef01");
    expect(enclaveOf({ kind: "mock" })).toBe("mock");
  });

  it("names a signer that keeps its address with another ML-DSA key as another enclave", () => {
    const verified = { kind: "verified", release: "r", config: "c", address: "0xabcd" } as const;
    expect(enclaveOf({ ...verified, pqKeyId: "0x01" })).not.toBe(enclaveOf({ ...verified, pqKeyId: "0x02" }));
  });

  it("names none while no enclave is verified", () => {
    for (const status of [{ kind: "checking" }, { kind: "reverifying" }, { kind: "clock", skewMs: 5 }, { kind: "unverified", reason: "x" }] as const) expect(enclaveOf(status), status.kind).toBeNull();
  });
});
