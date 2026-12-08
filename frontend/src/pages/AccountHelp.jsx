
import { Link, useLocation } from "react-router-dom";
import { FaArrowLeft } from "react-icons/fa";
import BrandLogo from "../components/BrandLogo";

export default function AccountHelp() {
  const { pathname } = useLocation();
  const isRecovery = pathname === "/forgot-roll-number";

  return (
    <main className="auth-page">
      <div className="auth-brand">
        <Link to="/" className="brand">
          <BrandLogo />
        </Link>
        <Link to="/login" className="back-link">
          <FaArrowLeft /> Back to sign in
        </Link>
      </div>

      <section className="help-page-content">
        <span className="eyebrow">AMCS ALUMNI NETWORK</span>
        <h1>{isRecovery ? "Find your roll number" : "Register your account"}</h1>

        <p>
          {isRecovery
            ? "Contact the AMCS administrator to look up your roll number."
            : "Contact the AMCS administrator to add or activate your alumni record."}
        </p>

        <Link to="/login" className="button button-primary">
          Return to sign in
        </Link>
      </section>
    </main>
  );
}
