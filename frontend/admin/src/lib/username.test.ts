import { describe, expect, it } from "vitest";
import { usernameIssue } from "./username";

describe("usernameIssue", () => {
  it.each(["", "   "])("requires a username, not %j", (value) => {
    expect(usernameIssue(value)).toBe("Username is required.");
  });
  it("refuses 256 characters, counting an emoji once as the backend does", () => {
    expect(usernameIssue("u".repeat(256))).toBe("Username must be 255 characters or fewer.");
    expect(usernameIssue("😀".repeat(256))).toBe("Username must be 255 characters or fewer.");
    expect(usernameIssue("😀".repeat(255))).toBeUndefined();
  });
});
