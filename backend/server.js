const express = require("express");
const cors = require("cors");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const path = require("path");
const { spawn } = require("child_process");
const { randomBytes, createHash } = require("crypto");
const multer = require("multer");
const nodemailer = require("nodemailer");

require("dotenv").config({ path: path.join(__dirname, ".env") });

const { db, pool, initializeDatabase, hashPassword, verifyPassword, getDatabaseMode } = require("./database");
const newGraduatesRouter = require("./routes/newGraduates");

const app = express();
const frontendOrigin = process.env.FRONTEND_ORIGIN || "http://localhost:5173";
const sessionSecret = process.env.SESSION_SECRET;
const sameSite = process.env.SESSION_COOKIE_SAME_SITE || "lax";

function isAllowedOrigin(origin) {
  if (!origin || origin === frontendOrigin) return true;
  if (process.env.NODE_ENV === "production") return false;

  try {
    const url = new URL(origin);
    return url.protocol === "http:"
      && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

const attemptWindows = new Map();

function isRateLimited(key, limit = 5, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const attempts = (attemptWindows.get(key) || []).filter((timestamp) => now - timestamp < windowMs);
  if (attempts.length >= limit) {
    attemptWindows.set(key, attempts);
    return true;
  }
  attempts.push(now);
  attemptWindows.set(key, attempts);
  return false;
}

function validatePassword(password) {
  if (!password || password.length < 12) {
    return "Password must be at least 12 characters long.";
  }
  if (/\s{2,}/.test(password)) {
    return "Password contains invalid whitespace.";
  }
  return null;
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function normalizeLookupText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ");
}

function createMailTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_FROM) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || "false") === "true",
    auth: process.env.SMTP_USER ? {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    } : undefined,
  });
}

async function sendAccountEmail(to, subject, text, html) {
  const transport = createMailTransport();
  if (!transport) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Email delivery is not configured.");
    }
    console.warn(`[development email] ${to}: ${text}`);
    return false;
  }
  await transport.sendMail({
    from: process.env.SMTP_FROM,
    to,
    subject,
    text,
    html,
  });
  return true;
}

if (process.env.NODE_ENV === "production"
  && (!sessionSecret || !process.env.FRONTEND_ORIGIN || !process.env.ADMIN_PASSWORD
    || !process.env.SMTP_HOST || !process.env.SMTP_FROM)) {
  throw new Error("SESSION_SECRET, FRONTEND_ORIGIN, ADMIN_PASSWORD, SMTP_HOST, and SMTP_FROM must be configured in production.");
}
if (!["lax", "none", "strict"].includes(sameSite)) {
  throw new Error("SESSION_COOKIE_SAME_SITE must be lax, none, or strict.");
}
if (sameSite === "none" && process.env.NODE_ENV !== "production") {
  throw new Error("SameSite=None session cookies require production HTTPS.");
}

if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

const sessionCookie = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite,
  maxAge: 7 * 24 * 60 * 60 * 1000,
  path: "/",
};

app.use(cors({
  origin(origin, callback) {
    callback(null, isAllowedOrigin(origin));
  },
  credentials: true,
}));
app.use(express.json());
app.use((req, res, next) => {
  if (!isAllowedOrigin(req.get("origin"))) {
    return res.status(403).json({ error: "Request origin is not allowed." });
  }
  next();
});
const postgresSessionStore = new PgSession({
  pool,
  tableName: "user_sessions",
  createTableIfMissing: false,
});
const memorySessionStore = new session.MemoryStore();

class HybridSessionStore extends session.Store {
  get(sid, callback) {
    (getDatabaseMode() === "sqlite" ? memorySessionStore : postgresSessionStore).get(sid, callback);
  }
  set(sid, sessionData, callback) {
    (getDatabaseMode() === "sqlite" ? memorySessionStore : postgresSessionStore).set(sid, sessionData, callback);
  }
  destroy(sid, callback) {
    (getDatabaseMode() === "sqlite" ? memorySessionStore : postgresSessionStore).destroy(sid, callback);
  }
  touch(sid, sessionData, callback) {
    const store = getDatabaseMode() === "sqlite" ? memorySessionStore : postgresSessionStore;
    if (store.touch) return store.touch(sid, sessionData, callback);
    callback();
  }
  all(callback) {
    const store = getDatabaseMode() === "sqlite" ? memorySessionStore : postgresSessionStore;
    if (store.all) return store.all(callback);
    callback(null, []);
  }
  clear(callback) {
    const store = getDatabaseMode() === "sqlite" ? memorySessionStore : postgresSessionStore;
    if (store.clear) return store.clear(callback);
    callback();
  }
  length(callback) {
    const store = getDatabaseMode() === "sqlite" ? memorySessionStore : postgresSessionStore;
    if (store.length) return store.length(callback);
    callback(null, 0);
  }
}

