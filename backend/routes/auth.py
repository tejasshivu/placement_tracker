import secrets
from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify, request
from flask_jwt_extended import create_access_token, get_jwt_identity, jwt_required

from extensions import db
from models import CompanyInvite, CompanyProfile, StudentProfile, User

auth_bp = Blueprint("auth", __name__, url_prefix="/api/auth")


@auth_bp.post("/register/student")
def register_student():
    data = request.get_json() or {}
    required = ["email", "password", "full_name"]
    if not all(data.get(k) for k in required):
        return jsonify({"error": "email, password, and full_name are required"}), 400

    from utils import ensure_college_email, normalize_branch, parse_cgpa, parse_phone

    try:
        email = ensure_college_email(data["email"])
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if User.query.filter_by(email=email).first():
        return jsonify({"error": "Email already registered"}), 409

    user = User(email=email, role="student", is_approved=True)
    user.set_password(data["password"])
    db.session.add(user)
    db.session.flush()

    try:
        cgpa = parse_cgpa(data.get("cgpa"))
        phone = parse_phone(data.get("phone"))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    semester = data.get("semester", data.get("year"))
    if semester not in (None, ""):
        try:
            semester = int(semester)
        except (TypeError, ValueError):
            return jsonify({"error": "Invalid semester"}), 400
    else:
        semester = None

    profile = StudentProfile(
        user_id=user.id,
        full_name=data["full_name"],
        branch=normalize_branch(data.get("branch")),
        semester=semester,
        cgpa=cgpa,
        phone=phone,
    )
    db.session.add(profile)
    db.session.commit()

    return jsonify({"message": "Student registered", "user": user.to_dict()}), 201


