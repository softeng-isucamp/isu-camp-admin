"""Email-based account recovery: /api/recovery/request, /verify, /reset-password.

Driven through the Flask test client against the contract the admin frontend
was built to. The account lookup and the mail transport are fakes; the database
is real, because the attempt limits are now rows and a fake store would be a
test of the fake. SQLite in memory, except where a test needs the counters to
outlive the process, which is the point of their being rows at all.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import re
import threading
from collections import deque

from flask import Flask, has_app_context
from sqlalchemy import event
import pytest

import admins as admins_module
import auth as auth_module
from admins import admins_bp
from auth import auth_bp
from extensions import db
from model.recovery_attempt import RecoveryAttempt
from services.security import hash_password, verify_password

# Commits are counted with a session event rather than by standing a fake in
# front of db.session: the routes need the real one, and Model.query is bound
# to it when the class is built, so swapping it out afterwards only half works.
COMMITS = {"count": 0}

# Commits alone no longer say what a test wants to know. Every request commits
# its attempt counters, so "one commit" stopped meaning "one password was
# written" - which is what the single-use tests are actually about. A password
# assignment arms a flag, and the commit that follows it is the one counted.
WRITES = {"password_pending": False, "password_commits": 0}


@event.listens_for(db.session, "after_commit")
def _count_commit(_session):
    COMMITS["count"] += 1
    if WRITES["password_pending"]:
        WRITES["password_pending"] = False
        WRITES["password_commits"] += 1

NEW_PASSWORD = "Passw0rd!x"
# Said only to an address found on an account; an address on none is refused.
SENT_MESSAGE = "A verification code has been sent to this email."
UNKNOWN_EMAIL_MESSAGE = (
    "That email is not registered to an administrator account. "
    "Check the address and try again."
)


class FakeAdmin:
    def __init__(self, id, username, gmail, status="active", password="old-password",
                 alternative_email=None):
        self.id = id
        self.username = username
        self.gmail = gmail
        # Recovery accepts either address, which is the whole point of
        # registering a second one.
        self.alternative_email = alternative_email
        self.status = status
        self.password = password

    @property
    def is_active(self):
        return self.status == "active"

    # A real row's password is only stored by the commit that follows it being
    # set; this records the setting so a test can tell the two apart.
    @property
    def password(self):
        return self._password

    @password.setter
    def password(self, value):
        self._password = value
        WRITES["password_pending"] = True


class Harness:
    """One app, one inbox, one database and one set of accounts per test.

    The database is a SQLite *file* attached as the "public" schema the models
    name, not an in-memory one. Two reasons, both of which a test needs: every
    connection sees the same tables, so the threaded tests below exercise real
    concurrent requests, and the file outlives the app, so a test can reopen it
    the way a restarted process would.
    """

    def __init__(self, monkeypatch, admins, store):
        self.admins = admins
        self.sent = []
        self.mail_fails = False

        auth_module.rate_limit_buckets.clear()
        auth_module.reset_otps.clear()
        auth_module.guessed_recovery_entries.clear()
        # The sweep runs at most once an interval, and the interval is longer
        # than a test run, so a test that wants it to run needs it unarmed.
        auth_module.recovery_swept_at = None
        COMMITS["count"] = 0
        WRITES.update(password_pending=False, password_commits=0)

        class FakeMessage:
            def __init__(self, **values):
                self.__dict__.update(values)

        def send(message):
            if self.mail_fails:
                raise RuntimeError("smtp is down")
            self.sent.append(message)

        monkeypatch.setattr(auth_module, "Message", FakeMessage)
        monkeypatch.setattr(auth_module, "mail", type("Mail", (), {"send": lambda _, m: send(m)})())
        monkeypatch.setattr(auth_module, "run_in_background", lambda work: work())
        # Stands in for the one query auth.admins_holding_email builds, keeping
        # the rule it stands for: either of an account's two addresses matches,
        # compared trimmed and case-insensitively.
        monkeypatch.setattr(auth_module, "admins_with_email", lambda email: [
            a for a in self.admins
            if email in {
                (held or "").strip().lower()
                for held in (a.gmail, a.alternative_email) if held
            }
        ])
        monkeypatch.setattr(auth_module, "log_audit", lambda *args, **kwargs: None)

        self.store = str(store)
        app = Flask(__name__)
        app.config["SECRET_KEY"] = "test-secret"
        app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite://"
        app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
        # Writers wait for each other instead of failing: two connections
        # writing one SQLite file is exactly what the threaded tests do.
        app.config["SQLALCHEMY_ENGINE_OPTIONS"] = {"connect_args": {"timeout": 15}}
        db.init_app(app)
        app.register_blueprint(auth_bp)
        # User Management's colleague send, which issues into this same store.
        app.register_blueprint(admins_bp)
        self.app = app

        self.context = app.app_context()
        self.context.push()

        # Every connection, not just the first: SQLite gives each thread its
        # own, and a connection that has not attached the file sees no tables
        # at all.
        store_path = self.store.replace("'", "''")

        @event.listens_for(db.engine, "connect")
        def attach_public(dbapi_connection, _record):
            dbapi_connection.execute(f"ATTACH DATABASE '{store_path}' AS public")

        self.attach_listener = attach_public
        db.session.execute(db.text("SELECT 1"))
        db.metadata.create_all(db.engine)
        db.session.commit()
        COMMITS["count"] = 0
        WRITES.update(password_pending=False, password_commits=0)

        self.client = app.test_client()

    def close(self):
        db.session.remove()
        event.remove(db.engine, "connect", self.attach_listener)
        db.engine.dispose()
        self.context.pop()

    @property
    def commits(self):
        return COMMITS["count"]

    @property
    def password_commits(self):
        """How many commits stored a password. One, for a single-use code."""
        return WRITES["password_commits"]

    def post_from(self, ip, path, **body):
        """A request from another client address, safe to send from a thread."""
        with self.app.test_client() as client:
            return client.post(f"/api/recovery/{path}", json=body, environ_overrides={"REMOTE_ADDR": ip})

    def post(self, path, **body):
        return self.client.post(f"/api/recovery/{path}", json=body)

    def request_code(self, email="admin@isu.edu.ph", purpose="password"):
        return self.post("request", email=email, purpose=purpose)

    def verify(self, code, email="admin@isu.edu.ph", purpose="password"):
        return self.post("verify", email=email, purpose=purpose, code=code)

    def reset(self, code, password=NEW_PASSWORD, email="admin@isu.edu.ph"):
        return self.post("reset-password", email=email, code=code, password=password)

    def issued_code(self):
        """The code in the latest email, as the recipient would read it."""
        return re.search(r"\b(\d{6})\b", self.sent[-1].body).group(1)

    def wrong_code(self, real):
        return "000000" if real != "000000" else "111111"

    def release_cooldown(self):
        """Lets the same address ask for another code without waiting a minute.

        The resend cooldown is the subject's newest stored request, so every
        stored request is moved a cooldown into the past - the way a minute's
        wait would have left them - along with clearing the flood buckets.
        """
        auth_module.rate_limit_buckets.clear()
        if not has_app_context():
            # Called from a test's worker thread, which has no context of its own.
            with self.app.app_context():
                self.age_requests_by_a_cooldown()
            return
        self.age_requests_by_a_cooldown()

    def age_requests_by_a_cooldown(self):
        db.session.expire_all()
        shift = timedelta(seconds=auth_module.RECOVERY_RESEND_SECONDS)
        for row in RecoveryAttempt.query.all():
            if row.requested_at:
                row.requested_at = [
                    (auth_module.as_utc(datetime.fromisoformat(value)) - shift).isoformat()
                    for value in row.requested_at
                ]
        db.session.commit()

    # ------------------------------------------
    # The persistent counters, as a test reads them
    # ------------------------------------------

    def subject(self, email="admin@isu.edu.ph"):
        return auth_module.recovery_identity(email)[0]

    def row(self, email="admin@isu.edu.ph"):
        """The stored counters for an address, or None when none are stored."""
        db.session.expire_all()
        return db.session.get(RecoveryAttempt, self.subject(email))

    def failures(self, email="admin@isu.edu.ph"):
        return self.failures_for(self.subject(email))

    def failures_for(self, subject):
        """Failures by subject, for a test that cannot resolve one right now.

        The gated tests below hold the account lookup open, and resolving an
        address goes through it - so a test that has installed a Gate reads its
        counters by the subject it captured beforehand.
        """
        db.session.expire_all()
        row = db.session.get(RecoveryAttempt, subject)
        return 0 if row is None else row.failures

    def restricted_for(self, email="admin@isu.edu.ph"):
        """Seconds of restriction left on an address, or 0."""
        row = self.row(email)
        if row is None or row.restricted_until is None:
            return 0
        until = auth_module.as_utc(row.restricted_until)
        return max(0, (until - datetime.now(timezone.utc)).total_seconds())

    def age_the_window(self, seconds, email="admin@isu.edu.ph"):
        """Moves everything stored for an address ``seconds`` into the past.

        How a test reaches the far side of a window without waiting a quarter
        of an hour. It writes the row the way the clock would have left it.
        """
        row = self.row(email)
        assert row is not None, "nothing is stored for that address yet"
        shift = timedelta(seconds=seconds)
        if row.restricted_until is not None:
            row.restricted_until = auth_module.as_utc(row.restricted_until) - shift
        if row.last_failure_at is not None:
            row.last_failure_at = auth_module.as_utc(row.last_failure_at) - shift
        row.requested_at = [
            (auth_module.as_utc(datetime.fromisoformat(value)) - shift).isoformat()
            for value in row.requested_at or []
        ]
        row.updated_at = auth_module.as_utc(row.updated_at) - shift
        db.session.commit()

    def set_request_ages(self, *seconds, email="admin@isu.edu.ph"):
        """Rewrites the stored request times to the given ages, oldest first.

        ``age_the_window`` shifts everything by the same amount, which cannot
        show that only part of the window has passed.
        """
        row = self.row(email)
        assert row is not None, "nothing is stored for that address yet"
        now = datetime.now(timezone.utc)
        row.requested_at = [
            (now - timedelta(seconds=age)).isoformat() for age in sorted(seconds, reverse=True)
        ]
        db.session.commit()

    def exhaust_attempts(self, email="admin@isu.edu.ph"):
        """Spends the whole attempt budget, leaving the address restricted."""
        responses = [self.verify("999999", email=email) for _ in range(auth_module.RECOVERY_ATTEMPT_LIMIT)]
        assert responses[-1].status_code == 429
        return responses


@pytest.fixture
def harness(monkeypatch, tmp_path):
    built = Harness(
        monkeypatch,
        [FakeAdmin(1, "admin_justine", "admin@isu.edu.ph")],
        store=tmp_path / "recovery.sqlite",
    )
    yield built
    built.close()


def kinds(responses):
    return [(r.status_code, r.json.get("code"), r.json.get("attemptsRemaining")) for r in responses]


# ==========================================
# Request a code
# ==========================================

def test_request_for_an_account_emails_a_six_digit_code_to_its_address(harness):
    response = harness.request_code()

    assert response.status_code == 200
    assert response.json == {
        "success": True,
        "message": SENT_MESSAGE,
        "expiresInSeconds": 600,
        "resendAfterSeconds": 60,
    }
    assert [m.recipients for m in harness.sent] == [["admin@isu.edu.ph"]]
    assert re.fullmatch(r"\d{6}", harness.issued_code())


def test_request_rejects_malformed_input_with_json(harness):
    bodies = [
        {"email": "not-an-email", "purpose": "password"},
        {"email": "", "purpose": "password"},
        {"email": ["a@b.co"], "purpose": "password"},
        {"email": "admin@isu.edu.ph", "purpose": "other"},
        {"email": "admin@isu.edu.ph"},
    ]
    bad = []
    for body in bodies:
        harness.release_cooldown()
        bad.append(harness.post("request", **body))

    assert [r.status_code for r in bad] == [400] * 5
    assert all(isinstance(r.json["message"], str) and r.json["message"] for r in bad)
    assert harness.sent == []


def test_request_without_a_json_body_is_a_json_400(harness):
    response = harness.client.post("/api/recovery/request", data="plain text", content_type="text/plain")

    assert response.status_code == 400
    assert response.is_json


def test_request_enforces_the_resend_cooldown_for_known_and_unknown_emails(harness):
    """The cooldown is keyed on client and address, and is spent before the
    address is looked up - so asking twice about the same unregistered address
    is throttled like any other repeat, rather than answered twice."""

    first = harness.request_code()
    again = harness.request_code()
    unknown_first = harness.request_code(email="nobody@isu.edu.ph")
    unknown_again = harness.request_code(email="nobody@isu.edu.ph")

    assert first.status_code == 200
    assert unknown_first.status_code == 400
    assert unknown_first.json["code"] == "email_not_found"
    for limited in (again, unknown_again):
        assert limited.status_code == 429
        assert limited.is_json
        assert 0 < int(limited.headers["Retry-After"]) <= 60
    assert len(harness.sent) == 1


def test_request_limits_how_many_addresses_one_client_can_probe(harness):
    """The per-client cap is what remains of the brake on probing, now that the
    answer itself says whether an address has an account."""

    responses = [harness.request_code(email=f"person{n}@isu.edu.ph") for n in range(12)]

    assert [r.status_code for r in responses[:10]] == [400] * 10
    assert {r.json["code"] for r in responses[:10]} == {"email_not_found"}
    assert responses[10].status_code == 429
    assert int(responses[10].headers["Retry-After"]) > 0


def test_an_unregistered_address_is_refused_before_any_restriction_is_consulted(harness):
    """Guessing at an address with no account still earns that address a
    restriction, and verifying keeps reporting it - but requesting is refused
    for not being on an account, which is true whatever the counters say and
    costs no account's budget to answer."""

    email = "nobody@isu.edu.ph"
    harness.exhaust_attempts(email=email)
    harness.release_cooldown()

    asked = harness.request_code(email=email)

    assert asked.status_code == 400
    assert asked.json["code"] == "email_not_found"
    assert harness.verify("999999", email=email).json["code"] == "recovery_restricted"