app.use(session({
  name: "almatracc.sid",
  secret: sessionSecret || "development-only-session-secret",
  store: new HybridSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: sessionCookie,
}));
const MAX_PROFILE_PICTURE_BYTES = 2 * 1024 * 1024;
const ALLOWED_PROFILE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

function detectProfileImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (
    buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.subarray(0, 4).toString("ascii") === "RIFF"
    && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}

const profilePictureUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PROFILE_PICTURE_BYTES },
  fileFilter(req, file, callback) {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const mimeOk = ALLOWED_PROFILE_IMAGE_MIMES.has((file.mimetype || "").toLowerCase());
    const extOk = [".png", ".jpg", ".jpeg", ".webp"].includes(ext);
    if (mimeOk || extOk) {
      callback(null, true);
      return;
    }
    callback(new Error("Only PNG, JPG, JPEG, and WEBP image files are allowed."));
  },
});

app.get("/api/auth/csrf", async (req, res, next) => {
  try {
    if (!req.session.csrfToken) {
      req.session.csrfToken = randomBytes(32).toString("hex");
      await saveSession(req);
    }
    res.json({ csrfToken: req.session.csrfToken });
  } catch (err) {
    next(err);
  }
});
app.use((req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  if (req.path.startsWith("/api/auth/csrf")) return next();
  if (req.headers["x-csrf-token"] !== req.session.csrfToken) {
    return res.status(403).json({ success: false, error: "Invalid request token." });
  }
  next();
});
app.use("/api/admin/new-graduates", newGraduatesRouter);

function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ error: "Please sign in to continue." });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (req.session.user?.role !== "admin") {
    return res.status(req.session.user ? 403 : 401).json({ error: "Administrator access is required." });
  }
  next();
}

