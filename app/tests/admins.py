import threading
import time

from flask import Flask
import pytest

import admins as admins_module
import auth as auth_module
from admins import admins_bp


class FakeQuery:
    """Stands in for Admin.query over an in-memory list of records."""

    def __init__(self, store):
        self.store = store
        self._filters = []

    def filter(self, predicate):
        clone = FakeQuery(self.store)
        clone._filters = [*self._filters, predicate]
        return clone

    def order_by(self, *_columns):
        return self

    def populate_existing(self):
        return self

    def with_for_update(self):
        clone = FakeQuery(self.store)
        clone._filters = list(self._filters)
        clone._locking = True
        return clone

    _locking = False

    def _matching(self):
        if self._locking:
            # A locking read waits for whoever holds the rows, then reads what
            # they left behind, as PostgreSQL does under READ COMMITTED.
            FakeAdmin.lock_rows()
        return [record for record in self.store if all(check(record) for check in self._filters)]

    def all(self):
        return list(self._matching())

    def first(self):
        matches = self._matching()
        return matches[0] if matches else None

    def count(self):
        return len(self._matching())


class FakeColumn:
    """Enough of a SQLAlchemy column for the routes' expressions to resolve.

    `Admin.username.asc()` orders the listing, and `Admin.status == "active"`
    becomes the predicate FakeQuery.filter calls per record.
    """

    def __init__(self, name):
        self.name = name

    def asc(self):
        return self

    def desc(self):
        return self

    def __eq__(self, other):
        return lambda record: getattr(record, self.name) == other

    __hash__ = None


class FakeAdmin:
    store = []
    # Shadowed by the instance attribute on every record.
    id = FakeColumn("id")
    username = FakeColumn("username")
    status = FakeColumn("status")
    role = FakeColumn("role")

    # The real properties read plain attributes, so the fake shares them and a
    # change to what counts as active or superadmin is exercised here too. The
    # same goes for the permission rules: the fake borrows them rather than
    # restating them, so "NULL means every permission" is tested as written.
    is_active = auth_module.Admin.is_active
    is_superadmin = auth_module.Admin.is_superadmin
    permissions_dto = auth_module.Admin.permissions_dto

    def __init__(self, username=None, password=None, gmail=None, id=None, status="active",
                 role="admin", alternative_email=None, permissions=None):
        self.id = id
        self.username = username
        self.password = password
        self.gmail = gmail
        # None is "every permission", which is what an account nothing has
        # restricted holds - and what the migration leaves a superadmin.
        self.permissions = permissions
        # The second address an account may hold. /api/admins never returns
        # anyone's, but it counts towards the pool these routes check.
        self.alternative_email = alternative_email
        self.status = status
        self.role = role

    # Stands in for the row locks of SELECT ... FOR UPDATE: one holder at a
    # time, released when its transaction ends (commit, rollback or the end of
    # the request, where the real session is removed).
    _row_lock = threading.Lock()
    _lock_owner = None

    @classmethod
    def reset(cls, records):
        cls.store = list(records)
        cls.release_rows()

    @classmethod
    def lock_rows(cls):
        if cls._lock_owner != threading.get_ident():
            cls._row_lock.acquire()
            cls._lock_owner = threading.get_ident()

    @classmethod
    def release_rows(cls):
        if cls._lock_owner == threading.get_ident():
            cls._lock_owner = None
            cls._row_lock.release()

    class _QueryDescriptor:
        def __get__(self, _instance, owner):
            return FakeQuery(owner.store)

    query = _QueryDescriptor()


class FakeSession:
    def __init__(self):
        self.added = []
        self.deleted = []
        self.committed = False
        self.rolled_back = False
        self.next_id = 10

    def get(self, _model, key):
        return next((record for record in FakeAdmin.store if record.id == key), None)

    def add(self, record):
        self.added.append(record)

    def flush(self):
        for record in self.added:
            if record.id is None:
                record.id = self.next_id
                self.next_id += 1
            if record not in FakeAdmin.store:
                FakeAdmin.store.append(record)

    def delete(self, record):
        self.deleted.append(record)
        if record in FakeAdmin.store:
            FakeAdmin.store.remove(record)

    def commit(self):
        self.flush()
        self.committed = True
        FakeAdmin.release_rows()

    def rollback(self):
        self.rolled_back = True
        FakeAdmin.release_rows()

    def refresh(self, record):
        # The fake directory holds live objects, so a record is always current.
        pass


def admins_app():
    app = Flask(__name__)
    app.config["SECRET_KEY"] = "test-secret"
    app.register_blueprint(admins_bp)
    # The real session is removed when the request ends, which ends its transaction.
    app.teardown_appcontext(lambda _error: FakeAdmin.release_rows())
    return app


