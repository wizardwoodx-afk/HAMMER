/**
 * SSRF address classification: every textual spelling of a non-public
 * address must be denied, and public addresses must stay allowed.
 */
import { describe, expect, it } from "vitest";
import {
  checkResolvedAddress,
  classifyIpv4,
  classifyIpv6,
  parseIpv4,
  parseIpv6,
} from "../src/network-policy.js";

function classification(address: string): string {
  const v4 = parseIpv4(address);
  if (v4 !== null) return classifyIpv4(v4);
  const v6 = parseIpv6(address);
  if (v6 !== null) return classifyIpv6(v6);
  return "unparsed";
}

describe("resolved-address SSRF guard", () => {
  it("denies every IPv6 spelling of a non-public destination", () => {
    expect(checkResolvedAddress("::1")).toEqual({ allowed: false, reason: "loopback", code: "policy/ssrf-blocked" });
    expect(checkResolvedAddress("::")).toMatchObject({ allowed: false });
    expect(checkResolvedAddress("fd00::1")).toMatchObject({ allowed: false, reason: "private" });
    expect(checkResolvedAddress("fe80::1")).toMatchObject({ allowed: false, reason: "link-local" });
    // IPv4-compatible, IPv4-mapped, NAT64 and 6to4 forms all embed the same address.
    expect(checkResolvedAddress("::7f00:1")).toMatchObject({ allowed: false, reason: "loopback" });
    expect(checkResolvedAddress("::ffff:7f00:1")).toMatchObject({ allowed: false, reason: "loopback" });
    expect(checkResolvedAddress("64:ff9b::7f00:1")).toMatchObject({ allowed: false });
    expect(checkResolvedAddress("2002:7f00:1::1")).toMatchObject({ allowed: false });
    expect(checkResolvedAddress("::a00:1")).toMatchObject({ allowed: false, reason: "private" });
  });

  it("denies IPv4 special-purpose ranges", () => {
    expect(checkResolvedAddress("127.0.0.1")).toMatchObject({ allowed: false, reason: "loopback" });
    expect(checkResolvedAddress("10.1.2.3")).toMatchObject({ allowed: false, reason: "private" });
    expect(checkResolvedAddress("169.254.169.254")).toMatchObject({ allowed: false, reason: "link-local" });
  });

  it("allows public addresses and refuses unparseable ones", () => {
    expect(checkResolvedAddress("8.8.8.8")).toEqual({ allowed: true });
    expect(checkResolvedAddress("2001:4860:4860::8888")).toEqual({ allowed: true });
    expect(checkResolvedAddress("not-an-address")).toMatchObject({ allowed: false });
    expect(classification("2001:4860:4860::8888")).toBe("public");
  });
});
