import { beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordConfirmationRequiredError, SuperadminRequiredError } from "./errors";
import { createLocalAdapter, type FixtureAccount } from "./localAdapter";
import { createLocalAdmins } from "./localAdmins";
import { viewOnlyPermissions } from "../lib/permissions";

const PASSWORD = "password123";
/** The reasons every real demotion must now carry. */
const DEMOTE = { reasons: ["role_changed"] };

const setup = (storage: Storage | null = null) => {
  const adapter = createLocalAdapter({ locations: [] }, storage);
  const audit = vi.fn();
  return { adapter, audit, admins: createLocalAdmins(adapter.directory, audit) };
};

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => { throw new Error("expected the request to be refused"); },
    (error: unknown) => error,
  );

describe("fixture sign-ins", () => {
  it("keeps a plain administrator plain when the session is read back after a reload", async () => {
    sessionStorage.clear();
    await setup(sessionStorage).adapter.auth.login("admin_registrar", PASSWORD);

    const reloaded = setup(sessionStorage);
    await expect(reloaded.adapter.auth.me()).resolves.toMatchObject({ username: "admin_registrar", role: "admin" });
    expect((await reloaded.admins.list()).find((account) => account.isCurrent)?.username).toBe("admin_registrar");
  });
});
describe("fixture refusals for a plain administrator", () => {
  let fixture: ReturnType<typeof setup>;

  beforeEach(async () => {
    fixture = setup();
    await fixture.adapter.auth.login("admin_registrar", PASSWORD);
  });

  it("refuses to add an administrator", async () => {
    const error = await failure(fixture.admins.save({ username: "admin_new", email: "new@isu.edu.ph", password: "A-long-enough-secret1" }));
    expect(error).toBeInstanceOf(SuperadminRequiredError);
    expect(error).toMatchObject({ message: "Superadmin access required" });
    expect((await fixture.admins.list()).map((account) => account.username)).not.toContain("admin_new");
  });
  it("still lists accounts and sends a reset code to any of them, a superadmin included", async () => {
    expect(await fixture.admins.list()).toHaveLength(4);
    await expect(fixture.admins.sendPasswordReset("1")).resolves.toBe("A password reset code was sent to admin@isu.edu.ph.");
  });
});

describe("fixture rules for a superadmin", () => {
  let fixture: ReturnType<typeof setup>;

  beforeEach(async () => {
    fixture = setup();
    await fixture.adapter.auth.login("admin_justine", PASSWORD);
  });
  it("adds a superadmin only after the password was confirmed, and says so before the account exists", async () => {
    const draft = { username: "admin_boss", email: "boss@isu.edu.ph", password: "A-long-enough-secret1", role: "superadmin" as const };

    const refusal = await failure(fixture.admins.save(draft));
    expect(refusal).toBeInstanceOf(PasswordConfirmationRequiredError);
    expect(refusal).toMatchObject({ message: "Confirm your password to create a superadmin." });
    expect((await fixture.admins.list()).map((account) => account.username)).not.toContain("admin_boss");

    await expect(fixture.adapter.auth.confirmPassword("wrong")).rejects.toThrow("Password is incorrect");
    expect(await failure(fixture.admins.save(draft))).toBeInstanceOf(PasswordConfirmationRequiredError);

    await fixture.adapter.auth.confirmPassword(PASSWORD);
    await expect(fixture.admins.save(draft)).resolves.toMatchObject({ username: "admin_boss", role: "superadmin", status: "Active" });
    expect((await fixture.admins.list()).find((account) => account.username === "admin_boss")?.role).toBe("superadmin");
  });

  it("asks for the password to add a plain administrator too, whether the role is named or not", async () => {
    const draft = { username: "a_one", email: "a1@isu.edu.ph", password: "A-long-enough-secret1" };
    const refusal = await failure(fixture.admins.save({ ...draft, role: "admin" }));
    expect(refusal).toBeInstanceOf(PasswordConfirmationRequiredError);
    expect(refusal).toMatchObject({ message: "Confirm your password to add an administrator." });
    expect(await failure(fixture.admins.save(draft))).toBeInstanceOf(PasswordConfirmationRequiredError);
    expect(fixture.audit).not.toHaveBeenCalled();

    await fixture.adapter.auth.confirmPassword(PASSWORD);
    await expect(fixture.admins.save({ ...draft, role: "admin" })).resolves.toMatchObject({ role: "admin" });
    await expect(fixture.admins.save({ ...draft, username: "a_two", email: "a2@isu.edu.ph" })).resolves.toMatchObject({ role: "admin" });
  });
  it("reports an unrecognized role against the role field, and a duplicate username before asking for the password", async () => {
    const base = { email: "x@isu.edu.ph", password: "A-long-enough-secret1" };
    const badRole = await failure(fixture.admins.save({ ...base, username: "admin_x", role: "owner" as never }));
    expect(badRole).toMatchObject({ message: "Role must be Administrator or Superadmin.", fieldErrors: { role: "Role must be Administrator or Superadmin." } });

    // Not confirmed yet: the duplicate is still what is reported.
    const duplicate = await failure(fixture.admins.save({ ...base, username: "admin_registrar", role: "superadmin" }));
    expect(duplicate).not.toBeInstanceOf(PasswordConfirmationRequiredError);
    expect(duplicate).toMatchObject({ fieldErrors: { username: "That username is already taken" } });
  });
  it("refuses to deactivate the signed-in account, with the server's message", async () => {
    expect(await failure(fixture.admins.setStatus("1", "Inactive"))).toMatchObject({
      message: "You cannot deactivate your own administrator account.",
    });
  });
});

