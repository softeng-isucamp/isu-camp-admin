import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalAdapter } from "./localAdapter";

const EMAIL = "admin@isu.edu.ph";
const TEST_CODE = "000000";
const USERNAME = "admin_justine";

describe("fixture username recovery", () => {
  let adapter: ReturnType<typeof createLocalAdapter>;

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => { throw new Error("expected the recovery step to fail"); },
      (error: unknown) => error,
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    adapter = createLocalAdapter({ locations: [] }, null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  it("keeps a username code separate from a password code for the same email", async () => {
    await adapter.auth.requestRecovery(EMAIL, "password");
    expect(await failure(adapter.auth.verifyRecovery(EMAIL, "username", TEST_CODE))).toMatchObject({ kind: "invalid_code" });
    await expect(adapter.auth.verifyRecovery(EMAIL, "password", TEST_CODE)).resolves.toEqual({ username: USERNAME });
  });
});
