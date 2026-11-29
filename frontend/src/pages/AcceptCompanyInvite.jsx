import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api";
import { parsePhone, phoneKeyDown, sanitizePhoneInput } from "../utils/phone";

export default function AcceptCompanyInvite() {
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const navigate = useNavigate();

  const [invite, setInvite] = useState(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [hrName, setHrName] = useState("");
  const [hrContact, setHrContact] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!token) {
      setError("Missing invite token");
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data } = await api.get(`/auth/company-invite/${token}`);
        if (cancelled) return;
        setInvite(data);
        setHrName(data.hr_name || "");
        setHrContact(data.hr_contact || "");
      } catch (err) {
        if (!cancelled) {
          setError(err.response?.data?.error || "Invite is invalid or expired");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setMessage("");
    if (password.length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match");
      return;
    }
    const phone = parsePhone(hrContact);
    if (!phone.ok) {
      setError(phone.error);
      return;
    }
    setSubmitting(true);
    try {
      const { data } = await api.post(`/auth/company-invite/${token}/accept`, {
        password,
        confirm_password: confirm,
        hr_name: hrName.trim() || null,
        hr_contact: phone.value,
      });
      setMessage(data.message || "Account created");
      setTimeout(() => navigate("/login"), 1000);
    } catch (err) {
      setError(err.response?.data?.error || "Could not create account");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-stage single">
      <section className="login-panel form-panel">
        <h2>Accept company invite</h2>
        {loading ? (
          <p className="muted">Checking invite…</p>
        ) : invite ? (
          <>
            <p className="muted">
              Placement invited <strong>{invite.company_name}</strong> (
              {invite.email}). Set a password to create your account. Drive posting
              still needs placement approval.
            </p>
            <form onSubmit={onSubmit} className="login-form">
              <label>
                Password
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={6}
                  required
                  autoComplete="new-password"
                />
              </label>
              <label>
                Confirm password
                <input
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  minLength={6}
                  required
                  autoComplete="new-password"
                />
              </label>
              <label>
                HR contact name
                <input value={hrName} onChange={(e) => setHrName(e.target.value)} />
              </label>
              <label>
                HR mobile
                <input
                  value={hrContact}
                  onChange={(e) => setHrContact(sanitizePhoneInput(e.target.value))}
                  onKeyDown={phoneKeyDown}
                  inputMode="numeric"
                  maxLength={10}
                  placeholder="10-digit mobile"
                />
              </label>
              {error && <p className="error">{error}</p>}
              {message && <p className="ok">{message}</p>}
              <button className="btn primary wide" type="submit" disabled={submitting}>
                {submitting ? "Creating…" : "Create account"}
              </button>
            </form>
          </>
        ) : (
          <>
            <p className="error">{error || "Invite unavailable"}</p>
            <p className="muted">
              Ask placement for a new invite, or <Link to="/login">log in</Link> if you
              already have an account.
            </p>
          </>
        )}
      </section>
    </div>
  );
}