describe("fixture role changes", () => {
  let fixture: ReturnType<typeof setup>;

  beforeEach(async () => {
    fixture = setup();
    await fixture.adapter.auth.login("admin_justine", PASSWORD);
    await fixture.adapter.auth.confirmPassword(PASSWORD);
  });
  describe("demotion reasons", () => {
    const roleOf = async (id: string) => (await fixture.admins.list()).find((account) => account.id === id)?.role;
    const refusal = (options?: Parameters<typeof fixture.admins.setRole>[2]) => failure(fixture.admins.setRole("3", "admin", options));

    it("records several distinct reasons and the trimmed explanation on the demotion event", async () => {
      await fixture.admins.setRole("3", "admin", { reasons: ["left_team", "other"], otherReason: "  Moved to the library.  " });
      expect(fixture.audit).toHaveBeenCalledOnce();
      expect(fixture.audit).toHaveBeenCalledWith("Demoted Administrator", "admin_dean", "3",
        { reasons: ["left_team", "other"], otherReason: "Moved to the library." });
    });

    it("omits the explanation when Other is not selected", async () => {
      await fixture.admins.setRole("3", "admin", { reasons: ["security_concern", "role_changed"] });
      expect(fixture.audit.mock.calls[0][3]).toEqual({ reasons: ["role_changed", "security_concern"] });
    });

    it.each([
      ["missing", undefined, "reasons"],
      ["empty", { reasons: [] }, "reasons"],
      ["not an array", { reasons: "other" as never }, "reasons"],
      ["unknown code", { reasons: ["because"] }, "reasons"],
      ["duplicate", { reasons: ["left_team", "left_team"] }, "reasons"],
      ["Other without an explanation", { reasons: ["other"] }, "otherReason"],
      ["Other with a blank explanation", { reasons: ["other"], otherReason: "  \n " }, "otherReason"],
      ["Other over 500 characters", { reasons: ["other"], otherReason: "x".repeat(501) }, "otherReason"],
      ["Other over 500 Unicode code points", { reasons: ["other"], otherReason: "😀".repeat(501) }, "otherReason"],
      ["an explanation without Other", { reasons: ["left_team"], otherReason: "stray" }, "otherReason"],
    ])("refuses %s with a %s field error and changes nothing", async (_name, options, field) => {
      expect(await refusal(options)).toMatchObject({ fieldErrors: { [field]: expect.any(String) } });
      expect(await roleOf("3")).toBe("superadmin");
      expect(fixture.audit).not.toHaveBeenCalled();
    });

    it("accepts an explanation of exactly 500 trimmed characters", async () => {
      await fixture.admins.setRole("3", "admin", { reasons: ["other"], otherReason: ` ${"😀".repeat(500)} ` });
      expect(await roleOf("3")).toBe("admin");
    });

    it("validates supplied permissions before reasons, including an already-admin no-op", async () => {
      for (const id of ["2", "3"]) {
        const error = await failure(fixture.admins.setRole(id, "admin", { permissions: null as never }));
        expect(error).toMatchObject({ fieldErrors: { permissions: expect.any(String) } });
      }
      expect(fixture.audit).not.toHaveBeenCalled();
    });

    it("asks for no reasons on a promotion and logs none", async () => {
      await fixture.admins.setRole("2", "superadmin");
      expect(fixture.audit).toHaveBeenCalledWith("Promoted Administrator", "admin_registrar", "2");
    });
  });

  it("refuses to change the signed-in account's own role, even to the role it holds", async () => {
    expect(await failure(fixture.admins.setRole("1", "admin", DEMOTE))).toMatchObject({ message: "You cannot change your own role." });
    expect(await failure(fixture.admins.setRole("1", "superadmin"))).toMatchObject({ message: "You cannot change your own role." });
    expect((await fixture.admins.list()).find((account) => account.id === "1")?.role).toBe("superadmin");
  });

  it("succeeds without a write or an audit entry when the account already holds the role", async () => {
    await expect(fixture.admins.setRole("2", "admin", DEMOTE)).resolves.toMatchObject({ role: "admin" });
    await expect(fixture.admins.setRole("3", "superadmin")).resolves.toMatchObject({ role: "superadmin" });
    expect(fixture.audit).not.toHaveBeenCalled();
  });

  it("reports an unknown account and an unknown role", async () => {
    expect(await failure(fixture.admins.setRole("missing", "admin", DEMOTE))).toMatchObject({ message: "That administrator no longer exists. Reload the page." });
    const error = await failure(fixture.admins.setRole("2", "owner" as never));
    expect(error).toMatchObject({
      message: "Role must be Administrator or Superadmin.",
      fieldErrors: { role: "Role must be Administrator or Superadmin." },
    });
  });
});

