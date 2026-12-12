
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { FaArrowLeft, FaEnvelope } from "react-icons/fa";
import BrandLogo from "../components/BrandLogo";
import { apiFetch } from "../api";

const currentYear = new Date().getFullYear();
const passingYears = Array.from(
  { length: currentYear - 1950 + 6 },
  (_, index) => currentYear + 5 - index
);
const branchOptions = [
  "Data Science",
  "MSc Software Systems",
  "MSc Cyber Security",
  "Software Engineering",
  "Theoretical Computer Science",
];

export default function AccountHelp() {
  const { pathname, search } = useLocation();
  const token = new URLSearchParams(search).get("token") || "";
  const isFindRollNumber = pathname === "/forgot-roll-number";
  const isRecovery = pathname === "/forgot-password";
  const isReset = pathname === "/reset-password";
  const isVerify = pathname === "/register/verify";
  const [form, setForm] = useState({
    rollNumber: "",
    fullName: "",
    email: "",
    yearOfPassing: "",
    branch: "",
    password: "",
    confirmPassword: "",
  });
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);

  function getStatusParts(message) {
    const periodIndex = message.indexOf(".");
    if (periodIndex === -1) return { title: message, description: "" };

    return {
      title: message.slice(0, periodIndex).trim(),
      description: message.slice(periodIndex + 1).trim(),
    };
  }

  function updateField(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setStatus(null);
    setLoading(true);

    try {
      let endpoint = "/api/auth/register";
      let body = {
        rollNumber: form.rollNumber,
        email: form.email,
        password: form.password,
        confirmPassword: form.confirmPassword,
      };
      if (isFindRollNumber) {
        endpoint = "/api/auth/find-roll-number";
        body = {
          fullName: form.fullName,
          email: form.email,
          yearOfPassing: form.yearOfPassing,
          branch: form.branch,
        };
      } else if (isRecovery) {
        endpoint = "/api/auth/recover-roll-number";
        body = { rollNumber: form.rollNumber, email: form.email };
      } else if (isReset) {
        endpoint = "/api/auth/reset-password";
        body = { token, password: form.password, confirmPassword: form.confirmPassword };
      } else if (isVerify) {
        endpoint = "/api/auth/verify-registration";
        body = { token };
      }
      const res = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Unable to complete the request.");
      }
      const statusParts = getStatusParts(data.message || "Request completed successfully.");
      setStatus({
        type: "success",
        ...statusParts,
        link: data.developmentVerificationUrl || data.developmentResetUrl || null,
      });
      if (!isRecovery) setForm((current) => ({ ...current, password: "", confirmPassword: "" }));
    } catch (err) {
      setStatus({
        type: "error",
        message: err.message || "Unable to connect to the authentication service.",
      });
    } finally {
      setLoading(false);
    }
  }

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
        <h1>
          {isFindRollNumber
            ? "Find your roll number"
            : isVerify
            ? "Verify your account"
            : isReset
              ? "Reset password"
              : isRecovery
                ? "Reset your password"
                : "Register your account"}
        </h1>

        <p>
          {isFindRollNumber
            ? "Enter the details linked to your alumni account."
            : isVerify
            ? "Confirm the verification link to activate your account."
            : isReset
              ? "Choose a strong replacement password."
              : isRecovery
                ? "Enter your roll number and the email address you will verify."
                : "Register using your roll number and an email address you control."}
        </p>

        {status && (
          <div className={`help-status ${status.type}`} role="status">
            {status.type === "success" ? (
              <div className="help-status-success-layout">
                <span className="help-status-icon" aria-hidden="true">
                  <FaEnvelope />
                </span>
                <div className="help-status-copy">
                  <strong>{status.title}</strong>
                  {status.description && <span>{status.description}</span>}
                  {status.link && (
                    <a href={status.link} className="small-link">Open development link</a>
                  )}
                </div>
              </div>
            ) : status.message}
          </div>
        )}

        <form className="form-stack help-form" onSubmit={handleSubmit}>
          {isVerify ? (
            <>
              <p>Click verify to complete account activation.</p>
            </>
          ) : isFindRollNumber ? (
            <>
              <label htmlFor="fullName">Full name</label>
              <input
                id="fullName"
                name="fullName"
                value={form.fullName}
                onChange={updateField}
                required
              />

              <label htmlFor="email">Email address</label>
              <input id="email" name="email" type="email" value={form.email} onChange={updateField} required />

              <label htmlFor="yearOfPassing">Year of passing</label>
              <select
                id="yearOfPassing"
                name="yearOfPassing"
                value={form.yearOfPassing}
                onChange={updateField}
                required
              >
                <option value="">Select year</option>
                {passingYears.map((year) => (
                  <option key={year} value={year}>{year}</option>
                ))}
              </select>

              <label htmlFor="branch">Branch</label>
              <select
                id="branch"
                name="branch"
                value={form.branch}
                onChange={updateField}
                required
              >
                <option value="">Select branch</option>
                {branchOptions.map((branch) => (
                  <option key={branch} value={branch}>{branch}</option>
                ))}
              </select>
            </>
          ) : isRecovery ? (
            <>
              <label htmlFor="rollNumber">Roll number</label>
              <input
                id="rollNumber"
                name="rollNumber"
                value={form.rollNumber}
                onChange={updateField}
                required
              />

              <label htmlFor="email">Email address to verify</label>
              <input id="email" name="email" type="email" value={form.email} onChange={updateField} required />
            </>
          ) : isReset ? (
            <>
              <label htmlFor="password">New password</label>
              <input
                id="password"
                name="password"
                type="password"
                value={form.password}
                onChange={updateField}
                minLength="12"
                required
              />

              <label htmlFor="confirmPassword">Confirm new password</label>
              <input
                id="confirmPassword"
                name="confirmPassword"
                type="password"
                value={form.confirmPassword}
                onChange={updateField}
                minLength="12"
                required
              />
            </>
          ) : (
            <>
              <label htmlFor="rollNumber">Roll number</label>
              <input
                id="rollNumber"
                name="rollNumber"
                value={form.rollNumber}
                onChange={updateField}
                placeholder="e.g. 97MW01"
                required
              />

              <label htmlFor="email">Email address to verify</label>
              <input id="email" name="email" type="email" value={form.email} onChange={updateField} required />

              <label htmlFor="password">New password</label>
              <input
                id="password"
                name="password"
                type="password"
                value={form.password}
                onChange={updateField}
                minLength="12"
                required
              />

              <label htmlFor="confirmPassword">Confirm password</label>
              <input
                id="confirmPassword"
                name="confirmPassword"
                type="password"
                value={form.confirmPassword}
                onChange={updateField}
                minLength="12"
                required
              />
            </>
          )}

          <button type="submit" className="button button-primary full-width" disabled={loading}>
            {loading
              ? "Please wait..."
              : isFindRollNumber
                ? "Send roll number"
                : isVerify
                ? "Verify account"
                : isReset
                  ? "Reset password"
                  : isRecovery
                    ? "Send reset link"
                    : "Send verification email"}
          </button>
        </form>

        <Link to="/login" className="button button-outline help-return-link">
          Return to sign in
        </Link>

        {!isRecovery && !isVerify && !isReset && !isFindRollNumber && (
          <p className="help-recovery-link">
            Forgot your roll number?{" "}
            <Link to="/forgot-roll-number" className="small-link">
              Find it
            </Link>
          </p>
        )}
      </section>
    </main>
  );
}
