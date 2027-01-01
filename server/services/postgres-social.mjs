import crypto from "node:crypto";
import { createDiagnostic } from "../observability.mjs";

const USERNAME_RE = /^[a-z][a-z0-9_]{2,23}$/;
const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "api",
  "account",
  "auth",
  "dashboard",
  "explore",
  "help",
  "home",
  "index",
  "learn",
  "login",
  "logout",
  "mod",
  "moderator",
  "nebula",
  "orbit",
  "planet",
  "planets",
  "register",
  "root",
  "settings",
  "signin",
  "signout",
  "signup",
  "support",
  "system",
  "team",
  "teams",
  "user",
  "users",
  "ws",
]);

export function normalizeUsername(raw) {
  return String(raw || "")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase();
}

export function isValidUsername(username) {
  const clean = normalizeUsername(username);
  return USERNAME_RE.test(clean) && !RESERVED_USERNAMES.has(clean);
}

export function sanitizeAvatarUrl(raw) {
  const val = String(raw || "").trim();
  if (!val) return "";
  try {
    const u = new URL(val);
    if (u.protocol === "https:") return u.toString().slice(0, 512);
  } catch {
    // ignore invalid URL
  }
  return "";
}

export function sanitizeTeamSlugBase(raw) {
  const base = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base || "team";
}

function rowToPrivateUser(row, providers = []) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username || "",
    email: row.email || null,
    displayName: row.display_name || row.displayName || row.username || "Explorer",
    avatarUrl: row.avatar_url ?? row.avatarUrl ?? "",
    bio: row.bio || "",
    authProvider: row.auth_provider || row.authProvider || "email",
    hasPassword: Boolean(row.password_hash || row.passwordHash),
    providers,
    createdAt: new Date(row.created_at || row.createdAt || Date.now()).getTime(),
    updatedAt: new Date(row.updated_at || row.updatedAt || row.created_at || Date.now()).getTime(),
  };
}

function rowToPublicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username || "",
    displayName: row.display_name || row.displayName || row.username || "Explorer",
    avatarUrl: row.avatar_url ?? row.avatarUrl ?? "",
    bio: row.bio || "",
    createdAt: new Date(row.created_at || row.createdAt || Date.now()).getTime(),
  };
}