function requireAlumnus(req, res, next) {
  if (req.session.user?.role !== "alumni") {
    return res.status(req.session.user ? 403 : 401).json({ error: "Alumni access is required." });
  }
  if (req.params.rollNumber
    && req.session.user.roll_number.toUpperCase() !== req.params.rollNumber.trim().toUpperCase()) {
    return res.status(403).json({ error: "You can only access your own alumni account." });
  }
  next();
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

// 1. Health check
app.get("/api/health", async (req, res) => {
  if (getDatabaseMode() !== "postgres") {
    return res.status(503).json({
      status: "error",
      database: getDatabaseMode(),
      message: "PostgreSQL is unavailable.",
    });
  }

  try {
    const { total } = await db.prepare("SELECT COUNT(*)::int AS total FROM alumni").get();
    res.json({ status: "ok", alumni: total, database: "postgres" });
  } catch (err) {
    console.error("Health check could not reach PostgreSQL:", err);
    res.status(503).json({ status: "error", database: "postgres", message: "Database unavailable." });
  }
});

// 2. High-level dashboard statistics
app.get("/api/stats", async (req, res) => {
  try {
    const { total } = await db.prepare("SELECT COUNT(*)::int AS total FROM alumni").get();
    const { batches } = await db.prepare(
      "SELECT COUNT(DISTINCT year_of_passing)::int AS batches FROM alumni WHERE year_of_passing IS NOT NULL"
    ).get();
    const { withCompany } = await db.prepare(
      `SELECT COUNT(*)::int AS "withCompany" FROM alumni WHERE current_company IS NOT NULL AND TRIM(current_company) != '' AND current_company != 'Not provided'`
    ).get();
    const { registered } = await db.prepare(
      "SELECT COUNT(*)::int AS registered FROM alumni WHERE (email IS NOT NULL AND TRIM(email) != '') OR data_source = 'self_edit'"
    ).get();

    const statusBreakdown = await db.prepare(
      'SELECT linkedin_status AS status, COUNT(*)::int AS "count" FROM alumni GROUP BY linkedin_status'
    ).all();

    const yearRows = await db.prepare(
      "SELECT DISTINCT year_of_passing FROM alumni WHERE year_of_passing IS NOT NULL ORDER BY year_of_passing DESC"
    ).all();
    const years = yearRows.map((r) => String(r.year_of_passing));

    const companyRows = await db.prepare(
      "SELECT DISTINCT current_company FROM alumni WHERE current_company IS NOT NULL AND TRIM(current_company) != '' ORDER BY current_company"
    ).all();
    const companies = companyRows.map((r) => r.current_company);

    res.json({
      total,
      batches,
      withCompany,
      missingCompany: Math.max(0, total - withCompany),
      registered,
      statusBreakdown,
      years,
      companies,
    });
  } catch (err) {
    console.error("Error in /api/stats:", err);
    res.status(500).json({ error: err.message });
  }
});

// 3. List / search alumni with filters
app.get("/api/alumni", requireAdmin, async (req, res) => {
  try {
    const { q = "", year, company, status, limit = 100, offset = 0 } = req.query;
    const queryTerm = q.trim();

    let sql = `
      SELECT id, roll_number, first_name, middle_name, last_name, gender,
             year_of_joining, year_of_passing, branch, email, phone,
             linkedin_url, linkedin_status, "current_role", current_company,
             location, data_source, last_enriched_at, updated_at
      FROM alumni
      WHERE 1=1
    `;
    const params = [];

    if (queryTerm) {
      const like = `%${queryTerm}%`;
      sql += ` AND (
        first_name ILIKE ? OR
        middle_name ILIKE ? OR
        last_name ILIKE ? OR
        roll_number ILIKE ? OR
        current_company ILIKE ? OR
        "current_role" ILIKE ? OR
        location ILIKE ?
      )`;
      params.push(like, like, like, like, like, like, like);
    }

    if (year && year !== "all") {
      sql += " AND year_of_passing = ?";
      params.push(Number(year));
    }

    if (company && company !== "all") {
      if (company === "Not provided") {
        sql += " AND (current_company IS NULL OR TRIM(current_company) = '' OR current_company = 'Not provided')";
      } else {
        sql += " AND current_company = ?";
        params.push(company);
      }
    }

    if (status && status !== "all") {
      sql += " AND linkedin_status = ?";
      params.push(status);
    }

    sql += " ORDER BY roll_number ASC";

    const parsedLimit = limit === "all" ? 2000 : Math.min(Math.max(Number(limit) || 50, 1), 2000);
    sql += " LIMIT ? OFFSET ?";
    params.push(parsedLimit, Math.max(Number(offset) || 0, 0));

    const rows = await db.prepare(sql).all(...params);
    res.json(rows);
  } catch (err) {
    console.error("Error in /api/alumni:", err);
    res.status(500).json({ error: err.message });
  }
});

// 4. Get single alumnus by roll number
app.get("/api/alumni/:rollNumber", async (req, res) => {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: "Please sign in to continue." });
    }
    if (req.session.user.role !== "admin"
      && (req.session.user.role !== "alumni"
        || req.session.user.roll_number.toUpperCase() !== req.params.rollNumber.trim().toUpperCase())) {
      return res.status(403).json({ error: "You can only access your own alumni account." });
    }

    const alumnus = await db.prepare(
      `SELECT id, roll_number, first_name, middle_name, last_name, gender,
              year_of_joining, year_of_passing, branch, email, phone, linkedin_url,
              linkedin_status, "current_role", current_company, location, data_source,
              profile_picture, last_enriched_at, updated_at
       FROM alumni WHERE UPPER(roll_number) = UPPER(?)`
    ).get(req.params.rollNumber);

    if (!alumnus) {
      return res.status(404).json({ error: "Alumnus not found" });
    }

    const history = await db.prepare(
      "SELECT * FROM alumni_career_history WHERE alumni_id = ? ORDER BY fetched_at DESC"
    ).all(alumnus.id);

    res.json({ ...alumnus, career_history: history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Update alumnus profile
app.put("/api/alumni/:rollNumber", requireAlumnus, async (req, res) => {
  try {
    const roll = req.params.rollNumber.trim().toUpperCase();
    const existing = await db.prepare("SELECT * FROM alumni WHERE UPPER(roll_number) = ?").get(roll);
    if (!existing) {
      return res.status(404).json({ error: "Alumnus not found" });
    }

    const {
      first_name,
      last_name,
      email,
      phone,
      current_role,
      current_company,
      location,
      linkedin_url,
    } = req.body;

    const newFirstName = first_name !== undefined ? first_name : existing.first_name;
    const newLastName = last_name !== undefined ? last_name : existing.last_name;
    const newEmail = email !== undefined ? email : existing.email;
    const newPhone = phone !== undefined ? phone : existing.phone;
    const newRole = current_role !== undefined ? current_role : existing.current_role;
    const newCompany = current_company !== undefined ? current_company : existing.current_company;
    const newLocation = location !== undefined ? location : existing.location;
    const newLinkedinUrl = linkedin_url !== undefined ? linkedin_url : existing.linkedin_url;

    let newStatus = existing.linkedin_status;
    if (newLinkedinUrl && newLinkedinUrl !== existing.linkedin_url) {
      newStatus = "pending";
    }

    await db.prepare(`
      UPDATE alumni
      SET first_name = ?,
          last_name = ?,
          email = ?,
          phone = ?,
          "current_role" = ?,
          current_company = ?,
          location = ?,
          linkedin_url = ?,
          linkedin_status = ?,
          data_source = 'self_edit',
          updated_at = CURRENT_TIMESTAMP
      WHERE UPPER(roll_number) = ?
    `).run(
      newFirstName,
      newLastName,
      newEmail,
      newPhone,
      newRole,
      newCompany,
      newLocation,
      newLinkedinUrl,
      newStatus,
      roll
    );

    const updated = await db.prepare(
      `SELECT id, roll_number, first_name, middle_name, last_name, gender,
              year_of_joining, year_of_passing, branch, email, phone, linkedin_url,
              linkedin_status, "current_role", current_company, location, data_source,
              profile_picture, last_enriched_at, updated_at
       FROM alumni WHERE UPPER(roll_number) = ?`
    ).get(roll);
    res.json({ message: "Profile updated successfully", alumnus: updated });
  } catch (err) {
    console.error("Error updating profile:", err);
    res.status(500).json({ error: err.message });
  }
});

// 5b. Upload or remove alumnus profile picture
app.post("/api/alumni/:rollNumber/profile-picture", requireAlumnus, (req, res) => {
  profilePictureUpload.single("avatar")(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({ success: false, error: "Profile picture must be 2 MB or smaller." });
      }
      return res.status(400).json({ success: false, error: uploadErr.message || "Invalid image upload." });
    }

    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, error: "Select a PNG, JPG, JPEG, or WEBP image file to upload." });
    }

    const detectedMime = detectProfileImageMime(req.file.buffer);
    if (!detectedMime) {
      return res.status(400).json({
        success: false,
        error: "Unsupported image file. Please upload a valid PNG, JPG, JPEG, or WEBP image.",
      });
    }

    try {
      const roll = req.params.rollNumber.trim().toUpperCase();
      const dataUrl = `data:${detectedMime};base64,${req.file.buffer.toString("base64")}`;
      const result = await db.prepare(`
        UPDATE alumni
        SET profile_picture = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE UPPER(roll_number) = ?
      `).run(dataUrl, roll);

      if (result.rowCount === 0) {
        return res.status(404).json({ success: false, error: "Alumnus not found." });
      }

      res.json({
        success: true,
        message: "Profile picture updated successfully.",
        profile_picture: dataUrl,
      });
    } catch (err) {
      console.error("Error saving profile picture:", err);
      res.status(500).json({ success: false, error: "Could not save profile picture." });
    }
  });
});