def test_unexpected_errors_are_json_and_do_not_leak_the_cause(harness, monkeypatch):
    def broken(email):
        raise RuntimeError("connection to db-host:5432 refused")

    harness.request_code()
    harness.release_cooldown()
    monkeypatch.setattr(auth_module, "admins_with_email", broken)

    for response in (
        harness.request_code(),
        harness.verify("123456"),
        harness.reset("123456"),
    ):
        assert response.status_code == 500
        assert response.is_json
        assert "db-host" not in response.get_data(as_text=True)


# ==========================================
# Verify a code
# ==========================================

def test_an_expired_code_is_rejected_even_with_the_right_digits(harness):
    harness.request_code()
    code = harness.issued_code()
    auth_module.reset_otps[("password", "admin@isu.edu.ph")]["expires_at"] = datetime.utcnow() - timedelta(seconds=1)

    response = harness.verify(code)

    assert response.status_code == 400
    assert response.json["code"] == "code_expired"
    assert "attemptsRemaining" not in response.json


def test_a_password_code_does_not_open_the_username_flow_and_vice_versa(harness):
    harness.request_code(purpose="password")
    password_code = harness.issued_code()
    harness.release_cooldown()
    harness.request_code(purpose="username")
    username_code = harness.issued_code()

    cross = harness.verify(password_code, purpose="username")
    spent = [harness.verify("999999", purpose="username") for _ in range(3)]

    assert password_code == username_code or cross.json["code"] == "invalid_code"
    # One budget for both pages: four guesses through the username flow leave
    # one, whichever flow spends it. Both verify the same inbox, so counting
    # them apart would just double the guesses on offer.
    assert spent[-1].json["attemptsRemaining"] == 1
    # The password code still opens the password flow while an attempt remains,
    # and spending it on the right code clears the count.
    assert harness.verify(password_code, purpose="password").status_code == 200
    assert harness.failures() == 0


