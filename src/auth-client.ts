import { AUTH_STORAGE_KEY } from "./landing-ui-keys.ts";
import type { PlanetRecord } from "./planet-store.ts";

export type OAuthProviderId = "google" | "github" | "x";

export interface ConnectedOAuthProvider {
  provider: string;
  providerUsername: string;
  avatarUrl: string;
}

export interface OrbitUser {
  id: string;
  username: string;
  email: string | null;
  displayName: string;
  avatarUrl: string;
  bio: string;
  authProvider: string;
  hasPassword: boolean;
  providers: ConnectedOAuthProvider[];
  createdAt: number;
  updatedAt: number;
}

export interface PublicOrbitUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  bio: string;
  createdAt: number;
  friendshipStatus?: "none" | "outgoing" | "incoming" | "friends" | "self";
  friendRequestId?: string | null;
}

export interface FriendRequestEntry {
  id: string;
  user: PublicOrbitUser;
  createdAt: number;
}

export interface FriendsOverview {
  friends: FriendRequestEntry[];
  incoming: FriendRequestEntry[];
  outgoing: FriendRequestEntry[];
}

export interface TeamMemberInfo {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  role: "owner" | "admin" | "member";
  status: "invited" | "accepted";
}

export interface OrbitTeam {
  id: string;
  slug: string;
  name: string;
  description: string;
  ownerUserId: string;
  createdAt: number;
  viewerRole: "owner" | "admin" | "member";
  viewerStatus: "invited" | "accepted";
  members: TeamMemberInfo[];
}

export interface ProviderAvailability {
  google: boolean;
  github: boolean;
  x: boolean;
}

let cachedUser: OrbitUser | null = null;
let cachedProviders: ProviderAvailability = { google: false, github: false, x: false };
const authListeners = new Set<(user: OrbitUser | null) => void>();

export function getCachedAuthUser(): OrbitUser | null {
  return cachedUser;
}

export function getCachedProviders(): ProviderAvailability {
  return cachedProviders;
}

export function subscribeAuthUser(cb: (user: OrbitUser | null) => void): () => void {
  authListeners.add(cb);
  return () => authListeners.delete(cb);
}

function setCachedAuthUser(user: OrbitUser | null): void {
  cachedUser = user;
  try {
    if (user?.username) {
      localStorage.setItem(AUTH_STORAGE_KEY, user.username);
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  for (const cb of authListeners) {
    cb(user);
  }
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    ok?: boolean;
    summary?: string;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.summary || data.message || `Request failed (${res.status})`);
  }
  return data;
}

export async function hydrateAuthSession(): Promise<{
  user: OrbitUser | null;
  providers: ProviderAvailability;
}> {
  try {
    const data = await apiJson<{
      ok: boolean;
      authenticated: boolean;
      user: OrbitUser | null;
      providers?: ProviderAvailability;
    }>("/api/auth/me", { method: "GET" });
    if (data.providers) {
      cachedProviders = data.providers;
    }
    setCachedAuthUser(data.authenticated ? data.user : null);
    return {
      user: data.authenticated ? data.user : null,
      providers: cachedProviders,
    };
  } catch {
    setCachedAuthUser(null);
    return { user: null, providers: cachedProviders };
  }
}

export async function registerAccount(input: {
  username: string;
  email: string;
  password: string;
  displayName?: string;
}): Promise<OrbitUser> {
  const data = await apiJson<{ ok: boolean; user: OrbitUser }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify(input),
  });
  setCachedAuthUser(data.user);
  return data.user;
}

export async function loginAccount(input: {
  identifier: string;
  password: string;
}): Promise<OrbitUser> {
  const data = await apiJson<{ ok: boolean; user: OrbitUser }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
  setCachedAuthUser(data.user);
  return data.user;
}

export async function logoutAccount(): Promise<void> {
  try {
    await apiJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
  } catch {
    // clear locally even on network error
  }
  setCachedAuthUser(null);
}

export function startOAuthFlow(
  provider: OAuthProviderId,
  nextPath = "/account",
  linkMode = false
): void {
  const params = new URLSearchParams({
    next: nextPath.startsWith("/") ? nextPath : "/account",
  });
  if (linkMode) params.set("mode", "link");
  window.location.assign(`/api/auth/oauth/${provider}?${params.toString()}`);
}

export async function checkUsernameAvailable(username: string): Promise<{
  normalized: string;
  valid: boolean;
  available: boolean;
}> {
  return await apiJson(`/api/users/check-username?u=${encodeURIComponent(username)}`, {
    method: "GET",
  });
}

