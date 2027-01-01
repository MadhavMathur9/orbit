import {
  addOrbitTeamMember,
  buildAvatarNode,
  checkUsernameAvailable,
  createOrbitTeam,
  deleteOrbitTeam,
  fetchFriendsOverview,
  fetchPublicUserProfile,
  fetchUserTeams,
  getCachedAuthUser,
  getCachedProviders,
  removeFriend,
  removeOrbitTeamMember,
  respondFriendRequest,
  respondOrbitTeamInvite,
  searchOrbitUsers,
  sendFriendRequest,
  startOAuthFlow,
  updateAccountProfile,
  type OAuthProviderId,
  type OrbitTeam,
  type OrbitUser,
  type PublicOrbitUser,
} from "./auth-client.ts";
import { formatCategoryLabel } from "./planet-store.ts";

export type AccountTab = "profile" | "friends" | "teams";

export interface AccountControllerDeps {
  onNavigateProfile: (username: string) => void;
  onOpenAccount: (tab?: AccountTab) => void;
  onOpenPlanet: (slug: string) => void;
  onOpenSignIn: () => void;
  onSpawnTeamPlanet: (opts: { title: string; description: string }) => void;
  onUserUpdated: (user: OrbitUser | null) => void;
}

export interface AccountController {
  renderAccountPage: (tab?: AccountTab) => void;
  renderPublicProfilePage: (username: string) => void;
}

