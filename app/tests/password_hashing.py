def test_production_hashing_keeps_its_full_work_factor(production_password_hash_method):
    """conftest lowers the rounds for speed; the shipped setting must not move."""
    assert production_password_hash_method == "pbkdf2:sha256:600000"