def test_verify_tells_a_flood_limit_apart_from_a_restriction(harness):
    """Both are 429 and both carry Retry-After, but they mean different things:
    one is about how fast this client is going, the other about the account."""

    unrestricted = [harness.verify("999999", email=f"p{n}@isu.edu.ph") for n in range(31)]
    assert unrestricted[-1].status_code == 429
    assert unrestricted[-1].json["code"] == "rate_limited"
    assert 0 < int(unrestricted[-1].headers["Retry-After"]) <= 60
    harness.release_cooldown()

    responses = [harness.verify("999999") for _ in range(12)]

    assert [r.status_code for r in responses] == [400] * 4 + [429] * 8
    assert all(r.is_json for r in responses)
    # The first four spend the budget and the fifth restricts. The rest stay
    # the restriction even past the per-address flood limit of ten guesses a
    # minute: a restricted account is always told its real wait.
    assert [r.json["code"] for r in responses[4:]] == ["recovery_restricted"] * 8
    assert int(responses[4].headers["Retry-After"]) == 900
    assert int(responses[-1].headers["Retry-After"]) > 60


def test_verify_429_does_not_count_against_the_attempts(harness, monkeypatch):
    """A refused request is not a guess: the flood limit stops it before the
    code is looked at, so it must not spend one of the five."""

    harness.request_code()
    code = harness.issued_code()
    monkeypatch.setattr(auth_module, "RECOVERY_GUESS_LIMIT_PER_EMAIL", 2)

    first = harness.verify(harness.wrong_code(code))
    second = harness.verify(harness.wrong_code(code))
    limited = harness.verify(harness.wrong_code(code))

    assert (first.status_code, second.status_code, limited.status_code) == (400, 400, 429)
    assert limited.json["code"] == "rate_limited"
    assert harness.failures() == 2