@auth_bp.post("/register/company")
def register_company():
    from flask import current_app

    from utils import company_join_block_reason, parse_phone, prepare_company_identity

    if not current_app.config.get("ALLOW_OPEN_COMPANY_REGISTER", False):
        return jsonify(
            {
                "error": (
                    "Open company registration is closed. "
                    "Ask the placement team for an invite link."
                )
            }
        ), 403

    data = request.get_json() or {}
    required = ["email", "password", "company_name"]
    if not all(data.get(k) for k in required):
        return jsonify({"error": "email, password, and company_name are required"}), 400

    try:
        identity = prepare_company_identity(data["email"], data["company_name"])
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    conflict = company_join_block_reason(
        identity["email"], identity["email_domain"], identity["name_normalized"]
    )
    if conflict:
        status = 403 if "cannot register" in conflict.lower() or "blocked" in conflict.lower() else 409
        return jsonify({"error": conflict}), status

    password = data.get("password") or ""
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters"}), 400

    hr_name = (data.get("hr_name") or "").strip() or None
    try:
        hr_phone = parse_phone(
            data.get("hr_contact") or data.get("hr_phone"),
            field_name="HR mobile",
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    # Companies need placement approval before full access
    user = User(email=identity["email"], role="company", is_approved=False)
    user.set_password(password)
    db.session.add(user)
    db.session.flush()

    profile = CompanyProfile(
        user_id=user.id,
        company_name=identity["company_name"],
        name_normalized=identity["name_normalized"],
        email_domain=identity["email_domain"],
        website=data.get("website"),
        hr_name=hr_name,
        hr_contact=hr_phone,
        description=data.get("description"),
    )
    db.session.add(profile)
    db.session.commit()

    return jsonify({"message": "Company registered; awaiting approval", "user": user.to_dict()}), 201


def _get_open_invite(token: str):
    invite = CompanyInvite.query.filter_by(token=(token or "").strip()).first()
    if not invite:
        return None, (jsonify({"error": "Invite not found"}), 404)
    if invite.used_at is not None:
        return None, (jsonify({"error": "This invite was already used"}), 410)
    if not invite.is_open():
        return None, (jsonify({"error": "This invite has expired"}), 410)
    return invite, None


@auth_bp.get("/company-invite/<token>")
def preview_company_invite(token):
    invite, err = _get_open_invite(token)
    if err:
        return err
    return jsonify(
        {
            "email": invite.email,
            "company_name": invite.company_name,
            "website": invite.website,
            "hr_name": invite.hr_name,
            "hr_contact": invite.hr_contact,
            "description": invite.description,
            "expires_at": invite.expires_at.isoformat() if invite.expires_at else None,
        }
    )


@auth_bp.post("/company-invite/<token>/accept")
def accept_company_invite(token):
    from utils import company_join_block_reason, parse_phone

    invite, err = _get_open_invite(token)
    if err:
        return err

    data = request.get_json() or {}
    password = data.get("password") or ""
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters"}), 400
    confirm = data.get("confirm_password")
    if confirm is not None and confirm != password:
        return jsonify({"error": "Passwords do not match"}), 400

    conflict = company_join_block_reason(
        invite.email, invite.email_domain, invite.name_normalized
    )
    if conflict:
        status = 403 if "cannot register" in conflict.lower() or "blocked" in conflict.lower() else 409
        return jsonify({"error": conflict}), status

    hr_name = (data.get("hr_name") or invite.hr_name or "").strip() or None
    try:
        hr_phone = parse_phone(
            data.get("hr_contact") if "hr_contact" in data else invite.hr_contact,
            field_name="HR mobile",
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    user = User(email=invite.email, role="company", is_approved=False)
    user.set_password(password)
    db.session.add(user)
    db.session.flush()

    profile = CompanyProfile(
        user_id=user.id,
        company_name=invite.company_name,
        name_normalized=invite.name_normalized,
        email_domain=invite.email_domain,
        website=(data.get("website") if "website" in data else invite.website),
        hr_name=hr_name,
        hr_contact=hr_phone,
        description=(
            data.get("description") if "description" in data else invite.description
        ),
    )
    db.session.add(profile)
    invite.used_at = datetime.now(timezone.utc)
    db.session.commit()

    return jsonify(
        {
            "message": "Account created. You can log in — drive posting waits for placement approval.",
            "user": user.to_dict(),
        }
    ), 201


@auth_bp.post("/login")
def login():
    data = request.get_json() or {}
    email = (data.get("email") or "").lower().strip()
    password = data.get("password") or ""

    user = User.query.filter_by(email=email).first()
    if not user or not user.check_password(password):
        return jsonify({"error": "Invalid email or password"}), 401

    token = create_access_token(
        identity=str(user.id),
        additional_claims={"role": user.role, "email": user.email},
    )
    return jsonify({"access_token": token, "user": user.to_dict()})


@auth_bp.get("/me")
@jwt_required()
def me():
    user = User.query.get(int(get_jwt_identity()))
    if not user:
        return jsonify({"error": "User not found"}), 404

    payload = user.to_dict()
    if user.role == "student" and user.student_profile:
        payload["profile"] = user.student_profile.to_dict()
    elif user.role == "company" and user.company_profile:
        payload["profile"] = user.company_profile.to_dict()
    return jsonify(payload)


@auth_bp.post("/forgot-password")
def forgot_password():
    """
    Reset password with email + new_password (demo / campus portal without SMTP).
    Works the same on Docker, Render, and local — as long as the account exists there.
    """
    from flask import current_app

    data = request.get_json() or {}
    email = (data.get("email") or "").lower().strip()
    new_password = data.get("new_password") or data.get("password") or ""

    if not email:
        return jsonify({"error": "email is required"}), 400

    user = User.query.filter_by(email=email).first()
    if not user:
        return jsonify({"error": "No account found for that email"}), 404

    # Preferred path: set the new password immediately
    if new_password:
        if not current_app.config.get("ALLOW_DIRECT_PASSWORD_RESET", True):
            return jsonify({"error": "Direct password reset is disabled"}), 403
        if len(new_password) < 6:
            return jsonify({"error": "Password must be at least 6 characters"}), 400
        user.set_password(new_password)
        user.reset_token = None
        user.reset_token_expires = None
        db.session.commit()
        return jsonify({"message": "Password updated. You can log in now."})

    # Fallback: token link (still available if someone only sends email)
    token = secrets.token_urlsafe(32)
    user.reset_token = token
    user.reset_token_expires = datetime.now(timezone.utc) + timedelta(minutes=30)
    db.session.commit()
    path = f"/reset-password?token={token}"
    return jsonify(
        {
            "message": "Reset link ready. Use it within 30 minutes.",
            "dev_reset_token": token,
            "dev_reset_path": path,
        }
    )


@auth_bp.post("/reset-password")
def reset_password():
    data = request.get_json() or {}
    token = (data.get("token") or "").strip()
    new_password = data.get("new_password") or ""

    if not token or not new_password:
        return jsonify({"error": "token and new_password are required"}), 400
    if len(new_password) < 6:
        return jsonify({"error": "Password must be at least 6 characters"}), 400

    user = User.query.filter_by(reset_token=token).first()
    if not user or not user.reset_token_expires:
        return jsonify({"error": "Invalid or expired reset link"}), 400

    expires = user.reset_token_expires
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires < datetime.now(timezone.utc):
        return jsonify({"error": "Reset link has expired. Request a new one."}), 400

    user.set_password(new_password)
    user.reset_token = None
    user.reset_token_expires = None
    db.session.commit()
    return jsonify({"message": "Password updated. You can log in now."})
