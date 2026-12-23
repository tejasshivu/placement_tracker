import { useEffect, useMemo, useState } from "react";
import api from "../api";
import { downloadPdf } from "../downloadResume";
import DashboardTabs from "../components/DashboardTabs";
import EmptyState from "../components/EmptyState";
import LoadingSkeleton from "../components/LoadingSkeleton";
import MonthCalendar from "../components/MonthCalendar";
import StatusPill from "../components/StatusPill";
import { COURSES, SEMESTERS } from "../constants/courses";
import { DRIVE_ROUNDS, roundLabel } from "../constants/rounds";
import { cgpaKeyDown, parseCgpa, sanitizeCgpaInput } from "../utils/cgpa";
import { isPastDate, isSunday, pastDateError, todayISO } from "../utils/dates";
import {
  formatAlternateList,
  formatAlternateSlot,
  parseAlternateSlots,
} from "../components/AlternateDatesField";
import { buildDriveMarks, driveColor } from "../utils/driveColor";
import { formatDriveWhen, formatNiceTime } from "../utils/driveWhen";
import { parsePhone, phoneKeyDown, sanitizePhoneInput } from "../utils/phone";
import { driveStatusLabel } from "../utils/statusLabels";

const emptyReport = {
  summary: {
    students: 0,
    companies_total: 0,
    companies_approved: 0,
    companies_pending: 0,
    drives_total: 0,
    drives_active: 0,
    applications_total: 0,
    selection_rate_percent: 0,
  },
  by_status: {
    applied: 0,
    shortlisted: 0,
    in_round: 0,
    waitlisted: 0,
    selected: 0,
    rejected: 0,
  },
  by_company: [],
  by_branch: [],
};

