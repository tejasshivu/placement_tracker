import { Link } from "react-router-dom";

export default function RegisterCompany() {
  return (
    <div className="login-stage">
      <section className="login-panel brand-panel">
        <p className="login-kicker">Ascendia</p>
        <h1>Hire from campus</h1>
        <p>Companies join by placement invite, then wait for approval before posting drives.</p>
      </section>

      <section className="login-panel form-panel">
        <h2>Company registration</h2>
        <p className="muted">
          Open signup is closed. Ask the college placement team to invite your company
          email. You’ll get a link to set a password.
        </p>
        <p className="muted">
          Already invited? Open the link from placement, or{" "}
          <Link to="/login">log in</Link> if your account exists.
        </p>
        <p className="muted">
          <Link to="/">Back home</Link>
        </p>
      </section>
    </div>
  );
}