# ==========================================
# Reset the password
# ==========================================

@pytest.mark.parametrize(
    "password,message",
    [
        ("Abcde1!", "Password must be at least 8 characters."),
        ("abcdefg1!", "Password must include an uppercase letter."),
        ("ABCDEFG1!", "Password must include a lowercase letter."),
        ("Abcdefgh!", "Password must include a number."),
        ("Abcdefg12", "Password must include a symbol."),
    ],
)
def test_reset_enforces_the_password_rules_without_spending_the_code(harness, password, message):
    harness.request_code()
    code = harness.issued_code()
    admin = harness.admins[0]

    weak = [harness.reset(code, password=password) for _ in range(6)]

    for response in weak:
        assert response.status_code == 400
        assert response.json["code"] == "weak_password"
        assert response.json["message"] == message
    assert admin.password == "old-password"
    # Six weak submissions did not use any of the five attempts.
    assert harness.reset(code).status_code == 200


# ==========================================
# A code a colleague sent from User Management
# ==========================================
#
# The real route and the real helper, into the same store, budget and inbox as
# the pages above. Only who is signed in, the account lookup by id and the
# audit trail are stood in for.

@pytest.fixture
def colleague(harness, monkeypatch):
    caller = FakeAdmin(2, "admin_helper", "helper@isu.edu.ph")
    audits = []

    class Directory:
        """``db.session`` as the admins route sees it: accounts by id, the rest real."""

        def get(self, model, ident, **kwargs):
            if model is auth_module.Admin:
                return next((a for a in harness.admins if a.id == ident), None)
            return db.session.get(model, ident, **kwargs)

        def __getattr__(self, name):
            return getattr(db.session, name)

    monkeypatch.setattr(admins_module, "db", SimpleNamespace(session=Directory()))
    monkeypatch.setattr(admins_module, "admin_required", lambda: (caller, None))
    monkeypatch.setattr(admins_module, "log_audit", lambda *args, **kwargs: audits.append(args))

    def send(admin_id=1):
        return harness.client.post(f"/api/admins/{admin_id}/password-reset")

    return SimpleNamespace(send=send, audits=audits)