def signed_in(app, admin_id=1, confirmed=True):
    client = app.test_client()
    with client.session_transaction() as flask_session:
        flask_session["admin_id"] = admin_id
        flask_session["admin_username"] = "admin01"
        if confirmed:
            flask_session["reauth_at"] = time.time()
    return client


@pytest.fixture
def guards_passed(monkeypatch):
    """Skips every guard, for rules a real caller can never reach.

    A signed-in superadmin is always an active account, so "the last active
    administrator" and "the last account" can only be tested with a caller who
    is not in the directory.
    """
    for guard in ("admin_required", "superadmin_required", "reauth_required"):
        monkeypatch.setattr(admins_module, guard, lambda *args, **kwargs: (object(), None))


@pytest.fixture(autouse=True)
def admin_directory(monkeypatch):
    """A superadmin (1) and an administrator (2), over the real guards.

    Sessions made by ``signed_in`` carry a fresh password confirmation unless
    asked not to. The guards read ``FakeAdmin`` through ``auth.Admin``.
    """
    FakeAdmin.reset([
        FakeAdmin(id=1, username="admin01", password="password123", gmail="admin01@example.com", role="superadmin"),
        FakeAdmin(id=2, username="admin02", password="password456", gmail="admin02@example.com"),
    ])
    session = FakeSession()
    monkeypatch.setattr(admins_module, "Admin", FakeAdmin)
    monkeypatch.setattr(auth_module, "Admin", FakeAdmin)
    monkeypatch.setattr(admins_module.db, "session", session)
    monkeypatch.setattr(admins_module.db.func, "lower", lambda column: column, raising=False)
    monkeypatch.setattr(admins_module, "log_audit", lambda *args, **kwargs: None)
    # Reset codes are delivered by email; the test records the recipients.
    session.reset_codes_sent = []
    monkeypatch.setattr(
        admins_module,
        "send_password_reset_otp",
        lambda admin: session.reset_codes_sent.append(admin.username),
    )
    monkeypatch.setattr(admins_module, "rate_limited", lambda *args, **kwargs: None)
    # The route builds its uniqueness predicate from SQLAlchemy expressions; the
    # fake query calls predicates, so comparisons are replaced with plain lambdas.
    monkeypatch.setattr(admins_module, "_username_taken", lambda username, excluding_id=None: any(
        record.username.lower() == username.lower() and record.id != excluding_id
        for record in FakeAdmin.store
    ))
    # Likewise for the shared email pool, which auth.admins_holding_email
    # builds as one OR over two columns. The rule it stands for - an address is
    # taken when any other account holds it as either of its two, compared
    # trimmed and case-insensitively - is kept here, so these tests still say
    # what the routes refuse.
    monkeypatch.setattr(admins_module, "email_taken", lambda email, excluding_id=None: any(
        (email or "").strip().lower() in {
            (held or "").strip().lower()
            for held in (record.gmail, getattr(record, "alternative_email", None))
            if held
        } and record.id != excluding_id
        for record in FakeAdmin.store
    ))
    return session


def test_listing_marks_the_signed_in_administrator():
    client = signed_in(admins_app(), admin_id=2)

    response = client.get("/api/admins")

    assert response.status_code == 200
    assert response.json["total"] == 2
    current = {item["username"]: item["isCurrent"] for item in response.json["items"]}
    assert current == {"admin01": False, "admin02": True}
    assert {item["status"] for item in response.json["items"]} == {"Active"}
    # The listing must never expose stored passwords.
    assert all("password" not in item for item in response.json["items"])


def test_listing_requires_an_administrator():
    assert admins_app().test_client().get("/api/admins").status_code == 401


def test_creating_refuses_a_plain_administrator(admin_directory):
    response = signed_in(admins_app(), admin_id=2).post("/api/admins", json={
        "username": "admin03", "email": "admin03@example.com", "password": "Another-secret1!",
    })

    assert response.status_code == 403
    assert response.json == {
        "success": False, "code": "superadmin_required", "message": "Superadmin access required",
    }
    assert admin_directory.committed is False
    assert [record.id for record in FakeAdmin.store] == [1, 2]


NEW_ACCOUNT = {"username": "admin03", "email": "admin03@example.com", "password": "Another-secret1!"}

# The two ends of the four switches. ``None`` is a third thing - "no
# restriction recorded" - and is what a superadmin and an unconfigured
# administrator both hold, so it is never spelled as four trues here.
ALL_ON = {key: True for key in auth_module.PERMISSION_KEYS}
ALL_OFF = {key: False for key in auth_module.PERMISSION_KEYS}

