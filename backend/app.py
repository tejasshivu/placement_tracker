import os

from flask import Flask, jsonify

from config import Config
from extensions import cors, db, jwt, migrate
from routes import register_blueprints


def create_app(config_class=Config):
    app = Flask(__name__)
    app.config.from_object(config_class)

    os.makedirs(app.config["UPLOAD_FOLDER"], exist_ok=True)
    os.makedirs(app.config["OFFER_UPLOAD_FOLDER"], exist_ok=True)

    db.init_app(app)
    jwt.init_app(app)
    migrate.init_app(app, db)
    origins = app.config.get("FRONTEND_ORIGIN") or "*"
    if origins != "*":
        origins = [o.strip() for o in origins.split(",") if o.strip()]
    cors.init_app(app, resources={r"/api/*": {"origins": origins}})

    register_blueprints(app)

    @app.get("/api/health")
    def health():
        return jsonify({"status": "ok", "app": "college-placement-api"})

    with app.app_context():
        import models  # noqa: F401

        db.create_all()
        _ensure_schema_columns()
        _backfill_company_identity_fields()
        _normalize_branch_casing()

    return app


def _table_columns(table_name: str):
    """Column names for sqlite or postgres."""
    from sqlalchemy import inspect

    insp = inspect(db.engine)
    if not insp.has_table(table_name):
        return set()
    return {c["name"] for c in insp.get_columns(table_name)}


def _timestamp_type():
    return "DATETIME" if db.engine.url.drivername == "sqlite" else "TIMESTAMP"


def _add_column(conn, table: str, column_sql: str):
    conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {column_sql}")


def _ensure_schema_columns():
    """Add new columns on existing DBs (create_all won't alter tables)."""
    ts = _timestamp_type()
    with db.engine.connect() as conn:
        student_cols = _table_columns("student_profiles")
        if "resume_original_name" not in student_cols:
            _add_column(conn, "student_profiles", "resume_original_name VARCHAR(255)")
        if "resume_sha256" not in student_cols:
            _add_column(conn, "student_profiles", "resume_sha256 VARCHAR(64)")

        user_cols = _table_columns("users")
        if "reset_token" not in user_cols:
            _add_column(conn, "users", "reset_token VARCHAR(64)")
        if "reset_token_expires" not in user_cols:
            _add_column(conn, "users", f"reset_token_expires {ts}")

        drive_cols = _table_columns("drives")
        if "status" not in drive_cols:
            _add_column(conn, "drives", "status VARCHAR(30) DEFAULT 'scheduled'")
            conn.exec_driver_sql("UPDATE drives SET status = 'scheduled' WHERE status IS NULL")
        if "placement_note" not in drive_cols:
            _add_column(conn, "drives", "placement_note TEXT")
        if "alternate_dates" not in drive_cols:
            _add_column(conn, "drives", "alternate_dates VARCHAR(255)")
        if "drive_time" not in drive_cols:
            _add_column(conn, "drives", "drive_time VARCHAR(5)")
        if "current_round" not in drive_cols:
            _add_column(conn, "drives", "current_round VARCHAR(30) DEFAULT 'registration'")
            conn.exec_driver_sql(
                "UPDATE drives SET current_round = 'registration' WHERE current_round IS NULL"
            )
        if "round_details" not in drive_cols:
            _add_column(conn, "drives", "round_details TEXT")

        app_cols = _table_columns("applications")
        if "offer_letter_path" not in app_cols:
            _add_column(conn, "applications", "offer_letter_path VARCHAR(255)")
        if "offer_original_name" not in app_cols:
            _add_column(conn, "applications", "offer_original_name VARCHAR(255)")
        if "last_round_cleared" not in app_cols:
            _add_column(conn, "applications", "last_round_cleared VARCHAR(30)")
        if "round_attendance" not in app_cols:
            _add_column(conn, "applications", "round_attendance TEXT")

        company_cols = _table_columns("company_profiles")
        if "hr_name" not in company_cols:
            _add_column(conn, "company_profiles", "hr_name VARCHAR(120)")
        if "name_normalized" not in company_cols:
            _add_column(conn, "company_profiles", "name_normalized VARCHAR(150)")
        if "email_domain" not in company_cols:
            _add_column(conn, "company_profiles", "email_domain VARCHAR(120)")

        conn.commit()


def _backfill_company_identity_fields():
    """Fill name_normalized / email_domain for companies created before Phase 1."""
    from models import CompanyProfile
    from utils import extract_email_domain, normalize_company_name

    dirty = False
    for company in CompanyProfile.query.all():
        name_key = normalize_company_name(company.company_name)
        if not company.name_normalized and name_key:
            company.name_normalized = name_key
            dirty = True
        if not company.email_domain and company.user and company.user.email:
            try:
                company.email_domain = extract_email_domain(company.user.email)
                dirty = True
            except ValueError:
                pass
    if dirty:
        db.session.commit()


def _normalize_branch_casing():
    """Collapse mixed-case branch values (CSE vs cse) to uppercase (SQLite + Postgres)."""
    from models import Drive, StudentProfile
    from utils import normalize_branch, normalize_branches_csv

    dirty = False
    for student in StudentProfile.query.filter(StudentProfile.branch.isnot(None)).all():
        fixed = normalize_branch(student.branch)
        if fixed != student.branch:
            student.branch = fixed
            dirty = True

    for drive in Drive.query.filter(Drive.eligible_branches.isnot(None)).all():
        fixed = normalize_branches_csv(drive.eligible_branches)
        if fixed != drive.eligible_branches:
            drive.eligible_branches = fixed
            dirty = True

    if dirty:
        db.session.commit()


app = create_app()

if __name__ == "__main__":
    # 0.0.0.0 = reachable from phone on the same Wi‑Fi (not only this PC)
    port = int(os.environ.get("PORT", "5000"))
    app.run(debug=os.getenv("FLASK_DEBUG", "1") == "1", host="0.0.0.0", port=port)