def requests_counted(harness):
    row = harness.row()
    return 0 if row is None else len(auth_module.recovery_request_times(row))


def test_a_colleague_sent_code_is_redeemed_without_asking_for_another(harness, colleague):
    response = colleague.send()

    assert response.status_code == 200
    assert len(colleague.audits) == 1
    message = harness.sent[-1]
    assert message.recipients == ["admin@isu.edu.ph"]
    # The recipient did not ask for it, so the email says how to use it
    # without requesting one that would replace it.
    assert "I already have a code" in message.body
    code = harness.issued_code()

    assert harness.verify(code).status_code == 200
    reset = harness.reset(code)
    assert reset.status_code == 200
    assert verify_password(harness.admins[0].password, NEW_PASSWORD)[0]


def test_a_colleague_sent_code_still_works_once_the_request_budget_is_spent(harness, colleague):
    harness.request_code()
    harness.release_cooldown()
    harness.request_code()
    harness.release_cooldown()
    assert colleague.send().status_code == 200
    code = harness.issued_code()
    assert requests_counted(harness) == auth_module.RECOVERY_REQUEST_LIMIT

    # The forgot-password page can no longer ask, and neither can User
    # Management, but the code already in the inbox is untouched by either.
    harness.release_cooldown()
    refused = harness.request_code()
    assert refused.status_code == 429 and refused.json["code"] == "recovery_restricted"
    harness.release_cooldown()
    assert colleague.send().status_code == 429
    assert len(colleague.audits) == 1

    assert harness.reset(code).status_code == 200


def test_a_colleague_send_the_mail_server_refuses_is_reported_and_costs_nothing(harness, colleague):
    """502, no audit, the budget given back, and the colleague's code kept.

    The code is stored only after the mail server takes it, so a failed send
    cannot replace a code the colleague already holds with one that never
    reached them.
    """

    harness.request_code()
    held = harness.issued_code()
    harness.mail_fails = True

    failed = colleague.send()

    assert failed.status_code == 502
    assert failed.json["success"] is False
    assert colleague.audits == []
    assert requests_counted(harness) == 1
    assert len(harness.sent) == 1
    assert harness.verify(held).status_code == 200

    # Retried at once: the minute's limit was given back with the budget.
    harness.mail_fails = False
    retried = colleague.send()
    assert retried.status_code == 200
    assert len(colleague.audits) == 1
    assert requests_counted(harness) == 2
    assert harness.reset(harness.issued_code()).status_code == 200


def test_a_colleague_send_is_not_held_by_the_pages_resend_cooldown(harness, colleague):
    """A signed-in administrator helping someone who asked a moment ago is not
    told to wait; the page asking again right after the send still is."""

    harness.request_code()
    assert colleague.send().status_code == 200

    auth_module.rate_limit_buckets.clear()
    asked = harness.post_from("192.0.2.14", "request", email="admin@isu.edu.ph", purpose="password")
    assert asked.status_code == 429
    assert asked.json["code"] == "rate_limited"
    assert len(harness.sent) == 2