app.delete("/api/alumni/:rollNumber/profile-picture", requireAlumnus, async (req, res) => {
  try {
    const roll = req.params.rollNumber.trim().toUpperCase();
    const result = await db.prepare(`
      UPDATE alumni
      SET profile_picture = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE UPPER(roll_number) = ?
    `).run(roll);

    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, error: "Alumnus not found." });
    }

    res.json({
      success: true,
      message: "Profile picture removed.",
      profile_picture: null,
    });
  } catch (err) {
    console.error("Error removing profile picture:", err);
    res.status(500).json({ success: false, error: "Could not remove profile picture." });
  }
});

async function verifyAlumniPassword(alumnus, enteredPassword) {
  const storedPassword = (alumnus.password || "").trim();
  if (!storedPassword) {
    return {
      valid: false,
      needsHashUpgrade: false,
    };
  }

  if (storedPassword.startsWith("scrypt$")) {
    return {
      valid: await verifyPassword(enteredPassword, storedPassword),
      needsHashUpgrade: false,
    };
  }

  // Support legacy plaintext passwords and flag them for scrypt migration on login.
  return {
    valid: enteredPassword === storedPassword,
    needsHashUpgrade: true,
  };
}

// Alumni account registration
app.post("/api/auth/register", async (req, res) => {
  try {
    const rollNumber = (req.body.rollNumber || "").trim().toUpperCase();
    const email = (req.body.email || "").trim().toLowerCase();
    const password = (req.body.password || "").trim();
    const confirmPassword = (req.body.confirmPassword || "").trim();

    if (!rollNumber || !email || !password || !confirmPassword) {
      return res.status(400).json({ success: false, error: "All registration fields are required." });
    }
    const passwordError = validatePassword(password);
    if (passwordError) {
      return res.status(400).json({ success: false, error: passwordError });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, error: "Passwords do not match." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: "Enter a valid email address." });
    }

    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    if (isRateLimited(`register:${clientIp}:${rollNumber}`, 5, 60 * 60 * 1000)) {
      return res.status(429).json({ success: false, error: "Too many registration attempts. Try again later." });
    }

    const alumnus = await db.prepare(
      "SELECT * FROM alumni WHERE UPPER(roll_number) = ?"
    ).get(rollNumber);

    if (!alumnus) {
      return res.status(201).json({
        success: true,
        message: "If this roll number is eligible, a verification email will be sent.",
      });
    }
    if ((alumnus.password || "").trim()) {
      return res.status(201).json({
        success: true,
        message: "If this roll number is eligible, a verification email will be sent.",
      });
    }

    const token = randomBytes(32).toString("hex");
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const passwordHash = await hashPassword(password);

    await db.prepare(`
      INSERT INTO account_verification_tokens
        (roll_number, email, password_hash, token_hash, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(rollNumber, email, passwordHash, tokenHash, expiresAt);

    const verifyUrl = `${frontendOrigin.replace(/\/$/, "")}/register/verify?token=${encodeURIComponent(token)}`;
    const emailSent = await sendAccountEmail(
      email,
      "Verify your AlmaTracc account",
      `Open this link within 30 minutes to finish registering: ${verifyUrl}`,
      `<p>Open this link within 30 minutes to finish registering:</p><p><a href="${verifyUrl}">${verifyUrl}</a></p>`
    );

    res.status(201).json({
      success: true,
      message: "Verification email sent. Open the link sent to your inbox to finish registration.",
      ...(!emailSent ? { developmentVerificationUrl: verifyUrl } : {}),
    });
  } catch (err) {
    console.error("Error in /api/auth/register:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/auth/verify-registration", async (req, res) => {
  try {
    const token = String(req.body.token || "").trim();
    if (!token) {
      return res.status(400).json({ success: false, error: "Verification token is required." });
    }

    const record = await db.prepare(`
      SELECT roll_number, email, password_hash, expires_at, consumed_at
      FROM account_verification_tokens
      WHERE token_hash = ?
    `).get(hashToken(token));

    if (!record || record.consumed_at) {
      return res.status(400).json({ success: false, error: "This verification link is invalid or has already been used." });
    }
    if (new Date(record.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ success: false, error: "This verification link has expired." });
    }

    const result = await db.prepare(`
      UPDATE alumni
      SET email = ?,
          password = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE UPPER(roll_number) = ?
        AND (password IS NULL OR TRIM(password) = '')
    `).run(record.email, record.password_hash, record.roll_number);

    if (result.rowCount !== 1) {
      return res.status(409).json({ success: false, error: "This alumni account was already registered." });
    }

    await db.prepare(`
      UPDATE account_verification_tokens
      SET consumed_at = CURRENT_TIMESTAMP
      WHERE token_hash = ?
    `).run(hashToken(token));

    res.json({ success: true, message: "Email verified and account registered. You can now sign in." });
  } catch (err) {
    console.error("Error verifying registration:", err);
    res.status(500).json({ success: false, error: "Could not verify the account." });
  }
});

// Password recovery
app.post("/api/auth/recover-roll-number", async (req, res) => {
  try {
    const rollNumber = (req.body.rollNumber || "").trim().toUpperCase();
    const email = (req.body.email || "").trim().toLowerCase();
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    if (isRateLimited(`recover:${clientIp}:${rollNumber}`, 5, 60 * 60 * 1000)) {
      return res.status(429).json({ success: false, error: "Too many recovery attempts. Try again later." });
    }

    if (rollNumber && email) {
      const alumnus = await db.prepare(
        "SELECT roll_number, email, password FROM alumni WHERE UPPER(roll_number) = ?"
      ).get(rollNumber);
      if (alumnus?.email
        && alumnus.email.trim().toLowerCase() === email
        && (alumnus.password || "").trim()) {
        const token = randomBytes(32).toString("hex");
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
        await db.prepare(`
          INSERT INTO account_reset_tokens (roll_number, token_hash, expires_at)
          VALUES (?, ?, ?)
        `).run(rollNumber, hashToken(token), expiresAt);
        const resetUrl = `${frontendOrigin.replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
        const emailSent = await sendAccountEmail(
          email,
          "Reset your AlmaTracc password",
          `Open this link within 30 minutes to reset your password: ${resetUrl}`,
          `<p>Open this link within 30 minutes to reset your password:</p><p><a href="${resetUrl}">${resetUrl}</a></p>`
        );
        if (!emailSent) {
          return res.json({
            success: true,
            message: "If the account details are valid, a password-reset link will be sent.",
            developmentResetUrl: resetUrl,
          });
        }
      }
    }

    res.json({
      success: true,
      message: "If the account details are valid, a password-reset link will be sent.",
    });
  } catch (err) {
    console.error("Error in /api/auth/recover-roll-number:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Find a forgotten roll number
app.post("/api/auth/find-roll-number", async (req, res) => {
  try {
    const fullName = (req.body.fullName || "").trim();
    const email = (req.body.email || "").trim().toLowerCase();
    const yearOfPassing = Number(req.body.yearOfPassing);
    const branch = (req.body.branch || "").trim();
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    if (isRateLimited(`find-roll:${clientIp}:${email}`, 5, 60 * 60 * 1000)) {
      return res.status(429).json({ success: false, error: "Too many recovery attempts. Try again later." });
    }

    if (fullName && email && yearOfPassing && branch) {
      const alumni = await db.prepare(
        `SELECT roll_number, first_name, middle_name, last_name,
                year_of_passing, branch, password
         FROM alumni
         WHERE year_of_passing = ?
           AND LOWER(TRIM(branch)) = LOWER(?)
           AND (password IS NULL OR TRIM(password) = '')`
      ).all(yearOfPassing, branch);
      const alumnus = alumni.find((candidate) => {
        const candidateName = [
          candidate.first_name,
          candidate.middle_name,
          candidate.last_name,
        ].filter(Boolean).join(" ");
        return normalizeLookupText(candidateName) === normalizeLookupText(fullName);
      });
      const alumniFullName = [
        alumnus?.first_name,
        alumnus?.middle_name,
        alumnus?.last_name,
      ].filter(Boolean).join(" ");
      if (alumnus && normalizeLookupText(alumniFullName) === normalizeLookupText(fullName)) {
        await sendAccountEmail(
          email,
          "Your AlmaTracc roll number",
          `Your AlmaTracc roll number is ${alumnus.roll_number}.`,
          `<p>Your AlmaTracc roll number is <strong>${alumnus.roll_number}</strong>.</p>`
        );
      }
    }

    res.json({
      success: true,
      message: "If an account exists for this email, your roll number will be sent.",
    });
  } catch (err) {
    console.error("Error in /api/auth/find-roll-number:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/auth/reset-password", async (req, res) => {
  try {
    const token = String(req.body.token || "").trim();
    const password = String(req.body.password || "").trim();
    const confirmPassword = String(req.body.confirmPassword || "").trim();
    const passwordError = validatePassword(password);
    if (passwordError) return res.status(400).json({ success: false, error: passwordError });
    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, error: "Passwords do not match." });
    }
    if (!token) return res.status(400).json({ success: false, error: "Reset token is required." });

    const record = await db.prepare(`
      SELECT roll_number, expires_at, consumed_at
      FROM account_reset_tokens
      WHERE token_hash = ?
    `).get(hashToken(token));
    if (!record || record.consumed_at) {
      return res.status(400).json({ success: false, error: "This reset link is invalid or has already been used." });
    }
    if (new Date(record.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ success: false, error: "This reset link has expired." });
    }

    const passwordHash = await hashPassword(password);
    const result = await db.prepare(`
      UPDATE alumni
      SET password = ?, updated_at = CURRENT_TIMESTAMP
      WHERE UPPER(roll_number) = ?
    `).run(passwordHash, record.roll_number);
    if (result.rowCount !== 1) {
      return res.status(404).json({ success: false, error: "Alumni account not found." });
    }

    await db.prepare(`
      UPDATE account_reset_tokens
      SET consumed_at = CURRENT_TIMESTAMP
      WHERE token_hash = ?
    `).run(hashToken(token));

    res.json({ success: true, message: "Password reset successfully. You can now sign in." });
  } catch (err) {
    console.error("Error resetting password:", err);
    res.status(500).json({ success: false, error: "Could not reset the password." });
  }
});

// 6. Authentication endpoint
app.post("/api/auth/login", async (req, res) => {
  try {
    const { role, identifier, password } = req.body;
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const accountKey = `${role || "unknown"}:${String(identifier || "").trim().toLowerCase()}`;
    if (isRateLimited(`login-ip:${clientIp}`, 20, 15 * 60 * 1000)
      || isRateLimited(`login-account:${accountKey}`, 5, 15 * 60 * 1000)) {
      return res.status(429).json({ success: false, error: "Too many sign-in attempts. Try again later." });
    }

    if (role === "admin") {
      const username = (identifier || "").trim();
      const adminPass = (password || "").trim();

      if (!username) {
        return res.status(400).json({ success: false, error: "Admin username is required." });
      }
      if (!adminPass) {
        return res.status(400).json({ success: false, error: "Admin password is required." });
      }
      const admin = await db.prepare(
        "SELECT username, password_hash FROM admin_users WHERE LOWER(username) = LOWER(?)"
      ).get(username);
      if (!admin || !(await verifyPassword(adminPass, admin.password_hash))) {
        return res.status(401).json({ success: false, error: "Invalid admin password." });
      }
      await regenerateSession(req);
      req.session.csrfToken = randomBytes(32).toString("hex");
      req.session.user = { role: "admin", name: "System Administrator", username: admin.username };
      await saveSession(req);
      return res.json({
        success: true,
        role: "admin",
        user: req.session.user,
        csrfToken: req.session.csrfToken,
      });
    }

    // Alumni authentication: search by roll number
    const term = (identifier || "").trim().toUpperCase();
    if (!term) {
      return res.status(400).json({ success: false, error: "Roll number is required." });
    }

    if (!password || !password.trim()) {
      return res.status(400).json({ success: false, error: "Password is required." });
    }

    const alumnus = await db.prepare(
      "SELECT * FROM alumni WHERE UPPER(roll_number) = ?"
    ).get(term);

    if (!alumnus) {
      return res.status(401).json({
        success: false,
        error: "Invalid roll number or password.",
      });
    }

    // Password validation:
    // If alumnus has a custom saved password, verify its scrypt hash (or upgrade legacy plaintext).
    // Otherwise, default password is their roll_number (case-insensitive for convenience).
    const enteredPassword = password.trim();
    const { valid: isValidPassword, needsHashUpgrade } = await verifyAlumniPassword(alumnus, enteredPassword);

    if (!isValidPassword) {
      return res.status(401).json({
        success: false,
        error: "Incorrect password.",
      });
    }

    if (needsHashUpgrade) {
      const passwordHash = await hashPassword(enteredPassword);
      await db.prepare(`
        UPDATE alumni
        SET password = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE UPPER(roll_number) = ?
      `).run(passwordHash, alumnus.roll_number.trim().toUpperCase());
    }

    await regenerateSession(req);
    req.session.csrfToken = randomBytes(32).toString("hex");
    req.session.user = {
      role: "alumni",
      roll_number: alumnus.roll_number,
      first_name: alumnus.first_name,
      middle_name: alumnus.middle_name,
      last_name: alumnus.last_name,
    };
    await saveSession(req);

    res.json({
      success: true,
      role: "alumni",
      user: req.session.user,
      csrfToken: req.session.csrfToken,
    });
  } catch (err) {
    console.error("Error in /api/auth/login:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/auth/session", requireAuth, (req, res) => {
  res.json({ user: req.session.user });
});

app.post("/api/auth/logout", requireAuth, (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie("almatracc.sid", { ...sessionCookie, maxAge: undefined });
    res.json({ success: true });
  });
});

// 7. Change password endpoint for alumni
app.post("/api/alumni/:rollNumber/change-password", requireAlumnus, async (req, res) => {
  try {
    const roll = req.params.rollNumber.trim().toUpperCase();
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !currentPassword.trim()) {
      return res.status(400).json({ success: false, error: "Current password is required." });
    }

    const passwordError = validatePassword(newPassword.trim());
    if (passwordError) {
      return res.status(400).json({ success: false, error: passwordError });
    }

    const alumnus = await db.prepare("SELECT * FROM alumni WHERE UPPER(roll_number) = ?").get(roll);
    if (!alumnus) {
      return res.status(404).json({ success: false, error: "Alumni record not found." });
    }

    // Verify current password
    const enteredCurrent = currentPassword.trim();
    const { valid: isCurrentValid } = await verifyAlumniPassword(alumnus, enteredCurrent);

    if (!isCurrentValid) {
      return res.status(400).json({
        success: false,
        error: "Current password is incorrect.",
      });
    }

    const passwordHash = await hashPassword(newPassword.trim());

    // Update hashed password in PostgreSQL
    await db.prepare(`
      UPDATE alumni
      SET password = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE UPPER(roll_number) = ?
    `).run(passwordHash, roll);

    res.json({
      success: true,
      message: "Password changed successfully! You can now use your new password to sign in.",
    });
  } catch (err) {
    console.error("Error changing password:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});


// 9. Admin endpoint: Run LinkedIn enrichment (SSE streaming output)
let enrichmentProcess = null;

app.post("/api/admin/enrich", requireAdmin, (req, res) => {
  const requestedLimit = req.body?.limit ?? 50;
  const limit = Number(requestedLimit);
  const requestedYear = req.body?.year;
  const year = requestedYear === undefined || requestedYear === null || requestedYear === ""
    ? null
    : Number(requestedYear);

  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    return res.status(400).json({ error: "limit must be an integer between 1 and 500." });
  }
  if (year !== null && (!Number.isInteger(year) || year < 1900 || year > 2200)) {
    return res.status(400).json({ error: "year must be an integer between 1900 and 2200." });
  }
  if (enrichmentProcess && enrichmentProcess.exitCode === null) {
    return res.status(409).json({ error: "An enrichment run is already in progress." });
  }

  // Build args for the Python script
  const scriptPath = path.join(__dirname, "enrich_linkedin.py");
  const args = [scriptPath, "--limit", String(limit)];

  // SSE headers so the browser can stream log lines in real time
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const send = (type, text) => {
    if (!res.destroyed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type, text })}\n\n`);
    }
  };

  send("info", `[INFO] Starting enrichment - limit: ${limit}${year !== null ? `, batch: ${year}` : ""}`);

  const env = {
    ...process.env,
    ENRICH_YEAR: year === null ? "" : String(year),
    PYTHONUNBUFFERED: "1",
    PYTHONUTF8: "1",
  };

  const py = spawn(process.env.PYTHON_EXECUTABLE || "python", ["-u", ...args], { env, cwd: __dirname });
  enrichmentProcess = py;

  let stdoutBuffer = "";
  let stderrBuffer = "";
  const forwardLines = (type, chunk) => {
    const isError = type === "err";
    const buffer = (isError ? stderrBuffer : stdoutBuffer) + chunk.toString();
    const lines = buffer.split(/\r?\n/);
    const remainder = lines.pop();
    if (isError) stderrBuffer = remainder;
    else stdoutBuffer = remainder;
    lines.filter(Boolean).forEach((line) => send(type, line));
  };

  py.stdout.on("data", (chunk) => forwardLines("log", chunk));
  py.stderr.on("data", (chunk) => forwardLines("err", chunk));

  py.on("error", (err) => {
    send("err", `Failed to start Python: ${err.message}`);
  });

  py.on("close", (code, signal) => {
    enrichmentProcess = null;
    if (stdoutBuffer) send("log", stdoutBuffer);
    if (stderrBuffer) send("err", stderrBuffer);

    if (code === 0) {
      send("done", "[DONE] Enrichment finished successfully (exit 0)");
    } else {
      const result = code === null ? `signal ${signal}` : `exit ${code}`;
      send("err", `[ERROR] Enrichment failed (${result})`);
    }
    if (!res.destroyed) res.end();
  });

  res.on("close", () => {
    if (!res.writableEnded && !py.killed) {
      py.kill();
    }
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error("Unhandled API error:", err);
  res.status(err.status || 500).json({
    success: false,
    error: err.message || "Internal server error.",
  });
});

const PORT = process.env.PORT || 4000;
initializeDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`AlmaTracc API running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to initialize PostgreSQL:", err);
    process.exitCode = 1;
  });
