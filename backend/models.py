from datetime import datetime, timezone

from werkzeug.security import generate_password_hash, check_password_hash

from extensions import db


def utcnow():
    return datetime.now(timezone.utc)


class User(db.Model):
    __tablename__ = "users"

    id = db.Column(db.Integer, primary_key=True)
    email = db.Column(db.String(120), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(256), nullable=False)
    role = db.Column(db.String(20), nullable=False)  # student | company | placement
    is_approved = db.Column(db.Boolean, default=False)
    created_at = db.Column(db.DateTime, default=utcnow)
    reset_token = db.Column(db.String(64), nullable=True, index=True)
    reset_token_expires = db.Column(db.DateTime, nullable=True)

    student_profile = db.relationship(
        "StudentProfile", back_populates="user", uselist=False, cascade="all, delete-orphan"
    )
    company_profile = db.relationship(
        "CompanyProfile", back_populates="user", uselist=False, cascade="all, delete-orphan"
    )

    def set_password(self, password: str) -> None:
        self.password_hash = generate_password_hash(password)

    def check_password(self, password: str) -> bool:
        return check_password_hash(self.password_hash, password)

    def to_dict(self):
        return {
            "id": self.id,
            "email": self.email,
            "role": self.role,
            "is_approved": self.is_approved,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class StudentProfile(db.Model):
    __tablename__ = "student_profiles"

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), unique=True, nullable=False)
    full_name = db.Column(db.String(120), nullable=False)
    branch = db.Column(db.String(80))
    # DB column remains "year"; API/UI use semester
    semester = db.Column("year", db.Integer)
    cgpa = db.Column(db.Float)
    phone = db.Column(db.String(20))
    resume_path = db.Column(db.String(255))
    resume_original_name = db.Column(db.String(255))
    resume_sha256 = db.Column(db.String(64))  # content hash — blocks duplicate uploads

    user = db.relationship("User", back_populates="student_profile")
    applications = db.relationship("Application", back_populates="student", cascade="all, delete-orphan")

    def to_dict(self):
        from utils import normalize_branch

        return {
            "id": self.id,
            "user_id": self.user_id,
            "full_name": self.full_name,
            "branch": normalize_branch(self.branch),
            "semester": self.semester,
            "cgpa": self.cgpa,
            "phone": self.phone,
            "has_resume": bool(self.resume_path),
            "resume_original_name": self.resume_original_name,
        }

    def to_company_dict(self):
        """Student fields visible to companies (data minimization)."""
        from utils import normalize_branch

        return {
            "id": self.id,
            "full_name": self.full_name,
            "branch": normalize_branch(self.branch),
            "semester": self.semester,
            "cgpa": self.cgpa,
            "has_resume": bool(self.resume_path),
            "resume_original_name": self.resume_original_name,
        }


class CompanyProfile(db.Model):
    __tablename__ = "company_profiles"

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), unique=True, nullable=False)
    company_name = db.Column(db.String(150), nullable=False)
    name_normalized = db.Column(db.String(150), index=True)
    email_domain = db.Column(db.String(120), index=True)
    website = db.Column(db.String(200))
    hr_name = db.Column(db.String(120))
    hr_contact = db.Column(db.String(20))  # HR mobile (10 digits)
    description = db.Column(db.Text)

    user = db.relationship("User", back_populates="company_profile")
    drives = db.relationship("Drive", back_populates="company", cascade="all, delete-orphan")

    def to_dict(self):
        return {
            "id": self.id,
            "user_id": self.user_id,
            "company_name": self.company_name,
            "name_normalized": self.name_normalized,
            "email_domain": self.email_domain,
            "website": self.website,
            "hr_name": self.hr_name,
            "hr_contact": self.hr_contact,
            "description": self.description,
        }