# ==========================================
# Review round 1
# ==========================================

def many_accounts(harness, count, start=2):
    """Registers ``count`` more accounts and returns their addresses.

    The store tests below need a lot of *requested* entries, and a request only
    stores one for an address that is on an account - an address on none is
    refused before anything is stored.
    """

    emails = []
    for offset in range(count):
        identifier = start + offset
        email = f"person{identifier}@isu.edu.ph"
        harness.admins.append(FakeAdmin(identifier, f"admin_{identifier}", email))
        emails.append(email)
    return emails


def pending_entries():
    """Entries /request created. Every one is a code for a real account."""
    return {k: v for k, v in auth_module.reset_otps.items() if isinstance(k, tuple)}


def guessed_entries():
    """Entries made because a guess arrived for an address with none."""
    return dict(auth_module.guessed_recovery_entries)


def recovery_entries():
    return {**pending_entries(), **guessed_entries()}


def outcome(response):
    return (response.status_code, response.json)


MALFORMED_CODES = ["\ud800", "12345", "1234567", "abcdef", "１２３４５６", "123456\n", " 123456", "1234 6"]


def test_the_email_is_bounded_before_any_state_is_created(harness):
    huge = "a" * 1_000_000 + "@isu.edu.ph"
    too_long = "a" * 250 + "@isu.edu.ph"
    assert len(too_long) > auth_module.EMAIL_MAX_LENGTH

    responses = [
        harness.post("request", email=huge, purpose="password"),
        harness.post("verify", email=huge, purpose="password", code="123456"),
        harness.post("reset-password", email=huge, code="123456", password=NEW_PASSWORD),
        harness.post("request", email=too_long, purpose="password"),
        harness.post("verify", email=too_long, purpose="password", code="123456"),
    ]

    assert [r.status_code for r in responses] == [400] * 5
    assert recovery_entries() == {}
    assert all(len(str(key)) < 64 for key in auth_module.rate_limit_buckets)


def test_the_rate_limiter_drops_idle_buckets(monkeypatch):
    auth_module.rate_limit_buckets.clear()
    clock = [1000.0]
    monkeypatch.setattr(auth_module.time, "monotonic", lambda: clock[0])
    app = Flask(__name__)

    with app.test_request_context():
        for n in range(300):
            clock[0] += 61
            assert auth_module.rate_limited("scope", f"key{n}", 1, "slow") is None

    assert len(auth_module.rate_limit_buckets) < 5


class Gate:
    """Holds named threads inside the account lookup until released."""

    def __init__(self, monkeypatch, admins, parties):
        self.barrier = threading.Barrier(parties)
        self.release = {}
        original = lambda email: [a for a in admins if (a.gmail or "").lower() == email]

        def lookup(email):
            self.barrier.wait(timeout=5)
            event = self.release.get(threading.current_thread().name)
            if event is not None:
                assert event.wait(5)
            return original(email)

        monkeypatch.setattr(auth_module, "admins_with_email", lookup)


def run_threads(**work):
    results = {}

    def wrap(name, fn):
        def run():
            results[name] = fn()
        return threading.Thread(target=run, name=name)

    threads = [wrap(name, fn) for name, fn in work.items()]
    for t in threads:
        t.start()
    for t in threads:
        t.join(10)
    return results


def test_a_right_guess_cannot_win_after_a_concurrent_last_wrong_guess(harness, monkeypatch):
    harness.request_code()
    real = harness.issued_code()
    wrong = harness.wrong_code(real)
    for _ in range(4):
        harness.release_cooldown()
        harness.verify(wrong)
    harness.release_cooldown()
    gate = Gate(monkeypatch, harness.admins, 2)
    wrong_done = threading.Event()
    gate.release["right"] = wrong_done

    def wrong_guess():
        response = harness.post_from("192.0.2.2", "verify", email="admin@isu.edu.ph", purpose="password", code=wrong)
        wrong_done.set()
        return response

    results = run_threads(
        right=lambda: harness.post_from("192.0.2.3", "verify", email="admin@isu.edu.ph", purpose="password", code=real),
        wrong=wrong_guess,
    )

    assert results["wrong"].json["code"] == "recovery_restricted"
    assert results["right"].status_code == 429
    assert results["right"].json["code"] == "recovery_restricted"