# A demotion must say why (issue #166); everything not about the reasons sends one.
DEMOTE = {"role": "admin", "reasons": ["role_changed"]}


def created_accounts():
    return [record for record in FakeAdmin.store if record.id not in (1, 2)]


def test_creating_a_superadmin_without_a_confirmation_is_refused(admin_directory):
    response = signed_in(admins_app(), confirmed=False).post("/api/admins", json={**NEW_ACCOUNT, "role": "superadmin"})

    assert response.status_code == 403
    assert response.json == {
        "success": False,
        "code": "password_confirmation_required",
        "message": "Confirm your password to add an administrator.",
    }
    assert admin_directory.committed is False
    assert created_accounts() == []


def test_an_unrecognized_role_is_a_field_error_even_without_a_confirmation():
    response = signed_in(admins_app(), confirmed=False).post("/api/admins", json={**NEW_ACCOUNT, "role": "owner"})

    assert response.status_code == 400
    assert "role" in response.json["fields"]


def test_a_confirmation_does_not_override_the_other_validation():
    client = signed_in(admins_app())

    short = client.post("/api/admins", json={**NEW_ACCOUNT, "password": "short", "role": "superadmin"})
    duplicate = client.post("/api/admins", json={**NEW_ACCOUNT, "username": "ADMIN02", "role": "superadmin"})

    assert short.status_code == 400 and "password" in short.json["fields"]
    assert duplicate.status_code == 409 and "username" in duplicate.json["fields"]
    assert created_accounts() == []


@pytest.mark.parametrize(
    "body,expected_field",
    [
        ({"email": "a@example.com", "password": "Longenough1!"}, "username"),
        ({"username": "admin03", "password": "Longenough1!"}, "email"),
        ({"username": "admin03", "email": "not-an-email", "password": "Longenough1!"}, "email"),
        ({"username": "admin03", "email": "a@example.com", "password": "short"}, "password"),
    ],
)
def test_creating_rejects_an_incomplete_account(body, expected_field):
    response = signed_in(admins_app()).post("/api/admins", json=body)

    assert response.status_code == 400
    assert expected_field in response.json["fields"]


@pytest.mark.parametrize(
    "password,message",
    [
        ("", "Password must be at least 8 characters."),
        ("Abcde1!", "Password must be at least 8 characters."),
        ("abcdefg1!", "Password must include an uppercase letter."),
        ("ABCDEFG1!", "Password must include a lowercase letter."),
        ("Abcdefgh!", "Password must include a number."),
        ("Abcdefg12", "Password must include a symbol."),
        ("longenough", "Password must include an uppercase letter."),
    ],
)
def test_creating_enforces_the_shared_password_rules_against_the_password_field(password, message):
    response = signed_in(admins_app()).post("/api/admins", json={**NEW_ACCOUNT, "password": password})

    assert response.status_code == 400
    assert response.json["message"] == message
    assert response.json["fields"] == {"password": message}
    assert created_accounts() == []


def test_activating_restores_access():
    FakeAdmin.reset([
        FakeAdmin(id=1, username="admin01", password="x", gmail="a@example.com", role="superadmin"),
        FakeAdmin(id=2, username="admin02", password="x", gmail="b@example.com", status="inactive"),
    ])

    response = signed_in(admins_app(), admin_id=1).put("/api/admins/2/status", json={"status": "Active"})

    assert response.status_code == 200
    assert response.json["message"] == "admin02 was activated successfully."
    assert next(item for item in FakeAdmin.store if item.id == 2).status == "active"


def test_deactivating_refuses_the_signed_in_account():
    response = signed_in(admins_app(), admin_id=1).put("/api/admins/1/status", json={"status": "Inactive"})

    assert response.status_code == 409
    assert response.json["message"] == "You cannot deactivate your own administrator account."
    assert next(item for item in FakeAdmin.store if item.id == 1).status == "active"


def test_deactivating_refuses_the_last_active_administrator(guards_passed):
    # admin02 is already inactive, so admin01 is the only one who can sign in.
    FakeAdmin.reset([
        FakeAdmin(id=1, username="admin01", password="x", gmail="a@example.com"),
        FakeAdmin(id=2, username="admin02", password="x", gmail="b@example.com", status="inactive"),
    ])

    response = signed_in(admins_app(), admin_id=2).put("/api/admins/1/status", json={"status": "Inactive"})

    assert response.status_code == 409
    assert response.json["message"] == "The last active administrator cannot be deactivated."
    assert next(item for item in FakeAdmin.store if item.id == 1).status == "active"


@pytest.mark.parametrize("body", [{}, {"status": "Unknown"}, {"status": "archived"}])
def test_status_must_be_one_of_the_two_states(body):
    response = signed_in(admins_app(), admin_id=1).put("/api/admins/2/status", json=body)

    assert response.status_code == 400
    assert "status" in response.json["fields"]


