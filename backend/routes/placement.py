import os

from flask import Blueprint, current_app, jsonify, request
from flask_jwt_extended import jwt_required
from sqlalchemy import case, func

from extensions import db
from datetime import date

from datetime import datetime, timedelta, timezone

import secrets

from models import (
    Announcement,
    Application,
    BlockedDate,
    CompanyInvite,
    CompanyProfile,
    CompanyRegistrationBlock,
    Drive,
    StudentProfile,
    User,
)
from utils import (
    company_join_block_reason,
    is_public_email_domain,
    normalize_company_name,
    parse_phone,
    prepare_company_identity,
    role_required,
)

placement_bp = Blueprint("placement", __name__, url_prefix="/api/placement")


def _company_row(company: CompanyProfile):
    return {
        **company.to_dict(),
        "email": company.user.email if company.user else None,
        "is_approved": bool(company.user.is_approved) if company.user else False,
        "drives_count": Drive.query.filter_by(company_id=company.id).count(),
        "registered_at": (
            company.user.created_at.isoformat()
            if company.user and company.user.created_at
            else None
        ),
    }


def _company_detail(company: CompanyProfile):
    drives = (
        Drive.query.filter_by(company_id=company.id)
        .order_by(Drive.drive_date.asc(), Drive.drive_time.asc(), Drive.created_at.desc())
        .all()
    )
    return {
        **_company_row(company),
        "drives": [d.to_dict() for d in drives],
    }


@placement_bp.get("/companies/pending")
@jwt_required()
@role_required("placement")
def pending_companies():
    companies = (
        CompanyProfile.query.join(User)
        .filter(User.role == "company", User.is_approved.is_(False))
        .order_by(CompanyProfile.company_name.asc())
        .all()
    )
    return jsonify([_company_row(c) for c in companies])


@placement_bp.get("/companies/approved")
@jwt_required()
@role_required("placement")
def approved_companies():
    companies = (
        CompanyProfile.query.join(User)
        .filter(User.role == "company", User.is_approved.is_(True))
        .order_by(CompanyProfile.company_name.asc())
        .all()
    )
    return jsonify([_company_row(c) for c in companies])


@placement_bp.get("/companies/<int:company_id>")
@jwt_required()
@role_required("placement")
def get_company(company_id):
    company = CompanyProfile.query.get_or_404(company_id)
    return jsonify(_company_detail(company))


@placement_bp.post("/companies/<int:company_id>/approve")
@jwt_required()
@role_required("placement")
def approve_company(company_id):
    company = CompanyProfile.query.get_or_404(company_id)
    company.user.is_approved = True
    db.session.commit()
    return jsonify({"message": "Company approved", "company": _company_row(company)})


@placement_bp.get("/companies/invites")
@jwt_required()
@role_required("placement")
def list_company_invites():
    invites = (
        CompanyInvite.query.order_by(CompanyInvite.created_at.desc()).limit(50).all()
    )
    return jsonify([i.to_dict(include_token=i.is_open()) for i in invites])