def test_a_failed_write_still_consumes_the_code(harness, monkeypatch):
    """A claimed code is spent for good; the admin asks for a new one."""

    harness.request_code()
    real = harness.issued_code()
    original_commit = auth_module.db.session.commit

    # Only the write that stores the password fails. The commit before it
    # belongs to the attempt counters, and a request that cannot even count
    # its own attempt is refused before the code is claimed - which is a
    # different thing from the one being tested here.
    def broken_after_the_counters(allowed=[0]):
        allowed[0] += 1
        if allowed[0] == 1:
            return original_commit()
        raise RuntimeError("database is down")

    monkeypatch.setattr(auth_module.db.session, "commit", broken_after_the_counters)
    failed = harness.reset(real)
    monkeypatch.setattr(auth_module.db.session, "commit", original_commit)
    harness.release_cooldown()
    retry = harness.reset(real, password="Retry!pass12")

    assert failed.status_code == 500
    assert failed.json == {"success": False, "message": "Account recovery failed. Please try again."}
    assert "database is down" not in failed.get_data(as_text=True)
    assert retry.status_code == 400 and retry.json["code"] == "invalid_code"
    assert not verify_password(harness.admins[0].password, "Retry!pass12")[0]
    assert ("password", "admin@isu.edu.ph") not in pending_entries()

    harness.request_code()
    assert harness.reset(harness.issued_code(), password="Retry!pass12").status_code == 200


def test_a_reset_that_loses_the_code_to_a_new_request_is_refused(harness, monkeypatch):
    harness.request_code()
    old = harness.issued_code()
    first_hashing = threading.Event()
    reissued = threading.Event()
    monkeypatch.setattr(auth_module, "generate_otp", lambda: "654321" if old != "654321" else "654322")

    def hashing(password):
        first_hashing.set()
        assert reissued.wait(5)
        return "HASH:" + password

    monkeypatch.setattr(auth_module, "hash_password", hashing)

    def reset():
        return harness.post_from("192.0.2.2", "reset-password", email="admin@isu.edu.ph", code=old, password=NEW_PASSWORD)

    def renew():
        assert first_hashing.wait(5)
        harness.release_cooldown()
        response = harness.post_from("192.0.2.3", "request", email="admin@isu.edu.ph", purpose="password")
        reissued.set()
        return response

    results = run_threads(reset=reset, renew=renew)

    assert results["renew"].status_code == 200
    assert results["reset"].status_code == 400
    assert harness.admins[0].password == "old-password"


def test_signing_in_with_the_new_password_works_and_the_old_one_is_refused(harness, monkeypatch):
    """Through POST /api/login, not just the verifier."""

    admin = harness.admins[0]
    admin.password = hash_password("Old!pass123")
    admin.to_profile = lambda: {"id": "1", "username": admin.username, "email": admin.gmail, "role": "admin"}
    monkeypatch.setattr(auth_module, "Admin", SimpleNamespace(query=SimpleNamespace(
        filter_by=lambda **kw: SimpleNamespace(first=lambda: admin if kw["username"] == admin.username else None)
    )))
    harness.request_code()

    assert harness.reset(harness.issued_code()).status_code == 200

    with harness.app.test_client() as client:
        old = client.post("/api/login", json={"username": "admin_justine", "password": "Old!pass123"})
        new = client.post("/api/login", json={"username": "admin_justine", "password": NEW_PASSWORD})
        with client.session_transaction() as session:
            signed_in = session.get("admin_id")

    assert old.status_code == 401
    assert new.status_code == 200 and new.json["admin"]["username"] == "admin_justine"
    assert signed_in == 1


# ==========================================
# Review round 2
# ==========================================

def test_a_request_replaces_an_address_guessed_before_it(harness):
    for _ in range(3):
        harness.verify("000000")
    assert ("password", "admin@isu.edu.ph") in guessed_entries()

    harness.request_code()
    real = harness.issued_code()

    assert ("password", "admin@isu.edu.ph") not in guessed_entries()
    # The entry is replaced; the three guesses already made are not.
    assert harness.verify(harness.wrong_code(real)).json["attemptsRemaining"] == 1
    assert harness.verify(real).status_code == 200


def test_a_flood_of_requests_that_evicts_a_real_code_leaves_a_fresh_guessed_entry(harness, monkeypatch):
    monkeypatch.setattr(auth_module, "RECOVERY_MAX_ENTRIES", 2)
    harness.request_code()
    real = harness.issued_code()
    for email in many_accounts(harness, 2):
        harness.release_cooldown()
        harness.request_code(email)

    harness.release_cooldown()
    refused = harness.verify(real)

    assert refused.json["code"] == "invalid_code" and refused.json["attemptsRemaining"] == 4
    assert ("password", "admin@isu.edu.ph") in guessed_entries()