def test_setting_the_status_it_already_has_is_a_no_op(admin_directory):
    response = signed_in(admins_app(), admin_id=1).put("/api/admins/2/status", json={"status": "Active"})

    assert response.status_code == 200
    assert response.json["message"] == "admin02 is already active."
    assert admin_directory.committed is False


def test_setting_the_status_of_a_missing_administrator_is_not_found():
    assert signed_in(admins_app()).put("/api/admins/99/status", json={"status": "Inactive"}).status_code == 404


def test_sending_a_reset_code_needs_an_address_on_file(admin_directory):
    FakeAdmin.reset([
        FakeAdmin(id=1, username="admin01", password="x", gmail="admin01@example.com"),
        FakeAdmin(id=2, username="admin02", password="x", gmail=None),
    ])

    response = signed_in(admins_app(), admin_id=1).post("/api/admins/2/password-reset")

    assert response.status_code == 409
    assert admin_directory.reset_codes_sent == []


def test_sending_a_reset_code_is_rate_limited_per_account(monkeypatch, admin_directory):
    monkeypatch.setattr(admins_module, "rate_limited", lambda *args, **kwargs: (
        {"success": False, "message": "A reset code was just sent to that account."}, 429
    ))

    response = signed_in(admins_app(), admin_id=1).post("/api/admins/2/password-reset")

    assert response.status_code == 429
    assert admin_directory.reset_codes_sent == []


def test_sending_a_reset_code_for_a_missing_administrator_is_not_found():
    assert signed_in(admins_app()).post("/api/admins/99/password-reset").status_code == 404


def test_sending_a_reset_code_requires_a_signed_in_account():
    assert admins_app().test_client().post("/api/admins/2/password-reset").status_code == 401


def test_deleting_an_administrator_is_gone():
    """Removal was replaced by deactivation, so the method answers 405.

    The audit trail names an actor by username, and deleting the row left
    every row it had written pointing at nobody.
    """

    response = signed_in(admins_app(), admin_id=1).delete("/api/admins/2")

    assert response.status_code == 405
    assert response.json["success"] is False
    assert response.json["message"] == (
        "Administrators are no longer removed. Deactivate the account instead."
    )
    assert response.json["deactivate"] == "/api/admins/2/status"
    # The account is still there, which is the whole point.
    assert [record.id for record in FakeAdmin.store] == [1, 2]


# ==========================================
# ROLE CHANGES
# ==========================================

def role_of(admin_id):
    return next(item for item in FakeAdmin.store if item.id == admin_id).role


def test_a_superadmin_promotes_an_administrator(admin_directory):
    response = signed_in(admins_app(), admin_id=1).put("/api/admins/2/role", json={"role": "superadmin"})

    assert response.status_code == 200
    assert response.json["success"] is True
    assert response.json["message"] == "admin02 was promoted to superadmin successfully."
    assert response.json["admin"] == {
        "id": "2", "username": "admin02", "email": "admin02@example.com",
        "status": "Active", "role": "superadmin", "isCurrent": False,
        # Promoting discards the switches: the role carries everything.
        "permissions": None,
    }
    assert role_of(2) == "superadmin"
    assert next(item for item in FakeAdmin.store if item.id == 2).permissions is None
    assert admin_directory.committed is True


def test_the_role_route_asks_for_the_password_even_when_nothing_would_change():
    response = signed_in(admins_app(), admin_id=1, confirmed=False).put(
        "/api/admins/2/role", json=DEMOTE,
    )

    assert response.status_code == 403
    assert response.json["code"] == "password_confirmation_required"


def test_the_permissions_route_words_the_confirmation_for_its_own_action():
    """Not "delete this record": the prompt names what is about to happen."""

    response = signed_in(admins_app(), admin_id=1, confirmed=False).put(
        "/api/admins/2/permissions", json={"permissions": dict(ALL_ON)},
    )

    assert response.status_code == 403
    assert response.json["message"] == (
        "Confirm your password to change this administrator's permissions."
    )


def test_the_role_of_a_missing_administrator_is_not_found():
    response = signed_in(admins_app(), admin_id=1).put("/api/admins/99/role", json={"role": "superadmin"})

    assert response.status_code == 404
    assert response.json["message"] == "Administrator not found."


def test_a_role_body_must_be_an_object(admin_directory):
    response = signed_in(admins_app(), admin_id=1).put("/api/admins/2/role", json=["superadmin"])

    assert response.status_code == 400
    assert "role" in response.json["fields"]


