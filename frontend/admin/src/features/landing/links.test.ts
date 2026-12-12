import { describe, expect, it } from "vitest";
import { ADMIN_LOGIN_URL, ADMIN_ORIGIN, adminUrlFor, isLandingHost } from "./links";

describe("isLandingHost", () => {
  it("ignores letter case and a single trailing dot, the fully qualified form of the same host", () => {
    expect(isLandingHost("home.kumpas.live.")).toBe(true);
    expect(isLandingHost("HOME.Kumpas.Live")).toBe(true);
    expect(isLandingHost("home.kumpas.live..")).toBe(false);
  });
});

describe("admin links", () => {
  it("builds the sign-in link from the admin origin", () => {
    expect(ADMIN_ORIGIN).toBe("https://admin.kumpas.live");
    expect(ADMIN_LOGIN_URL).toBe("https://admin.kumpas.live/login");
  });

  it("keeps path, query and hash when moving an address to the admin origin", () => {
    expect(adminUrlFor({ pathname: "/system-logs", search: "?q=a&category=Admin", hash: "#x" })).toBe("https://admin.kumpas.live/system-logs?q=a&category=Admin#x");
  });
});
