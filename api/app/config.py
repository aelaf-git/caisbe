import logging

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)

DEFAULT_JWT_SECRET = "change-me-in-production-use-a-long-random-string"
DEFAULT_ADMIN_PASSWORD = "adminpass123"


def normalize_database_url(url: str) -> str:
    """Accept Render/Heroku-style postgres:// URLs for SQLAlchemy + psycopg."""
    value = url.strip()
    if value.startswith("postgres://"):
        value = "postgresql://" + value[len("postgres://") :]
    if value.startswith("postgresql://") and "+psycopg" not in value.split("://", 1)[0]:
        value = "postgresql+psycopg://" + value[len("postgresql://") :]
    return value


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    api_host: str = "127.0.0.1"
    api_port: int = 8000
    cors_allowed_origins: str = (
        "http://localhost:3000,http://127.0.0.1:3000,"
        "http://localhost:3001,http://127.0.0.1:3001,"
        "http://localhost:3002,http://127.0.0.1:3002"
    )
    jwt_secret: str = DEFAULT_JWT_SECRET
    jwt_expire_minutes: int = 60 * 24 * 7
    database_url: str = "postgresql+psycopg://caisbe:caisbe@127.0.0.1:5433/caisbe"
    admin_email: str = "admin@caisbe.org"
    admin_password: str = DEFAULT_ADMIN_PASSWORD
    admin_full_name: str = "CAISBE Admin"
    upload_dir: str = "./uploads"
    # S3-compatible object storage (Cloudflare R2, AWS S3, etc.).
    # When all of endpoint/bucket/keys/public_base_url are set, uploads go there.
    # Otherwise files stay on local/Render disk under UPLOAD_DIR.
    s3_endpoint: str = ""
    s3_bucket: str = ""
    s3_access_key: str = ""
    s3_secret_key: str = ""
    s3_public_base_url: str = ""
    s3_region: str = "auto"
    portal_public_url: str = "http://localhost:3002"
    # Public marketing site (news, events, jobs, media) — used in student notification links.
    web_public_url: str = "http://localhost:3000"
    # Admin dashboard — used in access-control email CTAs.
    admin_public_url: str = "http://localhost:3001"
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    stripe_publishable_key: str = ""
    # Resend (newsletters + all transactional email). Leave empty in dev to log instead of send.
    resend_api_key: str = ""
    # Fallback From if a purpose-specific address is unset (domain must be verified in Resend).
    email_from: str = "CAISBE <noreply@caisbe.org>"
    email_from_newsletter: str = "CAISBE Newsletter <newsletter@caisbe.org>"
    email_from_contact: str = "CAISBE <contact@caisbe.org>"
    email_from_info: str = "CAISBE <info@caisbe.org>"
    email_from_system: str = "CAISBE <noreply@caisbe.org>"
    # Automatic job board sync (curated feed + optional Adzuna / Arbeitnow).
    job_sync_enabled: bool = True
    job_sync_interval_hours: int = 12
    # Runs in a background task (must not block API readiness / login).
    job_sync_on_startup: bool = True
    job_sync_expiry_days: int = 45
    job_feed_url: str = ""
    adzuna_app_id: str = ""
    adzuna_app_key: str = ""
    adzuna_country: str = "ca"
    # Industry news RSS → public /news as external-link cards.
    news_rss_sync_enabled: bool = True
    news_rss_interval_hours: int = 6
    news_rss_sync_on_startup: bool = True
    news_rss_max_per_feed: int = 20
    news_rss_facilities_dive_url: str = "https://www.facilitiesdive.com/feeds/news/"
    news_rss_facilitiesnet_url: str = (
        "https://www.facilitiesnet.com/rss/facilitiesnetarticles.aspx"
    )

    @field_validator("database_url", mode="before")
    @classmethod
    def _normalize_database_url(cls, value: object) -> object:
        if isinstance(value, str) and value.strip():
            return normalize_database_url(value)
        return value

    @property
    def cors_origins(self) -> list[str]:
        return [
            origin.strip()
            for origin in self.cors_allowed_origins.split(",")
            if origin.strip()
        ]

    @property
    def is_production(self) -> bool:
        return self.app_env.strip().lower() == "production"


settings = Settings()


def validate_production_settings() -> None:
    if not settings.is_production:
        return
    if settings.jwt_secret == DEFAULT_JWT_SECRET:
        raise RuntimeError(
            "Refusing to start in production with the default JWT_SECRET. "
            "Set a strong JWT_SECRET in the environment."
        )
    if not settings.stripe_secret_key.strip() or not settings.stripe_publishable_key.strip():
        logger.warning(
            "Card payments are off. Set STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY "
            "before taking paid enrollments."
        )


def openapi_route_urls() -> tuple[str | None, str | None, str | None]:
    """Hide schema and docs when the API is running in production."""
    if settings.is_production:
        return None, None, None
    return "/docs", "/redoc", "/openapi.json"