def test_an_account_cannot_set_its_own_role_to_the_one_it_has(admin_directory):
    response = signed_in(admins_app(), admin_id=1).put("/api/admins/1/role", json={"role": "superadmin"})

    assert response.status_code == 409
    assert response.json["message"] == "You cannot change your own role."


# ==========================================
# DEMOTION REASONS (issue #166)
# ==========================================

@pytest.fixture
def superadmin_target(monkeypatch):
    """Account 2 is a second superadmin; returns the audit calls the route makes."""
    next(item for item in FakeAdmin.store if item.id == 2).role = "superadmin"
    audits = []
    monkeypatch.setattr(admins_module, "log_audit", lambda *args: audits.append(args))
    return audits


def demote(body):
    return signed_in(admins_app(), admin_id=1).put("/api/admins/2/role", json=body)


@pytest.mark.parametrize("body, field, message", [
    ({"role": "admin"}, "reasons", "Choose at least one reason for the demotion."),
    ({"role": "admin", "reasons": None}, "reasons", "Choose at least one reason for the demotion."),
    ({"role": "admin", "reasons": []}, "reasons", "Choose at least one reason for the demotion."),
    ({"role": "admin", "reasons": "role_changed"}, "reasons", "Choose at least one reason for the demotion."),
    ({"role": "admin", "reasons": {"role_changed": True}}, "reasons", "Choose at least one reason for the demotion."),
    ({"role": "admin", "reasons": ["fired"]}, "reasons", "Choose reasons from the list."),
    ({"role": "admin", "reasons": [1]}, "reasons", "Choose reasons from the list."),
    ({"role": "admin", "reasons": [None]}, "reasons", "Choose reasons from the list."),
    ({"role": "admin", "reasons": ["Role_Changed"]}, "reasons", "Choose reasons from the list."),
    ({"role": "admin", "reasons": ["left_team", "left_team"]}, "reasons", "Choose each reason only once."),
    ({"role": "admin", "reasons": ["other"]}, "otherReason", "Explain the other reason."),
    ({"role": "admin", "reasons": ["other"], "otherReason": None}, "otherReason", "Explain the other reason."),
    ({"role": "admin", "reasons": ["other"], "otherReason": ""}, "otherReason", "Explain the other reason."),
    ({"role": "admin", "reasons": ["other"], "otherReason": " \t\n "}, "otherReason", "Explain the other reason."),
    ({"role": "admin", "reasons": ["other"], "otherReason": 5}, "otherReason", "The other reason must be text."),
    ({"role": "admin", "reasons": ["other"], "otherReason": ["why"]}, "otherReason", "The other reason must be text."),
    ({"role": "admin", "reasons": ["other"], "otherReason": "x" * 501}, "otherReason",
     "Keep the other reason to 500 characters or fewer."),
    ({"role": "admin", "reasons": ["left_team"], "otherReason": "moved"}, "otherReason",
     "Only explain a reason when Other reason is chosen."),
    ({"role": "admin", "reasons": ["left_team"], "otherReason": ""}, "otherReason",
     "Only explain a reason when Other reason is chosen."),
])
def test_invalid_reasons_are_field_errors_that_change_nothing(body, field, message, superadmin_target, admin_directory):
    response = demote(body)

    assert response.status_code == 400
    assert response.json == {"success": False, "message": message, "fields": {field: message}}
    assert role_of(2) == "superadmin"
    assert superadmin_target == []
    assert admin_directory.committed is False


def test_the_last_superadmin_rule_answers_before_the_reasons(lone_superadmin):
    response = lone_superadmin.put("/api/admins/1/role", json={"role": "admin"})

    assert response.status_code == 409
    assert response.json["message"] == LAST_SUPERADMIN_MESSAGE


def test_a_refused_role_change_writes_no_audit_entry(monkeypatch):
    audits = []
    monkeypatch.setattr(admins_module, "log_audit", lambda *args: audits.append(args))

    signed_in(admins_app(), admin_id=2).put("/api/admins/1/role", json=DEMOTE)
    signed_in(admins_app(), admin_id=1).put("/api/admins/1/role", json=DEMOTE)
    signed_in(admins_app(), admin_id=1).put("/api/admins/2/role", json={"role": "owner"})

    assert audits == []


def test_a_failed_role_write_rolls_back(admin_directory, monkeypatch):
    def broken_commit():
        raise RuntimeError("database offline")

    monkeypatch.setattr(admin_directory, "commit", broken_commit)

    response = signed_in(admins_app(), admin_id=1).put("/api/admins/2/role", json={"role": "superadmin"})

    assert response.status_code == 500
    assert response.json["message"] == "Failed to update the administrator's role."
    assert admin_directory.rolled_back is True