class CompanyInvite(db.Model):
    """Placement-issued invite so a company can set a password and join (still pending approval)."""

    __tablename__ = "company_invites"

    id = db.Column(db.Integer, primary_key=True)
    email = db.Column(db.String(120), nullable=False, index=True)
    company_name = db.Column(db.String(150), nullable=False)
    name_normalized = db.Column(db.String(150), index=True)
    email_domain = db.Column(db.String(120), index=True)
    website = db.Column(db.String(200))
    hr_name = db.Column(db.String(120))
    hr_contact = db.Column(db.String(20))
    description = db.Column(db.Text)
    token = db.Column(db.String(64), unique=True, nullable=False, index=True)
    expires_at = db.Column(db.DateTime, nullable=False)
    used_at = db.Column(db.DateTime, nullable=True)
    created_by = db.Column(db.Integer, db.ForeignKey("users.id"))
    created_at = db.Column(db.DateTime, default=utcnow)

    def is_open(self) -> bool:
        if self.used_at is not None:
            return False
        end = self.expires_at
        if end.tzinfo is None:
            end = end.replace(tzinfo=timezone.utc)
        return end > datetime.now(timezone.utc)

    def to_dict(self, *, include_token=False):
        payload = {
            "id": self.id,
            "email": self.email,
            "company_name": self.company_name,
            "name_normalized": self.name_normalized,
            "email_domain": self.email_domain,
            "website": self.website,
            "hr_name": self.hr_name,
            "hr_contact": self.hr_contact,
            "description": self.description,
            "expires_at": self.expires_at.isoformat() if self.expires_at else None,
            "used_at": self.used_at.isoformat() if self.used_at else None,
            "is_open": self.is_open(),
            "created_by": self.created_by,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }
        if include_token:
            payload["token"] = self.token
            payload["invite_path"] = f"/invite/company?token={self.token}"
        return payload


class CompanyRegistrationBlock(db.Model):
    """Temporary/permanent blocks after reject — by domain, email, or normalized name."""

    __tablename__ = "company_registration_blocks"

    id = db.Column(db.Integer, primary_key=True)
    block_type = db.Column(db.String(20), nullable=False)  # domain | email | name
    value = db.Column(db.String(150), nullable=False, index=True)
    reason = db.Column(db.String(255))
    blocked_until = db.Column(db.DateTime, nullable=True)  # null = permanent
    created_by = db.Column(db.Integer, db.ForeignKey("users.id"))
    created_at = db.Column(db.DateTime, default=utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "block_type": self.block_type,
            "value": self.value,
            "reason": self.reason,
            "blocked_until": self.blocked_until.isoformat() if self.blocked_until else None,
            "created_by": self.created_by,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }

    def is_active(self) -> bool:
        if self.blocked_until is None:
            return True
        end = self.blocked_until
        if end.tzinfo is None:
            end = end.replace(tzinfo=timezone.utc)
        return end > datetime.now(timezone.utc)


class Drive(db.Model):
    __tablename__ = "drives"

    id = db.Column(db.Integer, primary_key=True)
    company_id = db.Column(db.Integer, db.ForeignKey("company_profiles.id"), nullable=False)
    title = db.Column(db.String(150), nullable=False)
    role = db.Column(db.String(120))
    package_lpa = db.Column(db.Float)
    location = db.Column(db.String(120))
    drive_date = db.Column(db.Date)
    drive_time = db.Column(db.String(5))  # HH:MM — allows multiple drives same day
    deadline = db.Column(db.Date)
    alternate_dates = db.Column(db.String(255))  # comma-separated YYYY-MM-DD or YYYY-MM-DDTHH:MM
    min_cgpa = db.Column(db.Float, default=0.0)
    eligible_branches = db.Column(db.String(255))  # comma-separated
    description = db.Column(db.Text)
    # proposed | needs_reschedule | scheduled | completed | cancelled
    status = db.Column(db.String(30), default="proposed")
    # registration | aptitude | technical | gd | hr | offer | completed
    current_round = db.Column(db.String(30), default="registration")
    # JSON: { "aptitude": { "date", "time", "venue", "meet_link", "notes" }, ... }
    round_details = db.Column(db.Text)
    placement_note = db.Column(db.Text)
    is_active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=utcnow)

    company = db.relationship("CompanyProfile", back_populates="drives")
    applications = db.relationship("Application", back_populates="drive", cascade="all, delete-orphan")

    def to_dict(self, include_conflicts=False, redact_other_drives=False):
        from rounds import parse_round_details, round_label

        round_key = self.current_round or "registration"
        details = parse_round_details(self.round_details)
        payload = {
            "id": self.id,
            "company_id": self.company_id,
            "company_name": self.company.company_name if self.company else None,
            "title": self.title,
            "role": self.role,
            "package_lpa": self.package_lpa,
            "location": self.location,
            "drive_date": self.drive_date.isoformat() if self.drive_date else None,
            "drive_time": self.drive_time,
            "deadline": self.deadline.isoformat() if self.deadline else None,
            "alternate_dates": self.alternate_dates,
            "min_cgpa": self.min_cgpa,
            "eligible_branches": self.eligible_branches,
            "description": self.description,
            "status": self.status or "proposed",
            "current_round": round_key,
            "current_round_label": round_label(round_key),
            "round_details": details,
            "current_round_info": details.get(round_key) or {},
            "placement_note": self.placement_note,
            "is_active": self.is_active,
            "accepting_applications": (
                (self.status or "") == "scheduled" and round_key == "registration"
            ),
            "applications_count": len(self.applications) if self.applications is not None else 0,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }
        if include_conflicts:
            from scheduling import find_drive_conflicts

            payload["conflicts"] = find_drive_conflicts(
                self, redact_others=redact_other_drives
            )
        return payload