export async function updateAccountProfile(input: {
  username?: string;
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
}): Promise<OrbitUser> {
  const data = await apiJson<{ ok: boolean; user: OrbitUser }>("/api/account/profile", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  setCachedAuthUser(data.user);
  return data.user;
}

export async function searchOrbitUsers(query: string): Promise<PublicOrbitUser[]> {
  const data = await apiJson<{ ok: boolean; users: PublicOrbitUser[] }>(
    `/api/users/search?q=${encodeURIComponent(query)}`,
    { method: "GET" }
  );
  return data.users || [];
}

export async function fetchPublicUserProfile(username: string): Promise<{
  profile: PublicOrbitUser;
  publicPlanets: Partial<PlanetRecord>[];
}> {
  const clean = username.trim().replace(/^@+/, "");
  return await apiJson(`/api/users/${encodeURIComponent(clean)}`, { method: "GET" });
}

export async function fetchFriendsOverview(): Promise<FriendsOverview> {
  return await apiJson("/api/friends", { method: "GET" });
}

export async function sendFriendRequest(username: string): Promise<{
  status: "outgoing" | "friends";
  requestId: string;
  target: PublicOrbitUser;
}> {
  return await apiJson("/api/friends/request", {
    method: "POST",
    body: JSON.stringify({ username }),
  });
}

export async function respondFriendRequest(
  requestId: string,
  action: "accept" | "decline" | "cancel"
): Promise<{ status: string }> {
  return await apiJson(`/api/friends/requests/${encodeURIComponent(requestId)}/respond`, {
    method: "POST",
    body: JSON.stringify({ action }),
  });
}

export async function removeFriend(friendUserId: string): Promise<void> {
  await apiJson(`/api/friends/${encodeURIComponent(friendUserId)}`, { method: "DELETE" });
}

export async function fetchUserTeams(): Promise<OrbitTeam[]> {
  const data = await apiJson<{ ok: boolean; teams: OrbitTeam[] }>("/api/teams", { method: "GET" });
  return data.teams || [];
}

export async function createOrbitTeam(input: {
  name: string;
  description?: string;
  memberUsernames?: string[];
}): Promise<{ team: OrbitTeam; skippedUsernames: string[] }> {
  return await apiJson("/api/teams", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function addOrbitTeamMember(teamId: string, username: string): Promise<OrbitTeam> {
  const data = await apiJson<{ ok: boolean; team: OrbitTeam }>(
    `/api/teams/${encodeURIComponent(teamId)}/members`,
    {
      method: "POST",
      body: JSON.stringify({ username }),
    }
  );
  return data.team;
}

export async function respondOrbitTeamInvite(
  teamId: string,
  action: "accept" | "decline"
): Promise<OrbitTeam | null> {
  const data = await apiJson<{ ok: boolean; team: OrbitTeam | null }>(
    `/api/teams/${encodeURIComponent(teamId)}/respond`,
    {
      method: "POST",
      body: JSON.stringify({ action }),
    }
  );
  return data.team || null;
}

export async function removeOrbitTeamMember(teamId: string, targetUserId: string): Promise<OrbitTeam> {
  const data = await apiJson<{ ok: boolean; team: OrbitTeam }>(
    `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(targetUserId)}`,
    { method: "DELETE" }
  );
  return data.team;
}

export async function deleteOrbitTeam(teamId: string): Promise<void> {
  await apiJson(`/api/teams/${encodeURIComponent(teamId)}`, { method: "DELETE" });
}

export function getUserInitials(nameOrUsername: string): string {
  const clean = String(nameOrUsername || "OB").trim().replace(/^@+/, "");
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || "OB";
}

export function buildAvatarNode(
  user: { avatarUrl?: string; displayName?: string; username?: string },
  sizeClass = "is-sm"
): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = `orbit-avatar ${sizeClass}`;
  const initials = getUserInitials(user.displayName || user.username || "OR");

  const fallback = document.createElement("span");
  fallback.className = "orbit-avatar-initials";
  fallback.textContent = initials;

  if (user.avatarUrl) {
    const img = document.createElement("img");
    img.className = "orbit-avatar-img";
    img.src = user.avatarUrl;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      img.remove();
      wrap.append(fallback);
    });
    wrap.append(img);
  } else {
    wrap.append(fallback);
  }
  return wrap;
}