# Zero active superadmins. A real caller is an active superadmin who cannot
# target themselves, so the caller always remains and these rules are reached
# only with the guards skipped and a caller who is not in the directory.

LAST_SUPERADMIN_MESSAGE = "At least one active superadmin is required. Promote another account first."


@pytest.fixture
def lone_superadmin(guards_passed):
    """One active superadmin (1), an administrator (2) and a caller (2) who acts on 1."""
    FakeAdmin.reset([
        FakeAdmin(id=1, username="admin01", password="x", gmail="a@example.com", role="superadmin"),
        FakeAdmin(id=2, username="admin02", password="x", gmail="b@example.com"),
        FakeAdmin(id=3, username="admin03", password="x", gmail="c@example.com"),
    ])
    return signed_in(admins_app(), admin_id=2)


def test_deactivating_the_last_active_superadmin_is_refused(lone_superadmin, admin_directory):
    response = lone_superadmin.put("/api/admins/1/status", json={"status": "Inactive"})

    assert response.status_code == 409
    assert response.json["message"] == LAST_SUPERADMIN_MESSAGE
    assert next(item for item in FakeAdmin.store if item.id == 1).status == "active"
    assert admin_directory.committed is False


def _start(send, client):
    """Runs one request on its own thread. Returns the thread and its outcome."""

    outcome = {}
    thread = threading.Thread(target=lambda: outcome.update(response=send(client)))
    thread.start()
    return thread, outcome


# The two ways one superadmin can strip another's access now that removal is
# gone. Setting permissions is not among them: it refuses a superadmin target.
PEER_REQUESTS = {
    "demote": lambda client, target: client.put(f"/api/admins/{target}/role", json=DEMOTE),
    "deactivate": lambda client, target: client.put(f"/api/admins/{target}/status", json={"status": "Inactive"}),
}


STALE_CALLER_REQUESTS = {
    "promote": lambda client: client.put("/api/admins/3/role", json={"role": "superadmin"}),
    "deactivate": lambda client: client.put("/api/admins/3/status", json={"status": "Inactive"}),
    "permissions": lambda client: client.put("/api/admins/3/permissions", json={"permissions": dict(ALL_ON)}),
}


@pytest.mark.parametrize("operation", sorted(STALE_CALLER_REQUESTS))
def test_a_caller_demoted_between_the_guard_and_the_lock_is_refused(monkeypatch, operation):
    FakeAdmin.store[1].role = "superadmin"
    FakeAdmin.store.append(FakeAdmin(id=3, username="admin03", password="x", gmail="c@example.com"))
    app = admins_app()
    past_guard = threading.Event()
    proceed = threading.Event()
    original = admins_module.superadmin_required

    def paused_after_guard(*args):
        result = original(*args)
        if not past_guard.is_set():
            past_guard.set()
            assert proceed.wait(timeout=5)
        return result

    monkeypatch.setattr(admins_module, "superadmin_required", paused_after_guard)
    stale, outcome = _start(STALE_CALLER_REQUESTS[operation], signed_in(app, admin_id=2))
    assert past_guard.wait(timeout=5)
    demoted = signed_in(app, admin_id=1).put("/api/admins/2/role", json=DEMOTE)
    assert demoted.status_code == 200
    proceed.set()
    stale.join(timeout=5)

    response = outcome["response"]
    assert response.status_code == 403
    assert response.json["code"] == "superadmin_required"
    account = next(item for item in FakeAdmin.store if item.id == 3)
    assert (account.role, account.status) == ("admin", "active")


LOCKING_REQUESTS = {
    "role": lambda client, target: client.put(f"/api/admins/{target}/role", json={"role": "superadmin"}),
    "status": lambda client, target: client.put(f"/api/admins/{target}/status", json={"status": "Inactive"}),
    "permissions": lambda client, target: client.put(
        f"/api/admins/{target}/permissions", json={"permissions": dict(ALL_ON)},
    ),
}


@pytest.mark.parametrize("operation", sorted(LOCKING_REQUESTS))
def test_a_plain_administrator_is_refused_without_taking_the_lock(monkeypatch, operation):
    locked = []
    monkeypatch.setattr(FakeQuery, "with_for_update", lambda self: locked.append(self) or self)

    response = LOCKING_REQUESTS[operation](signed_in(admins_app(), admin_id=2), 1)

    assert response.status_code == 403
    assert locked == []


def test_a_failed_write_releases_the_lock(admin_directory, monkeypatch):
    def broken_commit():
        raise RuntimeError("database offline")

    monkeypatch.setattr(admin_directory, "commit", broken_commit)

    response = signed_in(admins_app(), admin_id=1).put("/api/admins/2/status", json={"status": "Inactive"})

    assert response.status_code == 500
    assert admin_directory.rolled_back is True
    assert FakeAdmin._lock_owner is None


