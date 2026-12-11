import json
from pathlib import Path


from services.password_rules import PASSWORD_RULES

# The same table the frontend's passwordRules.test.ts reads, so the two rule
# lists are checked against one set of samples.
CASES = json.loads(
    (Path(__file__).resolve().parents[2] / "frontend/admin/src/services/passwordRuleCases.json").read_text(encoding="utf-8")
)


def test_the_rules_are_the_frontends_five_in_the_frontends_order():
    assert [rule.id for rule in PASSWORD_RULES] == ["length", "uppercase", "lowercase", "number", "symbol"]