export function createAccountController(deps: AccountControllerDeps): AccountController {
  const accountGuestBox = document.getElementById("account-guest-gate");
  const accountShell = document.getElementById("account-main-shell");
  const accountHeroAvatar = document.getElementById("account-hero-avatar");
  const accountHeroName = document.getElementById("account-hero-name");
  const accountHeroHandle = document.getElementById("account-hero-handle");
  const accountShareUrl = document.getElementById("account-share-url");
  const accountCopyLinkBtn = document.getElementById("account-copy-link-btn") as HTMLButtonElement | null;
  const accountViewPublicBtn = document.getElementById("account-view-public-btn") as HTMLButtonElement | null;
  const accountGuestSignInBtn = document.getElementById("account-guest-signin-btn") as HTMLButtonElement | null;

  const accountTabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-account-tab]"));
  const accountTabPanels = Array.from(document.querySelectorAll<HTMLElement>("[data-account-panel]"));
  const accountFriendsBadge = document.getElementById("account-friends-badge");
  const accountTeamsBadge = document.getElementById("account-teams-badge");

  // Profile Form
  const profileForm = document.getElementById("account-profile-form") as HTMLFormElement | null;
  const profileUsernameInput = document.getElementById("acc-username") as HTMLInputElement | null;
  const profileUsernameStatus = document.getElementById("acc-username-status");
  const profileDisplayInput = document.getElementById("acc-display-name") as HTMLInputElement | null;
  const profileBioInput = document.getElementById("acc-bio") as HTMLTextAreaElement | null;
  const profileAvatarInput = document.getElementById("acc-avatar-url") as HTMLInputElement | null;
  const profileFeedback = document.getElementById("acc-profile-feedback");
  const ssoLinkContainer = document.getElementById("acc-sso-connections");

  // Friends Elements
  const friendAddForm = document.getElementById("acc-friend-add-form") as HTMLFormElement | null;
  const friendUsernameInput = document.getElementById("acc-friend-username") as HTMLInputElement | null;
  const friendSearchResults = document.getElementById("acc-friend-search-results");
  const friendFeedback = document.getElementById("acc-friend-feedback");
  const friendIncomingList = document.getElementById("acc-friends-incoming");
  const friendOutgoingList = document.getElementById("acc-friends-outgoing");
  const friendAcceptedList = document.getElementById("acc-friends-list");

  // Teams Elements
  const teamCreateForm = document.getElementById("acc-team-create-form") as HTMLFormElement | null;
  const teamNameInput = document.getElementById("acc-team-name") as HTMLInputElement | null;
  const teamDescInput = document.getElementById("acc-team-desc") as HTMLInputElement | null;
  const teamInviteMembersInput = document.getElementById("acc-team-members") as HTMLInputElement | null;
  const teamFriendPicks = document.getElementById("acc-team-friend-picks");
  const teamFeedback = document.getElementById("acc-team-feedback");
  const teamsListEl = document.getElementById("acc-teams-list");

  // Public User Profile (/u/:username)
  const pubLoadingEl = document.getElementById("user-prof-loading");
  const pubNotFoundEl = document.getElementById("user-prof-not-found");
  const pubContentEl = document.getElementById("user-prof-content");
  const pubAvatarHost = document.getElementById("user-prof-avatar");
  const pubNameEl = document.getElementById("user-prof-name");
  const pubUsernameEl = document.getElementById("user-prof-username");
  const pubBioEl = document.getElementById("user-prof-bio");
  const pubJoinedEl = document.getElementById("user-prof-joined");
  const pubCopyBtn = document.getElementById("user-prof-copy-btn") as HTMLButtonElement | null;
  const pubActionBtn = document.getElementById("user-prof-action-btn") as HTMLButtonElement | null;
  const pubPlanetsGrid = document.getElementById("user-prof-planets-grid");
  const pubPlanetsEmpty = document.getElementById("user-prof-planets-empty");

  let usernameTimer = 0;
  let searchTimer = 0;
  let selectedFriendUsernames = new Set<string>();
  let latestFriends: PublicOrbitUser[] = [];

  const setActiveTab = (tab: AccountTab): void => {
    for (const b of accountTabs) {
      const on = b.dataset.accountTab === tab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    }
    for (const p of accountTabPanels) {
      p.hidden = p.dataset.accountPanel !== tab;
    }
  };

  for (const btn of accountTabs) {
    btn.addEventListener("click", () => {
      const t = (btn.dataset.accountTab || "profile") as AccountTab;
      setActiveTab(t);
    });
  }

  accountGuestSignInBtn?.addEventListener("click", () => deps.onOpenSignIn());

  const renderConnectedProviders = (user: OrbitUser): void => {
    if (!ssoLinkContainer) return;
    ssoLinkContainer.replaceChildren();
    const avail = getCachedProviders();
    const specs: Array<{ id: OAuthProviderId; label: string }> = [
      { id: "google", label: "Google" },
      { id: "github", label: "GitHub" },
      { id: "x", label: "Twitter" },
    ];

    for (const spec of specs) {
      const linked = user.providers.find((p) => p.provider === spec.id);
      const row = document.createElement("div");
      row.className = "acc-sso-row";

      const meta = document.createElement("div");
      meta.className = "acc-sso-meta";
      const title = document.createElement("strong");
      title.textContent = spec.label;
      const sub = document.createElement("span");
      if (linked) {
        sub.textContent = linked.providerUsername
          ? `Connected as @${linked.providerUsername.replace(/^@+/, "")}`
          : "Connected";
      } else if (!avail[spec.id]) {
        sub.textContent = "Server OAuth credentials not configured yet";
      } else {
        sub.textContent = "Not connected";
      }
      meta.append(title, sub);

      const actionWrap = document.createElement("div");
      if (linked) {
        const badge = document.createElement("span");
        badge.className = "acc-badge-connected";
        badge.textContent = "Connected";
        actionWrap.append(badge);
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-secondary btn-sm";
        btn.textContent = `Connect ${spec.label}`;
        btn.disabled = !avail[spec.id];
        if (!avail[spec.id]) {
          btn.title = `${spec.label} OAuth requires CLIENT_ID & CLIENT_SECRET configured on server.`;
        }
        btn.addEventListener("click", () => startOAuthFlow(spec.id, "/account", true));
        actionWrap.append(btn);
      }

      row.append(meta, actionWrap);
      ssoLinkContainer.append(row);
    }
  };

  profileUsernameInput?.addEventListener("input", () => {
    window.clearTimeout(usernameTimer);
    const val = profileUsernameInput.value.trim().replace(/^@+/, "");
    if (!profileUsernameStatus) return;
    if (!val) {
      profileUsernameStatus.textContent = "";
      return;
    }
    const me = getCachedAuthUser();
    if (me && val.toLowerCase() === me.username.toLowerCase()) {
      profileUsernameStatus.textContent = `@${me.username} · Your current username`;
      profileUsernameStatus.className = "acc-status-note is-ok";
      return;
    }
    profileUsernameStatus.textContent = "Checking availability...";
    profileUsernameStatus.className = "acc-status-note";
    usernameTimer = window.setTimeout(async () => {
      try {
        const res = await checkUsernameAvailable(val);
        if (!res.valid) {
          profileUsernameStatus.textContent =
            "Must be 3-24 chars starting with a letter (a-z, 0-9, _).";
          profileUsernameStatus.className = "acc-status-note is-err";
        } else if (res.available) {
          profileUsernameStatus.textContent = `@${res.normalized} is available`;
          profileUsernameStatus.className = "acc-status-note is-ok";
        } else {
          profileUsernameStatus.textContent = `@${res.normalized} is already taken`;
          profileUsernameStatus.className = "acc-status-note is-err";
        }
      } catch {
        profileUsernameStatus.textContent = "";
      }
    }, 240);
  });

  profileForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!profileFeedback) return;
    profileFeedback.textContent = "Saving...";
    profileFeedback.className = "acc-feedback";
    try {
      const updated = await updateAccountProfile({
        username: profileUsernameInput?.value.trim(),
        displayName: profileDisplayInput?.value.trim(),
        bio: profileBioInput?.value.trim(),
        avatarUrl: profileAvatarInput?.value.trim() || "",
      });
      deps.onUserUpdated(updated);
      profileFeedback.textContent = "Account settings saved.";
      profileFeedback.className = "acc-feedback is-ok";
      renderAccountHero(updated);
    } catch (err) {
      profileFeedback.textContent = err instanceof Error ? err.message : "Failed to save settings.";
      profileFeedback.className = "acc-feedback is-err";
    }
  });

  const renderAccountHero = (user: OrbitUser): void => {
    if (accountHeroAvatar) {
      accountHeroAvatar.replaceChildren(buildAvatarNode(user, "is-lg"));
    }
    if (accountHeroName) accountHeroName.textContent = user.displayName || user.username;
    if (accountHeroHandle) accountHeroHandle.textContent = `@${user.username}`;
    const url = `${window.location.origin}/u/${user.username}`;
    if (accountShareUrl) accountShareUrl.textContent = url;
    if (accountCopyLinkBtn) {
      accountCopyLinkBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(url);
          accountCopyLinkBtn.textContent = "Copied";
          window.setTimeout(() => {
            accountCopyLinkBtn.textContent = "Copy Share Link";
          }, 1500);
        } catch {
          // ignore
        }
      };
    }
    if (accountViewPublicBtn) {
      accountViewPublicBtn.onclick = () => deps.onNavigateProfile(user.username);
    }
  };

  const renderSearchResults = (users: PublicOrbitUser[]): void => {
    if (!friendSearchResults) return;
    friendSearchResults.replaceChildren();
    if (users.length === 0) {
      const empty = document.createElement("p");
      empty.className = "acc-muted-empty";
      empty.textContent = "No matching ORBIT accounts found.";
      friendSearchResults.append(empty);
      return;
    }

    for (const u of users) {
      const row = document.createElement("div");
      row.className = "acc-user-row";

      const left = document.createElement("button");
      left.type = "button";
      left.className = "acc-user-ident";
      left.addEventListener("click", () => deps.onNavigateProfile(u.username));
      left.append(buildAvatarNode(u, "is-sm"));
      const txt = document.createElement("span");
      txt.className = "acc-user-text";
      const nm = document.createElement("strong");
      nm.textContent = u.displayName;
      const hd = document.createElement("span");
      hd.textContent = `@${u.username}`;
      txt.append(nm, hd);
      left.append(txt);

      const act = document.createElement("div");
      act.className = "acc-user-actions";

      const viewBtn = document.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "btn btn-secondary btn-xs";
      viewBtn.textContent = "Profile";
      viewBtn.addEventListener("click", () => deps.onNavigateProfile(u.username));
      act.append(viewBtn);

      if (u.friendshipStatus === "friends") {
        const badge = document.createElement("span");
        badge.className = "acc-badge-connected";
        badge.textContent = "Friends";
        act.append(badge);
      } else if (u.friendshipStatus === "outgoing") {
        const badge = document.createElement("span");
        badge.className = "acc-badge-muted";
        badge.textContent = "Sent";
        act.append(badge);
      } else if (u.friendshipStatus === "incoming" && u.friendRequestId) {
        const accBtn = document.createElement("button");
        accBtn.type = "button";
        accBtn.className = "btn btn-blue btn-xs";
        accBtn.textContent = "Accept";
        accBtn.addEventListener("click", async () => {
          await respondFriendRequest(u.friendRequestId!, "accept");
          await refreshFriendsUi();
          if (friendUsernameInput?.value.trim()) {
            renderSearchResults(await searchOrbitUsers(friendUsernameInput.value.trim()));
          }
        });
        act.append(accBtn);
      } else if (u.friendshipStatus !== "self") {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "btn btn-primary btn-xs";
        addBtn.textContent = "Add Friend";
        addBtn.addEventListener("click", async () => {
          try {
            await sendFriendRequest(u.username);
            await refreshFriendsUi();
            if (friendUsernameInput?.value.trim()) {
              renderSearchResults(await searchOrbitUsers(friendUsernameInput.value.trim()));
            }
          } catch (err) {
            if (friendFeedback) {
              friendFeedback.textContent =
                err instanceof Error ? err.message : "Could not send request.";
              friendFeedback.className = "acc-feedback is-err";
            }
          }
        });
        act.append(addBtn);
      }

      row.append(left, act);
      friendSearchResults.append(row);
    }
  };

  friendUsernameInput?.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    const q = friendUsernameInput.value.trim().replace(/^@+/, "");
    if (!q) {
      friendSearchResults?.replaceChildren();
      return;
    }
    searchTimer = window.setTimeout(async () => {
      try {
        const list = await searchOrbitUsers(q);
        renderSearchResults(list);
      } catch {
        // ignore transient search errors
      }
    }, 220);
  });

  friendAddForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = friendUsernameInput?.value.trim() || "";
    if (!raw) return;
    if (friendFeedback) {
      friendFeedback.textContent = "Sending friend request...";
      friendFeedback.className = "acc-feedback";
    }
    try {
      const res = await sendFriendRequest(raw);
      if (friendUsernameInput) friendUsernameInput.value = "";
      friendSearchResults?.replaceChildren();
      if (friendFeedback) {
        friendFeedback.textContent =
          res.status === "friends"
            ? `You are now friends with @${res.target.username}.`
            : `Friend request sent to @${res.target.username}.`;
        friendFeedback.className = "acc-feedback is-ok";
      }
      await refreshFriendsUi();
    } catch (err) {
      if (friendFeedback) {
        friendFeedback.textContent =
          err instanceof Error ? err.message : "Failed to send friend request.";
        friendFeedback.className = "acc-feedback is-err";
      }
    }
  });

  const renderFriendPickPills = (): void => {
    if (!teamFriendPicks) return;
    teamFriendPicks.replaceChildren();
    if (latestFriends.length === 0) {
      const note = document.createElement("span");
      note.className = "acc-muted-empty";
      note.textContent = "No friends added yet — you can still invite any @username below.";
      teamFriendPicks.append(note);
      return;
    }
    for (const f of latestFriends) {
      const pill = document.createElement("button");
      pill.type = "button";
      const on = selectedFriendUsernames.has(f.username);
      pill.className = `acc-pick-pill ${on ? "is-active" : ""}`;
      pill.textContent = `@${f.username}`;
      pill.addEventListener("click", () => {
        if (selectedFriendUsernames.has(f.username)) {
          selectedFriendUsernames.delete(f.username);
        } else {
          selectedFriendUsernames.add(f.username);
        }
        renderFriendPickPills();
      });
      teamFriendPicks.append(pill);
    }
  };

  const refreshFriendsUi = async (): Promise<void> => {
    try {
      const overview = await fetchFriendsOverview();
      latestFriends = overview.friends.map((f) => f.user);
      renderFriendPickPills();

      if (accountFriendsBadge) {
        const count = overview.incoming.length;
        accountFriendsBadge.textContent = String(count);
        accountFriendsBadge.hidden = count === 0;
      }

      if (friendIncomingList) {
        friendIncomingList.replaceChildren();
        if (overview.incoming.length === 0) {
          friendIncomingList.innerHTML = `<p class="acc-muted-empty">No incoming friend requests.</p>`;
        } else {
          for (const item of overview.incoming) {
            const row = document.createElement("div");
            row.className = "acc-user-row";
            const left = document.createElement("button");
            left.type = "button";
            left.className = "acc-user-ident";
            left.addEventListener("click", () => deps.onNavigateProfile(item.user.username));
            left.append(buildAvatarNode(item.user, "is-sm"));
            const txt = document.createElement("span");
            txt.className = "acc-user-text";
            const strongName = document.createElement("strong");
            strongName.textContent = item.user.displayName;
            const handleSpan = document.createElement("span");
            handleSpan.textContent = `@${item.user.username}`;
            txt.append(strongName, handleSpan);
            left.append(txt);

            const act = document.createElement("div");
            act.className = "acc-user-actions";
            const acc = document.createElement("button");
            acc.type = "button";
            acc.className = "btn btn-blue btn-xs";
            acc.textContent = "Accept";
            acc.addEventListener("click", async () => {
              await respondFriendRequest(item.id, "accept");
              await refreshFriendsUi();
            });
            const dec = document.createElement("button");
            dec.type = "button";
            dec.className = "btn btn-secondary btn-xs";
            dec.textContent = "Decline";
            dec.addEventListener("click", async () => {
              await respondFriendRequest(item.id, "decline");
              await refreshFriendsUi();
            });
            act.append(acc, dec);
            row.append(left, act);
            friendIncomingList.append(row);
          }
        }
      }

      if (friendOutgoingList) {
        friendOutgoingList.replaceChildren();
        if (overview.outgoing.length === 0) {
          friendOutgoingList.innerHTML = `<p class="acc-muted-empty">No pending outgoing requests.</p>`;
        } else {
          for (const item of overview.outgoing) {
            const row = document.createElement("div");
            row.className = "acc-user-row";
            const left = document.createElement("button");
            left.type = "button";
            left.className = "acc-user-ident";
            left.addEventListener("click", () => deps.onNavigateProfile(item.user.username));
            left.append(buildAvatarNode(item.user, "is-sm"));
            const txt = document.createElement("span");
            txt.className = "acc-user-text";
            const strong = document.createElement("strong");
            strong.textContent = item.user.displayName;
            const span = document.createElement("span");
            span.textContent = `@${item.user.username}`;
            txt.append(strong, span);
            left.append(txt);

            const cancel = document.createElement("button");
            cancel.type = "button";
            cancel.className = "btn btn-secondary btn-xs";
            cancel.textContent = "Cancel";
            cancel.addEventListener("click", async () => {
              await respondFriendRequest(item.id, "cancel");
              await refreshFriendsUi();
            });
            row.append(left, cancel);
            friendOutgoingList.append(row);
          }
        }
      }

      if (friendAcceptedList) {
        friendAcceptedList.replaceChildren();
        if (overview.friends.length === 0) {
          friendAcceptedList.innerHTML = `<p class="acc-muted-empty">Search an exact @username above to add friends.</p>`;
        } else {
          for (const item of overview.friends) {
            const row = document.createElement("div");
            row.className = "acc-user-row";
            const left = document.createElement("button");
            left.type = "button";
            left.className = "acc-user-ident";
            left.addEventListener("click", () => deps.onNavigateProfile(item.user.username));
            left.append(buildAvatarNode(item.user, "is-sm"));
            const txt = document.createElement("span");
            txt.className = "acc-user-text";
            const strong = document.createElement("strong");
            strong.textContent = item.user.displayName;
            const span = document.createElement("span");
            span.textContent = `@${item.user.username}`;
            txt.append(strong, span);
            left.append(txt);

            const act = document.createElement("div");
            act.className = "acc-user-actions";
            const profBtn = document.createElement("button");
            profBtn.type = "button";
            profBtn.className = "btn btn-secondary btn-xs";
            profBtn.textContent = "Public Planets →";
            profBtn.addEventListener("click", () => deps.onNavigateProfile(item.user.username));
            const remBtn = document.createElement("button");
            remBtn.type = "button";
            remBtn.className = "dash-action-ghost";
            remBtn.textContent = "Remove";
            remBtn.addEventListener("click", async () => {
              await removeFriend(item.user.id);
              await refreshFriendsUi();
            });
            act.append(profBtn, remBtn);
            row.append(left, act);
            friendAcceptedList.append(row);
          }
        }
      }
    } catch {
      // ignore offline errors
    }
  };

  const renderTeamCard = (team: OrbitTeam, currentUser: OrbitUser): HTMLElement => {
    const card = document.createElement("article");
    card.className = "acc-team-card";

    const head = document.createElement("div");
    head.className = "acc-team-head";
    const info = document.createElement("div");
    const title = document.createElement("h4");
    title.className = "acc-team-title";
    title.textContent = team.name;
    const desc = document.createElement("p");
    desc.className = "acc-team-desc";
    desc.textContent =
      team.description ||
      `${team.members.length} ${team.members.length === 1 ? "member" : "members"} in team`;
    info.append(title, desc);

    const headRight = document.createElement("div");
    headRight.className = "acc-team-actions";
    if (team.viewerStatus === "invited") {
      const accBtn = document.createElement("button");
      accBtn.type = "button";
      accBtn.className = "btn btn-blue btn-xs";
      accBtn.textContent = "Accept Invite";
      accBtn.addEventListener("click", async () => {
        await respondOrbitTeamInvite(team.id, "accept");
        await refreshTeamsUi();
      });
      const decBtn = document.createElement("button");
      decBtn.type = "button";
      decBtn.className = "btn btn-secondary btn-xs";
      decBtn.textContent = "Decline";
      decBtn.addEventListener("click", async () => {
        await respondOrbitTeamInvite(team.id, "decline");
        await refreshTeamsUi();
      });
      headRight.append(accBtn, decBtn);
    } else {
      const launchBtn = document.createElement("button");
      launchBtn.type = "button";
      launchBtn.className = "btn btn-primary btn-xs";
      launchBtn.textContent = "Launch Team Planet →";
      launchBtn.addEventListener("click", () => {
        deps.onSpawnTeamPlanet({
          title: `${team.name} · Workspace`,
          description: team.description || `Shared Orbit workspace for team ${team.name}.`,
        });
      });
      headRight.append(launchBtn);
      if (team.ownerUserId === currentUser.id) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "dash-action-ghost";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async () => {
          await deleteOrbitTeam(team.id);
          await refreshTeamsUi();
        });
        headRight.append(delBtn);
      } else {
        const leaveBtn = document.createElement("button");
        leaveBtn.type = "button";
        leaveBtn.className = "dash-action-ghost";
        leaveBtn.textContent = "Leave";
        leaveBtn.addEventListener("click", async () => {
          await removeOrbitTeamMember(team.id, currentUser.id);
          await refreshTeamsUi();
        });
        headRight.append(leaveBtn);
      }
    }
    head.append(info, headRight);

    const roster = document.createElement("div");
    roster.className = "acc-team-roster";
    for (const m of team.members) {
      const chip = document.createElement("div");
      chip.className = "acc-team-member-chip";
      const linkBtn = document.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "acc-team-member-link";
      linkBtn.addEventListener("click", () => deps.onNavigateProfile(m.username));
      linkBtn.append(buildAvatarNode(m, "is-xs"));
      const lbl = document.createElement("span");
      lbl.textContent = `@${m.username}`;
      linkBtn.append(lbl);
      chip.append(linkBtn);

      if (m.role === "owner") {
        const role = document.createElement("span");
        role.className = "acc-role-tag";
        role.textContent = "OWNER";
        chip.append(role);
      } else if (m.status === "invited") {
        const inv = document.createElement("span");
        inv.className = "acc-badge-muted";
        inv.textContent = "Invited";
        chip.append(inv);
      }

      if (team.ownerUserId === currentUser.id && m.userId !== currentUser.id) {
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "acc-chip-x";
        rm.ariaLabel = `Remove @${m.username}`;
        rm.textContent = "×";
        rm.addEventListener("click", async () => {
          await removeOrbitTeamMember(team.id, m.userId);
          await refreshTeamsUi();
        });
        chip.append(rm);
      }
      roster.append(chip);
    }

    card.append(head, roster);

    if (team.ownerUserId === currentUser.id && team.viewerStatus === "accepted") {
      const inviteRow = document.createElement("form");
      inviteRow.className = "acc-team-invite-form";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "field-input acc-mini-input";
      input.placeholder = "Add ORBIT member by @username...";
      input.maxLength = 32;
      const btn = document.createElement("button");
      btn.type = "submit";
      btn.className = "btn btn-secondary btn-xs";
      btn.textContent = "Invite";
      const note = document.createElement("span");
      note.className = "acc-status-note";

      inviteRow.append(input, btn, note);
      inviteRow.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const uname = input.value.trim();
        if (!uname) return;
        note.textContent = "Adding...";
        note.className = "acc-status-note";
        try {
          await addOrbitTeamMember(team.id, uname);
          input.value = "";
          note.textContent = "";
          await refreshTeamsUi();
        } catch (err) {
          note.textContent = err instanceof Error ? err.message : "User not found.";
          note.className = "acc-status-note is-err";
        }
      });
      card.append(inviteRow);
    }

    return card;
  };

  const refreshTeamsUi = async (): Promise<void> => {
    const me = getCachedAuthUser();
    if (!me || !teamsListEl) return;
    try {
      const teams = await fetchUserTeams();
      if (accountTeamsBadge) {
        const pending = teams.filter((t) => t.viewerStatus === "invited").length;
        accountTeamsBadge.textContent = String(pending);
        accountTeamsBadge.hidden = pending === 0;
      }
      teamsListEl.replaceChildren();
      if (teams.length === 0) {
        teamsListEl.innerHTML = `<p class="acc-muted-empty">No teams yet. Create a team above and add friends or @usernames with an ORBIT account.</p>`;
        return;
      }
      for (const team of teams) {
        teamsListEl.append(renderTeamCard(team, me));
      }
    } catch {
      // ignore
    }
  };

  teamCreateForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = teamNameInput?.value.trim() || "";
    const description = teamDescInput?.value.trim() || "";
    const typedRaw = (teamInviteMembersInput?.value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const allMembers = Array.from(new Set([...selectedFriendUsernames, ...typedRaw]));

    if (teamFeedback) {
      teamFeedback.textContent = "Creating team...";
      teamFeedback.className = "acc-feedback";
    }
    try {
      const res = await createOrbitTeam({ name, description, memberUsernames: allMembers });
      if (teamNameInput) teamNameInput.value = "";
      if (teamDescInput) teamDescInput.value = "";
      if (teamInviteMembersInput) teamInviteMembersInput.value = "";
      selectedFriendUsernames = new Set<string>();
      renderFriendPickPills();
      if (teamFeedback) {
        teamFeedback.textContent = res.skippedUsernames.length
          ? `Created "${res.team.name}". Skipped unknown users: ${res.skippedUsernames.map((u) => `@${u}`).join(", ")}`
          : `Created team "${res.team.name}".`;
        teamFeedback.className = res.skippedUsernames.length ? "acc-feedback" : "acc-feedback is-ok";
      }
      await refreshTeamsUi();
    } catch (err) {
      if (teamFeedback) {
        teamFeedback.textContent = err instanceof Error ? err.message : "Could not create team.";
        teamFeedback.className = "acc-feedback is-err";
      }
    }
  });

  const renderAccountPage = (tab?: AccountTab): void => {
    if (tab) setActiveTab(tab);
    const user = getCachedAuthUser();
    if (!user) {
      if (accountGuestBox) accountGuestBox.hidden = false;
      if (accountShell) accountShell.hidden = true;
      return;
    }

    if (accountGuestBox) accountGuestBox.hidden = true;
    if (accountShell) accountShell.hidden = false;

    renderAccountHero(user);
    if (profileUsernameInput) profileUsernameInput.value = user.username;
    if (profileDisplayInput) profileDisplayInput.value = user.displayName;
    if (profileBioInput) profileBioInput.value = user.bio || "";
    if (profileAvatarInput) profileAvatarInput.value = user.avatarUrl || "";
    if (profileUsernameStatus) profileUsernameStatus.textContent = "";
    if (profileFeedback) profileFeedback.textContent = "";
    renderConnectedProviders(user);

    void refreshFriendsUi();
    void refreshTeamsUi();
  };

  const renderPublicProfilePage = async (username: string): Promise<void> => {
    if (pubLoadingEl) pubLoadingEl.hidden = false;
    if (pubNotFoundEl) pubNotFoundEl.hidden = true;
    if (pubContentEl) pubContentEl.hidden = true;

    try {
      const data = await fetchPublicUserProfile(username);
      const prof = data.profile;
      const planets = data.publicPlanets || [];

      if (pubLoadingEl) pubLoadingEl.hidden = true;
      if (pubContentEl) pubContentEl.hidden = false;

      if (pubAvatarHost) pubAvatarHost.replaceChildren(buildAvatarNode(prof, "is-xl"));
      if (pubNameEl) pubNameEl.textContent = prof.displayName || prof.username;
      if (pubUsernameEl) pubUsernameEl.textContent = `@${prof.username}`;
      if (pubBioEl) {
        pubBioEl.textContent =
          prof.bio || "Collaborates on ORBIT workspaces, documents, and spatial boards.";
      }
      if (pubJoinedEl) {
        const dt = new Date(prof.createdAt || Date.now()).toLocaleDateString(undefined, {
          month: "short",
          year: "numeric",
        });
        pubJoinedEl.textContent = `Joined ${dt}`;
      }

      const shareUrl = `${window.location.origin}/u/${prof.username}`;
      if (pubCopyBtn) {
        pubCopyBtn.onclick = async () => {
          try {
            await navigator.clipboard.writeText(shareUrl);
            pubCopyBtn.textContent = "Copied ID Link";
            window.setTimeout(() => {
              pubCopyBtn.textContent = "Copy ID Link";
            }, 1500);
          } catch {
            // ignore
          }
        };
      }

      const syncFriendBtn = (p: PublicOrbitUser): void => {
        if (!pubActionBtn) return;
        const me = getCachedAuthUser();
        pubActionBtn.disabled = false;
        if (!me) {
          pubActionBtn.className = "btn btn-blue btn-sm";
          pubActionBtn.textContent = "Sign in to Add Friend";
          pubActionBtn.onclick = () => deps.onOpenSignIn();
          return;
        }
        if (p.friendshipStatus === "self" || me.username.toLowerCase() === p.username.toLowerCase()) {
          pubActionBtn.className = "btn btn-secondary btn-sm";
          pubActionBtn.textContent = "Edit Account Settings";
          pubActionBtn.onclick = () => deps.onOpenAccount("profile");
          return;
        }
        if (p.friendshipStatus === "friends") {
          pubActionBtn.className = "btn btn-secondary btn-sm";
          pubActionBtn.textContent = "Friends ✓";
          pubActionBtn.disabled = true;
          return;
        }
        if (p.friendshipStatus === "outgoing") {
          pubActionBtn.className = "btn btn-secondary btn-sm";
          pubActionBtn.textContent = "Request Sent";
          pubActionBtn.disabled = true;
          return;
        }
        if (p.friendshipStatus === "incoming" && p.friendRequestId) {
          pubActionBtn.className = "btn btn-blue btn-sm";
          pubActionBtn.textContent = "Accept Friend Request";
          pubActionBtn.onclick = async () => {
            await respondFriendRequest(p.friendRequestId!, "accept");
            p.friendshipStatus = "friends";
            syncFriendBtn(p);
          };
          return;
        }
        pubActionBtn.className = "btn btn-blue btn-sm";
        pubActionBtn.textContent = "Add Friend";
        pubActionBtn.onclick = async () => {
          pubActionBtn.disabled = true;
          const res = await sendFriendRequest(p.username);
          p.friendshipStatus = res.status;
          syncFriendBtn(p);
        };
      };
      syncFriendBtn(prof);

      if (pubPlanetsGrid && pubPlanetsEmpty) {
        pubPlanetsGrid.replaceChildren();
        pubPlanetsEmpty.hidden = planets.length > 0;
        for (const p of planets) {
          if (!p.slug) continue;
          const card = document.createElement("article");
          card.className = "planet-card";

          const top = document.createElement("div");
          top.className = "planet-card-top";
          const cat = document.createElement("span");
          cat.className = "planet-cat";
          cat.textContent = formatCategoryLabel(p.category || "engineering").toUpperCase();
          const state = document.createElement("span");
          state.className = "planet-state";
          state.textContent = p.published?.mode === "snapshot" ? "SNAPSHOT" : "PUBLIC PLANET";
          top.append(cat, state);

          const h3 = document.createElement("h3");
          h3.className = "planet-name";
          h3.textContent = p.title || `Planet ${p.slug.toUpperCase()}`;

          const sum = document.createElement("p");
          sum.className = "planet-summary";
          sum.textContent = p.published?.summary || p.description || "Shared ORBIT workspace.";

          const footer = document.createElement("div");
          footer.className = "planet-card-footer";
          const slugBadge = document.createElement("span");
          slugBadge.className = "artefact-badge";
          slugBadge.textContent = `/p/${p.slug}`;
          const openBtn = document.createElement("button");
          openBtn.type = "button";
          openBtn.className = "card-action-btn";
          openBtn.textContent = "Open Planet →";
          openBtn.addEventListener("click", () => deps.onOpenPlanet(p.slug!));
          footer.append(slugBadge, openBtn);

          card.append(top, h3, sum, footer);
          pubPlanetsGrid.append(card);
        }
      }
    } catch {
      if (pubLoadingEl) pubLoadingEl.hidden = true;
      if (pubContentEl) pubContentEl.hidden = true;
      if (pubNotFoundEl) pubNotFoundEl.hidden = false;
    }
  };

  return {
    renderAccountPage,
    renderPublicProfilePage,
  };
}
