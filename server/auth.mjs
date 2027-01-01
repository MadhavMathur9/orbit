import crypto from "node:crypto";
import { createDiagnostic } from "./observability.mjs";
import { isValidUsername, normalizeUsername } from "./services/postgres-social.mjs";

const SESSION_COOKIE = "orbit_session";
const OAUTH_STATE_COOKIE = "orbit_oauth_state";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_TTL_MS = 10 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

let cachedFallbackSecret = null;
function getSigningKey() {
  const direct = (process.env.ORBIT_SESSION_SECRET || "").trim();
  if (direct) {
    return crypto.createHash("sha256").update(direct).digest();
  }
  const enc = (process.env.ORBIT_ENCRYPTION_KEY || "").trim();
  if (enc) {
    return crypto.createHmac("sha256", enc).update("orbit-session-signing-v1").digest();
  }
  if (!cachedFallbackSecret) {
    cachedFallbackSecret = crypto.randomBytes(32);
  }
  return cachedFallbackSecret;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function signToken(value) {
  const sig = crypto.createHmac("sha256", getSigningKey()).update(value).digest("base64url");
  return `${value}.${sig}`;
}

function verifySignedToken(token) {
  if (!token || typeof token !== "string") return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const value = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac("sha256", getSigningKey()).update(value).digest("base64url");
  try {
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return value;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  const header = String(req.headers.cookie || "");
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const pubUrl = (process.env.ORBIT_PUBLIC_URL || "").trim().toLowerCase();
  return proto === "https" || pubUrl.startsWith("https://") || process.env.NODE_ENV === "production";
}

function appendSetCookie(res, cookieStr) {
  const prev = res.getHeader("Set-Cookie");
  if (!prev) {
    res.setHeader("Set-Cookie", cookieStr);
  } else if (Array.isArray(prev)) {
    res.setHeader("Set-Cookie", [...prev, cookieStr]);
  } else {
    res.setHeader("Set-Cookie", [String(prev), cookieStr]);
  }
}

function setSessionCookie(req, res, sessionId) {
  const signed = signToken(sessionId);
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const secure = isHttpsRequest(req) ? "; Secure" : "";
  appendSetCookie(
    res,
    `${SESSION_COOKIE}=${encodeURIComponent(signed)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`
  );
}

function clearSessionCookie(req, res) {
  const secure = isHttpsRequest(req) ? "; Secure" : "";
  appendSetCookie(
    res,
    `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`
  );
}

function setOAuthStateCookie(req, res, payload) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signed = signToken(encoded);
  const secure = isHttpsRequest(req) ? "; Secure" : "";
  appendSetCookie(
    res,
    `${OAUTH_STATE_COOKIE}=${encodeURIComponent(signed)}; HttpOnly; Path=/api/auth; SameSite=Lax; Max-Age=600${secure}`
  );
}

function readOAuthStateCookie(req) {
  const cookies = parseCookies(req);
  const raw = verifySignedToken(cookies[OAUTH_STATE_COOKIE]);
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function clearOAuthStateCookie(req, res) {
  const secure = isHttpsRequest(req) ? "; Secure" : "";
  appendSetCookie(
    res,
    `${OAUTH_STATE_COOKIE}=; HttpOnly; Path=/api/auth; SameSite=Lax; Max-Age=0${secure}`
  );
}

function safeNextPath(raw) {
  const val = String(raw || "").trim();
  if (/^\/(?!\/)[a-zA-Z0-9/_-]{0,120}$/.test(val)) return val;
  return "/dashboard";
}

function getPublicBaseUrl(req) {
  const configured = (process.env.ORBIT_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;

  const allowedOrigins = String(process.env.ORBIT_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const reqHost = String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim();
  const proto =
    String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() ||
    (process.env.NODE_ENV === "production" ? "https" : "http");
  if (reqHost) {
    const candidate = `${proto}://${reqHost}`;
    if (allowedOrigins.includes(candidate) || /^(localhost|127\.0\.0\.1|orbitplanet\.xyz)(:\d+)?$/i.test(reqHost)) {
      return candidate;
    }
    if (allowedOrigins[0]) return allowedOrigins[0].replace(/\/+$/, "");
    return candidate;
  }
  return allowedOrigins[0]?.replace(/\/+$/, "") || "http://127.0.0.1:8080";
}

function getProviderConfigs() {
  return {
    google: {
      name: "Google",
      clientId: (process.env.GOOGLE_CLIENT_ID || "").trim(),
      clientSecret: (process.env.GOOGLE_CLIENT_SECRET || "").trim(),
      needsSecret: true,
    },
    github: {
      name: "GitHub",
      clientId: (process.env.GITHUB_CLIENT_ID || "").trim(),
      clientSecret: (process.env.GITHUB_CLIENT_SECRET || "").trim(),
      needsSecret: true,
    },
    x: {
      name: "Twitter",
      clientId: (process.env.X_CLIENT_ID || "").trim(),
      clientSecret: (process.env.X_CLIENT_SECRET || "").trim(),
      needsSecret: false, // X OAuth 2.0 supports confidential OR public PKCE clients
    },
  };
}

function isProviderConfigured(provider) {
  const cfg = getProviderConfigs()[provider];
  if (!cfg || !cfg.clientId) return false;
  if (cfg.needsSecret && !cfg.clientSecret) return false;
  return true;
}

function buildPkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function exchangeOAuthCode({ provider, code, codeVerifier, redirectUri }) {
  const cfg = getProviderConfigs()[provider];
  if (!cfg) throw new Error("Unknown OAuth provider");

  if (provider === "google") {
    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      code_verifier: codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    });
    const tokRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const tok = await tokRes.json();
    if (!tokRes.ok || !tok.access_token) {
      throw new Error(tok.error_description || tok.error || "Google token exchange failed");
    }
    const profRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    const prof = await profRes.json();
    if (!profRes.ok || !prof.sub) {
      throw new Error("Google userinfo lookup failed");
    }
    return {
      provider: "google",
      providerUserId: String(prof.sub),
      providerUsername: String(prof.email || prof.name || "").split("@")[0],
      email: prof.email_verified !== false && prof.email ? String(prof.email) : null,
      displayName: String(prof.name || prof.given_name || "Orbit User"),
      avatarUrl: String(prof.picture || ""),
    };
  }

  if (provider === "github") {
    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
    });
    const tokRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
    });
    const tok = await tokRes.json();
    if (!tokRes.ok || !tok.access_token) {
      throw new Error(tok.error_description || tok.error || "GitHub token exchange failed");
    }
    const ghHeaders = {
      Authorization: `Bearer ${tok.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "ORBIT-Workspace",
    };
    const userRes = await fetch("https://api.github.com/user", { headers: ghHeaders });
    const user = await userRes.json();
    if (!userRes.ok || !user.id) {
      throw new Error("GitHub user lookup failed");
    }
    let email = typeof user.email === "string" && user.email ? user.email : null;
    if (!email) {
      try {
        const emailsRes = await fetch("https://api.github.com/user/emails", { headers: ghHeaders });
        if (emailsRes.ok) {
          const emails = await emailsRes.json();
          if (Array.isArray(emails)) {
            const primary =
              emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
            if (primary?.email) email = String(primary.email);
          }
        }
      } catch {
        // email scope optional
      }
    }
    return {
      provider: "github",
      providerUserId: String(user.id),
      providerUsername: String(user.login || ""),
      email,
      displayName: String(user.name || user.login || "GitHub Explorer"),
      avatarUrl: String(user.avatar_url || ""),
    };
  }

  if (provider === "x") {
    const body = new URLSearchParams({
      code,
      grant_type: "authorization_code",
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    if (cfg.clientSecret) {
      headers.Authorization = `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`;
    }
    const tokRes = await fetch("https://api.x.com/2/oauth2/token", {
      method: "POST",
      headers,
      body: body.toString(),
    });
    const tok = await tokRes.json();
    if (!tokRes.ok || !tok.access_token) {
      throw new Error(tok.error_description || tok.error || "Twitter/X token exchange failed");
    }
    const meRes = await fetch(
      "https://api.x.com/2/users/me?user.fields=profile_image_url,name,username",
      {
        headers: { Authorization: `Bearer ${tok.access_token}` },
      }
    );
    const meJson = await meRes.json();
    const user = meJson?.data;
    if (!meRes.ok || !user?.id) {
      throw new Error("Twitter/X user lookup failed");
    }
    const avatar = String(user.profile_image_url || "").replace("_normal.", "_400x400.");
    return {
      provider: "x",
      providerUserId: String(user.id),
      providerUsername: String(user.username || ""),
      email: null,
      displayName: String(user.name || user.username || "X Explorer"),
      avatarUrl: avatar,
    };
  }

  throw new Error("Unsupported OAuth provider");
}

function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.end();
}

export function createAuthController({ postgres, redis, obs, sendJson, readJsonBody, getClientIp, isOriginAllowed }) {
  async function getAuthenticatedUser(req) {
    const cookies = parseCookies(req);
    const sessionId = verifySignedToken(cookies[SESSION_COOKIE]);
    if (!sessionId) return null;
    return await postgres.getSessionUser(sessionId);
  }

  async function requireAuthUser(req, res, traceId) {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      sendJson(res, 401, {
        ok: false,
        code: "ORBIT_AUTH_REQUIRED",
        summary: "Please sign in with an ORBIT account.",
        traceId,
      });
      return null;
    }
    return user;
  }

  async function issueSession(req, res, userId) {
    const sessionId = `sess_${crypto.randomBytes(24).toString("hex")}`;
    await postgres.createSession({
      id: sessionId,
      userId,
      expiresAt: Date.now() + SESSION_TTL_MS,
    });
    setSessionCookie(req, res, sessionId);
    return sessionId;
  }

  function rejectCrossOriginIfBrowser(req, res, traceId) {
    if (!isOriginAllowed(req)) {
      sendJson(res, 403, {
        ok: false,
        code: "ORBIT_CSRF_ORIGIN_DENIED",
        summary: "Cross-origin request rejected.",
        traceId,
      });
      return true;
    }
    return false;
  }

  async function handleHttpRequest({ req, res, parsedUrl, traceId }) {
    const pathname = parsedUrl.pathname;
    if (
      !pathname.startsWith("/api/auth/") &&
      !pathname.startsWith("/api/account/") &&
      !pathname.startsWith("/api/users/") &&
      pathname !== "/api/friends" &&
      !pathname.startsWith("/api/friends/") &&
      pathname !== "/api/teams" &&
      !pathname.startsWith("/api/teams/")
    ) {
      return false;
    }

    res.setHeader("Cache-Control", "no-store");

    // 1. Provider configuration & active session
    if (pathname === "/api/auth/providers" && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        providers: {
          google: isProviderConfigured("google"),
          github: isProviderConfigured("github"),
          x: isProviderConfigured("x"),
        },
      });
      return true;
    }

    if (pathname === "/api/auth/me" && req.method === "GET") {
      const user = await getAuthenticatedUser(req);
      sendJson(res, 200, {
        ok: true,
        authenticated: Boolean(user),
        user: user || null,
        providers: {
          google: isProviderConfigured("google"),
          github: isProviderConfigured("github"),
          x: isProviderConfigured("x"),
        },
      });
      return true;
    }

    // 2. Email/Password Registration & Sign In
    if (pathname === "/api/auth/register" && req.method === "POST") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const rl = await redis.checkRateLimit(`auth:reg:${getClientIp(req)}`, 15, 300);
      if (!rl.allowed) {
        sendJson(res, 429, { ok: false, code: "ORBIT_RATE_LIMITED", summary: "Too many sign-up attempts." });
        return true;
      }
      const body = await readJsonBody(req, 16 * 1024);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const displayName = String(body.displayName || "").trim();
      const rawUsername = String(body.username || "").trim();
      const username = rawUsername
        ? normalizeUsername(rawUsername)
        : await postgres.suggestUniqueUsername(email.split("@")[0] || displayName || "explorer");

      if (!EMAIL_RE.test(email)) {
        sendJson(res, 400, { ok: false, code: "ORBIT_INVALID_EMAIL", summary: "Please enter a valid email address." });
        return true;
      }
      if (password.length < 8 || password.length > 128) {
        sendJson(res, 400, {
          ok: false,
          code: "ORBIT_INVALID_PASSWORD",
          summary: "Password must be between 8 and 128 characters.",
        });
        return true;
      }
      if (!isValidUsername(username)) {
        sendJson(res, 400, {
          ok: false,
          code: "ORBIT_INVALID_USERNAME",
          summary:
            "Username must be 3-24 characters starting with a letter (lowercase letters, numbers, underscores).",
        });
        return true;
      }

      const passwordHash = hashPassword(password);
      const user = await postgres.createUser({
        username,
        email,
        displayName: displayName || username,
        authProvider: "email",
        passwordHash,
      });
      await issueSession(req, res, user.id);
      obs?.logEvent("info", "auth.register", { userId: user.id, username: user.username });
      sendJson(res, 200, { ok: true, user });
      return true;
    }

    if (pathname === "/api/auth/login" && req.method === "POST") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const rl = await redis.checkRateLimit(`auth:login:${getClientIp(req)}`, 20, 300);
      if (!rl.allowed) {
        sendJson(res, 429, { ok: false, code: "ORBIT_RATE_LIMITED", summary: "Too many login attempts." });
        return true;
      }
      const body = await readJsonBody(req, 16 * 1024);
      const identifier = String(body.identifier || body.email || "").trim();
      const password = String(body.password || "");
      if (!identifier || !password) {
        sendJson(res, 400, { ok: false, code: "ORBIT_AUTH_MISSING_FIELDS", summary: "Email/@username and password are required." });
        return true;
      }
      const found = await postgres.getUserWithPasswordByIdentifier(identifier);
      if (!found || !found.passwordHash || !verifyPassword(password, found.passwordHash)) {
        sendJson(res, 401, {
          ok: false,
          code: "ORBIT_INVALID_CREDENTIALS",
          summary: found && !found.passwordHash
            ? "This account uses SSO sign-in. Continue with Google, GitHub, or Twitter."
            : "Invalid email/@username or password.",
        });
        return true;
      }
      await issueSession(req, res, found.user.id);
      obs?.logEvent("info", "auth.login", { userId: found.user.id, method: "password" });
      sendJson(res, 200, { ok: true, user: found.user });
      return true;
    }

    if (pathname === "/api/auth/logout" && req.method === "POST") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const cookies = parseCookies(req);
      const sessionId = verifySignedToken(cookies[SESSION_COOKIE]);
      if (sessionId) await postgres.deleteSession(sessionId);
      clearSessionCookie(req, res);
      sendJson(res, 200, { ok: true });
      return true;
    }

    // 3. OAuth 2.0 + PKCE Start & Callback (/api/auth/oauth/:provider, /api/auth/callback/:provider)
    const oauthStartMatch = pathname.match(/^\/api\/auth\/oauth\/(google|github|x)$/);
    if (oauthStartMatch && req.method === "GET") {
      const provider = oauthStartMatch[1];
      const nextPath = safeNextPath(parsedUrl.searchParams.get("next") || "/account");
      const mode = parsedUrl.searchParams.get("mode") === "link" ? "link" : "login";

      if (!isProviderConfigured(provider)) {
        const label = getProviderConfigs()[provider].name;
        const msg = `${label} SSO is not configured yet on this server (${provider.toUpperCase()}_CLIENT_ID / SECRET missing in environment).`;
        redirect(res, `/signin?auth_error=${encodeURIComponent(msg)}`);
        return true;
      }

      const activeUser = mode === "link" ? await getAuthenticatedUser(req) : null;
      const state = crypto.randomBytes(24).toString("base64url");
      const { verifier, challenge } = buildPkcePair();
      const baseUrl = getPublicBaseUrl(req);
      const redirectUri = `${baseUrl}/api/auth/callback/${provider}`;

      setOAuthStateCookie(req, res, {
        state,
        provider,
        verifier,
        nextPath,
        linkUserId: activeUser?.id || null,
        exp: Date.now() + OAUTH_TTL_MS,
      });

      const cfg = getProviderConfigs()[provider];
      let authUrl = "";
      if (provider === "google") {
        const qs = new URLSearchParams({
          client_id: cfg.clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: "openid email profile",
          state,
          code_challenge: challenge,
          code_challenge_method: "S256",
          prompt: "select_account",
        });
        authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`;
      } else if (provider === "github") {
        const qs = new URLSearchParams({
          client_id: cfg.clientId,
          redirect_uri: redirectUri,
          scope: "read:user user:email",
          state,
        });
        authUrl = `https://github.com/login/oauth/authorize?${qs.toString()}`;
      } else {
        const qs = new URLSearchParams({
          response_type: "code",
          client_id: cfg.clientId,
          redirect_uri: redirectUri,
          scope: "users.read tweet.read offline.access",
          state,
          code_challenge: challenge,
          code_challenge_method: "S256",
        });
        authUrl = `https://x.com/i/oauth2/authorize?${qs.toString()}`;
      }

      redirect(res, authUrl);
      return true;
    }

    const oauthCbMatch = pathname.match(/^\/api\/auth\/callback\/(google|github|x)$/);
    if (oauthCbMatch && req.method === "GET") {
      const provider = oauthCbMatch[1];
      const errParam = parsedUrl.searchParams.get("error_description") || parsedUrl.searchParams.get("error");
      const code = parsedUrl.searchParams.get("code") || "";
      const stateParam = parsedUrl.searchParams.get("state") || "";
      const saved = readOAuthStateCookie(req);
      clearOAuthStateCookie(req, res);

      if (errParam) {
        redirect(res, `/signin?auth_error=${encodeURIComponent(errParam.slice(0, 160))}`);
        return true;
      }

      if (
        !saved ||
        saved.provider !== provider ||
        !saved.state ||
        !stateParam ||
        saved.state !== stateParam ||
        Date.now() > Number(saved.exp || 0) ||
        !code
      ) {
        redirect(
          res,
          `/signin?auth_error=${encodeURIComponent("OAuth session expired or invalid CSRF state. Please try again.")}`
        );
        return true;
      }

      try {
        const baseUrl = getPublicBaseUrl(req);
        const redirectUri = `${baseUrl}/api/auth/callback/${provider}`;
        const profile = await exchangeOAuthCode({
          provider,
          code,
          codeVerifier: saved.verifier || "",
          redirectUri,
        });
        const user = await postgres.upsertOAuthUser({
          ...profile,
          linkToUserId: saved.linkUserId || null,
        });
        await issueSession(req, res, user.id);
        obs?.logEvent("info", "auth.oauth.success", { provider, userId: user.id, username: user.username });
        redirect(res, safeNextPath(saved.nextPath || "/account"));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "OAuth sign-in failed";
        obs?.recordDiagnostic(
          createDiagnostic({
            code: "ORBIT_OAUTH_CALLBACK_FAILED",
            severity: "error",
            subsystem: "auth",
            sourceFile: "server/auth.mjs",
            summary: `${provider} OAuth callback failed.`,
            rootCause: msg,
            remediation: [`Verify ${provider.toUpperCase()} callback URL matches ${getPublicBaseUrl(req)}/api/auth/callback/${provider}`],
            traceId,
          })
        );
        redirect(res, `/signin?auth_error=${encodeURIComponent(msg.slice(0, 160))}`);
      }
      return true;
    }

    // 4. Account Profile & Username Endpoints
    if (pathname === "/api/account/profile" && req.method === "PATCH") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      const body = await readJsonBody(req, 16 * 1024);
      const updated = await postgres.updateUserProfile(actor.id, {
        username: body.username,
        displayName: body.displayName,
        bio: body.bio,
        avatarUrl: body.avatarUrl,
      });
      sendJson(res, 200, { ok: true, user: updated });
      return true;
    }

    if (pathname === "/api/users/check-username" && req.method === "GET") {
      const raw = parsedUrl.searchParams.get("u") || "";
      const normalized = normalizeUsername(raw);
      const viewer = await getAuthenticatedUser(req);
      const valid = isValidUsername(normalized);
      const available = valid ? await postgres.isUsernameAvailable(normalized, viewer?.id || null) : false;
      sendJson(res, 200, { ok: true, normalized, valid, available });
      return true;
    }

    if (pathname === "/api/users/search" && req.method === "GET") {
      const q = parsedUrl.searchParams.get("q") || "";
      const viewer = await getAuthenticatedUser(req);
      const users = await postgres.searchUsers({ q, viewerUserId: viewer?.id || null });
      sendJson(res, 200, { ok: true, users });
      return true;
    }

    const userProfileMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_]{2,32})$/);
    if (userProfileMatch && req.method === "GET") {
      const viewer = await getAuthenticatedUser(req);
      const data = await postgres.getPublicProfile(userProfileMatch[1], viewer?.id || null);
      if (!data) {
        sendJson(res, 404, { ok: false, code: "ORBIT_USER_NOT_FOUND", summary: "User profile not found.", traceId });
        return true;
      }
      sendJson(res, 200, { ok: true, ...data });
      return true;
    }

    // 5. Friends Endpoints (Strictly Registered ORBIT Accounts)
    if (pathname === "/api/friends" && req.method === "GET") {
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      const overview = await postgres.listFriendsOverview(actor.id);
      sendJson(res, 200, { ok: true, ...overview });
      return true;
    }

    if (pathname === "/api/friends/request" && req.method === "POST") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      const rl = await redis.checkRateLimit(`friends:${actor.id}`, 30, 60);
      if (!rl.allowed) {
        sendJson(res, 429, { ok: false, code: "ORBIT_RATE_LIMITED" });
        return true;
      }
      const body = await readJsonBody(req, 8 * 1024);
      const result = await postgres.sendFriendRequest({
        fromUserId: actor.id,
        toUsername: body.username || "",
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    const friendReqRespondMatch = pathname.match(/^\/api\/friends\/requests\/([a-zA-Z0-9_-]{3,80})\/respond$/);
    if (friendReqRespondMatch && req.method === "POST") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      const body = await readJsonBody(req, 8 * 1024);
      const action = body.action === "accept" ? "accept" : body.action === "cancel" ? "cancel" : "decline";
      const result = await postgres.respondFriendRequest({
        requestId: friendReqRespondMatch[1],
        actorUserId: actor.id,
        action,
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    const friendRemoveMatch = pathname.match(/^\/api\/friends\/([a-zA-Z0-9_-]{3,80})$/);
    if (friendRemoveMatch && req.method === "DELETE") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      await postgres.removeFriend({ userId: actor.id, friendUserId: friendRemoveMatch[1] });
      sendJson(res, 200, { ok: true });
      return true;
    }

    // 6. Teams Endpoints (Strictly Registered ORBIT Accounts)
    if (pathname === "/api/teams" && req.method === "GET") {
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      const teams = await postgres.listTeamsForUser(actor.id);
      sendJson(res, 200, { ok: true, teams });
      return true;
    }

    if (pathname === "/api/teams" && req.method === "POST") {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      const rl = await redis.checkRateLimit(`teams:${actor.id}`, 15, 60);
      if (!rl.allowed) {
        sendJson(res, 429, { ok: false, code: "ORBIT_RATE_LIMITED" });
        return true;
      }
      const body = await readJsonBody(req, 16 * 1024);
      const result = await postgres.createTeam({
        ownerUserId: actor.id,
        name: body.name,
        description: body.description,
        memberUsernames: body.memberUsernames,
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    const teamActionMatch = pathname.match(
      /^\/api\/teams\/([a-zA-Z0-9_-]{3,80})(?:\/(members|respond))?(?:\/([a-zA-Z0-9_-]{3,80}))?$/
    );
    if (teamActionMatch) {
      if (rejectCrossOriginIfBrowser(req, res, traceId)) return true;
      const actor = await requireAuthUser(req, res, traceId);
      if (!actor) return true;
      const [, teamId, sub, targetId] = teamActionMatch;

      if (sub === "members" && !targetId && req.method === "POST") {
        const body = await readJsonBody(req, 8 * 1024);
        const team = await postgres.addTeamMember({
          teamId,
          actorUserId: actor.id,
          username: body.username || "",
        });
        sendJson(res, 200, { ok: true, team });
        return true;
      }

      if (sub === "respond" && req.method === "POST") {
        const body = await readJsonBody(req, 8 * 1024);
        const action = body.action === "accept" ? "accept" : "decline";
        const team = await postgres.respondTeamInvite({ teamId, userId: actor.id, action });
        sendJson(res, 200, { ok: true, team });
        return true;
      }

      if (sub === "members" && targetId && req.method === "DELETE") {
        const team = await postgres.removeTeamMember({
          teamId,
          actorUserId: actor.id,
          targetUserId: targetId,
        });
        sendJson(res, 200, { ok: true, team });
        return true;
      }

      if (!sub && req.method === "DELETE") {
        const deleted = await postgres.deleteTeam({ teamId, ownerUserId: actor.id });
        sendJson(res, deleted ? 200 : 403, { ok: deleted });
        return true;
      }
    }

    return false;
  }

  return {
    getAuthenticatedUser,
    handleHttpRequest,
  };
}