export function createSocialStore({ getMode, getPool, rowToPublicPlanet, memPlanets }) {
  const memUsers = new Map(); // id -> record
  const memOAuth = new Map(); // `${provider}:${providerUserId}` -> { userId, provider, providerUserId, providerUsername, providerEmail, avatarUrl, createdAt }
  const memSessions = new Map(); // id -> { id, userId, expiresAt }
  const memFriendRequests = new Map(); // id -> { id, fromUserId, toUserId, status, createdAt, updatedAt }
  const memTeams = new Map(); // id -> { id, slug, name, description, ownerUserId, createdAt, updatedAt }
  const memTeamMembers = new Map(); // `${teamId}:${userId}` -> { teamId, userId, role, status, invitedBy, createdAt }

  const isLive = () => getMode() === "live" && Boolean(getPool());

  async function isUsernameAvailable(raw, excludeUserId = null) {
    const clean = normalizeUsername(raw);
    if (!isValidUsername(clean)) return false;
    if (isLive()) {
      const res = excludeUserId
        ? await getPool().query(
            "SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id <> $2 LIMIT 1",
            [clean, excludeUserId]
          )
        : await getPool().query("SELECT id FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1", [
            clean,
          ]);
      return res.rowCount === 0;
    }
    for (const u of memUsers.values()) {
      if (u.id !== excludeUserId && u.username && u.username.toLowerCase() === clean) return false;
    }
    return true;
  }

  async function suggestUniqueUsername(seed) {
    let base = String(seed || "")
      .trim()
      .toLowerCase()
      .replace(/^@+/, "")
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^[^a-z]+/, "")
      .slice(0, 18);
    if (base.length < 3) base = `orbit_${base || "user"}`.slice(0, 18);
    if (RESERVED_USERNAMES.has(base)) base = `${base}_user`;

    if (await isUsernameAvailable(base)) return base;
    for (let i = 0; i < 8; i++) {
      const suffix = crypto.randomInt(10, 9999);
      const candidate = `${base.slice(0, 19)}_${suffix}`;
      if (await isUsernameAvailable(candidate)) return candidate;
    }
    return `user_${crypto.randomBytes(4).toString("hex")}`;
  }

  async function getUserOAuthProviders(userId) {
    if (isLive()) {
      const res = await getPool().query(
        `SELECT provider, provider_username, avatar_url, created_at
         FROM user_oauth_accounts WHERE user_id = $1 ORDER BY created_at ASC`,
        [userId]
      );
      return res.rows.map((r) => ({
        provider: r.provider,
        providerUsername: r.provider_username || "",
        avatarUrl: r.avatar_url || "",
      }));
    }
    const list = [];
    for (const link of memOAuth.values()) {
      if (link.userId === userId) {
        list.push({
          provider: link.provider,
          providerUsername: link.providerUsername || "",
          avatarUrl: link.avatarUrl || "",
        });
      }
    }
    return list;
  }

  async function getUserById(userId) {
    if (!userId) return null;
    if (isLive()) {
      const res = await getPool().query("SELECT * FROM users WHERE id = $1 LIMIT 1", [userId]);
      if (!res.rows[0]) return null;
      const providers = await getUserOAuthProviders(userId);
      return rowToPrivateUser(res.rows[0], providers);
    }
    const u = memUsers.get(userId);
    if (!u) return null;
    const providers = await getUserOAuthProviders(userId);
    return rowToPrivateUser(u, providers);
  }

  async function getUserRowByEmail(email) {
    const clean = String(email || "").trim().toLowerCase();
    if (!clean) return null;
    if (isLive()) {
      const res = await getPool().query("SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1", [
        clean,
      ]);
      return res.rows[0] || null;
    }
    for (const u of memUsers.values()) {
      if (u.email && u.email.toLowerCase() === clean) return u;
    }
    return null;
  }

  async function getUserRowByUsername(rawUsername) {
    const clean = normalizeUsername(rawUsername);
    if (!clean) return null;
    if (isLive()) {
      const res = await getPool().query(
        "SELECT * FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1",
        [clean]
      );
      return res.rows[0] || null;
    }
    for (const u of memUsers.values()) {
      if (u.username && u.username.toLowerCase() === clean) return u;
    }
    return null;
  }

  async function getUserByUsername(rawUsername) {
    const row = await getUserRowByUsername(rawUsername);
    if (!row) return null;
    const providers = await getUserOAuthProviders(row.id);
    return rowToPrivateUser(row, providers);
  }

  async function getUserWithPasswordByIdentifier(identifier) {
    const clean = String(identifier || "").trim();
    if (!clean) return null;
    const row =
      !clean.startsWith("@") && clean.includes("@")
        ? await getUserRowByEmail(clean)
        : await getUserRowByUsername(clean);
    if (!row) return null;
    const providers = await getUserOAuthProviders(row.id);
    return {
      user: rowToPrivateUser(row, providers),
      passwordHash: row.password_hash || row.passwordHash || "",
    };
  }

  async function createUser({
    username,
    email = null,
    displayName,
    authProvider = "email",
    passwordHash = "",
    avatarUrl = "",
    bio = "",
  }) {
    const cleanUser = normalizeUsername(username);
    if (!isValidUsername(cleanUser)) {
      throw createDiagnostic({
        code: "ORBIT_INVALID_USERNAME",
        severity: "warn",
        subsystem: "auth",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "Invalid username format.",
        rootCause:
          "Username must be 3-24 characters, start with a letter, and contain only lowercase letters, numbers, or underscores.",
        remediation: ["Choose a username matching ^[a-z][a-z0-9_]{2,23}$."],
        statusCode: 400,
      });
    }
    if (!(await isUsernameAvailable(cleanUser))) {
      throw createDiagnostic({
        code: "ORBIT_USERNAME_TAKEN",
        severity: "warn",
        subsystem: "auth",
        sourceFile: "server/services/postgres-social.mjs",
        summary: `Username @${cleanUser} is already taken.`,
        rootCause: "Another ORBIT account already uses this username.",
        remediation: ["Pick a different unique username."],
        statusCode: 409,
      });
    }

    const cleanEmail = email ? String(email).trim().toLowerCase().slice(0, 160) : null;
    if (cleanEmail) {
      const existingEmail = await getUserRowByEmail(cleanEmail);
      if (existingEmail) {
        throw createDiagnostic({
          code: "ORBIT_EMAIL_TAKEN",
          severity: "warn",
          subsystem: "auth",
          sourceFile: "server/services/postgres-social.mjs",
          summary: "An account with this email already exists.",
          rootCause: "Email address is already registered.",
          remediation: ["Sign in with your password or linked SSO provider instead."],
          statusCode: 409,
        });
      }
    }

    const id = `usr_${crypto.randomUUID()}`;
    const cleanName = String(displayName || cleanUser).trim().slice(0, 48) || cleanUser;
    const cleanAvatar = sanitizeAvatarUrl(avatarUrl);
    const cleanBio = String(bio || "").trim().slice(0, 240);

    if (isLive()) {
      const res = await getPool().query(
        `INSERT INTO users (
           id, username, email, display_name, auth_provider, password_hash, avatar_url, bio, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
         RETURNING *`,
        [id, cleanUser, cleanEmail, cleanName, authProvider, passwordHash, cleanAvatar, cleanBio]
      );
      return rowToPrivateUser(res.rows[0], []);
    }

    const now = Date.now();
    const rec = {
      id,
      username: cleanUser,
      email: cleanEmail,
      display_name: cleanName,
      auth_provider: authProvider,
      password_hash: passwordHash,
      avatar_url: cleanAvatar,
      bio: cleanBio,
      created_at: now,
      updated_at: now,
    };
    memUsers.set(id, rec);
    return rowToPrivateUser(rec, []);
  }

  async function upsertOAuthUser({
    provider,
    providerUserId,
    providerUsername = "",
    email = null,
    displayName = "",
    avatarUrl = "",
    linkToUserId = null,
  }) {
    const cleanProv = String(provider || "").trim().toLowerCase();
    const cleanSub = String(providerUserId || "").trim();
    const cleanProvUser = String(providerUsername || "").trim().slice(0, 64);
    const cleanEmail = email ? String(email).trim().toLowerCase().slice(0, 160) : null;
    const cleanAvatar = sanitizeAvatarUrl(avatarUrl);
    const cleanDisplay = String(displayName || cleanProvUser || cleanEmail?.split("@")[0] || "Explorer")
      .trim()
      .slice(0, 48);

    if (!cleanProv || !cleanSub) {
      throw createDiagnostic({
        code: "ORBIT_OAUTH_INVALID_PROFILE",
        severity: "error",
        subsystem: "auth",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "OAuth provider did not return a user ID.",
        rootCause: "Missing provider subject identifier.",
        remediation: ["Verify OAuth scopes and callback payload."],
        statusCode: 400,
      });
    }

    if (isLive()) {
      const pool = getPool();
      const existingLink = await pool.query(
        "SELECT * FROM user_oauth_accounts WHERE provider = $1 AND provider_user_id = $2 LIMIT 1",
        [cleanProv, cleanSub]
      );

      if (linkToUserId) {
        if (existingLink.rows[0] && existingLink.rows[0].user_id !== linkToUserId) {
          throw createDiagnostic({
            code: "ORBIT_OAUTH_ALREADY_LINKED",
            severity: "warn",
            subsystem: "auth",
            sourceFile: "server/services/postgres-social.mjs",
            summary: `This ${cleanProv} account is already linked to another ORBIT user.`,
            rootCause: "OAuth subject belongs to a different account.",
            remediation: ["Sign in with that account directly or unlink it there first."],
            statusCode: 409,
          });
        }
        if (!existingLink.rows[0]) {
          await pool.query(
            `INSERT INTO user_oauth_accounts (provider, provider_user_id, user_id, provider_username, provider_email, avatar_url)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [cleanProv, cleanSub, linkToUserId, cleanProvUser, cleanEmail, cleanAvatar]
          );
        } else {
          await pool.query(
            `UPDATE user_oauth_accounts SET provider_username = $3, provider_email = $4, avatar_url = $5
             WHERE provider = $1 AND provider_user_id = $2`,
            [cleanProv, cleanSub, cleanProvUser, cleanEmail, cleanAvatar]
          );
        }
        if (cleanAvatar) {
          await pool.query(
            `UPDATE users SET avatar_url = CASE WHEN avatar_url = '' THEN $2 ELSE avatar_url END, updated_at = NOW() WHERE id = $1`,
            [linkToUserId, cleanAvatar]
          );
        }
        return await getUserById(linkToUserId);
      }

      if (existingLink.rows[0]) {
        const uid = existingLink.rows[0].user_id;
        await pool.query(
          `UPDATE user_oauth_accounts SET provider_username = $3, provider_email = $4, avatar_url = $5
           WHERE provider = $1 AND provider_user_id = $2`,
          [cleanProv, cleanSub, cleanProvUser, cleanEmail, cleanAvatar]
        );
        await pool.query(
          `UPDATE users SET
             avatar_url = CASE WHEN avatar_url = '' AND $2 <> '' THEN $2 ELSE avatar_url END,
             auth_provider = $3,
             updated_at = NOW()
           WHERE id = $1`,
          [uid, cleanAvatar, cleanProv]
        );
        return await getUserById(uid);
      }

      // Match existing account by verified email if present
      let userRow = cleanEmail ? await getUserRowByEmail(cleanEmail) : null;
      if (!userRow) {
        const username = await suggestUniqueUsername(
          cleanProvUser || cleanEmail?.split("@")[0] || cleanDisplay
        );
        const uid = `usr_${crypto.randomUUID()}`;
        const inserted = await pool.query(
          `INSERT INTO users (id, username, email, display_name, auth_provider, avatar_url, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,NOW()) RETURNING *`,
          [uid, username, cleanEmail, cleanDisplay, cleanProv, cleanAvatar]
        );
        userRow = inserted.rows[0];
      } else {
        await pool.query(
          `UPDATE users SET
             avatar_url = CASE WHEN avatar_url = '' AND $2 <> '' THEN $2 ELSE avatar_url END,
             auth_provider = $3,
             updated_at = NOW()
           WHERE id = $1`,
          [userRow.id, cleanAvatar, cleanProv]
        );
      }

      await pool.query(
        `INSERT INTO user_oauth_accounts (provider, provider_user_id, user_id, provider_username, provider_email, avatar_url)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (provider, provider_user_id) DO NOTHING`,
        [cleanProv, cleanSub, userRow.id, cleanProvUser, cleanEmail, cleanAvatar]
      );
      return await getUserById(userRow.id);
    }

    // Memory fallback
    const key = `${cleanProv}:${cleanSub}`;
    const existing = memOAuth.get(key);
    if (linkToUserId) {
      if (existing && existing.userId !== linkToUserId) {
        throw createDiagnostic({
          code: "ORBIT_OAUTH_ALREADY_LINKED",
          severity: "warn",
          subsystem: "auth",
          sourceFile: "server/services/postgres-social.mjs",
          summary: `This ${cleanProv} account is already linked to another ORBIT user.`,
          rootCause: "OAuth subject belongs to a different account.",
          remediation: ["Sign in with that account directly."],
          statusCode: 409,
        });
      }
      memOAuth.set(key, {
        provider: cleanProv,
        providerUserId: cleanSub,
        userId: linkToUserId,
        providerUsername: cleanProvUser,
        providerEmail: cleanEmail,
        avatarUrl: cleanAvatar,
        createdAt: existing?.createdAt || Date.now(),
      });
      const u = memUsers.get(linkToUserId);
      if (u && !u.avatar_url && cleanAvatar) u.avatar_url = cleanAvatar;
      return await getUserById(linkToUserId);
    }

    if (existing) {
      existing.providerUsername = cleanProvUser;
      existing.avatarUrl = cleanAvatar;
      const u = memUsers.get(existing.userId);
      if (u) {
        if (!u.avatar_url && cleanAvatar) u.avatar_url = cleanAvatar;
        u.auth_provider = cleanProv;
        u.updated_at = Date.now();
      }
      return await getUserById(existing.userId);
    }

    let userRow = cleanEmail ? await getUserRowByEmail(cleanEmail) : null;
    if (!userRow) {
      const created = await createUser({
        username: await suggestUniqueUsername(cleanProvUser || cleanEmail?.split("@")[0] || cleanDisplay),
        email: cleanEmail,
        displayName: cleanDisplay,
        authProvider: cleanProv,
        avatarUrl: cleanAvatar,
      });
      userRow = memUsers.get(created.id);
    } else if (!userRow.avatar_url && cleanAvatar) {
      userRow.avatar_url = cleanAvatar;
    }

    memOAuth.set(key, {
      provider: cleanProv,
      providerUserId: cleanSub,
      userId: userRow.id,
      providerUsername: cleanProvUser,
      providerEmail: cleanEmail,
      avatarUrl: cleanAvatar,
      createdAt: Date.now(),
    });
    return await getUserById(userRow.id);
  }

  async function updateUserProfile(userId, { username, displayName, bio, avatarUrl }) {
    const existing = await getUserById(userId);
    if (!existing) return null;

    let nextUsername = existing.username;
    if (username !== undefined) {
      const cleanUser = normalizeUsername(username);
      if (!isValidUsername(cleanUser)) {
        throw createDiagnostic({
          code: "ORBIT_INVALID_USERNAME",
          severity: "warn",
          subsystem: "account",
          sourceFile: "server/services/postgres-social.mjs",
          summary: "Invalid username.",
          rootCause:
            "Username must be 3-24 characters, start with a letter, and use only a-z, 0-9, or underscores.",
          remediation: ["Enter a valid unique username."],
          statusCode: 400,
        });
      }
      if (!(await isUsernameAvailable(cleanUser, userId))) {
        throw createDiagnostic({
          code: "ORBIT_USERNAME_TAKEN",
          severity: "warn",
          subsystem: "account",
          sourceFile: "server/services/postgres-social.mjs",
          summary: `Username @${cleanUser} is already taken.`,
          rootCause: "Another user owns this username.",
          remediation: ["Try another username."],
          statusCode: 409,
        });
      }
      nextUsername = cleanUser;
    }

    const nextDisplay =
      displayName !== undefined
        ? String(displayName).trim().slice(0, 48) || nextUsername
        : existing.displayName;
    const nextBio = bio !== undefined ? String(bio).trim().slice(0, 240) : existing.bio;
    const nextAvatar = avatarUrl !== undefined ? sanitizeAvatarUrl(avatarUrl) : existing.avatarUrl;

    if (isLive()) {
      const pool = getPool();
      await pool.query(
        `UPDATE users SET username = $2, display_name = $3, bio = $4, avatar_url = $5, updated_at = NOW()
         WHERE id = $1`,
        [userId, nextUsername, nextDisplay, nextBio, nextAvatar]
      );
      if (existing.username && nextUsername !== existing.username) {
        await pool.query(
          `UPDATE planets SET owner_handle = $2 WHERE LOWER(owner_handle) = LOWER($1)`,
          [existing.username, nextUsername]
        );
      }
      return await getUserById(userId);
    }

    const u = memUsers.get(userId);
    if (!u) return null;
    if (existing.username && nextUsername !== existing.username) {
      for (const p of memPlanets.values()) {
        if (p.ownerHandle && p.ownerHandle.toLowerCase() === existing.username.toLowerCase()) {
          p.ownerHandle = nextUsername;
        }
      }
    }
    u.username = nextUsername;
    u.display_name = nextDisplay;
    u.bio = nextBio;
    u.avatar_url = nextAvatar;
    u.updated_at = Date.now();
    return await getUserById(userId);
  }

  async function createSession({ id, userId, expiresAt }) {
    if (isLive()) {
      await getPool().query(
        "INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, $2, to_timestamp($3 / 1000.0))",
        [id, userId, expiresAt]
      );
      return;
    }
    memSessions.set(id, { id, userId, expiresAt });
  }

  async function getSessionUser(sessionId) {
    if (!sessionId) return null;
    if (isLive()) {
      const res = await getPool().query(
        `SELECT u.* FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = $1 AND s.expires_at > NOW()
         LIMIT 1`,
        [sessionId]
      );
      if (!res.rows[0]) return null;
      const providers = await getUserOAuthProviders(res.rows[0].id);
      return rowToPrivateUser(res.rows[0], providers);
    }
    const sess = memSessions.get(sessionId);
    if (!sess || sess.expiresAt <= Date.now()) {
      memSessions.delete(sessionId);
      return null;
    }
    return await getUserById(sess.userId);
  }

  async function deleteSession(sessionId) {
    if (!sessionId) return;
    if (isLive()) {
      await getPool().query("DELETE FROM user_sessions WHERE id = $1", [sessionId]);
      return;
    }
    memSessions.delete(sessionId);
  }

  async function getRelationship(viewerId, targetId) {
    if (!viewerId || !targetId) return { status: "none", requestId: null };
    if (viewerId === targetId) return { status: "self", requestId: null };

    if (isLive()) {
      const res = await getPool().query(
        `SELECT id, from_user_id, to_user_id, status FROM friend_requests
         WHERE (from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1)
         LIMIT 1`,
        [viewerId, targetId]
      );
      const row = res.rows[0];
      if (!row) return { status: "none", requestId: null };
      if (row.status === "accepted") return { status: "friends", requestId: row.id };
      return {
        status: row.from_user_id === viewerId ? "outgoing" : "incoming",
        requestId: row.id,
      };
    }

    for (const r of memFriendRequests.values()) {
      if (
        (r.fromUserId === viewerId && r.toUserId === targetId) ||
        (r.fromUserId === targetId && r.toUserId === viewerId)
      ) {
        if (r.status === "accepted") return { status: "friends", requestId: r.id };
        return {
          status: r.fromUserId === viewerId ? "outgoing" : "incoming",
          requestId: r.id,
        };
      }
    }
    return { status: "none", requestId: null };
  }

  async function searchUsers({ q = "", viewerUserId = null, limit = 20 } = {}) {
    const cleanQ = String(q || "").trim().replace(/^@+/, "").slice(0, 48);
    if (!cleanQ) return [];
    const safeLimit = Math.min(30, Math.max(1, Number(limit) || 20));

    let rows = [];
    if (isLive()) {
      const res = await getPool().query(
        `SELECT id, username, display_name, avatar_url, bio, created_at
         FROM users
         WHERE username IS NOT NULL AND (username ILIKE $1 OR display_name ILIKE $1)
         ORDER BY CASE WHEN LOWER(username) = LOWER($2) THEN 0 ELSE 1 END, created_at DESC
         LIMIT $3`,
        [`%${cleanQ}%`, cleanQ, safeLimit]
      );
      rows = res.rows;
    } else {
      const lower = cleanQ.toLowerCase();
      rows = Array.from(memUsers.values())
        .filter(
          (u) =>
            u.username &&
            (u.username.toLowerCase().includes(lower) ||
              String(u.display_name || "").toLowerCase().includes(lower))
        )
        .sort((a, b) => {
          const exactA = a.username.toLowerCase() === lower ? 0 : 1;
          const exactB = b.username.toLowerCase() === lower ? 0 : 1;
          return exactA - exactB;
        })
        .slice(0, safeLimit);
    }

    const results = [];
    for (const row of rows) {
      const pub = rowToPublicUser(row);
      const rel = viewerUserId
        ? await getRelationship(viewerUserId, pub.id)
        : { status: "none", requestId: null };
      results.push({ ...pub, friendshipStatus: rel.status, friendRequestId: rel.requestId });
    }
    return results;
  }

  async function getPublicProfile(rawUsername, viewerUserId = null) {
    const clean = normalizeUsername(rawUsername);
    const row = await getUserRowByUsername(clean);
    if (!row) return null;
    const pub = rowToPublicUser(row);
    const rel = viewerUserId
      ? await getRelationship(viewerUserId, pub.id)
      : { status: "none", requestId: null };

    let publicPlanets = [];
    if (isLive()) {
      const pRes = await getPool().query(
        `SELECT * FROM planets
         WHERE LOWER(owner_handle) = LOWER($1) AND visibility = 'public' AND archived = FALSE
         ORDER BY updated_at DESC LIMIT 60`,
        [pub.username]
      );
      publicPlanets = pRes.rows.map(rowToPublicPlanet);
    } else {
      publicPlanets = Array.from(memPlanets.values())
        .filter(
          (p) =>
            p.visibility === "public" &&
            !p.archived &&
            p.ownerHandle &&
            p.ownerHandle.toLowerCase() === pub.username.toLowerCase()
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(({ hostSecretHash: _omit, ...rest }) => rest);
    }

    return {
      profile: {
        ...pub,
        friendshipStatus: rel.status,
        friendRequestId: rel.requestId,
      },
      publicPlanets,
    };
  }

  async function sendFriendRequest({ fromUserId, toUsername }) {
    const targetRow = await getUserRowByUsername(toUsername);
    if (!targetRow) {
      throw createDiagnostic({
        code: "ORBIT_USER_NOT_FOUND",
        severity: "warn",
        subsystem: "friends",
        sourceFile: "server/services/postgres-social.mjs",
        summary: `No ORBIT account found with username @${normalizeUsername(toUsername)}.`,
        rootCause: "Only registered users with an ORBIT account can be added as friends.",
        remediation: ["Verify the exact @username or ask them to create an ORBIT account."],
        statusCode: 404,
      });
    }
    if (targetRow.id === fromUserId) {
      throw createDiagnostic({
        code: "ORBIT_SELF_FRIEND_INVALID",
        severity: "warn",
        subsystem: "friends",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "You cannot send a friend request to yourself.",
        rootCause: "Sender and recipient IDs match.",
        remediation: ["Enter a different user's @username."],
        statusCode: 400,
      });
    }

    const rel = await getRelationship(fromUserId, targetRow.id);
    if (rel.status === "friends") {
      return { status: "friends", requestId: rel.requestId, target: rowToPublicUser(targetRow) };
    }
    if (rel.status === "outgoing") {
      return { status: "outgoing", requestId: rel.requestId, target: rowToPublicUser(targetRow) };
    }
    // Reciprocal pending request automatically accepts cleanly
    if (rel.status === "incoming" && rel.requestId) {
      if (isLive()) {
        await getPool().query(
          "UPDATE friend_requests SET status = 'accepted', updated_at = NOW() WHERE id = $1",
          [rel.requestId]
        );
      } else {
        const reqRow = memFriendRequests.get(rel.requestId);
        if (reqRow) {
          reqRow.status = "accepted";
          reqRow.updatedAt = Date.now();
        }
      }
      return { status: "friends", requestId: rel.requestId, target: rowToPublicUser(targetRow) };
    }

    const id = `fr_${crypto.randomUUID()}`;
    if (isLive()) {
      await getPool().query(
        `INSERT INTO friend_requests (id, from_user_id, to_user_id, status)
         VALUES ($1, $2, $3, 'pending')`,
        [id, fromUserId, targetRow.id]
      );
    } else {
      memFriendRequests.set(id, {
        id,
        fromUserId,
        toUserId: targetRow.id,
        status: "pending",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    return { status: "outgoing", requestId: id, target: rowToPublicUser(targetRow) };
  }

  async function listFriendsOverview(userId) {
    const friends = [];
    const incoming = [];
    const outgoing = [];

    if (isLive()) {
      const res = await getPool().query(
        `SELECT fr.id, fr.from_user_id, fr.to_user_id, fr.status, fr.created_at,
                uf.username AS from_username, uf.display_name AS from_display, uf.avatar_url AS from_avatar, uf.bio AS from_bio, uf.created_at AS from_created,
                ut.username AS to_username, ut.display_name AS to_display, ut.avatar_url AS to_avatar, ut.bio AS to_bio, ut.created_at AS to_created
         FROM friend_requests fr
         JOIN users uf ON uf.id = fr.from_user_id
         JOIN users ut ON ut.id = fr.to_user_id
         WHERE fr.from_user_id = $1 OR fr.to_user_id = $1
         ORDER BY fr.updated_at DESC`,
        [userId]
      );

      for (const r of res.rows) {
        const otherIsTo = r.from_user_id === userId;
        const other = otherIsTo
          ? {
              id: r.to_user_id,
              username: r.to_username,
              displayName: r.to_display,
              avatarUrl: r.to_avatar || "",
              bio: r.to_bio || "",
              createdAt: new Date(r.to_created).getTime(),
            }
          : {
              id: r.from_user_id,
              username: r.from_username,
              displayName: r.from_display,
              avatarUrl: r.from_avatar || "",
              bio: r.from_bio || "",
              createdAt: new Date(r.from_created).getTime(),
            };
        const item = { id: r.id, user: other, createdAt: new Date(r.created_at).getTime() };
        if (r.status === "accepted") friends.push(item);
        else if (otherIsTo) outgoing.push(item);
        else incoming.push(item);
      }
      return { friends, incoming, outgoing };
    }

    for (const r of memFriendRequests.values()) {
      if (r.fromUserId !== userId && r.toUserId !== userId) continue;
      const otherIsTo = r.fromUserId === userId;
      const otherRow = memUsers.get(otherIsTo ? r.toUserId : r.fromUserId);
      if (!otherRow) continue;
      const item = { id: r.id, user: rowToPublicUser(otherRow), createdAt: r.createdAt };
      if (r.status === "accepted") friends.push(item);
      else if (otherIsTo) outgoing.push(item);
      else incoming.push(item);
    }
    return { friends, incoming, outgoing };
  }

  async function respondFriendRequest({ requestId, actorUserId, action }) {
    let row = null;
    if (isLive()) {
      const res = await getPool().query("SELECT * FROM friend_requests WHERE id = $1 LIMIT 1", [
        requestId,
      ]);
      row = res.rows[0]
        ? {
            id: res.rows[0].id,
            fromUserId: res.rows[0].from_user_id,
            toUserId: res.rows[0].to_user_id,
            status: res.rows[0].status,
          }
        : null;
    } else {
      row = memFriendRequests.get(requestId) || null;
    }

    if (!row) {
      throw createDiagnostic({
        code: "ORBIT_FRIEND_REQ_NOT_FOUND",
        severity: "warn",
        subsystem: "friends",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "Friend request not found.",
        rootCause: "It may have already been cancelled or removed.",
        remediation: ["Refresh your friends list."],
        statusCode: 404,
      });
    }

    if (action === "accept") {
      if (row.toUserId !== actorUserId) {
        throw createDiagnostic({
          code: "ORBIT_FRIEND_REQ_FORBIDDEN",
          severity: "warn",
          subsystem: "friends",
          sourceFile: "server/services/postgres-social.mjs",
          summary: "Only the recipient can accept a friend request.",
          rootCause: "Caller is not the recipient.",
          remediation: ["Wait for the recipient to accept."],
          statusCode: 403,
        });
      }
      if (isLive()) {
        await getPool().query(
          "UPDATE friend_requests SET status = 'accepted', updated_at = NOW() WHERE id = $1",
          [requestId]
        );
      } else {
        row.status = "accepted";
        row.updatedAt = Date.now();
      }
      return { status: "accepted" };
    }

    // decline or cancel
    if (row.fromUserId !== actorUserId && row.toUserId !== actorUserId) {
      throw createDiagnostic({
        code: "ORBIT_FRIEND_REQ_FORBIDDEN",
        severity: "warn",
        subsystem: "friends",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "Not authorized to modify this friend request.",
        rootCause: "Caller is neither sender nor recipient.",
        remediation: ["Only participants may remove requests."],
        statusCode: 403,
      });
    }
    if (isLive()) {
      await getPool().query("DELETE FROM friend_requests WHERE id = $1", [requestId]);
    } else {
      memFriendRequests.delete(requestId);
    }
    return { status: "removed" };
  }

  async function removeFriend({ userId, friendUserId }) {
    if (isLive()) {
      const res = await getPool().query(
        `DELETE FROM friend_requests
         WHERE (from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1)`,
        [userId, friendUserId]
      );
      return (res.rowCount || 0) > 0;
    }
    let deleted = false;
    for (const [id, r] of memFriendRequests.entries()) {
      if (
        (r.fromUserId === userId && r.toUserId === friendUserId) ||
        (r.fromUserId === friendUserId && r.toUserId === userId)
      ) {
        memFriendRequests.delete(id);
        deleted = true;
      }
    }
    return deleted;
  }

  async function getTeamById(teamId) {
    if (isLive()) {
      const tRes = await getPool().query("SELECT * FROM teams WHERE id = $1 LIMIT 1", [teamId]);
      const team = tRes.rows[0];
      if (!team) return null;
      const mRes = await getPool().query(
        `SELECT tm.role, tm.status, tm.created_at, u.id, u.username, u.display_name, u.avatar_url, u.bio
         FROM team_members tm
         JOIN users u ON u.id = tm.user_id
         WHERE tm.team_id = $1
         ORDER BY CASE WHEN tm.role = 'owner' THEN 0 WHEN tm.role = 'admin' THEN 1 ELSE 2 END, tm.created_at ASC`,
        [teamId]
      );
      return {
        id: team.id,
        slug: team.slug,
        name: team.name,
        description: team.description || "",
        ownerUserId: team.owner_user_id,
        createdAt: new Date(team.created_at).getTime(),
        members: mRes.rows.map((m) => ({
          userId: m.id,
          username: m.username,
          displayName: m.display_name,
          avatarUrl: m.avatar_url || "",
          role: m.role,
          status: m.status,
        })),
      };
    }

    const team = memTeams.get(teamId);
    if (!team) return null;
    const members = [];
    for (const m of memTeamMembers.values()) {
      if (m.teamId !== teamId) continue;
      const u = memUsers.get(m.userId);
      if (!u) continue;
      members.push({
        userId: u.id,
        username: u.username,
        displayName: u.display_name,
        avatarUrl: u.avatar_url || "",
        role: m.role,
        status: m.status,
      });
    }
    return { ...team, members };
  }

  async function createTeam({ ownerUserId, name, description = "", memberUsernames = [] }) {
    const cleanName = String(name || "").trim().slice(0, 64);
    if (cleanName.length < 2) {
      throw createDiagnostic({
        code: "ORBIT_INVALID_TEAM_NAME",
        severity: "warn",
        subsystem: "teams",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "Team name must be at least 2 characters.",
        rootCause: "Empty or too-short team name.",
        remediation: ["Enter a descriptive team name."],
        statusCode: 400,
      });
    }
    const cleanDesc = String(description || "").trim().slice(0, 240);
    const id = `tm_${crypto.randomUUID()}`;
    const slug = `${sanitizeTeamSlugBase(cleanName)}-${crypto.randomBytes(3).toString("hex")}`;

    if (isLive()) {
      await getPool().query(
        `INSERT INTO teams (id, slug, name, description, owner_user_id) VALUES ($1,$2,$3,$4,$5)`,
        [id, slug, cleanName, cleanDesc, ownerUserId]
      );
      await getPool().query(
        `INSERT INTO team_members (team_id, user_id, role, status, invited_by)
         VALUES ($1, $2, 'owner', 'accepted', $2)`,
        [id, ownerUserId]
      );
    } else {
      memTeams.set(id, {
        id,
        slug,
        name: cleanName,
        description: cleanDesc,
        ownerUserId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      memTeamMembers.set(`${id}:${ownerUserId}`, {
        teamId: id,
        userId: ownerUserId,
        role: "owner",
        status: "accepted",
        invitedBy: ownerUserId,
        createdAt: Date.now(),
      });
    }

    const skippedUsernames = [];
    const seen = new Set();
    for (const rawUser of Array.isArray(memberUsernames) ? memberUsernames.slice(0, 20) : []) {
      const cleanU = normalizeUsername(rawUser);
      if (!cleanU || seen.has(cleanU)) continue;
      seen.add(cleanU);
      try {
        await addTeamMember({ teamId: id, actorUserId: ownerUserId, username: cleanU });
      } catch {
        skippedUsernames.push(cleanU);
      }
    }

    return { team: await getTeamById(id), skippedUsernames };
  }

  async function listTeamsForUser(userId) {
    if (isLive()) {
      const res = await getPool().query(
        `SELECT team_id, role, status FROM team_members WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId]
      );
      const list = [];
      for (const r of res.rows) {
        const full = await getTeamById(r.team_id);
        if (full) list.push({ ...full, viewerRole: r.role, viewerStatus: r.status });
      }
      return list;
    }

    const list = [];
    for (const m of memTeamMembers.values()) {
      if (m.userId !== userId) continue;
      const full = await getTeamById(m.teamId);
      if (full) list.push({ ...full, viewerRole: m.role, viewerStatus: m.status });
    }
    return list;
  }

  async function addTeamMember({ teamId, actorUserId, username }) {
    const clean = normalizeUsername(username);
    const targetRow = await getUserRowByUsername(clean);
    if (!targetRow) {
      throw createDiagnostic({
        code: "ORBIT_USER_NOT_FOUND",
        severity: "warn",
        subsystem: "teams",
        sourceFile: "server/services/postgres-social.mjs",
        summary: `No ORBIT account found with username @${clean}.`,
        rootCause: "Only users with an ORBIT account can join a team.",
        remediation: ["Verify their @username or ask them to sign in to ORBIT first."],
        statusCode: 404,
      });
    }

    let actorRole = null;
    if (isLive()) {
      const aRes = await getPool().query(
        "SELECT role, status FROM team_members WHERE team_id = $1 AND user_id = $2 LIMIT 1",
        [teamId, actorUserId]
      );
      if (aRes.rows[0]?.status === "accepted") actorRole = aRes.rows[0].role;
    } else {
      const m = memTeamMembers.get(`${teamId}:${actorUserId}`);
      if (m?.status === "accepted") actorRole = m.role;
    }

    if (actorRole !== "owner" && actorRole !== "admin") {
      throw createDiagnostic({
        code: "ORBIT_TEAM_FORBIDDEN",
        severity: "warn",
        subsystem: "teams",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "Only team owners can add members.",
        rootCause: "Insufficient team role.",
        remediation: ["Ask the team owner to invite members."],
        statusCode: 403,
      });
    }

    if (isLive()) {
      await getPool().query(
        `INSERT INTO team_members (team_id, user_id, role, status, invited_by)
         VALUES ($1, $2, 'member', 'invited', $3)
         ON CONFLICT (team_id, user_id) DO NOTHING`,
        [teamId, targetRow.id, actorUserId]
      );
    } else {
      const k = `${teamId}:${targetRow.id}`;
      if (!memTeamMembers.has(k)) {
        memTeamMembers.set(k, {
          teamId,
          userId: targetRow.id,
          role: "member",
          status: "invited",
          invitedBy: actorUserId,
          createdAt: Date.now(),
        });
      }
    }
    return await getTeamById(teamId);
  }

  async function respondTeamInvite({ teamId, userId, action }) {
    if (action === "accept") {
      if (isLive()) {
        await getPool().query(
          "UPDATE team_members SET status = 'accepted' WHERE team_id = $1 AND user_id = $2",
          [teamId, userId]
        );
      } else {
        const m = memTeamMembers.get(`${teamId}:${userId}`);
        if (m) m.status = "accepted";
      }
      return await getTeamById(teamId);
    }
    if (isLive()) {
      await getPool().query(
        "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2 AND role <> 'owner'",
        [teamId, userId]
      );
    } else {
      const m = memTeamMembers.get(`${teamId}:${userId}`);
      if (m && m.role !== "owner") memTeamMembers.delete(`${teamId}:${userId}`);
    }
    return null;
  }

  async function removeTeamMember({ teamId, actorUserId, targetUserId }) {
    let actorRole = null;
    if (isLive()) {
      const aRes = await getPool().query(
        "SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2 LIMIT 1",
        [teamId, actorUserId]
      );
      actorRole = aRes.rows[0]?.role || null;
    } else {
      actorRole = memTeamMembers.get(`${teamId}:${actorUserId}`)?.role || null;
    }
    const isSelf = actorUserId === targetUserId;
    if (!isSelf && actorRole !== "owner" && actorRole !== "admin") {
      throw createDiagnostic({
        code: "ORBIT_TEAM_FORBIDDEN",
        severity: "warn",
        subsystem: "teams",
        sourceFile: "server/services/postgres-social.mjs",
        summary: "Not authorized to remove team member.",
        rootCause: "Requires owner role or leaving self.",
        remediation: ["Contact team owner."],
        statusCode: 403,
      });
    }
    if (isLive()) {
      await getPool().query(
        "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2 AND role <> 'owner'",
        [teamId, targetUserId]
      );
    } else {
      const m = memTeamMembers.get(`${teamId}:${targetUserId}`);
      if (m && m.role !== "owner") memTeamMembers.delete(`${teamId}:${targetUserId}`);
    }
    return await getTeamById(teamId);
  }

  async function deleteTeam({ teamId, ownerUserId }) {
    if (isLive()) {
      const res = await getPool().query(
        "DELETE FROM teams WHERE id = $1 AND owner_user_id = $2",
        [teamId, ownerUserId]
      );
      return (res.rowCount || 0) > 0;
    }
    const team = memTeams.get(teamId);
    if (!team || team.ownerUserId !== ownerUserId) return false;
    memTeams.delete(teamId);
    for (const [k, m] of memTeamMembers.entries()) {
      if (m.teamId === teamId) memTeamMembers.delete(k);
    }
    return true;
  }

  return {
    isUsernameAvailable,
    suggestUniqueUsername,
    createUser,
    getUserById,
    getUserByUsername,
    getUserWithPasswordByIdentifier,
    getUserOAuthProviders,
    upsertOAuthUser,
    updateUserProfile,
    createSession,
    getSessionUser,
    deleteSession,
    searchUsers,
    getPublicProfile,
    sendFriendRequest,
    listFriendsOverview,
    respondFriendRequest,
    removeFriend,
    createTeam,
    listTeamsForUser,
    addTeamMember,
    respondTeamInvite,
    removeTeamMember,
    deleteTeam,
  };
}
