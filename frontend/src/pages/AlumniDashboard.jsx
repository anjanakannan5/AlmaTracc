import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import {
  FaBriefcase,
  FaCamera,
  FaCheckCircle,
  FaExternalLinkAlt,
  FaGraduationCap,
  FaHome,
  FaLinkedin,
  FaTrashAlt,
  FaUpload,
  FaUser,
  FaDatabase,
  FaKey,
  FaLock,
} from "react-icons/fa";
import { apiFetch } from "../api";
import LogoutButton from "../components/LogoutButton";
import BrandLogo from "../components/BrandLogo";
import PasswordInput from "../components/PasswordInput";

const MAX_PROFILE_PICTURE_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;

const defaultProfile = {
  firstName: "",
  lastName: "",
  initial: "",
  rollNumber: "",
  graduationYear: "",
  branch: "",
  jobTitle: "",
  company: "",
  city: "",
  country: "",
  linkedin: "",
  email: "",
  phone: "",
  profilePicture: "",
};

function mapAlumnusToProfile(data) {
  return {
    firstName: data.first_name || "",
    lastName: data.last_name || "",
    initial: data.middle_name || "",
    rollNumber: data.roll_number || "",
    graduationYear: String(data.year_of_passing || ""),
    branch: data.branch || "",
    jobTitle: data.current_role || "",
    company: data.current_company || "",
    city: data.location || "",
    country: "",
    linkedin: data.linkedin_url || "",
    email: data.email || "",
    phone: data.phone || "",
    profilePicture: data.profile_picture || "",
  };
}

