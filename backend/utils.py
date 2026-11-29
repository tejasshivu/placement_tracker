import re
from datetime import date
from functools import wraps

from flask import jsonify
from flask_jwt_extended import get_jwt, verify_jwt_in_request

# Free / consumer mail hosts — domain-level uniqueness does not apply to these.
PUBLIC_EMAIL_DOMAINS = frozenset(
    {
        "gmail.com",
        "googlemail.com",
        "yahoo.com",
        "yahoo.co.in",
        "outlook.com",
        "hotmail.com",
        "live.com",
        "msn.com",
        "icloud.com",
        "me.com",
        "aol.com",
        "proton.me",
        "protonmail.com",
        "zoho.com",
        "yandex.com",
        "mail.com",
        "gmx.com",
        "rediffmail.com",
    }
)

_COMPANY_NAME_SUFFIXES = frozenset(
    {
        "pvt",
        "ltd",
        "limited",
        "private",
        "inc",
        "llc",
        "corp",
        "corporation",
        "co",
        "company",
        "india",
    }
)


def normalize_company_name(name: str) -> str:
    """
    Collapse display variants to one comparison key.
    e.g. "Acme Pvt. Ltd." / "acme pvt ltd" / " ACME Private Limited " -> "acme"
    """
    text = (name or "").lower()
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    parts = [p for p in text.split() if p not in _COMPANY_NAME_SUFFIXES]
    return " ".join(parts)


def extract_email_domain(email: str) -> str:
    text = (email or "").strip().lower()
    if "@" not in text:
        raise ValueError("Invalid email")
    domain = text.rsplit("@", 1)[-1].strip()
    if not domain or "." not in domain:
        raise ValueError("Invalid email domain")
    return domain


def is_public_email_domain(domain: str) -> bool:
    return (domain or "").strip().lower() in PUBLIC_EMAIL_DOMAINS


def prepare_company_identity(email: str, company_name: str) -> dict:
    """
    Normalize company email/name for registration or invite.
    Raises ValueError with a user-facing message.
    """
    email_clean = (email or "").lower().strip()
    name_clean = (company_name or "").strip()
    if not email_clean:
        raise ValueError("email is required")
    if not name_clean:
        raise ValueError("company_name is required")
    domain = extract_email_domain(email_clean)
    name_key = normalize_company_name(name_clean)
    if not name_key:
        raise ValueError("Enter a valid company name")
    return {
        "email": email_clean,
        "company_name": name_clean,
        "email_domain": domain,
        "name_normalized": name_key,
    }


def company_join_block_reason(email: str, email_domain: str, name_key: str):
    """
    If this identity cannot join (existing account, uniqueness, or reject block),
    return an error message. Otherwise None.
    """
    from datetime import datetime, timezone

    from models import CompanyProfile, CompanyRegistrationBlock, User

    if User.query.filter_by(email=email).first():
        return "Email already registered"

    now = datetime.now(timezone.utc)

    def active_block(block_type, value):
        if not value:
            return None
        blocks = (
            CompanyRegistrationBlock.query.filter_by(block_type=block_type, value=value)
            .order_by(CompanyRegistrationBlock.id.desc())
            .all()
        )
        for block in blocks:
            if block.blocked_until is None:
                return block
            end = block.blocked_until
            if end.tzinfo is None:
                end = end.replace(tzinfo=timezone.utc)
            if end > now:
                return block
        return None

    blocked = (
        active_block("email", email)
        or active_block("name", name_key)
        or (
            None
            if is_public_email_domain(email_domain)
            else active_block("domain", email_domain)
        )
    )
    if blocked:
        until = blocked.blocked_until
        if until:
            return (
                "This company cannot register again until "
                f"{until.date().isoformat()}."
            )
        return "This company is blocked from registering"

    if CompanyProfile.query.filter_by(name_normalized=name_key).first():
        return "A company with this name is already registered"

    if not is_public_email_domain(email_domain):
        if CompanyProfile.query.filter_by(email_domain=email_domain).first():
            return (
                f"A company using @{email_domain} is already registered. "
                "Ask placement to approve or recover that account."
            )
    return None