describe("fixture last-superadmin rule", () => {
  const LAST_SUPERADMIN = "At least one active superadmin is required. Promote another account first.";
  let fixture: ReturnType<typeof setup>;

  // A signed-in caller can never be the one left, so these rules are reached the way the backend
  // tests reach them: with a superadmin caller who is not one of the directory's accounts.
  beforeEach(async () => {
    const adapter = createLocalAdapter({ locations: [] }, null);
    const audit = vi.fn();
    const outsider: FixtureAccount = {
      id: "99", username: "admin_outsider", email: "outsider@isu.edu.ph", role: "superadmin", status: "Active", password: PASSWORD,
    };
    const admins = createLocalAdmins({ ...adapter.directory, caller: () => outsider }, audit);
    fixture = { adapter, audit, admins };
    // Only dean (3) is left of the directory's superadmins.
    adapter.directory.accounts.find((account) => account.id === "1")!.role = "admin";
    await adapter.auth.login("admin_justine", PASSWORD);
    await adapter.auth.confirmPassword(PASSWORD);
  });

  it("refuses to demote or deactivate the only active superadmin", async () => {
    expect(await failure(fixture.admins.setRole("3", "admin", DEMOTE))).toMatchObject({ message: LAST_SUPERADMIN });
    expect(await failure(fixture.admins.setStatus("3", "Inactive"))).toMatchObject({ message: LAST_SUPERADMIN });

    const dean = (await fixture.admins.list()).find((account) => account.id === "3");
    expect(dean).toMatchObject({ role: "superadmin", status: "Active" });
    expect(fixture.audit).not.toHaveBeenCalled();
  });
  it("does not count a deactivated superadmin, nor refuse changing one", async () => {
    // Justine is the only active superadmin again: demoting the deactivated dean leaves her in place.
    const { accounts } = fixture.adapter.directory;
    accounts.find((account) => account.id === "1")!.role = "superadmin";
    accounts.find((account) => account.id === "3")!.status = "Inactive";

    await expect(fixture.admins.setRole("3", "admin", DEMOTE)).resolves.toMatchObject({ role: "admin" });
  });
});
describe("fixture deactivated accounts", () => {
  const DEACTIVATED = "This administrator account has been deactivated.";
  let fixture: ReturnType<typeof setup>;

  beforeEach(async () => {
    fixture = setup();
    await fixture.adapter.auth.login("admin_justine", PASSWORD);
    await fixture.adapter.auth.confirmPassword(PASSWORD);
  });

  it("refuses to sign in a deactivated account, once its password is right", async () => {
    await fixture.admins.setStatus("3", "Inactive");
    await fixture.adapter.auth.logout();

    expect(await failure(fixture.adapter.auth.login("admin_dean", PASSWORD))).toMatchObject({
      message: `${DEACTIVATED} Ask another administrator to reactivate it.`,
    });
    // A wrong password still looks like any other wrong password.
    expect(await failure(fixture.adapter.auth.login("admin_dean", "wrong"))).toMatchObject({ kind: "invalid_credentials" });
    await expect(fixture.adapter.auth.me()).resolves.toBeNull();
  });
  it("signs a deactivated account out when its session is read, and refuses a password confirmation", async () => {
    fixture.adapter.directory.accounts.find((account) => account.id === "1")!.status = "Inactive";

    expect(await failure(fixture.adapter.auth.confirmPassword(PASSWORD))).toMatchObject({ message: DEACTIVATED });
    await expect(fixture.adapter.auth.me()).resolves.toBeNull();
  });
});