def test_a_bucket_with_hits_out_of_order_keeps_its_live_hits(monkeypatch):
    """Four hits still inside the window must count, whatever order they were stored in."""

    auth_module.rate_limit_buckets.clear()
    monkeypatch.setattr(auth_module, "rate_limit_swept_at", None)
    monkeypatch.setattr(auth_module.time, "monotonic", lambda: 160.0)
    auth_module.rate_limit_buckets[("login", "client")] = deque([101.0, 101.0, 101.0, 101.0, 100.0])

    with Flask(__name__).test_request_context():
        first = auth_module.rate_limited("login", "client", 5, "slow")
        second = auth_module.rate_limited("login", "client", 5, "slow")

    assert first is None
    assert second is not None and second[1] == 429
    assert second[0].headers["Retry-After"] == "1"
    assert sorted(auth_module.rate_limit_buckets[("login", "client")]) == [101.0] * 4 + [160.0]


# ==========================================
# Recovering through the alternative address
# ==========================================

ALTERNATIVE = "justine.home@gmail.com"


# ==========================================
# Cumulative, persistent attempt limits
# ==========================================
# ==========================================
# Three codes per fifteen minutes
# ==========================================

# ==========================================
# Five wrong codes, counted cumulatively
# ==========================================

def test_the_failure_count_decays_after_the_window(harness):
    """Five mistakes *in fifteen minutes*, not five in a lifetime: without this
    an address that mistyped four codes last month would be one slip away from
    being locked out for ever."""

    harness.request_code()
    for _ in range(4):
        harness.verify("999999")
    assert harness.failures() == 4

    harness.age_the_window(auth_module.RECOVERY_WINDOW_SECONDS + 1)

    assert harness.verify("999999").json["attemptsRemaining"] == 4
    assert harness.failures() == 1


# ==========================================
# The fifteen-minute restriction
# ==========================================

def test_every_route_is_refused_while_a_subject_is_restricted(harness):
    harness.request_code()
    code = harness.issued_code()
    harness.exhaust_attempts()
    harness.release_cooldown()

    responses = [
        harness.request_code(),
        harness.verify(code),
        harness.verify(code, purpose="username"),
        harness.reset(code),
    ]

    assert [r.status_code for r in responses] == [429] * 4
    assert [r.json["code"] for r in responses] == ["recovery_restricted"] * 4
    assert all(int(r.headers["Retry-After"]) > 0 for r in responses)
    # Nothing was sent and nothing was changed.
    assert len(harness.sent) == 1
    assert harness.admins[0].password == "old-password"


def test_a_restriction_reached_while_a_reset_is_hashing_refuses_that_reset(harness, monkeypatch):
    """The code was right when checked, but five wrong guesses landed while the
    new password was being hashed. Redeeming re-reads the restriction."""

    harness.request_code()
    code = harness.issued_code()
    real_hash = auth_module.hash_password
    guessed = {}

    def hash_while_guesses_land(password):
        if not guessed:
            guessed["done"] = True
            harness.exhaust_attempts()
        return real_hash(password)

    monkeypatch.setattr(auth_module, "hash_password", hash_while_guesses_land)

    refused = harness.reset(code)

    assert guessed
    assert refused.status_code == 429
    assert refused.json["code"] == "recovery_restricted"
    assert harness.password_commits == 0


def test_a_lifted_restriction_hands_back_the_whole_budget(harness):
    """Otherwise the next single mistake would restrict the account again, and
    the next, which is a permanent lockout wearing a fifteen-minute label."""

    harness.request_code()
    harness.exhaust_attempts()
    harness.age_the_window(auth_module.RECOVERY_RESTRICTION_SECONDS + 1)
    harness.release_cooldown()
    harness.request_code()

    assert harness.verify("999999").json["attemptsRemaining"] == 4


# ==========================================
# What a success clears
# ==========================================

# ==========================================
# Surviving a restart
# ==========================================

# ==========================================
# What is stored, and what is not
# ==========================================

def test_rows_that_remember_nothing_are_swept(harness):
    harness.verify("999999", email="nobody@isu.edu.ph")
    assert RecoveryAttempt.query.count() == 1

    harness.age_the_window(
        auth_module.RECOVERY_WINDOW_SECONDS + auth_module.RECOVERY_RESTRICTION_SECONDS + 60,
        email="nobody@isu.edu.ph",
    )
    # The sweep runs at most once an interval, so it has to be unarmed first.
    auth_module.recovery_swept_at = None
    harness.verify("999999")

    assert [row.subject for row in RecoveryAttempt.query.all()] == [harness.subject()]