export default function PlacementDashboard() {
  const [tab, setTab] = useState("reports");
  const [pending, setPending] = useState([]);
  const [approvedCompanies, setApprovedCompanies] = useState([]);
  const [selectedCompany, setSelectedCompany] = useState(null);
  const [companyLoading, setCompanyLoading] = useState(false);
  const [students, setStudents] = useState([]);
  const [drives, setDrives] = useState([]);
  const [report, setReport] = useState(emptyReport);
  const [announcement, setAnnouncement] = useState({ title: "", body: "" });
  const [announcements, setAnnouncements] = useState([]);
  const [message, setMessage] = useState("");
  const [studentQuery, setStudentQuery] = useState("");
  const [selectedBranch, setSelectedBranch] = useState(null);
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [detailError, setDetailError] = useState("");
  const [savingStudent, setSavingStudent] = useState(false);
  const [deletingStudent, setDeletingStudent] = useState(false);
  const [resumePreviewUrl, setResumePreviewUrl] = useState(null);
  const [blockedDates, setBlockedDates] = useState([]);
  const [blockForm, setBlockForm] = useState({
    title: "",
    start_date: "",
    end_date: "",
    reason: "",
  });
  const [scheduleNotes, setScheduleNotes] = useState({});
  const [scheduleDates, setScheduleDates] = useState({});
  const [scheduleTimes, setScheduleTimes] = useState({});
  const [openConflictId, setOpenConflictId] = useState(null);
  const [calendarDay, setCalendarDay] = useState(null);
  const [loading, setLoading] = useState(true);
  const [driveQuery, setDriveQuery] = useState("");
  const [companyQuery, setCompanyQuery] = useState("");
  const [companyInvites, setCompanyInvites] = useState([]);
  const [inviteForm, setInviteForm] = useState({
    company_name: "",
    email: "",
    website: "",
    hr_name: "",
    hr_contact: "",
  });
  const [inviteBusy, setInviteBusy] = useState(false);
  const [lastInviteLink, setLastInviteLink] = useState("");
  const [showInviteMore, setShowInviteMore] = useState(false);
  const [showInvitePanel, setShowInvitePanel] = useState(false);
  const [showInviteRecords, setShowInviteRecords] = useState(false);

  const load = async () => {
    const [p, approved, d, a, r, st, b, inv] = await Promise.all([
      api.get("/placement/companies/pending"),
      api.get("/placement/companies/approved"),
      api.get("/drives"),
      api.get("/placement/announcements"),
      api.get("/placement/reports"),
      api.get("/placement/students"),
      api.get("/placement/blocked-dates"),
      api.get("/placement/companies/invites"),
    ]);
    setPending(p.data);
    setApprovedCompanies(approved.data);
    setDrives(d.data);
    setAnnouncements(a.data);
    setReport(r.data);
    setStudents(st.data);
    setBlockedDates(b.data);
    setCompanyInvites(inv.data || []);
  };

  useEffect(() => {
    setLoading(true);
    load()
      .catch(() => setMessage("Could not load placement data"))
      .finally(() => setLoading(false));
  }, []);

  const approve = async (companyId) => {
    await api.post(`/placement/companies/${companyId}/approve`);
    setMessage("Company approved");
    if (selectedCompany?.id === companyId) {
      await openCompany(companyId);
    }
    await load();
  };

  const reject = async (companyId, companyName) => {
    const ok = window.confirm(
      `Reject ${companyName || "this company"}?\n\nTheir account will be removed and they cannot register again with the same company name/email domain for 30 days.`
    );
    if (!ok) return;
    try {
      const { data } = await api.post(`/placement/companies/${companyId}/reject`, {
        block_days: 30,
        reason: "Rejected by placement",
      });
      setMessage(data.message || "Company rejected");
      if (selectedCompany?.id === companyId) {
        closeCompany();
      }
      await load();
    } catch (err) {
      setMessage(err.response?.data?.error || "Could not reject company");
    }
  };

  const deleteCompany = async (companyId, companyName) => {
    const ok = window.confirm(
      `Delete ${companyName || "this company"}?\n\nThis removes the company login from the portal. If the company has drives, deletion is blocked.`
    );
    if (!ok) return;
    try {
      const { data } = await api.delete(`/placement/companies/${companyId}`);
      setMessage(data.message || "Company deleted");
      if (selectedCompany?.id === companyId) {
        closeCompany();
      }
      await load();
    } catch (err) {
      setMessage(err.response?.data?.error || "Could not delete company");
    }
  };

  const sendCompanyInvite = async (e) => {
    e.preventDefault();
    setInviteBusy(true);
    setLastInviteLink("");
    try {
      const phone = parsePhone(inviteForm.hr_contact);
      if (!phone.ok) {
        setMessage(phone.error);
        return;
      }
      const { data } = await api.post("/placement/companies/invite", {
        ...inviteForm,
        hr_name: inviteForm.hr_name.trim() || null,
        hr_contact: phone.value,
        website: inviteForm.website.trim() || null,
      });
      const path = data.invite?.invite_path || "";
      const full =
        path && typeof window !== "undefined"
          ? `${window.location.origin}${path}`
          : path;
      setLastInviteLink(full);
      setMessage(data.message || "Invite created");
      setInviteForm({
        company_name: "",
        email: "",
        website: "",
        hr_name: "",
        hr_contact: "",
      });
      await load();
    } catch (err) {
      const existing = err.response?.data?.invite?.invite_path;
      if (existing && typeof window !== "undefined") {
        setLastInviteLink(`${window.location.origin}${existing}`);
      }
      setMessage(err.response?.data?.error || "Could not create invite");
    } finally {
      setInviteBusy(false);
    }
  };

  const copyInviteLink = async () => {
    if (!lastInviteLink) return;
    try {
      await navigator.clipboard.writeText(lastInviteLink);
      setMessage("Invite link copied");
    } catch {
      setMessage("Copy failed — select the link manually");
    }
  };

  const setDriveRound = async (driveId, current_round) => {
    try {
      await api.patch(`/drives/${driveId}`, { current_round });
      setMessage(`Drive round set to ${roundLabel(current_round)}`);
      await load();
    } catch (err) {
      setMessage(err.response?.data?.error || "Could not update drive round");
    }
  };

  const openCompany = async (companyId) => {
    setCompanyLoading(true);
    try {
      const { data } = await api.get(`/placement/companies/${companyId}`);
      setSelectedCompany(data);
    } catch (err) {
      setMessage(err.response?.data?.error || "Could not load company details");
    } finally {
      setCompanyLoading(false);
    }
  };

  const closeCompany = () => setSelectedCompany(null);

  const postAnnouncement = async (e) => {
    e.preventDefault();
    await api.post("/placement/announcements", announcement);
    setAnnouncement({ title: "", body: "" });
    setMessage("Announcement posted");
    await load();
  };

  const clearResumePreview = () => {
    setResumePreviewUrl((prev) => {
      if (prev) window.URL.revokeObjectURL(prev);
      return null;
    });
  };

  const loadResumePreview = async (studentId, hasResume) => {
    clearResumePreview();
    if (!hasResume) return;
    try {
      const response = await api.get(`/students/${studentId}/resume`, {
        responseType: "blob",
      });
      const blob = new Blob([response.data], { type: "application/pdf" });
      const url = window.URL.createObjectURL(blob);
      setResumePreviewUrl((prev) => {
        if (prev) window.URL.revokeObjectURL(prev);
        return url;
      });
    } catch {
      clearResumePreview();
      setDetailError("Could not load resume preview");
    }
  };

  const openStudent = async (studentId) => {
    setDetailError("");
    try {
      const { data } = await api.get(`/placement/students/${studentId}`);
      setSelectedStudent(data);
      setEditForm({
        full_name: data.full_name || "",
        email: data.email || "",
        branch: data.branch || "",
        semester: data.semester ?? "",
        cgpa: data.cgpa ?? "",
        phone: data.phone || "",
      });
      await loadResumePreview(studentId, data.has_resume);
    } catch (err) {
      setMessage(err.response?.data?.error || "Could not load student details");
    }
  };

  const closeStudent = () => {
    clearResumePreview();
    setSelectedStudent(null);
    setEditForm(null);
    setDetailError("");
  };

  const deleteStudent = async () => {
    if (!selectedStudent) return;
    const name = selectedStudent.full_name || "this student";
    const ok = window.confirm(
      `Delete ${name}? This removes their login, applications, and resume. This cannot be undone.`
    );
    if (!ok) return;
    setDeletingStudent(true);
    setDetailError("");
    try {
      await api.delete(`/placement/students/${selectedStudent.id}`);
      setMessage(`Deleted ${name}`);
      closeStudent();
      await load();
    } catch (err) {
      setDetailError(err.response?.data?.error || "Could not delete student");
    } finally {
      setDeletingStudent(false);
    }
  };

  const saveStudent = async (e) => {
    e.preventDefault();
    if (!selectedStudent) return;
    const parsed = parseCgpa(editForm.cgpa);
    if (!parsed.ok) {
      setDetailError(parsed.error);
      return;
    }
    const phone = parsePhone(editForm.phone);
    if (!phone.ok) {
      setDetailError(phone.error);
      return;
    }
    setSavingStudent(true);
    setDetailError("");
    try {
      const { data } = await api.patch(`/placement/students/${selectedStudent.id}`, {
        ...editForm,
        semester: editForm.semester === "" ? null : Number(editForm.semester),
        cgpa: parsed.value,
        phone: phone.value,
      });
      setSelectedStudent(data);
      setEditForm({
        full_name: data.full_name || "",
        email: data.email || "",
        branch: data.branch || "",
        semester: data.semester ?? "",
        cgpa: data.cgpa ?? "",
        phone: data.phone || "",
      });
      setMessage("Student details updated");
      await load();
    } catch (err) {
      setDetailError(err.response?.data?.error || "Could not save student details");
    } finally {
      setSavingStudent(false);
    }
  };

  const minDate = todayISO();

  const scheduleAction = async (
    driveId,
    action,
    { collegeConfirmed = false, driveDate, driveTime } = {}
  ) => {
    try {
      const drive = drives.find((d) => d.id === driveId);
      const nextDate =
        driveDate || scheduleDates[driveId] || drive?.drive_date || undefined;
      const nextTime =
        driveTime !== undefined
          ? driveTime || null
          : scheduleTimes[driveId] !== undefined
            ? scheduleTimes[driveId] || null
            : drive?.drive_time || undefined;
      if (action === "approve" && isPastDate(nextDate)) {
        setMessage(pastDateError("Drive date"));
        return;
      }
      if (action !== "cancel" && nextDate && isPastDate(nextDate)) {
        setMessage(pastDateError("Drive date"));
        return;
      }
      if (action === "approve" && isSunday(nextDate) && !collegeConfirmed) {
        const ok = window.confirm(
          "This drive is on a Sunday.\n\nHave you confirmed with the college that this slot is allowed?\n\nClick OK only if college has approved."
        );
        if (!ok) {
          setMessage("Sunday drive not approved — confirm with college first.");
          return;
        }
        return scheduleAction(driveId, action, {
          collegeConfirmed: true,
          driveDate,
          driveTime,
        });
      }
      const { data } = await api.post(`/drives/${driveId}/schedule`, {
        action,
        college_confirmed: collegeConfirmed || undefined,
        placement_note:
          scheduleNotes[driveId] !== undefined
            ? scheduleNotes[driveId]
            : drive?.placement_note || "",
        drive_date: nextDate,
        drive_time: nextTime,
      });
      setMessage(
        action === "approve"
          ? "Drive scheduled for students"
          : action === "request_reschedule"
            ? "Reschedule requested from company"
            : "Drive cancelled"
      );
      if (data.conflicts?.length) {
        setMessage(
          (action === "approve" ? "Scheduled with warnings: " : "Updated. Warnings: ") +
            data.conflicts.map((c) => c.message).join(" | ")
        );
      }
      await load();
    } catch (err) {
      setMessage(err.response?.data?.error || "Scheduling action failed");
    }
  };

  const addBlockedDate = async (e) => {
    e.preventDefault();
    try {
      await api.post("/placement/blocked-dates", blockForm);
      setBlockForm({ title: "", start_date: "", end_date: "", reason: "" });
      setMessage("Blocked/exam period added");
      await load();
    } catch (err) {
      setMessage(err.response?.data?.error || "Could not add blocked date");
    }
  };

  const removeBlockedDate = async (id) => {
    await api.delete(`/placement/blocked-dates/${id}`);
    setMessage("Blocked period removed");
    await load();
  };

  const s = report.summary;
  const q = studentQuery.trim().toLowerCase();

  const branchKey = (branch) => {
    const trimmed = (branch || "").trim();
    return trimmed ? trimmed.toUpperCase() : "Unassigned";
  };

  const branchGroups = useMemo(() => {
    const map = new Map();
    students.forEach((student) => {
      const key = branchKey(student.branch);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(student);
    });
    return Array.from(map.entries())
      .map(([branch, list]) => ({
        branch,
        count: list.length,
        withResume: list.filter((item) => item.has_resume).length,
      }))
      .sort((a, b) => a.branch.localeCompare(b.branch));
  }, [students]);

  const filteredStudents = students.filter((student) => {
    if (selectedBranch) {
      if (branchKey(student.branch) !== selectedBranch) return false;
    }
    if (!q) return true;
    return [student.full_name, student.email, student.branch]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(q));
  });
  const pendingSchedule = drives.filter((d) =>
    ["proposed", "needs_reschedule"].includes(d.status)
  );
  const driveQ = driveQuery.trim().toLowerCase();
  const filteredDrives = drives.filter((drive) => {
    if (!driveQ) return true;
    return [
      drive.title,
      drive.company_name,
      drive.role,
      drive.status,
      drive.current_round_label,
      drive.eligible_branches,
    ]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(driveQ));
  });
  const companyQ = companyQuery.trim().toLowerCase();
  const filteredPending = pending.filter((c) => {
    if (!companyQ) return true;
    return [c.company_name, c.email, c.website, c.hr_name, c.hr_contact]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(companyQ));
  });
  const filteredApproved = approvedCompanies.filter((c) => {
    if (!companyQ) return true;
    return [c.company_name, c.email, c.website, c.hr_name, c.hr_contact]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(companyQ));
  });

  const markedDriveDates = useMemo(() => {
    const map = {};
    drives.forEach((drive) => {
      if (!drive.drive_date || drive.status === "cancelled") return;
      map[drive.drive_date] = (map[drive.drive_date] || 0) + 1;
    });
    return map;
  }, [drives]);

  const calendarDriveMarks = useMemo(
    () => buildDriveMarks(drives, { skipCancelled: true }),
    [drives]
  );

  const blockedDateMap = useMemo(() => {
    const map = {};
    const pad = (n) => String(n).padStart(2, "0");
    blockedDates.forEach((block) => {
      if (!block.start_date || !block.end_date) return;
      const start = new Date(`${block.start_date}T00:00:00`);
      const end = new Date(`${block.end_date}T00:00:00`);
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        map[iso] = true;
      }
    });
    return map;
  }, [blockedDates]);

  const drivesOnCalendarDay = useMemo(() => {
    if (!calendarDay) return [];
    return drives
      .filter((d) => d.drive_date === calendarDay && d.status !== "cancelled")
      .sort((a, b) => String(a.drive_time || "").localeCompare(String(b.drive_time || "")));
  }, [drives, calendarDay]);

  const blocksOnCalendarDay = useMemo(() => {
    if (!calendarDay) return [];
    return blockedDates.filter(
      (b) => b.start_date <= calendarDay && b.end_date >= calendarDay
    );
  }, [blockedDates, calendarDay]);

  const alternateSlotsFor = (drive) =>
    parseAlternateSlots(drive.alternate_dates).filter((slot) => slot.date);

  const renderConflictDetails = (drive) => {
    const conflicts = drive.conflicts || [];
    if (!conflicts.length) return null;
    const hasHigh = conflicts.some((c) => c.severity === "high");
    const open = openConflictId === drive.id;
    return (
      <div className="sheet-conflict-block">
        <button
          type="button"
          className={hasHigh ? "error sheet-conflict sheet-conflict-btn" : "muted sheet-conflict sheet-conflict-btn"}
          aria-expanded={open}
          onClick={() => setOpenConflictId(open ? null : drive.id)}
        >
          {conflicts.length} conflict{conflicts.length === 1 ? "" : "s"}
        </button>
        {open && (
          <ul className="conflict-list">
            {conflicts.map((conflict, index) => (
              <li
                key={`${drive.id}-conflict-${index}`}
                className={conflict.severity === "high" ? "error" : "warn-note"}
              >
                {conflict.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const renderScheduleActions = (drive) => {
    const alts = alternateSlotsFor(drive);
    return (
      <div className="sheet-actions sheet-actions-row">
        {alts.length ? (
          <>
            <button
              className="btn primary"
              type="button"
              onClick={() =>
                scheduleAction(drive.id, "approve", {
                  driveDate: drive.drive_date,
                  driveTime: drive.drive_time || null,
                })
              }
            >
              Approve original
            </button>
            {alts.map((slot, index) => (
              <button
                key={`${drive.id}-alt-${slot.date}-${slot.time || index}`}
                className="btn primary"
                type="button"
                onClick={() =>
                  scheduleAction(drive.id, "approve", {
                    driveDate: slot.date,
                    driveTime: slot.time || drive.drive_time || null,
                  })
                }
              >
                Approve alternate
                {alts.length > 1 ? ` ${formatAlternateSlot(`${slot.date}${slot.time ? `T${slot.time}` : ""}`)}` : ""}
              </button>
            ))}
          </>
        ) : (
          <button
            className="btn primary"
            type="button"
            onClick={() => scheduleAction(drive.id, "approve")}
          >
            Approve
          </button>
        )}
        <button
          className="btn ghost"
          type="button"
          onClick={() => scheduleAction(drive.id, "request_reschedule")}
        >
          Reschedule
        </button>
        <button
          className="btn ghost"
          type="button"
          onClick={() => scheduleAction(drive.id, "cancel")}
        >
          Cancel
        </button>
      </div>
    );
  };

  const tabs = [
    { id: "reports", label: "Reports" },
    { id: "scheduling", label: "Scheduling", count: pendingSchedule.length },
    { id: "calendar", label: "Calendar" },
    { id: "students", label: "Students", count: students.length },
    {
      id: "companies",
      label: "Companies",
      count: pending.length + approvedCompanies.length,
    },
    { id: "drives", label: "Drives", count: drives.length },
    { id: "announcements", label: "Announcements", count: announcements.length },
  ];

  return (
    <div className="dashboard dash-shell">
      <header className="dash-header">
        <div>
          <h2>Campus operations</h2>
          <p className="muted">
            {s.students} students · {s.companies_pending} companies pending ·{" "}
            {report.by_status.selected} selected
          </p>
        </div>
      </header>

      {message && <div className="toast-banner is-ok">{message}</div>}

      <DashboardTabs tabs={tabs} active={tab} onChange={setTab} />

      {loading ? (
        <section className="tab-panel">
          <LoadingSkeleton rows={5} />
        </section>
      ) : (
      <section className="tab-panel" key={tab}>
        {tab === "scheduling" && (
          <>
            <div className="panel-head">
              <h3>Drive scheduling</h3>
              <p className="muted">Edit slot → Approve / Reschedule / Cancel</p>
            </div>
            <label className="full search-field">
              Search drives
              <input
                value={driveQuery}
                onChange={(e) => setDriveQuery(e.target.value)}
                placeholder="Company, title, round, or status"
              />
            </label>
            <div className="table-wrap sheet-wrap sheet-desktop">
              <table className="report-table sheet-table sheet-compact">
                <thead>
                  <tr>
                    <th className="sheet-sticky-col">Company / Drive</th>
                    <th>Branches</th>
                    <th>Status</th>
                    <th>Round</th>
                    <th>Date</th>
                    <th>Time</th>
                    <th>Note</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDrives.map((drive) => {
                    return (
                      <tr key={drive.id}>
                        <td className="sheet-sticky-col">
                          <strong>{drive.company_name || "—"}</strong>
                          <div className="sheet-sub">
                            {drive.title}
                            {drive.role ? ` · ${drive.role}` : ""}
                            {drive.package_lpa != null ? ` · ${drive.package_lpa} LPA` : ""}
                          </div>
                          {drive.alternate_dates && (
                            <div className="sheet-sub">
                              Alt: {formatAlternateList(drive.alternate_dates)}
                            </div>
                          )}
                          {isSunday(scheduleDates[drive.id] ?? drive.drive_date) && (
                            <div className="warn-note sheet-sub">
                              Sunday — confirm with college before approve
                            </div>
                          )}
                        </td>
                        <td>{drive.eligible_branches || "All"}</td>
                        <td>
                          <StatusPill status={drive.status} />
                          {renderConflictDetails(drive)}
                        </td>
                        <td>
                          <select
                            className="sheet-input"
                            value={drive.current_round || "registration"}
                            onChange={(e) => setDriveRound(drive.id, e.target.value)}
                          >
                            {DRIVE_ROUNDS.map((r) => (
                              <option key={r.key} value={r.key}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            className="sheet-input"
                            type="date"
                            min={minDate}
                            value={scheduleDates[drive.id] ?? drive.drive_date ?? ""}
                            onChange={(e) =>
                              setScheduleDates({
                                ...scheduleDates,
                                [drive.id]: e.target.value,
                              })
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="sheet-input sheet-input-time"
                            type="time"
                            value={scheduleTimes[drive.id] ?? drive.drive_time ?? ""}
                            onChange={(e) =>
                              setScheduleTimes({
                                ...scheduleTimes,
                                [drive.id]: e.target.value,
                              })
                            }
                          />
                          {(scheduleTimes[drive.id] ?? drive.drive_time) ? (
                            <span className="muted field-hint">
                              {formatNiceTime(scheduleTimes[drive.id] ?? drive.drive_time)}
                            </span>
                          ) : null}
                        </td>
                        <td className="sheet-note-cell">
                          <input
                            className="sheet-input sheet-input-wide"
                            value={scheduleNotes[drive.id] ?? drive.placement_note ?? ""}
                            onChange={(e) =>
                              setScheduleNotes({
                                ...scheduleNotes,
                                [drive.id]: e.target.value,
                              })
                            }
                            placeholder="Note…"
                          />
                        </td>
                        <td>{renderScheduleActions(drive)}</td>
                      </tr>
                    );
                  })}
                  {!filteredDrives.length && (
                    <tr>
                      <td colSpan={8} className="muted">
                        {drives.length ? "No matching drives." : "No drives to schedule."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="sheet-mobile-cards">
              {filteredDrives.map((drive) => (
                <article key={`m-${drive.id}`} className="soft-card sheet-mobile-card">
                  <div className="row-card" style={{ padding: 0, border: "none" }}>
                    <div>
                      <strong>{drive.company_name || "Company"}</strong>
                      <p className="muted">{drive.title}</p>
                    </div>
                    <StatusPill status={drive.status} />
                  </div>
                  {drive.alternate_dates && (
                    <p className="muted" style={{ margin: "0.4rem 0 0" }}>
                      Alt: {formatAlternateList(drive.alternate_dates)}
                    </p>
                  )}
                  {renderConflictDetails(drive)}
                  <label className="full" style={{ marginTop: "0.5rem" }}>
                    Round
                    <select
                      value={drive.current_round || "registration"}
                      onChange={(e) => setDriveRound(drive.id, e.target.value)}
                    >
                      {DRIVE_ROUNDS.map((r) => (
                        <option key={r.key} value={r.key}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid-form compact-form" style={{ marginTop: "0.45rem" }}>
                    <label>
                      Date
                      <input
                        type="date"
                        min={minDate}
                        value={scheduleDates[drive.id] ?? drive.drive_date ?? ""}
                        onChange={(e) =>
                          setScheduleDates({ ...scheduleDates, [drive.id]: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Time
                      <input
                        type="time"
                        value={scheduleTimes[drive.id] ?? drive.drive_time ?? ""}
                        onChange={(e) =>
                          setScheduleTimes({ ...scheduleTimes, [drive.id]: e.target.value })
                        }
                      />
                      {(scheduleTimes[drive.id] ?? drive.drive_time) ? (
                        <span className="muted field-hint">
                          {formatNiceTime(scheduleTimes[drive.id] ?? drive.drive_time)}
                        </span>
                      ) : null}
                    </label>
                  </div>
                  <label className="full" style={{ marginTop: "0.45rem" }}>
                    Note
                    <input
                      value={scheduleNotes[drive.id] ?? drive.placement_note ?? ""}
                      onChange={(e) =>
                        setScheduleNotes({ ...scheduleNotes, [drive.id]: e.target.value })
                      }
                      placeholder="Note…"
                    />
                  </label>
                  <div style={{ marginTop: "0.55rem" }}>{renderScheduleActions(drive)}</div>
                </article>
              ))}
              {!filteredDrives.length && (
                <EmptyState
                  title={drives.length ? "No matching drives" : "No drives to schedule"}
                  message={
                    drives.length
                      ? "Try another search term."
                      : "When companies propose drives, they will appear here for approval."
                  }
                  actionLabel={drives.length ? "Clear search" : undefined}
                  onAction={drives.length ? () => setDriveQuery("") : undefined}
                />
              )}
            </div>
          </>
        )}

        {tab === "calendar" && (
          <>
            <div className="panel-head">
              <h3>Drive calendar</h3>
              <p className="muted">Days with drives are marked — tap a day to see the schedule</p>
            </div>
            <div className="calendar-layout">
              <MonthCalendar
                markedDates={markedDriveDates}
                driveMarks={calendarDriveMarks}
                blockedDates={blockedDateMap}
                selectedDate={calendarDay}
                onSelectDate={setCalendarDay}
              />
              <div className="calendar-day-panel">
                <h4>{calendarDay ? `Drives on ${calendarDay}` : "Select a day"}</h4>
                {calendarDay && (
                  <div className="card-list">
                    {blocksOnCalendarDay.map((block) => (
                      <article key={`b-${block.id}`} className="soft-card">
                        <strong>{block.title}</strong>
                        <p className="muted">
                          Exam / blocked
                          {block.reason ? ` · ${block.reason}` : ""}
                        </p>
                      </article>
                    ))}
                    {drivesOnCalendarDay.map((drive) => (
                      <article
                        key={drive.id}
                        className="soft-card cal-drive-card"
                        style={{ "--drive-color": driveColor(drive.id) }}
                      >
                        <strong>
                          <span
                            className="cal-drive-swatch"
                            style={{ background: driveColor(drive.id) }}
                          />
                          {drive.title}
                        </strong>
                        <p className="muted">
                          {drive.company_name} ·{" "}
                          {drive.drive_time ? formatNiceTime(drive.drive_time) : "Time TBA"} ·{" "}
                          {driveStatusLabel(drive.status)}
                        </p>
                        <p className="muted">Branches: {drive.eligible_branches || "All"}</p>
                      </article>
                    ))}
                    {!drivesOnCalendarDay.length && !blocksOnCalendarDay.length && (
                      <p className="muted empty-note">No drives on this date.</p>
                    )}
                  </div>
                )}
                {!calendarDay && (
                  <p className="muted">Marked dates have one or more company drives.</p>
                )}
              </div>
            </div>

            <div className="panel-head" style={{ marginTop: "1.6rem" }}>
              <h3>Exam / blocked periods</h3>
              <p className="muted">Mark windows when drives should not be scheduled</p>
            </div>
            <form className="grid-form surface-form" onSubmit={addBlockedDate}>
              <label>
                Title
                <input
                  value={blockForm.title}
                  onChange={(e) => setBlockForm({ ...blockForm, title: e.target.value })}
                  placeholder="Mid-sem exams"
                  required
                />
              </label>
              <label>
                Reason
                <input
                  value={blockForm.reason}
                  onChange={(e) => setBlockForm({ ...blockForm, reason: e.target.value })}
                  placeholder="CSE/IT midterms"
                />
              </label>
              <label>
                Start date
                <input
                  type="date"
                  value={blockForm.start_date}
                  onChange={(e) => setBlockForm({ ...blockForm, start_date: e.target.value })}
                  required
                />
              </label>
              <label>
                End date
                <input
                  type="date"
                  value={blockForm.end_date}
                  onChange={(e) => setBlockForm({ ...blockForm, end_date: e.target.value })}
                  required
                />
              </label>
              <button className="btn primary" type="submit">
                Add blocked period
              </button>
            </form>
            <div className="card-list" style={{ marginTop: "1rem" }}>
              {blockedDates.map((b) => (
                <article key={b.id} className="soft-card row-card">
                  <div>
                    <strong>{b.title}</strong>
                    <p className="muted">
                      {b.start_date} → {b.end_date}
                      {b.reason ? ` · ${b.reason}` : ""}
                    </p>
                  </div>
                  <button className="btn ghost" onClick={() => removeBlockedDate(b.id)}>
                    Remove
                  </button>
                </article>
              ))}
              {!blockedDates.length && (
                <p className="muted empty-note">No blocked periods yet.</p>
              )}
            </div>
          </>
        )}

        {tab === "reports" && (
          <>
            <div className="panel-head">
              <h3>Placement reports</h3>
              <p className="muted">Live snapshot of portal activity</p>
            </div>
            <div className="stat-grid">
              <article className="stat-card">
                <p className="stat-label">Students</p>
                <p className="stat-value">{s.students}</p>
              </article>
              <article className="stat-card">
                <p className="stat-label">Companies</p>
                <p className="stat-value">{s.companies_approved}</p>
                <p className="muted">{s.companies_pending} pending</p>
              </article>
              <article className="stat-card">
                <p className="stat-label">Active drives</p>
                <p className="stat-value">{s.drives_active}</p>
                <p className="muted">{s.drives_total} total</p>
              </article>
              <article className="stat-card">
                <p className="stat-label">Applications</p>
                <p className="stat-value">{s.applications_total}</p>
              </article>
              <article className="stat-card">
                <p className="stat-label">Selected</p>
                <p className="stat-value">{report.by_status.selected}</p>
              </article>
              <article className="stat-card">
                <p className="stat-label">Selection rate</p>
                <p className="stat-value">{s.selection_rate_percent}%</p>
              </article>
            </div>

            <div className="report-split">
              <div className="soft-card">
                <h4>Applications by status</h4>
                <div className="list compact">
                  {Object.entries(report.by_status).map(([status, count]) => (
                    <article key={status} className="item">
                      <strong style={{ textTransform: "capitalize" }}>{status}</strong>
                      <span>{count}</span>
                    </article>
                  ))}
                </div>
              </div>
              <div className="soft-card">
                <h4>Applications by branch</h4>
                <div className="list compact">
                  {report.by_branch.map((row) => (
                    <article key={row.branch} className="item">
                      <strong>{row.branch}</strong>
                      <span>{row.applications}</span>
                    </article>
                  ))}
                  {!report.by_branch.length && <p className="muted">No applications yet.</p>}
                </div>
              </div>
            </div>

            <h4>Company-wise report</h4>
            <div className="table-wrap">
              <table className="report-table">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th>Drives</th>
                    <th>Applicants</th>
                    <th>Selected</th>
                  </tr>
                </thead>
                <tbody>
                  {report.by_company.map((row) => (
                    <tr key={row.company_id}>
                      <td>{row.company_name}</td>
                      <td>{row.drives}</td>
                      <td>{row.applicants}</td>
                      <td>{row.selected}</td>
                    </tr>
                  ))}
                  {!report.by_company.length && (
                    <tr>
                      <td colSpan={4} className="muted">
                        No companies yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "students" && (
          <>
            <div className="panel-head">
              <div>
                <h3>
                  {selectedBranch
                    ? `${selectedBranch} students`
                    : "Students by branch"}
                </h3>
                <p className="muted">
                  {selectedBranch
                    ? "Tap a student name to preview their resume"
                    : "Choose a branch to browse its students"}
                </p>
              </div>
              {selectedBranch && (
                <button
                  className="btn ghost"
                  type="button"
                  onClick={() => {
                    setSelectedBranch(null);
                    setStudentQuery("");
                  }}
                >
                  All branches
                </button>
              )}
            </div>

            {!selectedBranch ? (
              <div className="branch-grid">
                {branchGroups.map((group) => (
                  <button
                    key={group.branch}
                    type="button"
                    className="branch-tile"
                    onClick={() => {
                      setSelectedBranch(group.branch);
                      setStudentQuery("");
                    }}
                  >
                    <strong>{group.branch}</strong>
                    <span>
                      {group.count} student{group.count === 1 ? "" : "s"}
                    </span>
                    <span className="muted">
                      {group.withResume} resume{group.withResume === 1 ? "" : "s"}
                    </span>
                  </button>
                ))}
                {!branchGroups.length && (
                  <p className="muted empty-note">No registered students found.</p>
                )}
              </div>
            ) : (
              <>
                <label className="full search-field">
                  Search in {selectedBranch}
                  <input
                    value={studentQuery}
                    onChange={(e) => setStudentQuery(e.target.value)}
                    placeholder="Name or email"
                  />
                </label>
                <div className="card-list">
                  {filteredStudents.map((student) => (
                    <article key={student.id} className="soft-card row-card">
                      <button
                        type="button"
                        className="student-name-btn"
                        onClick={() => openStudent(student.id)}
                      >
                        <strong>{student.full_name}</strong>
                        <p className="muted">
                          {student.email} · {student.applications_count} apps
                          {student.has_resume ? " · Resume ready" : " · No resume"}
                        </p>
                      </button>
                      <button
                        className="btn ghost"
                        type="button"
                        onClick={() => openStudent(student.id)}
                      >
                        Preview
                      </button>
                    </article>
                  ))}
                  {!filteredStudents.length && (
                    <p className="muted empty-note">No students in this branch.</p>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {tab === "companies" && (
          <div className="companies-compact">
            <div className="panel-head panel-head-tight">
              <h3>Companies</h3>
              <label className="search-field search-field-inline">
                <span className="sr-only">Search companies</span>
                <input
                  value={companyQuery}
                  onChange={(e) => setCompanyQuery(e.target.value)}
                  placeholder="Search…"
                />
              </label>
            </div>

            <div className="companies-block">
              <div className="invite-top-row">
                <h4 className="section-label section-label-tight">Invite company</h4>
                <button
                  className="btn ghost btn-xs"
                  type="button"
                  onClick={() => setShowInvitePanel((v) => !v)}
                >
                  {showInvitePanel ? "Hide" : "New invite"}
                </button>
              </div>
              {showInvitePanel && (
                <>
                  <p className="muted invite-help">
                    Invite link &rarr; company sets password &rarr; you approve.
                  </p>
                  <form className="login-form invite-compact-form" onSubmit={sendCompanyInvite}>
                    <div className="invite-compact-row">
                      <input
                        value={inviteForm.company_name}
                        onChange={(e) =>
                          setInviteForm({ ...inviteForm, company_name: e.target.value })
                        }
                        required
                        placeholder="Company name"
                      />
                      <input
                        type="email"
                        value={inviteForm.email}
                        onChange={(e) =>
                          setInviteForm({ ...inviteForm, email: e.target.value })
                        }
                        required
                        placeholder="Company email"
                      />
                      <button className="btn primary btn-xs" type="submit" disabled={inviteBusy}>
                        {inviteBusy ? "Creating…" : "Create"}
                      </button>
                    </div>
                    <div className="invite-extra-toggle">
                      <button
                        className="text-link"
                        type="button"
                        onClick={() => setShowInviteMore((v) => !v)}
                      >
                        {showInviteMore ? "Hide extra fields" : "Add optional details"}
                      </button>
                    </div>
                    {showInviteMore && (
                      <div className="form-grid-2 invite-extra-grid">
                        <label>
                          Website
                          <input
                            value={inviteForm.website}
                            onChange={(e) =>
                              setInviteForm({ ...inviteForm, website: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          HR name
                          <input
                            value={inviteForm.hr_name}
                            onChange={(e) =>
                              setInviteForm({ ...inviteForm, hr_name: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          HR mobile
                          <input
                            value={inviteForm.hr_contact}
                            onChange={(e) =>
                              setInviteForm({
                                ...inviteForm,
                                hr_contact: sanitizePhoneInput(e.target.value),
                              })
                            }
                            onKeyDown={phoneKeyDown}
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="10-digit mobile"
                          />
                        </label>
                      </div>
                    )}
                  </form>
                  {lastInviteLink && (
                    <div className="invite-link-row">
                      <span className="muted">Latest link</span>
                      <span className="invite-link-text">{lastInviteLink}</span>
                      <a
                        href={lastInviteLink}
                        target="_blank"
                        rel="noreferrer"
                        title={lastInviteLink}
                      >
                        Open
                      </a>
                      <button className="btn ghost btn-xs" type="button" onClick={copyInviteLink}>
                        Copy
                      </button>
                    </div>
                  )}
                </>
              )}
              {!!companyInvites.filter((i) => i.is_open).length && (
                <>
                  <div className="invite-records-toggle">
                    <button
                      className="text-link"
                      type="button"
                      onClick={() => setShowInviteRecords((v) => !v)}
                    >
                      {showInviteRecords
                        ? "Hide invite records"
                        : `Show invite records (${companyInvites.filter((i) => i.is_open).length})`}
                    </button>
                  </div>
                  {showInviteRecords && (
                    <div className="invite-open-list-wrap">
                      <ul className="invite-open-list">
                        {companyInvites
                          .filter((i) => i.is_open)
                          .slice(0, 5)
                          .map((i) => (
                            <li key={i.id}>
                              <strong>{i.company_name}</strong>
                              <span className="muted">{i.email}</span>
                              <span className="muted">
                                {i.expires_at ? new Date(i.expires_at).toLocaleString() : "—"}
                              </span>
                              {i.invite_path && (
                                <button
                                  className="btn ghost btn-xs"
                                  type="button"
                                  onClick={() => {
                                    const full = `${window.location.origin}${i.invite_path}`;
                                    setLastInviteLink(full);
                                    navigator.clipboard?.writeText(full);
                                    setMessage("Invite link copied");
                                  }}
                                >
                                  Copy
                                </button>
                              )}
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="companies-block">
              <h4 className="section-label section-label-tight">
                Pending ({filteredPending.length}
                {companyQ && pending.length ? `/${pending.length}` : ""})
              </h4>
              <div className="table-wrap sheet-wrap">
                <table className="report-table sheet-table sheet-compact">
                  <thead>
                    <tr>
                      <th>Company</th>
                      <th>Email</th>
                      <th>HR</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPending.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <button
                            type="button"
                            className="student-name-btn"
                            onClick={() => openCompany(c.id)}
                          >
                            <strong>{c.company_name}</strong>
                          </button>
                        </td>
                        <td>{c.email || "—"}</td>
                        <td>
                          {c.hr_name || c.hr_contact
                            ? [c.hr_name, c.hr_contact].filter(Boolean).join(" · ")
                            : "—"}
                        </td>
                        <td className="actions-cell">
                          <button
                            className="btn primary btn-xs"
                            type="button"
                            onClick={() => approve(c.id)}
                          >
                            Approve
                          </button>
                          <button
                            className="btn ghost btn-xs"
                            type="button"
                            onClick={() => reject(c.id, c.company_name)}
                          >
                            Reject
                          </button>
                          <button
                            className="btn danger-btn btn-xs"
                            type="button"
                            onClick={() => deleteCompany(c.id, c.company_name)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                    {!filteredPending.length && (
                      <tr>
                        <td colSpan={4} className="muted">
                          {pending.length ? "No matches." : "None pending."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="companies-block">
              <h4 className="section-label section-label-tight">
                Approved ({filteredApproved.length}
                {companyQ ? `/${approvedCompanies.length}` : ""})
              </h4>
              <div className="table-wrap sheet-wrap">
                <table className="report-table sheet-table sheet-compact">
                  <thead>
                    <tr>
                      <th>Company</th>
                      <th>Email</th>
                      <th>HR</th>
                      <th>Drives</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredApproved.map((c) => (
                      <tr
                        key={c.id}
                        className="click-row"
                        onClick={() => openCompany(c.id)}
                      >
                        <td>
                          <strong>{c.company_name}</strong>
                          {c.website ? (
                            <span className="muted row-sub"> · {c.website}</span>
                          ) : null}
                        </td>
                        <td>{c.email || "—"}</td>
                        <td>
                          {c.hr_name || c.hr_contact
                            ? [c.hr_name, c.hr_contact].filter(Boolean).join(" · ")
                            : "—"}
                        </td>
                        <td>{c.drives_count ?? 0}</td>
                        <td className="actions-cell" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="btn danger-btn btn-xs"
                            type="button"
                            onClick={() => deleteCompany(c.id, c.company_name)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                    {!filteredApproved.length && (
                      <tr>
                        <td colSpan={5} className="muted">
                          {approvedCompanies.length ? "No matches." : "None approved yet."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === "drives" && (
          <>
            <div className="panel-head">
              <h3>All drives</h3>
              <p className="muted">
                Overview sheet — use Scheduling to approve, reschedule, or cancel
              </p>
            </div>
            <label className="full search-field">
              Search drives
              <input
                value={driveQuery}
                onChange={(e) => setDriveQuery(e.target.value)}
                placeholder="Company, title, round, or status"
              />
            </label>
            <div className="table-wrap sheet-wrap">
              <table className="report-table sheet-table">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th>Drive</th>
                    <th>Role</th>
                    <th>Date</th>
                    <th>Time</th>
                    <th>Round</th>
                    <th>Branches</th>
                    <th>Package</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDrives.map((drive) => (
                    <tr key={drive.id}>
                      <td>{drive.company_name || "—"}</td>
                      <td>
                        <strong>{drive.title}</strong>
                      </td>
                      <td>{drive.role || "—"}</td>
                      <td>{drive.drive_date || "TBA"}</td>
                      <td>{drive.drive_time ? formatNiceTime(drive.drive_time) : "—"}</td>
                      <td>
                        <select
                          className="sheet-input"
                          value={drive.current_round || "registration"}
                          onChange={(e) => setDriveRound(drive.id, e.target.value)}
                        >
                          {DRIVE_ROUNDS.map((r) => (
                            <option key={r.key} value={r.key}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>{drive.eligible_branches || "All"}</td>
                      <td>{drive.package_lpa != null ? `${drive.package_lpa} LPA` : "—"}</td>
                      <td>
                        <StatusPill status={drive.status} />
                      </td>
                    </tr>
                  ))}
                  {!filteredDrives.length && (
                    <tr>
                      <td colSpan={9} className="muted">
                        {drives.length ? "No matching drives." : "No drives yet."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "announcements" && (
          <>
            <div className="panel-head">
              <h3>Announcements</h3>
              <p className="muted">Messages visible on student dashboards</p>
            </div>
            <form className="grid-form surface-form" onSubmit={postAnnouncement}>
              <label className="full">
                Title
                <input
                  value={announcement.title}
                  onChange={(e) => setAnnouncement({ ...announcement, title: e.target.value })}
                  required
                />
              </label>
              <label className="full">
                Body
                <textarea
                  value={announcement.body}
                  onChange={(e) => setAnnouncement({ ...announcement, body: e.target.value })}
                  rows={3}
                  required
                />
              </label>
              <button className="btn primary" type="submit">
                Publish
              </button>
            </form>
            <div className="card-list" style={{ marginTop: "1rem" }}>
              {announcements.map((a) => (
                <article key={a.id} className="soft-card">
                  <strong>{a.title}</strong>
                  <p>{a.body}</p>
                </article>
              ))}
              {!announcements.length && (
                <p className="muted empty-note">No announcements posted yet.</p>
              )}
            </div>
          </>
        )}
      </section>
      )}

      {selectedCompany && (
        <div className="modal-backdrop" onClick={closeCompany}>
          <div
            className="modal-panel modal-compact"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Company details"
          >
            <div className="modal-header modal-header-compact">
              <div>
                <h3>{selectedCompany.company_name}</h3>
                <p className="muted compact-meta">
                  <span
                    className={`status-pill status-${
                      selectedCompany.is_approved ? "scheduled" : "proposed"
                    }`}
                  >
                    {selectedCompany.is_approved ? "approved" : "pending"}
                  </span>
                  {selectedCompany.registered_at
                    ? ` · ${selectedCompany.registered_at.slice(0, 10)}`
                    : ""}
                  {` · ${selectedCompany.drives_count ?? 0} drives`}
                </p>
              </div>
              <button className="btn ghost" type="button" onClick={closeCompany}>
                Close
              </button>
            </div>

            {companyLoading ? (
              <p className="muted">Loading…</p>
            ) : (
              <>
                <table className="compact-kv">
                  <tbody>
                    <tr>
                      <th>Email</th>
                      <td>{selectedCompany.email || "—"}</td>
                    </tr>
                    <tr>
                      <th>Website</th>
                      <td>
                        {selectedCompany.website ? (
                          <a
                            href={
                              selectedCompany.website.startsWith("http")
                                ? selectedCompany.website
                                : `https://${selectedCompany.website}`
                            }
                            target="_blank"
                            rel="noreferrer"
                          >
                            {selectedCompany.website}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                    <tr>
                      <th>HR</th>
                      <td>
                        {selectedCompany.hr_name || selectedCompany.hr_contact
                          ? [selectedCompany.hr_name, selectedCompany.hr_contact]
                              .filter(Boolean)
                              .join(" · ")
                          : "—"}
                      </td>
                    </tr>
                    <tr>
                      <th>About</th>
                      <td>{selectedCompany.description || "—"}</td>
                    </tr>
                  </tbody>
                </table>

                <p className="section-label" style={{ marginTop: "0.75rem" }}>
                  Drives
                </p>
                <div className="table-wrap sheet-wrap">
                  <table className="report-table sheet-table sheet-compact">
                    <thead>
                      <tr>
                        <th>Title</th>
                        <th>When</th>
                        <th>Role</th>
                        <th>Pkg</th>
                        <th>Branches</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(selectedCompany.drives || []).map((drive) => (
                        <tr key={drive.id}>
                          <td>{drive.title}</td>
                          <td>{formatDriveWhen(drive)}</td>
                          <td>{drive.role || "—"}</td>
                          <td>{drive.package_lpa != null ? drive.package_lpa : "—"}</td>
                          <td>{drive.eligible_branches || "All"}</td>
                          <td>
                            <span className={`status-pill status-${drive.status}`}>
                              {drive.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {!selectedCompany.drives?.length && (
                        <tr>
                          <td colSpan={6} className="muted">
                            No drives yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {!selectedCompany.is_approved && (
                  <div className="cta-row" style={{ marginTop: "0.75rem" }}>
                    <button
                      className="btn primary"
                      type="button"
                      onClick={() => approve(selectedCompany.id)}
                    >
                      Approve
                    </button>
                    <button
                      className="btn ghost"
                      type="button"
                      onClick={() =>
                        reject(selectedCompany.id, selectedCompany.company_name)
                      }
                    >
                      Reject
                    </button>
                    <button
                      className="btn danger-btn"
                      type="button"
                      onClick={() =>
                        deleteCompany(selectedCompany.id, selectedCompany.company_name)
                      }
                    >
                      Delete
                    </button>
                  </div>
                )}
                {selectedCompany.is_approved && (
                  <div className="cta-row" style={{ marginTop: "0.75rem" }}>
                    <button
                      className="btn danger-btn"
                      type="button"
                      onClick={() =>
                        deleteCompany(selectedCompany.id, selectedCompany.company_name)
                      }
                    >
                      Delete company
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {selectedStudent && editForm && (
        <div className="modal-backdrop" onClick={closeStudent}>
          <div
            className="modal-panel modal-panel-wide"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Student resume preview"
          >
            <div className="modal-header">
              <h3>{selectedStudent.full_name}</h3>
              <button className="btn ghost" type="button" onClick={closeStudent}>
                Close
              </button>
            </div>

            <p className="muted">
              Applications: {selectedStudent.applications_count} · Selected:{" "}
              {selectedStudent.selected_count} · Resume:{" "}
              {selectedStudent.has_resume
                ? selectedStudent.resume_original_name || "Uploaded"
                : "Not uploaded"}
            </p>

            <div className="resume-preview-box">
              {resumePreviewUrl ? (
                <iframe
                  title="Resume preview"
                  src={resumePreviewUrl}
                  className="resume-iframe"
                />
              ) : (
                <p className="muted empty-note">
                  {selectedStudent.has_resume
                    ? "Loading resume preview…"
                    : "No resume uploaded for this student."}
                </p>
              )}
            </div>

            <form className="grid-form" onSubmit={saveStudent}>
              <label>
                Full name
                <input
                  value={editForm.full_name}
                  onChange={(e) => setEditForm({ ...editForm, full_name: e.target.value })}
                  required
                />
              </label>
              <label>
                Email
                <input
                  value={editForm.email}
                  onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                  type="email"
                  required
                />
              </label>
              <label>
                Course / Branch
                <select
                  value={editForm.branch}
                  onChange={(e) => setEditForm({ ...editForm, branch: e.target.value })}
                >
                  <option value="">Select course</option>
                  {COURSES.map((course) => (
                    <option key={course} value={course}>
                      {course}
                    </option>
                  ))}
                  {editForm.branch && !COURSES.includes(editForm.branch) && (
                    <option value={editForm.branch}>{editForm.branch}</option>
                  )}
                </select>
              </label>
              <label>
                Semester
                <select
                  value={editForm.semester}
                  onChange={(e) => setEditForm({ ...editForm, semester: e.target.value })}
                >
                  <option value="">Select semester</option>
                  {SEMESTERS.map((sem) => (
                    <option key={sem} value={sem}>
                      Semester {sem}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                CGPA
                <input
                  value={editForm.cgpa}
                  onChange={(e) =>
                    setEditForm({ ...editForm, cgpa: sanitizeCgpaInput(e.target.value) })
                  }
                  onKeyDown={cgpaKeyDown}
                  type="text"
                  inputMode="decimal"
                />
              </label>
              <label>
                Phone
                <input
                  value={editForm.phone}
                  onChange={(e) =>
                    setEditForm({ ...editForm, phone: sanitizePhoneInput(e.target.value) })
                  }
                  onKeyDown={phoneKeyDown}
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  autoComplete="tel-national"
                />
              </label>

              {detailError && <p className="error full">{detailError}</p>}

              <div className="cta-row full">
                <button
                  className="btn primary"
                  type="submit"
                  disabled={savingStudent || deletingStudent}
                >
                  {savingStudent ? "Saving…" : "Save changes"}
                </button>
                {selectedStudent.has_resume && (
                  <button
                    className="btn ghost"
                    type="button"
                    disabled={deletingStudent}
                    onClick={() =>
                      downloadPdf(
                        `/students/${selectedStudent.id}/resume`,
                        selectedStudent.resume_original_name ||
                          `${selectedStudent.full_name || "student"}_resume.pdf`
                      ).catch(() => setDetailError("Could not download resume"))
                    }
                  >
                    Download resume
                  </button>
                )}
                <button
                  className="btn ghost danger-btn"
                  type="button"
                  disabled={deletingStudent || savingStudent}
                  onClick={deleteStudent}
                >
                  {deletingStudent ? "Deleting…" : "Delete student"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