export default function AlumniDashboard({ user }) {
  const [profile, setProfile] = useState(defaultProfile);
  const [savedProfile, setSavedProfile] = useState(defaultProfile);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState("");
  const [profileError, setProfileError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoStatus, setPhotoStatus] = useState({ type: "", message: "" });
  const [dragActive, setDragActive] = useState(false);
  const photoInputRef = useRef(null);
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [passwordStatus, setPasswordStatus] = useState({ type: "", message: "" });
  const [passwordLoading, setPasswordLoading] = useState(false);

  useEffect(() => {
    async function loadProfile() {
      try {
        setLoading(true);
        const res = await apiFetch(`/api/alumni/${encodeURIComponent(user.roll_number)}`);
        if (!res.ok) throw new Error("Could not load your profile from the cloud.");
        const data = await res.json();
        const mapped = mapAlumnusToProfile(data);
        setProfile(mapped);
        setSavedProfile(mapped);
        setProfileError("");
      } catch (err) {
        setProfileError(err.message);
      } finally {
        setLoading(false);
      }
    }

    loadProfile();
  }, [user.roll_number]);

  function updateField(event) {
    setProfile({
      ...profile,
      [event.target.name]: event.target.value,
    });
    setSaved(false);
  }

  function handleStartEdit() {
    setProfile(savedProfile);
    setEditing(true);
    setSaved(false);
    setSaveError("");
  }

  function handleCancelEdit() {
    setProfile(savedProfile);
    setEditing(false);
    setSaved(false);
    setSaveError("");
  }

  async function uploadProfilePicture(file) {
    if (!file) return;
    setPhotoStatus({ type: "", message: "" });

    const mime = (file.type || "").toLowerCase();
    const validType = ALLOWED_IMAGE_TYPES.has(mime) || ALLOWED_IMAGE_EXT_RE.test(file.name || "");
    if (!validType) {
      setPhotoStatus({
        type: "error",
        message: "Unsupported file format. Please choose a PNG, JPG, JPEG, or WEBP image.",
      });
      return;
    }

    if (file.size > MAX_PROFILE_PICTURE_BYTES) {
      setPhotoStatus({
        type: "error",
        message: "Image is too large. Maximum allowed size is 2 MB.",
      });
      return;
    }

    setPhotoUploading(true);
    try {
      const formData = new FormData();
      formData.append("avatar", file);
      const res = await apiFetch(
        `/api/alumni/${encodeURIComponent(profile.rollNumber)}/profile-picture`,
        {
          method: "POST",
          body: formData,
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Could not upload profile picture.");
      }

      const nextPicture = data.profile_picture || "";
      setProfile((prev) => ({ ...prev, profilePicture: nextPicture }));
      setSavedProfile((prev) => ({ ...prev, profilePicture: nextPicture }));
      setPhotoStatus({ type: "success", message: data.message || "Profile picture updated." });
    } catch (err) {
      setPhotoStatus({
        type: "error",
        message: err.message || "Could not upload profile picture.",
      });
    } finally {
      setPhotoUploading(false);
      if (photoInputRef.current) photoInputRef.current.value = "";
    }
  }

  async function handleRemoveProfilePicture() {
    setPhotoStatus({ type: "", message: "" });
    setPhotoUploading(true);
    try {
      const res = await apiFetch(
        `/api/alumni/${encodeURIComponent(profile.rollNumber)}/profile-picture`,
        { method: "DELETE" }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Could not remove profile picture.");
      }
      setProfile((prev) => ({ ...prev, profilePicture: "" }));
      setSavedProfile((prev) => ({ ...prev, profilePicture: "" }));
      setPhotoStatus({ type: "success", message: data.message || "Profile picture removed." });
    } catch (err) {
      setPhotoStatus({
        type: "error",
        message: err.message || "Could not remove profile picture.",
      });
    } finally {
      setPhotoUploading(false);
    }
  }

  function handlePhotoFileChange(event) {
    const file = event.target.files?.[0];
    if (file) uploadProfilePicture(file);
  }

  function handlePhotoDrop(event) {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) uploadProfilePicture(file);
  }

  async function handleSave(event) {
    event.preventDefault();
    setSaveStatus("Saving changes...");
    setSaveError("");

    try {
      const res = await apiFetch(`/api/alumni/${encodeURIComponent(profile.rollNumber)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: profile.firstName,
          last_name: profile.lastName,
          email: profile.email,
          phone: profile.phone,
          current_role: profile.jobTitle,
          current_company: profile.company,
          location: profile.city,
          linkedin_url: profile.linkedin,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Could not save your profile to the cloud.");
      }
      const result = await res.json();
      const updatedProfile = result.alumnus ? mapAlumnusToProfile(result.alumnus) : profile;
      setProfile(updatedProfile);
      setSavedProfile(updatedProfile);
      setSaved(true);
      setEditing(false);
      setSaveStatus("Profile successfully updated in the cloud database!");
    } catch (err) {
      setSaved(false);
      setSaveError(err.message || "Could not save your profile to the cloud.");
    }
  }

  async function handlePasswordChange(e) {
    e.preventDefault();
    setPasswordStatus({ type: "", message: "" });

    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      setPasswordStatus({ type: "error", message: "New passwords do not match." });
      return;
    }

    if (passwordForm.newPassword.length < 12) {
      setPasswordStatus({ type: "error", message: "New password must be at least 12 characters long." });
      return;
    }

    setPasswordLoading(true);
    try {
      const res = await apiFetch(`/api/alumni/${encodeURIComponent(profile.rollNumber)}/change-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: passwordForm.currentPassword,
          newPassword: passwordForm.newPassword,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setPasswordStatus({ type: "success", message: data.message });
        setPasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
      } else {
        setPasswordStatus({ type: "error", message: data.error || "Failed to update password." });
      }
    } catch {
      setPasswordStatus({ type: "error", message: "Unable to connect to server. Please try again later." });
    } finally {
      setPasswordLoading(false);
    }
  }

  const fullName = [profile.firstName, profile.lastName, profile.initial]
    .filter(Boolean)
    .join(" ") || profile.rollNumber;

  return (
    <div className="dashboard">
      <aside className="sidebar">
        <Link to="/" className="brand sidebar-brand">
          <BrandLogo />
        </Link>

        <span className="sidebar-label">WORKSPACE</span>
        <nav className="sidebar-nav">
          <a href="#overview" className="sidebar-link active">
            <FaHome /> Overview
          </a>
          <a href="#profile" className="sidebar-link">
            <FaUser /> My Profile
          </a>
          <a href="#professional" className="sidebar-link">
            <FaBriefcase /> Professional Details
          </a>
          <a href="#security" className="sidebar-link">
            <FaKey /> Change Password
          </a>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-user">
            <div className="avatar">
              {profile.profilePicture ? (
                <img src={profile.profilePicture} alt={fullName} className="avatar-image" />
              ) : (
                profile.firstName ? profile.firstName.charAt(0) : "A"
              )}
            </div>
            <div>
              <strong>{fullName}</strong>
              <span>Alumni member · {profile.rollNumber}</span>
            </div>
          </div>
          <LogoutButton />
        </div>
      </aside>

      <main className="dashboard-main" id="overview">
        <header className="dashboard-topbar">
          <div>
            <span className="eyebrow">ALUMNI PORTAL</span>
            <h1>My Dashboard</h1>
          </div>
        </header>

        {profileError && <div className="error-message" role="alert">{profileError}</div>}
        {saveError && <div className="error-message" role="alert">{saveError}</div>}
        {loading && <p className="muted">Loading your profile from the cloud...</p>}
        <section className="welcome-panel">
          <div>
            <span className="eyebrow light-eyebrow">ALUMNI PORTAL</span>
            <h2>Hello, {profile.firstName || profile.rollNumber}.</h2>
          </div>
          <FaGraduationCap className="welcome-icon" />
        </section>

        {saved && (
          <div className="success-message" role="status" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <FaDatabase /> {saveStatus}
          </div>
        )}

        <section className="section-block" id="profile">
          <div className="section-title-row">
            <div>
              <h2>My profile</h2>
            </div>
            <button
              type="button"
              className="button button-outline"
              onClick={editing ? handleCancelEdit : handleStartEdit}
            >
              {editing ? "Cancel editing" : "Edit profile"}
            </button>
          </div>

          <div className="profile-card">
            <div
              className={`profile-heading profile-heading-with-upload${dragActive ? " drag-active" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handlePhotoDrop}
            >
              <div className="profile-avatar-wrap">
                <div className="profile-avatar">
                  {profile.profilePicture ? (
                    <img src={profile.profilePicture} alt={fullName} className="avatar-image" />
                  ) : (
                    profile.firstName ? profile.firstName.charAt(0) : "A"
                  )}
                </div>
                <button
                  type="button"
                  className="avatar-camera-btn"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={photoUploading || !profile.rollNumber}
                  title="Import profile picture from local device"
                  aria-label="Import profile picture from local device"
                >
                  <FaCamera aria-hidden="true" />
                </button>
              </div>
              <div className="profile-heading-info">
                <h3>{fullName}</h3>
                <p>{profile.jobTitle ? `${profile.jobTitle} ${profile.company ? `at ${profile.company}` : ''}` : "Job title not added"}</p>
                <span className="muted">
                  Class of {profile.graduationYear} · {profile.branch}
                </span>
                <div className="profile-photo-controls">
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                    onChange={handlePhotoFileChange}
                    style={{ display: "none" }}
                    aria-label="Upload profile picture"
                  />
                  <button
                    type="button"
                    className="button button-outline button-sm"
                    onClick={() => photoInputRef.current?.click()}
                    disabled={photoUploading || !profile.rollNumber}
                  >
                    <FaUpload aria-hidden="true" />
                    {photoUploading ? "Uploading..." : "Import from local"}
                  </button>
                  {profile.profilePicture && (
                    <button
                      type="button"
                      className="button button-outline button-sm button-danger-outline"
                      onClick={handleRemoveProfilePicture}
                      disabled={photoUploading}
                    >
                      <FaTrashAlt aria-hidden="true" /> Remove photo
                    </button>
                  )}
                  <span className="photo-constraints">
                    Allowed formats: PNG, JPG, JPEG, WEBP · Max size: 2 MB (or drag &amp; drop here)
                  </span>
                </div>
                {photoStatus.message && (
                  <div
                    className={`photo-status-msg ${photoStatus.type}`}
                    role={photoStatus.type === "error" ? "alert" : "status"}
                  >
                    {photoStatus.message}
                  </div>
                )}
              </div>
            </div>

            <form onSubmit={handleSave}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="firstName">First name</label>
                  <input
                    id="firstName"
                    name="firstName"
                    value={profile.firstName}
                    onChange={updateField}
                    disabled={!editing}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="lastName">Last name</label>
                  <input
                    id="lastName"
                    name="lastName"
                    value={profile.lastName}
                    onChange={updateField}
                    disabled={!editing}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="initial">Middle name / Initial</label>
                  <input
                    id="initial"
                    name="initial"
                    value={profile.initial}
                    onChange={updateField}
                    disabled={!editing}
                  />
                </div>
                <div className="field">
                  <label htmlFor="rollNumber">Roll number</label>
                  <input id="rollNumber" value={profile.rollNumber} disabled />
                </div>
                <div className="field">
                  <label htmlFor="graduationYear">Graduation year</label>
                  <input id="graduationYear" value={profile.graduationYear} disabled />
                </div>
                <div className="field">
                  <label htmlFor="email">Email address</label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    value={profile.email}
                    onChange={updateField}
                    disabled={!editing}
                    placeholder="you@example.com"
                  />
                </div>
              </div>

              <div className="form-divider" id="professional">
                <h3>Professional details</h3>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label htmlFor="jobTitle">Current designation</label>
                  <input
                    id="jobTitle"
                    name="jobTitle"
                    value={profile.jobTitle}
                    onChange={updateField}
                    disabled={!editing}
                    placeholder="e.g. Senior Software Engineer / VP"
                  />
                </div>
                <div className="field">
                  <label htmlFor="company">Company</label>
                  <input
                    id="company"
                    name="company"
                    value={profile.company}
                    onChange={updateField}
                    disabled={!editing}
                    placeholder="Your current company"
                  />
                </div>
                <div className="field">
                  <label htmlFor="city">City / Location</label>
                  <input
                    id="city"
                    name="city"
                    value={profile.city}
                    onChange={updateField}
                    disabled={!editing}
                    placeholder="e.g. Bengaluru, India"
                  />
                </div>
                <div className="field">
                  <label htmlFor="country">Country</label>
                  <input
                    id="country"
                    name="country"
                    value={profile.country}
                    onChange={updateField}
                    disabled={!editing}
                  />
                </div>
                <div className="field field-full">
                  <label htmlFor="linkedin">LinkedIn profile URL</label>
                  <div className="input-with-icon">
                    <FaLinkedin />
                    <input
                      id="linkedin"
                      name="linkedin"
                      type="url"
                      value={profile.linkedin}
                      onChange={updateField}
                      disabled={!editing}
                      placeholder="https://www.linkedin.com/in/your-profile"
                    />
                  </div>
                </div>
              </div>

              {editing && (
                <div className="form-actions">
                  <button
                    type="button"
                    className="button button-outline"
                    onClick={handleCancelEdit}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="button button-primary">
                    Save changes to database
                  </button>
                </div>
              )}
            </form>
          </div>
        </section>

        <section className="section-block" id="security">
          <div className="section-title-row">
            <div>
              <h2>Account Security & Password</h2>
            </div>
          </div>

          <div className="profile-card">
            {passwordStatus.message && (
              <div style={{
                padding: "12px 16px",
                borderRadius: "6px",
                marginBottom: "18px",
                fontSize: "13px",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                background: passwordStatus.type === "success" ? "#EAF0E9" : "#FDE8E8",
                color: passwordStatus.type === "success" ? "#426B52" : "#9B1C1C",
                border: `1px solid ${passwordStatus.type === "success" ? "#426B52" : "#F87171"}`
              }}>
                {passwordStatus.type === "success" ? <FaCheckCircle /> : <FaLock />}
                <span>{passwordStatus.message}</span>
              </div>
            )}

            <form onSubmit={handlePasswordChange}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="currentPassword">Current password</label>
                  <PasswordInput
                    id="currentPassword"
                    name="currentPassword"
                    value={passwordForm.currentPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, currentPassword: e.target.value })}
                    placeholder="Enter your current password"
                    required
                  />
                </div>

                <div className="field">
                  <label htmlFor="newPassword">New password</label>
                  <PasswordInput
                    id="newPassword"
                    name="newPassword"
                    value={passwordForm.newPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, newPassword: e.target.value })}
                    placeholder="Enter new password (min. 12 characters)"
                    required
                  />
                </div>

                <div className="field">
                  <label htmlFor="confirmPassword">Confirm new password</label>
                  <PasswordInput
                    id="confirmPassword"
                    name="confirmPassword"
                    value={passwordForm.confirmPassword}
                    onChange={(e) => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })}
                    placeholder="Re-enter new password"
                    required
                  />
                </div>
              </div>

              <div className="form-actions" style={{ marginTop: "20px" }}>
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={passwordLoading}
                >
                  {passwordLoading ? "Updating password..." : "Update Password"}
                </button>
              </div>
            </form>
          </div>
        </section>

        {profile.linkedin && (
          <a
            className="text-link linkedin-link"
            href={profile.linkedin}
            target="_blank"
            rel="noreferrer"
          >
            View LinkedIn profile <FaExternalLinkAlt />
          </a>
        )}
      </main>
    </div>
  );
}
