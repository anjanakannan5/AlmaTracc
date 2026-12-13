import { useState } from "react";
import { FaEye, FaEyeSlash } from "react-icons/fa";

/** Password input with an accessible eye-icon visibility toggle. */
export default function PasswordInput({ className = "", ...props }) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="password-input-wrap">
      <input
        {...props}
        type={visible ? "text" : "password"}
        className={className}
      />
      <button
        type="button"
        className="password-toggle-btn"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        title={visible ? "Hide password" : "Show password"}
      >
        {visible ? <FaEye aria-hidden="true" /> : <FaEyeSlash aria-hidden="true" />}
      </button>
    </div>
  );
}
