import { expect, test } from "vitest";
import { addressKey, proxyWarning } from "./address.js";

test("IPv4 bleibt unverändert", () => {
  expect(addressKey("203.0.113.5")).toBe("203.0.113.5");
});

test("IPv4-gemappte IPv6-Adresse wird zur IPv4-Adresse", () => {
  expect(addressKey("::ffff:203.0.113.5")).toBe("203.0.113.5");
  expect(addressKey("::FFFF:cb00:7105")).toBe("203.0.113.5");
});

test("IPv6: dasselbe /64-Netz ergibt denselben Schlüssel, ein anderes nicht", () => {
  expect(addressKey("2001:db8:0:1::5")).toBe("v6/2001:db8:0:1");
  expect(addressKey("2001:DB8:0:1:ffff::1")).toBe(addressKey("2001:db8:0:1::5"));
  expect(addressKey("2001:db8:0:2::5")).not.toBe(addressKey("2001:db8:0:1::5"));
  expect(addressKey("2001:db8::1")).toBe("v6/2001:db8:0:0");
});

test("Unerkanntes bleibt unverändert", () => {
  expect(addressKey("unbekannt")).toBe("unbekannt");
  expect(addressKey("")).toBe("");
});

test("proxyWarning: nur ohne TRUSTED_PROXIES und mit einer Adresse, die nicht Loopback ist", () => {
  expect(proxyWarning({})).toBeNull();
  expect(proxyWarning({ HOST: "127.0.0.1" })).toBeNull();
  expect(proxyWarning({ HOST: "localhost" })).toBeNull();
  expect(proxyWarning({ HOST: "::1" })).toBeNull();
  expect(proxyWarning({ HOST: "192.0.2.10" })).toContain("TRUSTED_PROXIES");
  expect(proxyWarning({ HOST: "0.0.0.0", TRUSTED_PROXIES: "  " })).toContain("TRUSTED_PROXIES");
  expect(proxyWarning({ HOST: "192.0.2.10", TRUSTED_PROXIES: "192.0.2.5" })).toBeNull();
  expect(proxyWarning({ HOST: "192.0.2.10", TRUSTED_PROXIES: "none" })).toBeNull();
});