describe("fixture validation of a new or edited account", () => {
  let fixture: ReturnType<typeof setup>;
  const valid = { username: "admin_new", email: "new@isu.edu.ph", password: "A-long-enough-secret1" };

  beforeEach(async () => {
    fixture = setup();
    await fixture.adapter.auth.login("admin_justine", PASSWORD);
    await fixture.adapter.auth.confirmPassword(PASSWORD);
  });

  it.each([
    ["an empty username", { username: "  " }, "username", "Username is required"],
    ["a username over 255 characters", { username: "u".repeat(256) }, "username", "Username must be 255 characters or fewer"],
    ["an empty email", { email: " " }, "email", "Email is required"],
    ["an invalid email", { email: "not-an-email" }, "email", "Enter a valid email address"],
    ["a short password", { password: "short" }, "password", "Password must be at least 8 characters."],
    ["no password", { password: undefined }, "password", "Password must be at least 8 characters."],
    ["no uppercase letter", { password: "longenough1!" }, "password", "Password must include an uppercase letter."],
    ["no lowercase letter", { password: "LONGENOUGH1!" }, "password", "Password must include a lowercase letter."],
    ["no number", { password: "Longenough!!" }, "password", "Password must include a number."],
    ["no symbol", { password: "Longenough12" }, "password", "Password must include a symbol."],
  ])("refuses %s with the server's message against its field", async (_name, change, field, message) => {
    const error = await failure(fixture.admins.save({ ...valid, ...change }));

    expect(error).toMatchObject({ message, fieldErrors: { [field]: message } });
    expect((await fixture.admins.list()).map((account) => account.username)).not.toContain("admin_new");
    expect(fixture.audit).not.toHaveBeenCalled();
  });
  it.each(["Élève123!", "Aa1😀😀😀😀😀", "Abcdefg1😀"])("accepts %s, counting code points and non-ASCII letters as the server does", async (password) => {
    await expect(fixture.admins.save({ ...valid, password })).resolves.toMatchObject({ username: "admin_new" });
  });
});

