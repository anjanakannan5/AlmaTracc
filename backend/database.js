const { Pool } = require("pg");
const { promisify } = require("util");
const { randomBytes, scrypt, timingSafeEqual } = require("crypto");
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const scryptAsync = promisify(scrypt);

async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
  const [algorithm, saltHex, hashHex] = (storedHash || "").split("$");
  if (algorithm !== "scrypt" || !saltHex || !hashHex) return false;

  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  if (salt.length !== 16 || expected.length !== 64) return false;

  const actual = await scryptAsync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be set to connect to PostgreSQL.");
}

const postgresPool = new Pool({ connectionString: process.env.DATABASE_URL });
let activePool = postgresPool;
let databaseMode = "postgres";
let sqliteDb = null;

function toSqliteSql(sql) {
  let result = sql.replace(/\$(\d+)/g, "?");
  result = result.replace(/::int\b/gi, "");
  result = result.replace(/::text\b/gi, "");
  result = result.replace(/\bILIKE\b/gi, "LIKE");
  result = result.replace(/\bSERIAL PRIMARY KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT");
  result = result.replace(/\bCURRENT_TIMESTAMP\b/g, "CURRENT_TIMESTAMP");
  return result;
}

async function sqliteQuery(sql, params = []) {
  let sqliteSql = toSqliteSql(sql);
  if (sqliteSql.includes("LEFT JOIN LATERAL")) {
    sqliteSql = sqliteSql.replace(
      /\s*LEFT JOIN LATERAL \([\s\S]*?\) a ON TRUE\s*/i,
      " LEFT JOIN alumni a ON UPPER(a.roll_number) = UPPER(i.roll_number)\n"
    );
  }
  const statement = sqliteDb.prepare(sqliteSql);
  const isSelect = /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sqliteSql);
  if (isSelect) {
    const rows = statement.all(...params);
    return { rows };
  }
  const result = statement.run(...params);
  return { rows: [], rowCount: result.changes };
}

const pool = {
  async query(sql, params) {
    if (databaseMode === "sqlite") return sqliteQuery(sql, params);
    return postgresPool.query(sql, params);
  },
  async connect() {
    if (databaseMode === "sqlite") {
      return {
        query: (sql, params) => sqliteQuery(sql, params),
        release() {},
      };
    }
    return postgresPool.connect();
  },
  async end() {
    if (databaseMode === "sqlite") return;
    return postgresPool.end();
  },
};

const db = {
  prepare(sql) {
    let parameter = 0;
    const postgresSql = sql.replace(/\?/g, () => `$${++parameter}`);
    return {
      get: async (...params) => (await pool.query(postgresSql, params)).rows[0],
      all: async (...params) => (await pool.query(postgresSql, params)).rows,
      run: async (...params) => pool.query(postgresSql, params),
    };
  },
};