def ensure_not_past_date(value, *, field_name="Date"):
    """Raise ValueError if value is a date strictly before today (UTC date)."""
    if value in (None, ""):
        return None
    if isinstance(value, date):
        parsed = value
    else:
        parsed = date.fromisoformat(str(value)[:10])
    if parsed < date.today():
        raise ValueError(f"{field_name} cannot be in the past")
    return parsed


SUNDAY_COLLEGE_NOTE = "Sunday slot — confirm with college before approving."


def apply_sunday_college_flag(drive):
    """Tag Sunday drives so placement knows to check with college."""
    if drive.drive_date and drive.drive_date.weekday() == 6:
        note = (drive.placement_note or "").strip()
        if SUNDAY_COLLEGE_NOTE not in note:
            drive.placement_note = f"{note}\n{SUNDAY_COLLEGE_NOTE}".strip() if note else SUNDAY_COLLEGE_NOTE
    return drive


def normalize_branch(value):
    """Canonical course/branch code, e.g. 'cse' -> 'CSE'."""
    if value in (None, ""):
        return None
    return str(value).strip().upper()


def normalize_branches_csv(value):
    """Normalize comma-separated eligible branches to uppercase codes."""
    if value in (None, ""):
        return None
    parts = [normalize_branch(p) for p in str(value).split(",")]
    parts = [p for p in parts if p]
    return ",".join(parts) if parts else None


def parse_cgpa(value, *, field_name="CGPA", allow_none=True):
    """Parse CGPA / min CGPA. Raises ValueError with a user-facing message."""
    if value in (None, ""):
        if allow_none:
            return None
        raise ValueError(f"{field_name} is required")
    try:
        cgpa = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid {field_name}") from exc
    if cgpa < 0 or cgpa > 10:
        raise ValueError(f"{field_name} must be between 0 and 10")
    return cgpa


def parse_phone(value, *, field_name="Phone", allow_none=True):
    """Parse Indian mobile: exactly 10 digits starting with 6–9 (or empty)."""
    if value in (None, ""):
        if allow_none:
            return None
        raise ValueError(f"{field_name} is required")
    text = str(value).strip()
    if not text.isdigit() or len(text) != 10:
        raise ValueError(f"{field_name} must be exactly 10 digits")
    if text[0] not in "6789":
        raise ValueError(f"{field_name} must start with 6, 7, 8, or 9")
    return text


def college_email_domains():
    """Allowed student email domains from env (comma-separated)."""
    from flask import current_app, has_app_context
    import os

    raw = ""
    if has_app_context():
        raw = current_app.config.get("COLLEGE_EMAIL_DOMAINS") or ""
    if not raw:
        raw = os.getenv("COLLEGE_EMAIL_DOMAINS", "college.edu")
    return [d.strip().lower() for d in str(raw).split(",") if d.strip()]


def ensure_college_email(email):
    """Require a college email domain for students. Raises ValueError if invalid."""
    text = (email or "").strip().lower()
    if "@" not in text:
        raise ValueError("Use your college email address")
    domain = text.rsplit("@", 1)[-1]
    allowed = college_email_domains()
    if domain not in allowed:
        if len(allowed) == 1:
            raise ValueError(f"Students must register with a @{allowed[0]} email")
        listed = ", ".join(f"@{d}" for d in allowed)
        raise ValueError(f"Students must register with a college email ({listed})")
    return text


def role_required(*roles):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            verify_jwt_in_request()
            claims = get_jwt()
            if claims.get("role") not in roles:
                return jsonify({"error": "Forbidden for this role"}), 403
            return fn(*args, **kwargs)

        return wrapper

    return decorator