describe("fixture administrator permissions", () => {
  let fixture: ReturnType<typeof setup>;
  const draft = { username: "admin_new", email: "new@isu.edu.ph", password: "A-long-enough-secret1" };

  beforeEach(async () => {
    fixture = setup();
    await fixture.adapter.auth.login("admin_justine", PASSWORD);
    await fixture.adapter.auth.confirmPassword(PASSWORD);
  });
  it("refuses switches that are not a whole set of booleans, against the permissions field", async () => {
    const error = await failure(fixture.admins.save({ ...draft, permissions: { add: true } as never }));
    expect(error).toMatchObject({ fieldErrors: { permissions: expect.stringContaining("Permissions must be") } });
    expect((await fixture.admins.list()).map((account) => account.username)).not.toContain("admin_new");
  });
  it("takes effect on the administrator's next session read", async () => {
    await fixture.admins.setPermissions("2", viewOnlyPermissions());
    await fixture.adapter.auth.login("admin_registrar", PASSWORD);
    await expect(fixture.adapter.auth.me()).resolves.toMatchObject({ permissions: viewOnlyPermissions() });
  });

  it("refuses to change one's own permissions and a superadmin's", async () => {
    expect(await failure(fixture.admins.setPermissions("1", viewOnlyPermissions()))).toMatchObject({ message: "You cannot change your own permissions." });
    expect(await failure(fixture.admins.setPermissions("3", viewOnlyPermissions()))).toMatchObject({
      message: expect.stringContaining("Superadmins have every permission"),
    });
    expect(fixture.audit).not.toHaveBeenCalled();
  });
  it("discards the switches when an administrator is promoted, and view-only comes back on a later demotion", async () => {
    const promoted = await fixture.admins.setRole("2", "superadmin");
    expect(promoted).not.toHaveProperty("permissions");
    await expect(fixture.adapter.auth.login("admin_registrar", PASSWORD)).resolves.not.toHaveProperty("permissions");
    await fixture.adapter.auth.login("admin_justine", PASSWORD);
    await fixture.adapter.auth.confirmPassword(PASSWORD);
    await expect(fixture.admins.setRole("2", "admin", DEMOTE)).resolves.toMatchObject({ permissions: viewOnlyPermissions() });
  });
});

describe("fixture session restore", () => {
  beforeEach(() => sessionStorage.clear());

  it("signs out a restored session whose account the fresh fixture does not have", async () => {
    const first = setup(sessionStorage);
    await first.adapter.auth.login("admin_justine", PASSWORD);
    await first.adapter.auth.confirmPassword(PASSWORD);
    await first.admins.save({ username: "admin_new", email: "new@isu.edu.ph", password: "A-long-enough-secret1" });
    await first.adapter.auth.logout();
    await first.adapter.auth.login("admin_new", "A-long-enough-secret1");

    // A reload starts from the seed accounts, which do not include the new one.
    const reloaded = setup(sessionStorage);

    await expect(reloaded.adapter.auth.me()).resolves.toBeNull();
    expect(await failure(reloaded.admins.list())).toMatchObject({ message: "Your session has ended. Sign in again to continue." });
    expect(sessionStorage.getItem("isucamp_local_session")).toBeNull();
  });
});
describe("fixture profile update", () => {
  it.each(["admin_justine", "ADMIN_JUSTINE"])("refuses the username %s, which another administrator holds", async (username) => {
    const { adapter } = setup();
    await adapter.auth.login("admin_registrar", PASSWORD);

    const error = await failure(adapter.auth.updateProfile({ username, email: "registrar.admin@isu.edu.ph" }));

    expect(error).toMatchObject({
      message: "That username is already taken",
      fieldErrors: { username: "That username is already taken" },
    });
    await expect(adapter.auth.me()).resolves.toMatchObject({ username: "admin_registrar" });
  });
});