@placement_bp.post("/companies/invite")
@jwt_required()
@role_required("placement")
def invite_company():
    """
    Create an invite link for a company. They set a password, then stay pending
    until placement approves.
    """
    from flask import current_app
    from flask_jwt_extended import get_jwt_identity

    data = request.get_json() or {}
    try:
        identity = prepare_company_identity(
            data.get("email"), data.get("company_name")
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    conflict = company_join_block_reason(
        identity["email"], identity["email_domain"], identity["name_normalized"]
    )
    if conflict:
        status = (
            403
            if "cannot register" in conflict.lower() or "blocked" in conflict.lower()
            else 409
        )
        return jsonify({"error": conflict}), status

    # One open invite per email
    open_existing = (
        CompanyInvite.query.filter_by(email=identity["email"], used_at=None)
        .order_by(CompanyInvite.id.desc())
        .all()
    )
    for old in open_existing:
        if old.is_open():
            return jsonify(
                {
                    "error": "An open invite already exists for this email",
                    "invite": old.to_dict(include_token=True),
                }
            ), 409

    try:
        hr_phone = parse_phone(
            data.get("hr_contact") or data.get("hr_phone"),
            field_name="HR mobile",
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    hours = int(current_app.config.get("COMPANY_INVITE_HOURS") or 48)
    if hours < 1:
        hours = 48

    token = secrets.token_urlsafe(32)
    invite = CompanyInvite(
        email=identity["email"],
        company_name=identity["company_name"],
        name_normalized=identity["name_normalized"],
        email_domain=identity["email_domain"],
        website=(data.get("website") or "").strip() or None,
        hr_name=(data.get("hr_name") or "").strip() or None,
        hr_contact=hr_phone,
        description=(data.get("description") or "").strip() or None,
        token=token,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=hours),
        created_by=int(get_jwt_identity()),
    )
    db.session.add(invite)
    db.session.commit()

    payload = invite.to_dict(include_token=True)
    return jsonify(
        {
            "message": f"Invite created. Share the link with the company (valid {hours}h).",
            "invite": payload,
        }
    ), 201


@placement_bp.post("/companies/<int:company_id>/reject")
@jwt_required()
@role_required("placement")
def reject_company(company_id):
    """
    Reject a pending company: block re-registration for a while, then remove the account.
    Body: { "reason": "...", "block_days": 30 }
    """
    from flask_jwt_extended import get_jwt_identity

    company = CompanyProfile.query.get_or_404(company_id)
    user = company.user
    if not user or user.role != "company":
        return jsonify({"error": "Not a company account"}), 400
    if user.is_approved:
        return jsonify({"error": "Approved companies cannot be rejected this way"}), 400
    if Drive.query.filter_by(company_id=company.id).count():
        return jsonify({"error": "Company already has drives; cannot reject-delete"}), 400

    data = request.get_json() or {}
    reason = (data.get("reason") or "Rejected by placement").strip()[:255]
    try:
        block_days = int(data.get("block_days", 30))
    except (TypeError, ValueError):
        return jsonify({"error": "block_days must be an integer"}), 400
    if block_days < 0 or block_days > 3650:
        return jsonify({"error": "block_days must be between 0 and 3650"}), 400

    email = (user.email or "").lower().strip()
    domain = (company.email_domain or "").lower().strip()
    name_key = company.name_normalized or normalize_company_name(company.company_name)
    until = (
        datetime.now(timezone.utc) + timedelta(days=block_days)
        if block_days > 0
        else None
    )
    actor_id = int(get_jwt_identity())

    blocks = [
        CompanyRegistrationBlock(
            block_type="email",
            value=email,
            reason=reason,
            blocked_until=until,
            created_by=actor_id,
        )
    ]
    if name_key:
        blocks.append(
            CompanyRegistrationBlock(
                block_type="name",
                value=name_key,
                reason=reason,
                blocked_until=until,
                created_by=actor_id,
            )
        )
    # Corporate domains: block the whole domain. Public mail: email-only (above).
    if domain and not is_public_email_domain(domain):
        blocks.append(
            CompanyRegistrationBlock(
                block_type="domain",
                value=domain,
                reason=reason,
                blocked_until=until,
                created_by=actor_id,
            )
        )

    for block in blocks:
        db.session.add(block)

    company_name = company.company_name
    db.session.delete(user)
    db.session.commit()

    return jsonify(
        {
            "message": f"Rejected {company_name}; re-registration blocked"
            + (f" for {block_days} days" if block_days else ""),
            "blocked_until": until.isoformat() if until else None,
        }
    )


@placement_bp.delete("/companies/<int:company_id>")
@jwt_required()
@role_required("placement")
def delete_company(company_id):
    """
    Delete a company account from placement portal.
    Safety: company must have no drives. Delete invite records for same email too.
    """
    company = CompanyProfile.query.get_or_404(company_id)
    user = company.user
    if not user or user.role != "company":
        return jsonify({"error": "Not a company account"}), 400

    drives_count = Drive.query.filter_by(company_id=company.id).count()
    if drives_count:
        return jsonify(
            {
                "error": (
                    "Cannot delete company with existing drives. "
                    "Delete/cancel drives first."
                )
            }
        ), 400

    email = (user.email or "").lower().strip()
    if email:
        CompanyInvite.query.filter_by(email=email).delete(synchronize_session=False)

    company_name = company.company_name
    db.session.delete(user)
    db.session.commit()
    return jsonify({"message": f"Deleted company: {company_name}"})


def _student_payload(student: StudentProfile):
    app_count = Application.query.filter_by(student_id=student.id).count()
    selected_count = Application.query.filter_by(
        student_id=student.id, status="selected"
    ).count()
    return {
        **student.to_dict(),
        "email": student.user.email,
        "is_approved": student.user.is_approved,
        "registered_at": (
            student.user.created_at.isoformat() if student.user.created_at else None
        ),
        "applications_count": app_count,
        "selected_count": selected_count,
    }


@placement_bp.get("/students")
@jwt_required()
@role_required("placement")
def list_students():
    """Compact list of registered students for placement team."""
    students = (
        StudentProfile.query.join(User)
        .order_by(StudentProfile.full_name.asc())
        .all()
    )
    # Keep list light; full details are fetched on demand
    from utils import normalize_branch

    return jsonify(
        [
            {
                "id": s.id,
                "full_name": s.full_name,
                "email": s.user.email,
                "branch": normalize_branch(s.branch),
                "has_resume": bool(s.resume_path),
                "applications_count": Application.query.filter_by(student_id=s.id).count(),
            }
            for s in students
        ]
    )


@placement_bp.get("/students/<int:student_id>")
@jwt_required()
@role_required("placement")
def get_student(student_id):
    student = StudentProfile.query.get_or_404(student_id)
    return jsonify(_student_payload(student))


@placement_bp.patch("/students/<int:student_id>")
@jwt_required()
@role_required("placement")
def update_student(student_id):
    student = StudentProfile.query.get_or_404(student_id)
    data = request.get_json() or {}

    from utils import normalize_branch, parse_cgpa, parse_phone

    if "full_name" in data and data["full_name"] is not None:
        student.full_name = data["full_name"]
    if "branch" in data and data["branch"] is not None:
        student.branch = normalize_branch(data["branch"])

    semester_value = data["semester"] if "semester" in data else data.get("year")
    if "semester" in data or "year" in data:
        student.semester = (
            int(semester_value) if semester_value not in (None, "") else None
        )

    try:
        if "cgpa" in data:
            student.cgpa = parse_cgpa(data["cgpa"])
        if "phone" in data:
            student.phone = parse_phone(data["phone"])
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if "email" in data and data["email"]:
        from utils import ensure_college_email

        try:
            new_email = ensure_college_email(data["email"])
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        existing = User.query.filter(User.email == new_email, User.id != student.user_id).first()
        if existing:
            return jsonify({"error": "Email already in use"}), 409
        student.user.email = new_email

    db.session.commit()
    return jsonify(_student_payload(student))


@placement_bp.delete("/students/<int:student_id>")
@jwt_required()
@role_required("placement")
def delete_student(student_id):
    """Remove a student profile, login, applications, and stored resume/offers."""
    student = StudentProfile.query.get_or_404(student_id)
    user = student.user
    if not user or user.role != "student":
        return jsonify({"error": "Not a student account"}), 400

    name = student.full_name
    resume_dir = current_app.config["UPLOAD_FOLDER"]
    offer_dir = current_app.config["OFFER_UPLOAD_FOLDER"]

    if student.resume_path:
        resume_file = os.path.join(resume_dir, student.resume_path)
        if os.path.isfile(resume_file):
            try:
                os.remove(resume_file)
            except OSError:
                pass

    for app_row in list(student.applications or []):
        if app_row.offer_letter_path:
            offer_file = os.path.join(offer_dir, app_row.offer_letter_path)
            if os.path.isfile(offer_file):
                try:
                    os.remove(offer_file)
                except OSError:
                    pass

    # Cascades: student_profile + applications
    db.session.delete(user)
    db.session.commit()
    return jsonify({"message": f"Deleted student {name}", "id": student_id})


@placement_bp.get("/reports")
@jwt_required()
@role_required("placement")
def reports():
    """Aggregate placement metrics for the dashboard."""
    students = StudentProfile.query.count()
    companies_total = CompanyProfile.query.count()
    companies_approved = (
        CompanyProfile.query.join(User)
        .filter(User.role == "company", User.is_approved.is_(True))
        .count()
    )
    companies_pending = (
        CompanyProfile.query.join(User)
        .filter(User.role == "company", User.is_approved.is_(False))
        .count()
    )
    drives_total = Drive.query.count()
    drives_active = Drive.query.filter_by(is_active=True).count()
    applications_total = Application.query.count()

    status_rows = (
        db.session.query(Application.status, func.count(Application.id))
        .group_by(Application.status)
        .all()
    )
    by_status = {status: count for status, count in status_rows}
    for key in (
        "applied",
        "shortlisted",
        "in_round",
        "waitlisted",
        "selected",
        "rejected",
    ):
        by_status.setdefault(key, 0)

    company_rows = (
        db.session.query(
            CompanyProfile.id,
            CompanyProfile.company_name,
            func.count(func.distinct(Drive.id)).label("drives"),
            func.count(Application.id).label("applicants"),
            func.sum(case((Application.status == "selected", 1), else_=0)).label("selected"),
        )
        .outerjoin(Drive, Drive.company_id == CompanyProfile.id)
        .outerjoin(Application, Application.drive_id == Drive.id)
        .group_by(CompanyProfile.id, CompanyProfile.company_name)
        .order_by(func.count(Application.id).desc())
        .all()
    )

    by_company = [
        {
            "company_id": row.id,
            "company_name": row.company_name,
            "drives": int(row.drives or 0),
            "applicants": int(row.applicants or 0),
            "selected": int(row.selected or 0),
        }
        for row in company_rows
    ]

    # Group case-insensitively so CSE / cse / Cse count as one branch
    branch_key = func.upper(func.trim(StudentProfile.branch))
    branch_rows = (
        db.session.query(branch_key, func.count(Application.id))
        .join(Application, Application.student_id == StudentProfile.id)
        .group_by(branch_key)
        .order_by(func.count(Application.id).desc())
        .all()
    )
    by_branch = [
        {"branch": (branch or "Unknown"), "applications": count}
        for branch, count in branch_rows
    ]

    selected = by_status.get("selected", 0)
    selection_rate = (
        round((selected / applications_total) * 100, 1) if applications_total else 0.0
    )

    return jsonify(
        {
            "summary": {
                "students": students,
                "companies_total": companies_total,
                "companies_approved": companies_approved,
                "companies_pending": companies_pending,
                "drives_total": drives_total,
                "drives_active": drives_active,
                "applications_total": applications_total,
                "selection_rate_percent": selection_rate,
            },
            "by_status": by_status,
            "by_company": by_company,
            "by_branch": by_branch,
        }
    )


@placement_bp.get("/announcements")
@jwt_required()
def list_announcements():
    rows = Announcement.query.order_by(Announcement.created_at.desc()).all()
    return jsonify([r.to_dict() for r in rows])


@placement_bp.post("/announcements")
@jwt_required()
@role_required("placement")
def create_announcement():
    data = request.get_json() or {}
    if not data.get("title") or not data.get("body"):
        return jsonify({"error": "title and body are required"}), 400

    from flask_jwt_extended import get_jwt_identity

    row = Announcement(
        title=data["title"],
        body=data["body"],
        created_by=int(get_jwt_identity()),
    )
    db.session.add(row)
    db.session.commit()
    return jsonify(row.to_dict()), 201


@placement_bp.get("/blocked-dates")
@jwt_required()
@role_required("placement", "company")
def list_blocked_dates():
    rows = BlockedDate.query.order_by(BlockedDate.start_date.asc()).all()
    return jsonify([r.to_dict() for r in rows])


@placement_bp.post("/blocked-dates")
@jwt_required()
@role_required("placement")
def create_blocked_date():
    from flask_jwt_extended import get_jwt_identity

    data = request.get_json() or {}
    title = data.get("title")
    start = data.get("start_date")
    end = data.get("end_date")
    if not title or not start or not end:
        return jsonify({"error": "title, start_date, and end_date are required"}), 400

    start_date = date.fromisoformat(start)
    end_date = date.fromisoformat(end)
    if end_date < start_date:
        return jsonify({"error": "end_date cannot be before start_date"}), 400

    row = BlockedDate(
        title=title,
        start_date=start_date,
        end_date=end_date,
        reason=data.get("reason"),
        created_by=int(get_jwt_identity()),
    )
    db.session.add(row)
    db.session.commit()
    return jsonify(row.to_dict()), 201


@placement_bp.delete("/blocked-dates/<int:block_id>")
@jwt_required()
@role_required("placement")
def delete_blocked_date(block_id):
    row = BlockedDate.query.get_or_404(block_id)
    db.session.delete(row)
    db.session.commit()
    return jsonify({"message": "Blocked date removed"})
