from app.config import Settings


def test_settings_default_values(monkeypatch) -> None:
    for key in ("LLM_ENABLED", "COORDINATOR_ADMIN_EMAIL", "COORDINATOR_ADMIN_PASSWORD"):
        monkeypatch.delenv(key, raising=False)
    settings = Settings(_env_file=None)
    assert settings.PROJECT_NAME == "Clinical Connect AI"
    assert settings.LLM_ENABLED is False
    assert settings.LLM_PROVIDER == "ollama"
    assert settings.OLLAMA_MODEL == "qwen3:4b"
    assert settings.COORDINATOR_ADMIN_EMAIL == ""
    assert settings.COORDINATOR_ADMIN_PASSWORD == ""


def test_database_url_escapes_reserved_password_characters() -> None:
    settings = Settings(_env_file=None, POSTGRES_PASSWORD="pass@word", POSTGRES_SCHEMA="trialconnect")
    url = settings.database_url
    assert url.password == "pass@word"
    assert url.query["options"] == "-c search_path=trialconnect"
    rendered_url = url.render_as_string(hide_password=False)
    assert "pass%40word@" in rendered_url


def test_render_postgres_connection_string_uses_psycopg_driver() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql://app:secret@db.example.test:5432/trialconnect",
    )

    url = settings.database_url

    assert url.drivername == "postgresql+psycopg"
    assert url.host == "db.example.test"
    assert url.database == "trialconnect"


def test_render_redis_connection_string_takes_precedence() -> None:
    settings = Settings(
        _env_file=None,
        REDIS_HOST="localhost",
        REDIS_PORT=6379,
        REDIS_URL="redis://redis.example.test:6379",
    )

    assert settings.redis_url == "redis://redis.example.test:6379"


def test_database_schema_must_be_a_safe_identifier() -> None:
    settings = Settings(_env_file=None, POSTGRES_SCHEMA="schema;DROP")
    try:
        settings.database_url
    except ValueError as exc:
        assert "valid unquoted PostgreSQL identifier" in str(exc)
    else:
        raise AssertionError("invalid schema names must be rejected")