# ==========================================
# PERMISSIONS
# ==========================================

def permissions_of(admin_id):
    return next(item for item in FakeAdmin.store if item.id == admin_id).permissions


def set_permissions(client, target, permissions):
    return client.put(f"/api/admins/{target}/permissions", json={"permissions": permissions})


def test_a_superadmin_sets_another_administrators_permissions(admin_directory):
    response = set_permissions(signed_in(admins_app()), 2, {
        "add": True, "edit": True, "delete": False, "changeUserStatus": False,
    })

    assert response.status_code == 200
    assert response.json["success"] is True
    assert response.json["message"] == "Permissions updated for admin02."
    assert response.json["admin"]["permissions"] == {
        "add": True, "edit": True, "delete": False, "changeUserStatus": False,
    }
    assert permissions_of(2) == {"add": True, "edit": True, "delete": False, "changeUserStatus": False}
    assert admin_directory.committed is True


def test_setting_permissions_is_audited_as_what_moved(monkeypatch, admin_directory):
    audits = []
    monkeypatch.setattr(admins_module, "log_audit", lambda *args: audits.append(args))
    FakeAdmin.store[1].permissions = dict(ALL_ON)

    set_permissions(signed_in(admins_app()), 2, {**ALL_ON, "delete": False, "add": False})

    category, actor, action, target, target_id, detail = audits[-1]
    assert (action, target, target_id) == ("update permissions", "Administrator", 2)
    # Only the switches that changed, so the row says what somebody did.
    assert detail == "admin02: add: on -> off; delete: on -> off"


@pytest.mark.parametrize("permissions", [
    {},
    {"add": True},
    {"add": True, "edit": True, "delete": True},
    {"add": True, "edit": True, "delete": True, "changeUserStatus": "yes"},
    {"add": 1, "edit": 0, "delete": 0, "changeUserStatus": 0},
    {"add": None, "edit": None, "delete": None, "changeUserStatus": None},
    "everything",
    ["add"],
    42,
])
def test_a_partial_or_mistyped_set_is_a_field_error(permissions, admin_directory):
    """All four, every time: a body that names two leaves the other two to
    whatever the reader assumes."""

    response = set_permissions(signed_in(admins_app()), 2, permissions)

    assert response.status_code == 400
    assert response.json["fields"] == {
        "permissions": "Each of the four permissions must be given as true or false."
    }
    assert permissions_of(2) is None
    assert admin_directory.committed is False


@pytest.mark.parametrize("body", [{}, {"permissions": None}, ["add"]])
def test_a_permissions_body_must_carry_the_switches(body, admin_directory):
    response = signed_in(admins_app()).put("/api/admins/2/permissions", json=body)

    assert response.status_code == 400
    assert "permissions" in response.json["fields"]
    assert admin_directory.committed is False


def test_an_account_cannot_change_its_own_permissions(admin_directory):
    """Nobody grants themselves anything, as with their own role."""

    response = set_permissions(signed_in(admins_app(), admin_id=1), 1, dict(ALL_ON))

    assert response.status_code == 409
    assert response.json["message"] == "You cannot change your own permissions."
    assert admin_directory.committed is False


def test_a_superadmins_permissions_cannot_be_configured(admin_directory):
    FakeAdmin.store[1].role = "superadmin"

    response = set_permissions(signed_in(admins_app(), admin_id=1), 2, dict(ALL_OFF))

    assert response.status_code == 409
    assert response.json["message"] == (
        "Superadmins always have every permission. Demote them first to restrict them."
    )
    assert permissions_of(2) is None
    assert admin_directory.committed is False


def test_the_permissions_of_a_missing_administrator_are_not_found():
    response = set_permissions(signed_in(admins_app()), 99, dict(ALL_ON))

    assert response.status_code == 404
    assert response.json["message"] == "Administrator not found."


def test_setting_permissions_requires_a_signed_in_account():
    response = admins_app().test_client().put("/api/admins/2/permissions", json={"permissions": dict(ALL_ON)})

    assert response.status_code == 401


def test_a_failed_permission_write_releases_the_lock(admin_directory, monkeypatch):
    def broken_commit():
        raise RuntimeError("database offline")

    monkeypatch.setattr(admin_directory, "commit", broken_commit)

    response = set_permissions(signed_in(admins_app()), 2, dict(ALL_ON))

    assert response.status_code == 500
    assert response.json["message"] == "Failed to update the administrator's permissions."
    assert admin_directory.rolled_back is True
    assert FakeAdmin._lock_owner is None


# ==========================================
# PERMISSIONS ON CREATE AND ON A ROLE CHANGE
# ==========================================

