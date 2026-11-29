import os
from datetime import timedelta
from dotenv import load_dotenv

load_dotenv()

BASE_DIR = os.path.abspath(os.path.dirname(__file__))


def _database_uri():
    uri = (os.getenv("DATABASE_URL") or "").strip()
    if not uri:
        uri = f"sqlite:///{os.path.join(BASE_DIR, 'placement.db')}"
    # Render gives postgres://… — use psycopg2 driver (we install psycopg2-binary)
    if uri.startswith("postgres://"):
        uri = "postgresql+psycopg2://" + uri[len("postgres://") :]
    elif uri.startswith("postgresql://") and "+psycopg" not in uri.split("://", 1)[0]:
        uri = "postgresql+psycopg2://" + uri[len("postgresql://") :]
    return uri


class Config:
    SECRET_KEY = os.getenv("SECRET_KEY", "dev-secret-change-me")
    JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY", "jwt-dev-secret-change-me")
    JWT_ACCESS_TOKEN_EXPIRES = timedelta(hours=12)

    SQLALCHEMY_DATABASE_URI = _database_uri()
    SQLALCHEMY_TRACK_MODIFICATIONS = False

    UPLOAD_FOLDER = os.path.join(BASE_DIR, "uploads", "resumes")
    OFFER_UPLOAD_FOLDER = os.path.join(BASE_DIR, "uploads", "offers")
    MAX_CONTENT_LENGTH = 5 * 1024 * 1024  # 5 MB files

    # Comma-separated frontend origins for CORS (e.g. https://ascendia.vercel.app)
    FRONTEND_ORIGIN = (os.getenv("FRONTEND_ORIGIN") or "*").strip() or "*"

    # Student registration allowed email domains (comma-separated), e.g. college.edu
    COLLEGE_EMAIL_DOMAINS = (
        os.getenv("COLLEGE_EMAIL_DOMAINS") or "college.edu"
    ).strip() or "college.edu"

    # Demo-friendly: reset password with email + new password (no SMTP). Set 0 in hard prod.
    ALLOW_DIRECT_PASSWORD_RESET = (
        os.getenv("ALLOW_DIRECT_PASSWORD_RESET", "1").strip().lower()
        in {"1", "true", "yes", "on"}
    )

    # Phase 2: companies join via placement invite. Set 1 to allow open /register/company again.
    ALLOW_OPEN_COMPANY_REGISTER = (
        os.getenv("ALLOW_OPEN_COMPANY_REGISTER", "0").strip().lower()
        in {"1", "true", "yes", "on"}
    )
    COMPANY_INVITE_HOURS = int(os.getenv("COMPANY_INVITE_HOURS", "48") or "48")