describe("fixture alternative email on a profile update", () => {
  const DEAN_ALTERNATIVE = "dean.backup@gmail.com";
  const signIn = async (username = "admin_registrar") => {
    const fixture = setup();
    await fixture.adapter.auth.login(username, PASSWORD);
    return fixture;
  };
  const update = (adapter: ReturnType<typeof setup>["adapter"], changes: Partial<Parameters<typeof adapter.auth.updateProfile>[0]>) =>
    adapter.auth.updateProfile({ username: "admin_registrar", email: "registrar.admin@isu.edu.ph", ...changes });
  it("refuses a changed email without the password, and a wrong one, under the password field", async () => {
    const { adapter } = await signIn();

    expect(await failure(update(adapter, { alternativeEmail: "registrar.home@gmail.com" })))
      .toMatchObject({ fieldErrors: { currentPassword: "Enter your current password to change an email address" } });
    expect(await failure(update(adapter, { email: "new@isu.edu.ph", currentPassword: "wrong" })))
      .toMatchObject({ fieldErrors: { currentPassword: "Your current password is incorrect" } });
    await expect(adapter.auth.profile()).resolves.toMatchObject({ email: "registrar.admin@isu.edu.ph", alternativeEmail: null });
  });

  it("needs no password when neither email changed", async () => {
    const { adapter } = await signIn();

    await expect(update(adapter, { username: "registrar_renamed", alternativeEmail: null }))
      .resolves.toMatchObject({ username: "registrar_renamed" });
  });

  it("refuses an alternative that equals the primary, whatever the case", async () => {
    const { adapter } = await signIn();

    expect(await failure(update(adapter, { alternativeEmail: "Registrar.Admin@isu.edu.ph", currentPassword: PASSWORD })))
      .toMatchObject({ fieldErrors: { alternativeEmail: "Use a different address from your primary email" } });
  });

  it("refuses a malformed alternative", async () => {
    const { adapter } = await signIn();

    expect(await failure(update(adapter, { alternativeEmail: "not-an-email", currentPassword: PASSWORD })))
      .toMatchObject({ fieldErrors: { alternativeEmail: "Enter a valid email address" } });
  });

  it.each([
    ["another administrator's primary", "Dean.Admin@isu.edu.ph"],
    ["another administrator's alternative", "DEAN.backup@gmail.com"],
  ])("refuses %s as the new primary or alternative, without naming the account", async (_label, taken) => {
    const { adapter } = await signIn();

    expect(await failure(update(adapter, { email: taken, currentPassword: PASSWORD })))
      .toMatchObject({ message: "That email address is already in use", fieldErrors: { email: "That email address is already in use" } });
    expect(await failure(update(adapter, { alternativeEmail: taken, currentPassword: PASSWORD })))
      .toMatchObject({ fieldErrors: { alternativeEmail: "That email address is already in use" } });
  });

  it("does not say an address is taken until the password is proven", async () => {
    const { adapter } = await signIn();

    const error = await failure(update(adapter, { alternativeEmail: DEAN_ALTERNATIVE, currentPassword: "wrong" }));
    expect(error).toMatchObject({ fieldErrors: { currentPassword: "Your current password is incorrect" } });
    expect((error as { fieldErrors: object }).fieldErrors).not.toHaveProperty("alternativeEmail");
  });

  it("only checks the fields that changed, so an address already shared does not block another edit", async () => {
    const { adapter } = await signIn();
    // Issue #108: two accounts already hold the same address.
    adapter.directory.accounts.find((account) => account.username === "admin_dean")!.email = "registrar.admin@isu.edu.ph";

    await expect(update(adapter, { username: "registrar_renamed" })).resolves.toMatchObject({ username: "registrar_renamed" });
  });

  it("lets a primary be changed to the address the account itself holds as alternative once that is cleared", async () => {
    const { adapter } = await signIn();
    await update(adapter, { alternativeEmail: "registrar.home@gmail.com", currentPassword: PASSWORD });

    await expect(update(adapter, { email: "registrar.home@gmail.com", alternativeEmail: null, currentPassword: PASSWORD }))
      .resolves.toMatchObject({ email: "registrar.home@gmail.com", alternativeEmail: null });
  });
});

describe("fixture shared email pool when adding an administrator", () => {
  const add = (admins: ReturnType<typeof setup>["admins"], email: string) =>
    admins.save({ username: `admin_${Math.random().toString(36).slice(2, 8)}`, email, password: "A-long-enough-secret1" });

  it.each([
    ["primary", "REGISTRAR.admin@isu.edu.ph"],
    ["alternative", "Dean.Backup@gmail.com"],
  ])("refuses an email that is another administrator's %s under the email field", async (_label, email) => {
    const { adapter, admins } = setup();
    await adapter.auth.login("admin_justine", PASSWORD);

    expect(await failure(add(admins, email))).toMatchObject({
      message: "That email address is already in use",
      fieldErrors: { email: "That email address is already in use" },
    });
    expect(await admins.list()).toHaveLength(4);
  });
});