def test_a_role_change_that_changes_nothing_keeps_the_switches():
    """The no-op reply returns before any write, so a repeated demotion of an
    account that is already an administrator does not reset it to nothing."""

    FakeAdmin.store[1].permissions = dict(ALL_ON)

    response = signed_in(admins_app()).put("/api/admins/2/role", json=DEMOTE)

    assert response.status_code == 200
    assert response.json["message"] == "admin02 is already an administrator."
    assert permissions_of(2) == ALL_ON


# ==========================================
# A SUPPLIED NULL IS A VALUE, NOT AN OMISSION
# ==========================================

def test_creating_with_an_explicit_null_permissions_is_a_field_error(admin_directory):
    """Absent means "default"; present-and-null is a value the caller chose.

    The one shape a supplied value may take is the four booleans, so null is
    refused like any other wrong shape. Reading the two the same way meant a
    client asking for "no permissions" silently received the view-only default
    instead of being told its request made no sense (issue #145).
    """

    response = signed_in(admins_app()).post("/api/admins", json={**NEW_ACCOUNT, "permissions": None})

    assert response.status_code == 400
    assert response.json["fields"] == {
        "permissions": "Each of the four permissions must be given as true or false."
    }
    assert created_accounts() == []
    assert admin_directory.committed is False


def test_demoting_with_an_explicit_null_permissions_is_a_field_error(admin_directory):
    FakeAdmin.store.append(FakeAdmin(id=3, username="admin03", password="x", gmail="c@example.com", role="superadmin"))

    response = signed_in(admins_app()).put("/api/admins/3/role", json={
        **DEMOTE, "permissions": None,
    })

    assert response.status_code == 400
    assert "permissions" in response.json["fields"]
    assert role_of(3) == "superadmin"
    assert admin_directory.committed is False


def test_promoting_with_an_explicit_null_permissions_is_accepted():
    """A promotion discards the switches whatever it was sent."""

    response = signed_in(admins_app()).put("/api/admins/2/role", json={
        "role": "superadmin", "permissions": None,
    })

    assert response.status_code == 200
    assert permissions_of(2) is None


# ==========================================
# THE SHARED EMAIL POOL
# ==========================================

def test_the_conflict_never_names_the_account_that_holds_the_address():
    """One administrator does not get to read another's recovery addresses."""

    FakeAdmin.store[1].alternative_email = "admin02.home@example.com"
    client = signed_in(admins_app())

    response = client.post("/api/admins", json={
        "username": "admin03", "email": "admin02.home@example.com",
        "password": "Another-secret1!",
    })

    text = response.get_data(as_text=True)
    assert response.status_code == 409
    assert "admin02" not in text


def test_no_response_carries_anyone_s_alternative_email():
    """The field belongs to My Profile. It is a recovery address, and this
    listing is readable by every active administrator."""

    FakeAdmin.store[0].alternative_email = "admin01.home@example.com"
    FakeAdmin.store[1].alternative_email = "admin02.home@example.com"
    client = signed_in(admins_app())

    listing = client.get("/api/admins")
    created = client.post("/api/admins", json={
        "username": "admin03", "email": "admin03@example.com",
        "password": "Another-secret1!",
    })

    for response in (listing, created):
        text = response.get_data(as_text=True)
        assert "alternativeEmail" not in text
        assert "home@example.com" not in text


def test_two_accounts_cannot_claim_one_unused_email_at_the_same_time(admin_directory):
    """Both requests check the shared pool before either commits; only one may
    end up holding the address."""

    app = admins_app()
    original = admins_module.email_taken
    other_checked = threading.Event()
    responses = {}
    first_call = threading.Lock()

    def create(name):
        responses[name] = signed_in(app).post("/api/admins", json={
            "username": name, "email": "shared@example.com", "password": "Another-secret1!",
        })

    def email_taken_while_another_claims(email, excluding_id=None):
        taken = original(email, excluding_id=excluding_id)
        if first_call.acquire(blocking=False):
            other = threading.Thread(target=create, args=("admin04",))
            other.start()
            # Gives the other request every chance to check and commit in this
            # gap; if a lock keeps it out, the wait simply times out.
            other_checked.wait(0.5)
            responses["other_thread"] = other
        else:
            other_checked.set()
        return taken

    admins_module.email_taken = email_taken_while_another_claims
    try:
        create("admin03")
        responses["other_thread"].join(5)
    finally:
        admins_module.email_taken = original

    holders = [record.username for record in FakeAdmin.store if record.gmail == "shared@example.com"]
    assert len(holders) == 1
    assert sorted(response.status_code for name, response in responses.items() if name != "other_thread") == [201, 409]

