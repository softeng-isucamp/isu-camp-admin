import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError, RateLimitError } from "./errors";
import { createLocalAdapter } from "./localAdapter";

const USERNAME = "admin_justine";
const PASSWORD = "password123";

describe("fixture remembered sessions", () => {
  const setup = () => createLocalAdapter({ locations: [] }, sessionStorage);

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  it("keeps remembered profile changes across a browser restart and subsequent edits", async () => {
    const first = setup();
    await first.auth.login(USERNAME, PASSWORD, true);
    await first.auth.updateProfile({ username: "renamed", email: "new@example.com", currentPassword: PASSWORD });
    sessionStorage.clear();
    const restored = setup();
    expect(await restored.auth.me()).toMatchObject({ username: "renamed", email: "new@example.com" });

    await restored.auth.updateProfile({ username: "renamed_again", email: "again@example.com", currentPassword: PASSWORD });
    sessionStorage.clear();
    expect(await setup().auth.me()).toMatchObject({ username: "renamed_again", email: "again@example.com" });
  });
  it("removes an older remembered login when the next login is unchecked", async () => {
    const adapter = setup();
    await adapter.auth.login(USERNAME, PASSWORD, true);
    await adapter.auth.login("admin_registrar", PASSWORD, false);
    expect(await setup().auth.me()).toMatchObject({ username: "admin_registrar" });
    sessionStorage.clear();
    expect(await setup().auth.me()).toBeNull();
  });
});

const failedLogin = (adapter: ReturnType<typeof createLocalAdapter>) =>
  adapter.auth.login(USERNAME, "wrong").then(
    () => { throw new Error("expected the sign-in to fail"); },
    (error: unknown) => error,
  );

describe("fixture login attempts", () => {
  let adapter: ReturnType<typeof createLocalAdapter>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    adapter = createLocalAdapter({ locations: [] }, null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  it("rejects even the right password during the lockout, with the time left", async () => {
    for (let i = 0; i < 5; i += 1) await failedLogin(adapter);

    vi.advanceTimersByTime(20_000);
    const error = await adapter.auth.login(USERNAME, PASSWORD).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error).toMatchObject({ retryAfterSeconds: 40 });
  });

  it("starts a fresh count once the lockout has passed", async () => {
    for (let i = 0; i < 5; i += 1) await failedLogin(adapter);

    vi.advanceTimersByTime(60_000);
    const error = await failedLogin(adapter);
    expect(error).toMatchObject({ kind: "invalid_credentials", attemptsRemaining: 4 });
  });
});

describe("fixture account recovery", () => {
  const EMAIL = "admin@isu.edu.ph";
  const TEST_CODE = "000000";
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
  it("returns the username for the test code, matching the email without case or spacing", async () => {
    await adapter.auth.requestRecovery(EMAIL, "username");
    await expect(adapter.auth.verifyRecovery(" Admin@ISU.edu.ph ", "username", TEST_CODE)).resolves.toEqual({ username: USERNAME });
  });
  it("follows an alternative email the account just set or cleared", async () => {
    await adapter.auth.login(USERNAME, PASSWORD);
    await adapter.auth.updateProfile({ username: USERNAME, email: EMAIL, alternativeEmail: "justine.home@gmail.com", currentPassword: PASSWORD });
    await adapter.auth.logout();
    await adapter.auth.requestRecovery("justine.home@gmail.com", "username");
    await expect(adapter.auth.verifyRecovery("justine.home@gmail.com", "username", TEST_CODE)).resolves.toEqual({ username: USERNAME });

    await adapter.auth.login(USERNAME, PASSWORD);
    await adapter.auth.updateProfile({ username: USERNAME, email: EMAIL, alternativeEmail: null, currentPassword: PASSWORD });
    await adapter.auth.logout();
    expect(await failure(adapter.auth.requestRecovery("justine.home@gmail.com", "username")))
      .toMatchObject({ kind: "email_not_found" });
  });

  it("counts wrong codes down from five, then invalidates the code even for the right one", async () => {
    await adapter.auth.requestRecovery(EMAIL, "password");
    for (const remaining of [4, 3, 2, 1]) {
      const error = await failure(adapter.auth.verifyRecovery(EMAIL, "password", "111111"));
      expect(error).toBeInstanceOf(AuthError);
      expect(error).toMatchObject({ kind: "invalid_code", attemptsRemaining: remaining });
    }

    expect(await failure(adapter.auth.verifyRecovery(EMAIL, "password", "111111"))).toMatchObject({ kind: "code_exhausted", attemptsRemaining: 0 });
    expect(await failure(adapter.auth.verifyRecovery(EMAIL, "password", TEST_CODE))).toMatchObject({ kind: "code_exhausted" });
  });
  it.each([
    ["Sh0rt!a", "at least 8 characters"],
    ["lowercase1!", "an uppercase letter"],
    ["UPPERCASE1!", "a lowercase letter"],
    ["NoNumbers!!", "a number"],
    ["NoSymbols123", "a symbol"],
    ["Ab1😀😀😀", "at least 8 characters"], // 6 code points, 9 UTF-16 units
  ])("rejects %s as weak_password without spending the code", async (weak, reason) => {
    await adapter.auth.requestRecovery(EMAIL, "password");

    const error = await failure(adapter.auth.resetPassword(EMAIL, TEST_CODE, weak));
    expect(error).toMatchObject({ kind: "weak_password" });
    expect((error as Error).message).toContain(reason);

    await expect(adapter.auth.resetPassword(EMAIL, TEST_CODE, "NewPassw0rd!")).resolves.toEqual({ username: USERNAME });
  });

  it("applies the same code rules when resetting the password", async () => {
    await adapter.auth.requestRecovery(EMAIL, "password");
    expect(await failure(adapter.auth.resetPassword(EMAIL, "111111", "NewPassw0rd!"))).toMatchObject({ kind: "invalid_code", attemptsRemaining: 4 });

    vi.advanceTimersByTime(600_000);
    expect(await failure(adapter.auth.resetPassword(EMAIL, TEST_CODE, "NewPassw0rd!"))).toMatchObject({ kind: "code_expired" });
  });
});

describe("fixture code lifetime", () => {
  const EMAIL = "admin@isu.edu.ph";
  const TEST_CODE = "000000";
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
  it("restarts the lifetime of a code that was already exhausted", async () => {
    await adapter.auth.requestRecovery(EMAIL, "password");
    for (let i = 0; i < 5; i += 1) await failure(adapter.auth.verifyRecovery(EMAIL, "password", "111111"));
    vi.advanceTimersByTime(300_000);

    await adapter.auth.requestRecovery(EMAIL, "password");
    vi.advanceTimersByTime(599_000);
    await expect(adapter.auth.verifyRecovery(EMAIL, "password", TEST_CODE)).resolves.toMatchObject({ username: "admin_justine" });
  });
});