async function initializeDatabase() {
  try {
    await postgresPool.query(`
    CREATE TABLE IF NOT EXISTS alumni (
      id SERIAL PRIMARY KEY,
      roll_number TEXT UNIQUE NOT NULL,
      first_name TEXT,
      middle_name TEXT,
      last_name TEXT,
      gender TEXT,
      year_of_joining INTEGER,
      year_of_passing INTEGER,
      branch TEXT,
      email TEXT,
      phone TEXT,
      linkedin_url TEXT,
      linkedin_status TEXT DEFAULT 'missing',
      "current_role" TEXT,
      current_company TEXT,
      location TEXT,
      data_source TEXT,
      last_enriched_at TIMESTAMP,
      password TEXT,
      profile_picture TEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS alumni_career_history (
      id SERIAL PRIMARY KEY,
      alumni_id INTEGER,
      role TEXT,
      company TEXT,
      location TEXT,
      source TEXT,
      fetched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      raw_response TEXT
    );
    CREATE TABLE IF NOT EXISTS new_graduate_intake (
      id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      roll_number TEXT UNIQUE NOT NULL,
      year_of_passing INTEGER NOT NULL,
      branch TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      linkedin_url TEXT,
      imported_alumni_id INTEGER REFERENCES alumni(id),
      imported_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_new_graduate_intake_year
      ON new_graduate_intake (year_of_passing);
    ALTER TABLE alumni ADD COLUMN IF NOT EXISTS password TEXT;
    ALTER TABLE alumni ADD COLUMN IF NOT EXISTS profile_picture TEXT;
    CREATE TABLE IF NOT EXISTS admin_users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS user_sessions (
      sid VARCHAR NOT NULL COLLATE "default" PRIMARY KEY,
      sess JSON NOT NULL,
      expire TIMESTAMP(6) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS "IDX_user_sessions_expire" ON user_sessions (expire);
    CREATE TABLE IF NOT EXISTS account_verification_tokens (
      id SERIAL PRIMARY KEY,
      roll_number TEXT NOT NULL,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS account_reset_tokens (
      id SERIAL PRIMARY KEY,
      roll_number TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_account_verification_expiry
      ON account_verification_tokens (expires_at);
    CREATE INDEX IF NOT EXISTS idx_account_reset_expiry
      ON account_reset_tokens (expires_at);
    ALTER TABLE account_verification_tokens
      ALTER COLUMN expires_at TYPE TIMESTAMPTZ USING expires_at AT TIME ZONE 'UTC';
    ALTER TABLE account_reset_tokens
      ALTER COLUMN expires_at TYPE TIMESTAMPTZ USING expires_at AT TIME ZONE 'UTC';
  `);

  const { count } = (await pool.query("SELECT COUNT(*)::int AS count FROM admin_users")).rows[0];
  if (count === 0) {
    const username = process.env.ADMIN_USERNAME || "admin";
    const password = process.env.ADMIN_PASSWORD
      || (process.env.NODE_ENV === "production" ? "" : "admin123");
    if (!password) {
      throw new Error("Set ADMIN_PASSWORD before creating the first production admin account.");
    }
    if (process.env.NODE_ENV === "production" && password.length < 12) {
      throw new Error("ADMIN_PASSWORD must be at least 12 characters long in production.");
    }
    await pool.query(
      `INSERT INTO admin_users (username, password_hash)
       VALUES ($1, $2)
       ON CONFLICT (username) DO NOTHING`,
      [username, await hashPassword(password)]
    );
    console.log(`Created initial admin account '${username}'.`);
  }

  console.log("Connected to PostgreSQL and verified database schema.");
  } catch (error) {
    if (process.env.NODE_ENV !== "development") {
      throw new Error(
        `PostgreSQL initialization failed; SQLite fallback is disabled unless NODE_ENV=development. ${error.message}`,
        { cause: error }
      );
    }

    const sqlitePath = path.join(__dirname, "almatracc.db");
    if (!fs.existsSync(sqlitePath)) {
      throw error;
    }
    sqliteDb = new DatabaseSync(sqlitePath);
    databaseMode = "sqlite";
    try {
      sqliteDb.exec("ALTER TABLE alumni ADD COLUMN profile_picture TEXT;");
    } catch {
      // Column already exists in local SQLite fallback.
    }
    sqliteDb.exec(`
      CREATE TABLE IF NOT EXISTS admin_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS user_sessions (
        sid TEXT PRIMARY KEY,
        sess TEXT NOT NULL,
        expire INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_sessions_expire ON user_sessions(expire);
      CREATE TABLE IF NOT EXISTS account_verification_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        roll_number TEXT NOT NULL,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        token_hash TEXT UNIQUE NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS account_reset_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        roll_number TEXT NOT NULL,
        token_hash TEXT UNIQUE NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT
      );
    `);
    const adminCount = sqliteDb.prepare("SELECT COUNT(*) AS count FROM admin_users").get();
    if (Number(adminCount.count) === 0) {
      const username = process.env.ADMIN_USERNAME || "admin";
      const password = process.env.ADMIN_PASSWORD || "admin123";
      await sqliteDb.prepare(
        "INSERT INTO admin_users (username, password_hash) VALUES (?, ?)"
      ).run(username, await hashPassword(password));
      console.log(`Created local fallback admin account '${username}'.`);
    }
    console.warn(`PostgreSQL unavailable (${error.code || error.message}); using local SQLite fallback.`);
    console.log("Connected to SQLite fallback and verified database tables.");
  }
}

module.exports = {
  db,
  pool,
  initializeDatabase,
  hashPassword,
  verifyPassword,
  getDatabaseMode: () => databaseMode,
};