class Application(db.Model):
    __tablename__ = "applications"

    id = db.Column(db.Integer, primary_key=True)
    student_id = db.Column(db.Integer, db.ForeignKey("student_profiles.id"), nullable=False)
    drive_id = db.Column(db.Integer, db.ForeignKey("drives.id"), nullable=False)
    # applied|shortlisted|in_round|waitlisted|rejected|selected
    status = db.Column(db.String(20), default="applied")
    last_round_cleared = db.Column(db.String(30))
    # JSON: { "aptitude": true, "technical": false }
    round_attendance = db.Column(db.Text)
    applied_at = db.Column(db.DateTime, default=utcnow)
    offer_letter_path = db.Column(db.String(255))
    offer_original_name = db.Column(db.String(255))

    student = db.relationship("StudentProfile", back_populates="applications")
    drive = db.relationship("Drive", back_populates="applications")

    __table_args__ = (
        db.UniqueConstraint("student_id", "drive_id", name="uq_student_drive"),
    )

    def to_dict(self, viewer_role=None):
        from rounds import (
            APP_STATUS_LABELS,
            parse_attendance,
            round_label,
            student_next_step,
        )

        attendance = parse_attendance(self.round_attendance)
        current_round = self.drive.current_round if self.drive else None
        student_payload = None
        if self.student:
            if viewer_role == "company":
                student_payload = self.student.to_company_dict()
            else:
                student_payload = self.student.to_dict()

        return {
            "id": self.id,
            "student_id": self.student_id,
            "drive_id": self.drive_id,
            "status": self.status,
            "status_label": APP_STATUS_LABELS.get(self.status, self.status),
            "last_round_cleared": self.last_round_cleared,
            "last_round_cleared_label": (
                round_label(self.last_round_cleared) if self.last_round_cleared else None
            ),
            "round_attendance": attendance,
            "attended_current_round": bool(
                current_round and attendance.get(current_round)
            ),
            "next_step": student_next_step(self.drive, self) if self.drive else None,
            "applied_at": self.applied_at.isoformat() if self.applied_at else None,
            "has_offer_letter": bool(self.offer_letter_path),
            "offer_original_name": self.offer_original_name,
            "student": student_payload,
            "drive": self.drive.to_dict() if self.drive else None,
        }


class BlockedDate(db.Model):
    """Exam/holiday windows that placement marks as blocked for drives."""

    __tablename__ = "blocked_dates"

    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(150), nullable=False)
    start_date = db.Column(db.Date, nullable=False)
    end_date = db.Column(db.Date, nullable=False)
    reason = db.Column(db.String(255))
    created_by = db.Column(db.Integer, db.ForeignKey("users.id"))
    created_at = db.Column(db.DateTime, default=utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "title": self.title,
            "start_date": self.start_date.isoformat() if self.start_date else None,
            "end_date": self.end_date.isoformat() if self.end_date else None,
            "reason": self.reason,
            "created_by": self.created_by,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class Announcement(db.Model):
    __tablename__ = "announcements"

    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(200), nullable=False)
    body = db.Column(db.Text, nullable=False)
    created_by = db.Column(db.Integer, db.ForeignKey("users.id"))
    created_at = db.Column(db.DateTime, default=utcnow)

    def to_dict(self):
        return {
            "id": self.id,
            "title": self.title,
            "body": self.body,
            "created_by": self.created_by,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }
