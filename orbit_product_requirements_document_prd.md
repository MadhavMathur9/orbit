# Orbit — Product Requirements Document (PRD)

**Document Status:** Draft v1.1  
**Product Philosophy:** *Start with nothing. Create something. Keep it if you want. Share it when you're ready.*  
**Convention Used Throughout This Document:**
* **[Confirmed]** — Locked product direction derived from the product plan, landing page prototype, and existing codebase.
* **[Recommended]** — Suggested design, technical, or product defaults to operationalise confirmed requirements.
* **[Proposed]** — Optional enhancements or post-MVP extensions for future consideration.

---

## 1. Executive Summary & Feature Prioritisation

Orbit is an account-optional, privacy-first collaborative environment where users spin up shared digital spaces called **Planets**. Each Planet unifies real-time chat, live document editing, a shared whiteboard, voice calls, and synchronised music playback inside a single flexible workspace—removing the friction of stitching together disconnected tools.

### Release Roadmap & Priority Matrix

| Capability Area | MVP (v0.1 — Core Loop) | Subsequent Releases (v1.0 — Persistence & Discovery) | Future (v2.0+ — Platform & Scale) |
| :--- | :--- | :--- | :--- |
| **Planet Lifecycle** | Instant account-optional Planet creation, invite links, temporary (ephemeral) rooms, private & unlisted visibility | Optional user accounts, "Save Planet" persistence toggle, public visibility, ownership transfer | Custom vanity URLs, Planet templates, scheduled/recurring Planets |
| **Collaborative Workspace** | Real-time chat, collaborative rich-text doc editor, Excalidraw-style whiteboard, resizable/collapsible split layout, basic export (MD, PNG/SVG, JSON/TXT) | Movable/dockable panel layouts, saved layout presets, multi-document & multi-board tabs per Planet, PDF/DOCX export | Plugin SDK, custom user-built workspace widgets (Kanban, code editor, timers) |
| **Voice & Comms** | Built-in WebRTC voice room, join/leave, mute/unmute, active speaker indicators | Individual participant volume sliders, noise suppression, push-to-talk, spatial/ambient audio controls | Video calls, screen sharing, spatial breakout zones |
| **Shared Music** | Single free/accessible provider integration, synced play/pause/seek, shared queue | Multi-provider adapters, saved Planet playlists, DJ-only vs open-queue permissions | Live radio/lo-fi ambient streams, custom user-hosted audio sources |
| **Privacy & Data** | Local-first browser storage (IndexedDB), zero-login participation, P2P data sync where feasible, explicit storage status badge | Optional E2EE for private Planets, encrypted cloud snapshots for saved Planets, one-click export & hard delete | Self-hostable signalling/relay servers, zero-knowledge vault sync |
| **Public Discovery** | Not in MVP (direct link sharing only) | Explore directory, categories, search, selective publishing (publish doc/board without chat), reporting & moderation | Community profiles, curated collections, public Planet forks/remixes |

---

## 2. Design System, Typography & Landing Page Specification

### 2.1 Visual Identity & Existing Prototype Baseline

**[Confirmed Direction]**  
Orbit follows **Minimalist Digital Futurism**: a dark, monochromatic interface grounded in obsidian black, space grey, silver, and white, paired with subtle particle/dot-matrix motifs, radial vignette, fine film-grain texture, and restrained telemetry styling. No neon accents, heavy gradients, or retro terminal tropes.

**Current Landing Page Implementation Status (`orbit-sim` + `OrbitEngine`):**
* **Already Built & Working:**
  * Zero-dependency **Rust + WebAssembly (`orbit_sim.wasm`)** simulation driving `21,000` particles across 4 procedural formations (`build_orb`, `build_constellation`, `build_kepler_corona`, `build_harmonic_gyro`) anchored in the bottom-right viewport.
  * **Raw WebGL 2.0 (`orbit-engine.ts`)** single-draw instanced ray-shaded sphere impostors with back-to-front radix sorting, adaptive DPR scaling, `prefers-reduced-motion` support, and a `render2DFallback` path.
  * Rich interactive physics: always-on auto-orbit, drag-to-orbit, scroll zoom, pointer wake repulsion, click shockwaves, scatter, automatic formation cycling, and first-visit `#hint-toast`.
  * Obsidian backdrop (`#040406`), radial vignette, subtle film-grain overlay, and top-left `ORBIT` mark.
* **Remaining Landing Page Work Before Launch:**
  * Migrate fonts in `index.html` from `Syne` + `Instrument Sans` to the confirmed typography stack (`Michroma`, `Sora`, `Geist`, `IBM Plex Mono`).
  * Add top navigation bar, left-aligned hero typography stack, and Primary/Secondary CTA buttons (`Create a Planet`, `Explore Planets`).
  * Ensure pointer/scroll events on UI overlays do not conflict with canvas drag-to-orbit or scroll-zoom interactions (e.g., disable canvas wheel-zoom when scrolling page sections, or scope zoom to hero-only/modifier key).
  * Build below-the-fold marketing sections (Workspace Preview, How Orbit Works, Public Planets Preview, Privacy Strip, Closing CTA).

### 2.2 Monochromatic Colour System **[Confirmed Base + Recommended Tokens]**

| Token | Hex | Usage |
| :--- | :--- | :--- |
| `--bg-void` | `#040406` | **[Confirmed]** Obsidian landing page canvas backdrop behind WebGL sphere |
| `--bg-surface-1` | `#0A0A0C` | Primary workspace chrome, panel backgrounds |
| `--bg-surface-2` | `#141417` | Elevated cards, floating toolbars, frosted-glass overlays, modals |
| `--bg-surface-3` | `#1E1E22` | Hover states, input fields, secondary buttons |
| `--border-subtle` | `#242429` | Panel dividers, hairlines, grid rules |
| `--border-active` | `#484852` | Focused inputs, active resize handles, selected states |
| `--text-primary` | `#F5F5F7` | Primary headings, active icons, key labels |
| `--text-secondary` | `#A1A1AA` | Body copy, inactive tabs, helper text |
| `--text-muted` | `#63636E` | Metadata telemetry, timestamps, placeholders, disabled states |
| `--accent-pure` | `#FFFFFF` | Primary CTA fill (with `#040406` label), active speaking ring |
| `--status-live` | `#E4E4E7` *(or muted `#4ADE80` if semantic colour is approved)* | Connection/live mic indicator — *see Decision D-09* |

### 2.3 Typography Specification

*Action Item:* Replace the current `Syne` + `Instrument Sans` Google Fonts import in `index.html` with the confirmed stack below.

| Role | Font Family | Status & Rationale | Recommended Styling |
| :--- | :--- | :--- | :--- |
| **Logo** | **Michroma** | **[Confirmed — Keep]** Wide geometric strokes pair naturally with the circular orbit glyph and 3D rings. Reserve strictly for the wordmark and micro-brand marks. | `O R B I T`, uppercase, `letter-spacing: 0.25em`, `14–18px` in header |
| **Hero / Display** | **Sora (Semibold 600)** | **[Confirmed — Keep]** Engineered geometric precision that harmonises with Michroma without feeling ornamental. | `A space to think together.`, `44–64px` desktop / `32–40px` mobile, `line-height: 1.08`, `letter-spacing: -0.025em` |
| **Body / UI** | **Geist (Regular 400 / Medium 500)** | **[Confirmed — Keep]** High legibility on dark monochromatic surfaces, clean tabular numerals, ideal for dense chat and workspace UI. | `15–16px` marketing copy, `13–14px` workspace UI, `line-height: 1.55` |
| **Metadata / Telemetry** | **IBM Plex Mono** | **[Confirmed — Keep]** Restrained technical character without looking like a raw CLI. **[Recommended Alternative]:** *Geist Mono* if reducing total font families from 4 to 3 is desired for faster FCP. | `ORBIT / PLANET_001 / CONNECTION_ESTABLISHED`, `11–12px`, uppercase, `letter-spacing: 0.08em`, `--text-muted` |

### 2.4 Landing Page Architecture

1. **Top Navigation Bar (Fixed, transparent with subtle blur on scroll):**
   * Left: `○ ORBIT` logo (`Michroma`) — retains optional formation-cycle interaction or links to top.
   * Right: `Explore` link, `How it works` anchor, subtle `Sign in` ghost button (visually de-emphasised to reinforce account-optional philosophy), and compact `Create Planet` button (reveals after hero scrolls out of view).
2. **Hero Section (`100vh`, Left-Anchored Copy Over Full-Bleed WebGL Canvas):**
   * **Background Layer:** Existing `#orbit-canvas` (`OrbitEngine` + `orbit_sim.wasm`) anchored in the bottom-right corner.
   * **Left Foreground Column (`max-width: 520px`, vertically centred, `pointer-events: none` on wrapper with `pointer-events: auto` on interactive controls so users can still interact with the particle field):**
     * Metadata line (`IBM Plex Mono`): `ORBIT / PLANET_001 / CONNECTION_ESTABLISHED` (or dynamic status).
     * Hero Headline (`Sora Semibold`): *"A space to think together."*
     * Subheadline (`Geist`): *"Bring people together. Explore ideas. Create something meaningful."*
     * **Primary CTA (`#FFFFFF` fill, `#040406` text):** `Create a Planet` → Launches instant Planet creation flow (zero login wall).
     * **Secondary CTA (transparent, `#242429` border, `#F5F5F7` text):** `Explore Planets` → Navigates to public Explore directory (or featured demo Planets in MVP).
     * Micro-copy (`IBM Plex Mono`, 11px): `EPHEMERAL BY DEFAULT · LOCAL-FIRST · NO ACCOUNT REQUIRED`.
   * **Bottom-Left Toast:** Existing `#hint-toast` preserved and positioned cleanly below the hero CTA block without colliding on mobile.
3. **Unified Workspace Preview Section (`[Confirmed]`):** Annotated monochromatic preview demonstrating Chat + Document + Whiteboard + Voice + Music running side by side inside one Planet.
4. **How Orbit Works (`[Confirmed]`):** 3-step horizontal dot-matrix sequence matching the core philosophy:
   * `01 / SPAWN` — Create a Planet in one click and share the link.
   * `02 / COLLABORATE` — Talk, write, sketch, and listen together in real time.
   * `03 / KEEP OR LET GO` — Export locally, save to an optional account, or publish selected work.
5. **Explore Public Planets Preview (`[Confirmed]` for v1.0; featured demos in MVP):** 3–4 minimalist cards showing Planet title, category tag, active participant count, and published artefact badges (`DOC`, `BOARD`).
6. **Privacy Commitment Strip (`[Recommended]`):** Concise three-column breakdown: *Stored Locally*, *Relayed in Transit*, and *Never Retained Without Consent*.
7. **Closing CTA & Minimal Footer (`[Confirmed]`):** Final prompt (`Start with nothing.`) + `Create a Planet` button, links to Privacy Architecture, Docs, and Terms.

### 2.5 Landing Page Acceptance Criteria
* Hero renders above the fold at `1440×900`, `1280×720`, and `390×844` without text colliding with the dense particle core.
* Page vertical scrolling works smoothly without being hijacked by `OrbitEngine` scroll-zoom.
* Clicking `Create a Planet` transitions into a live Planet workspace within ≤ 2 seconds without triggering an authentication modal, and cleanly disposes/pauses the landing WebGL/WASM simulation loop to free GPU/CPU resources for the workspace.

---

## 3. User Roles, Identity Lifecycle & Permission Model

### 3.1 Identity States **[Confirmed]**
1. **Guest (Unauthenticated):** Assigned a local cryptographic session token stored in the browser (`localStorage`/`IndexedDB`) and a temporary display name (auto-generated orbital callsign like `Vega-42`, immediately editable). Can create and join temporary Planets seamlessly.
2. **Registered User (Authenticated):** Optional account linked via email/magic link or OAuth (e.g., Google/GitHub). Gains persistent Planet ownership, cross-device Planet dashboard, and ability to claim temporary Planets.

### 3.2 Planet Roles & Permissions Matrix **[Recommended Default]**

| Permission | Guest Participant | Member (Registered/Invited) | Moderator | Host / Owner |
| :--- | :---: | :---: | :---: | :---: |
| Join Planet via invite link | Yes | Yes | Yes | Yes |
| Send chat messages | Yes | Yes | Yes | Yes |
| Edit documents & whiteboards | Yes *(unless View-Only mode)* | Yes | Yes | Yes |
| Join voice call & toggle own mic | Yes | Yes | Yes | Yes |
| Add tracks to music queue | Yes *(configurable)* | Yes | Yes | Yes |
| Control music play/pause/skip | Configurable *(default: Yes in small rooms)* | Configurable | Yes | Yes |
| Export workspace artefacts | Yes *(unless restricted by Host)* | Yes | Yes | Yes |
| Mute/kick/ban participants | No | No | Yes | Yes |
| Lock editing / change Planet visibility | No | No | No | Yes |
| Convert Temporary → Persistent Planet | Only if Host registers | No | No | Yes (Registered) |
| Publish artefacts to Explore / Unpublish | No | No | No | Yes (Registered) |
| Delete Planet permanently | No | No | No | Yes |

### 3.3 Guest-to-Registered Transition Rules
* **[Confirmed]** A Guest who creates a temporary Planet acts as its **Session Host** for the lifetime of their browser session (verified via a local signed host key).
* **[Recommended]** When that Guest registers or signs in while inside the Planet, their local host key is cryptographically bound to their new account, upgrading them to **Persistent Owner** without disconnecting active peers or losing in-memory workspace state.
* **Edge Case — Host Leaves a Temporary Planet:** If a Guest Host closes their browser before saving, the Planet stays alive as long as at least one peer remains connected. Host privilege handling is tracked in *Decision D-02*.

---

## 4. Core Functional Specifications

### 4.1 Planet Creation, Lifecycle & Management

**User Stories**
* *As a first-time visitor*, I want to spin up a Planet in one click without creating an account so my friends and I can brainstorm immediately.
* *As a Host*, I want to share a clean invite link on WhatsApp, Discord, or X so collaborators can join straight from their browser.
* *As a creator*, I want to choose whether my Planet is Private, Unlisted, or Public so I control who can find or enter it.
* *As a returning collaborator*, I want to convert a productive temporary session into a saved Planet so we can resume tomorrow.

**Functional Requirements**
* **[Confirmed]** **Zero-Friction Creation:** One-click creation assigns a unique Planet ID (e.g., `orbit.app/p/x9k2m7`), optional custom title, and default visibility (`Unlisted` for instant link-sharing unless set to `Private`).
* **[Confirmed]** **Visibility Modes:**
  * *Private:* Accessible only via invite link + passphrase or explicit host approval/knock-to-enter.
  * *Unlisted:* Anyone with the link can join; excluded from Explore and search engines (`noindex`).
  * *Public:* Listed in Explore; discoverable via search/categories; requires a Registered Owner and explicit publish action.
* **[Confirmed]** **Lifecycle Modes:**
  * *Temporary (Default):* Exists in active peer memory + local browser cache. Automatically dissolves once all participants leave and any configured grace period expires.
  * *Persistent (Opt-in):* Requires a Registered Owner. State is saved/restorable across sessions and accessible from the Owner's Planet dashboard.
* **[Confirmed]** **External Sharing:** One-click copy link, QR code modal, and pre-formatted Open Graph metadata (stripped of private contents for Private/Unlisted Planets).
* **[Recommended]** **Passcode / Knock Gate:** Hosts can toggle a room lock or "Wait for approval" lobby to stop link-leaking intruders.

**Edge Cases & Failure Scenarios**
* **Link Leak in Unlisted Room:** Host must be able to regenerate/revoke the invite link immediately without kicking existing participants.
* **Accidental Refresh / Last User Disconnect:** Implement a short grace window (see *Decision D-04*) so a solo creator who refreshes their browser does not lose a temporary Planet instantaneously.
* **Max Capacity Reached:** Display a clear message ("This Planet has reached its live capacity") and offer view-only spectator mode (v1.0) or retry.

**Acceptance Criteria**
* Planet creation completes in ≤ 1 click from landing page (optional naming happens inline inside the Planet header).
* Revoking an invite link invalidates all prior join attempts within 2 seconds.
* Unlisted and Private Planets return `X-Robots-Tag: noindex, nofollow` and never appear in Explore API responses.

---

### 4.2 Unified Collaborative Workspace

**User Stories**
* *As a participant*, I want to chat, edit a document, and sketch on a whiteboard simultaneously without switching browser tabs.
* *As a user on a 13-inch laptop*, I want to collapse panels I am not actively using and resize the active tool to use my screen efficiently.
* *As a student or designer*, I want to export our chat log, document, and whiteboard before closing a temporary Planet so nothing is lost.

**Functional Requirements**
* **[Confirmed] Real-Time Chat:**
  * Live messaging with sender alias, timestamps (`IBM Plex Mono`), reply-to-message threading, and lightweight markdown (bold, italic, inline code, links).
  * Typing indicators and unread badge counters when the chat panel is collapsed.
  * **[Recommended]** Ephemeral system events (e.g., `KAI JOINED ORBIT`, `TRACK CHANGED`) styled subtly in monospace metadata.
* **[Confirmed] Live Collaborative Document Editor:**
  * Word-like rich-text collaboration powered by CRDTs (Conflict-free Replicated Data Types) for lock-free simultaneous editing and real-time collaborator cursors.
  * Formatting: Headings (H1–H3), bold/italic/underline/strikethrough, bulleted/numbered/checklist lists, blockquotes, code blocks, links, horizontal dividers, and basic tables.
  * **[Recommended]** Slash-command menu (`/`) and floating selection toolbar to preserve minimalist UI chrome.
* **[Confirmed] Shared Whiteboard (Excalidraw-style):**
  * Infinite pan/zoom canvas with freehand draw, geometric shapes, arrows/connectors, text boxes, eraser, selection/grouping, undo/redo, and multi-user live cursors.
  * Monochromatic dark-mode default palette (white/silver/grey strokes on `#0A0A0C` subtle dot-matrix canvas) with optional muted accent strokes for diagram clarity.
* **[Confirmed] Flexible Panel Layout:**
  * Resizable split panes (drag handles), one-click panel collapse/expand, and panel repositioning/swapping (drag header to dock left, right, top, bottom, or maximise).
  * Layout state persists per-user in local browser storage so each participant arranges their own viewport independently without disrupting others.
  * **[Recommended]** Quick layout presets in top bar: *Focus* (1 panel), *Split* (2 panels), *Command* (3 panels + dock).
* **[Confirmed] Export Engine:**
  * Document: Markdown (`.md`), HTML, and Plain Text (`.txt`) in MVP; `.pdf` and `.docx` in v1.0.
  * Whiteboard: `.png` (dark or transparent background), `.svg`, and raw editable `.json` snapshot.
  * Chat: `.txt` and `.json` transcript (client-side generated; zero server round-trip required).
  * **[Recommended]** "Export All Planet Data" button generating a single client-side `.zip` bundle containing doc, board, and chat.

**Edge Cases & Failure Scenarios**
* **Offline / Flaky Network During Editing:** CRDT engine queues local edits in IndexedDB and merges automatically on reconnect without overwriting peers' concurrent edits.
* **Large Whiteboard Performance Lag:** Cap or warn above heavy vector object thresholds (e.g., 5,000+ elements) and use viewport culling.
* **Small Screens / Mobile Viewports:** Automatically switch from multi-pane split layout to single-panel tabbed switcher (Chat | Doc | Board | Media) with floating voice/music pill.

**Acceptance Criteria**
* Concurrent edits by 5+ users in the Document Editor and Whiteboard converge identically across all clients with < 150ms perceived sync latency on standard broadband.
* Collapsing, resizing, and reordering panels runs at 60 FPS with no loss of editor focus or canvas scroll position.
* "Export All" produces a valid archive containing up-to-date content even if the user goes offline mid-session.

---

### 4.3 Voice & Real-Time Communication

**User Stories**
* *As a collaborator*, I want to drop into a voice call inside the Planet with one click so we can talk while drawing on the whiteboard.
* *As a participant*, I want to see who is speaking and mute myself instantly so meetings stay organised.

**Functional Requirements**
* **[Confirmed]** One-click Join/Leave Voice Channel embedded in the Planet dock/header (persistent while switching or collapsing workspace panels).
* **[Confirmed]** Core audio controls: Mic mute/unmute (with keyboard shortcut, e.g., `M`), deafen/output mute, input/output device selector.
* **[Confirmed]** Active speaker indicators (subtle white/silver pulse ring around participant avatar/callsign in the voice strip).
* **[Confirmed]** Reliable multi-participant audio routing (P2P mesh for small rooms vs SFU for larger Planets — *see Decision D-03*).
* **[Recommended]** Connection quality indicator (subtle monospace latency/signal state) and automatic microphone permission troubleshooting prompt.
* **[Proposed / Future]** Modular WebRTC media track abstraction so camera video tracks and screen-sharing tracks plug into the existing room session without rewriting signalling.

**Edge Cases & Failure Scenarios**
* **Browser Mic Permission Denied / No Mic Hardware:** Allow user to join in "Listen-Only" mode with a clear unobtrusive prompt to enable mic later.
* **Autoplay Policy Blocking Audio:** Surface a single "Click to enable audio" banner if the browser blocks remote audio playback on initial join.
* **Corporate Firewall / Strict NAT:** Fallback via TURN relay servers so voice remains connected even when direct P2P UDP fails.
* **Echo / Feedback:** Enable WebRTC built-in Acoustic Echo Cancellation (AEC), Auto Gain Control (AGC), and Noise Suppression by default.

**Acceptance Criteria**
* User joins voice channel in ≤ 2 seconds after granting browser microphone permission.
* Muting stops outbound audio packet transmission immediately (verified at `MediaStreamTrack` level).
* Voice call remains uninterrupted when resizing, collapsing, or switching between Chat, Doc, and Whiteboard panels.

---

### 4.4 Music & Synchronised Shared Listening

**User Stories**
* *As a participant*, I want to play background music that everyone in the Planet hears at the exact same timestamp so the room feels genuinely shared.
* *As a group*, we want to queue tracks together, pause/skip, and adjust our own local listening volume independently of voice chat.

**Functional Requirements**
* **[Confirmed]** Integrate an existing external music provider API/SDK (no custom copyrighted audio hosting).
* **[Confirmed]** Search and browse tracks via the provider's API directly inside Orbit's Music panel/drawer.
* **[Confirmed]** Synchronised playback state across all Planet participants: current track ID, playback status (playing/paused), authoritative start timestamp, and shared queue.
* **[Confirmed]** Shared controls: Play, Pause, Next/Skip, Seek, Add to Queue, Reorder/Remove from Queue, and Planet Playlist save (v1.0).
* **[Confirmed]** Local user controls: Independent music volume slider and local "Mute Music" toggle (does not mute music for others).
* **[Confirmed]** Licensing & attribution compliance: Display provider attribution badge, track title, artist name, artwork (optional muted/monochrome treatment if permitted by provider ToS), and outbound link to provider.
* **[Recommended]** Drift-correction algorithm: Clients compare local playback position against `(reference timestamp + elapsed time)`; silent micro-seek triggers only if drift exceeds `±750ms` to avoid jarring audio stutters.

**Edge Cases & Failure Scenarios**
* **Provider Licensing / Account Walls:** Different providers enforce strict playback constraints (e.g., Spotify Web Playback SDK requires *every* listener to hold a paid Spotify Premium account; YouTube requires a visible video player and serves un-synced ads to free users). *Must be resolved in Decision D-01 before engineering starts.*
* **Regional Track Restrictions:** If a queued track is geo-blocked for one participant, show "Track unavailable in your region" for that user and keep them synced for the next available track instead of crashing the room queue.
* **Autoplay Blocking on Join:** When a new participant enters a Planet with music already playing, display a sleek "Sync Audio" click-to-join pill in the music bar; once clicked, jump immediately to the current live timestamp.
* **Voice + Music Clash:** **[Recommended]** Optional client-side "Auto-Ducking" toggle that lowers music volume by 40–50% whenever someone speaks in voice chat.

**Acceptance Criteria**
* Pressing Play, Pause, or Seek updates all connected clients within ≤ 1 second, maintaining playback alignment within `±750ms`.
* Local volume and mute changes affect only the local client.
* Provider branding, track metadata, and required attributions render accurately per provider guidelines.

---

### 4.5 Accounts, Persistence, Backup & Restoration

**User Stories**
* *As a casual user*, I never want to be forced to sign up just to try Orbit or join a friend's link.
* *As a project lead*, I want to save a Planet to my account so our team can reopen the exact same workspace, documents, and whiteboards next week.
* *As a privacy-conscious user*, I want to download a backup of my Planet and restore it later without trusting cloud storage.

**Functional Requirements**
* **[Confirmed]** Optional Authentication: Passwordless Magic Link / Passkey or OAuth sign-in accessible via non-blocking modal (never redirects away from an active Planet and wipes local state).
* **[Confirmed]** "Make Persistent" Upgrade Flow: Inside any temporary Planet, the Host can click `Save Planet` → sign in (if Guest) → confirm storage preferences → Planet receives persistent storage status and appears in their Dashboard.
* **[Confirmed]** Planet Dashboard (for Registered Users): View owned and saved Planets, see visibility status, last active timestamp, storage mode, reopen, archive, export, or permanently delete.
* **[Confirmed]** Backup & Restoration:
  * Export a portable `.orbit` (JSON/ZIP) snapshot containing documents, whiteboards, settings, and (optionally) chat history.
  * "Restore / Import Snapshot" option during Planet creation to spin up a new Planet pre-populated from a local `.orbit` file—works even without an account.
* **[Recommended]** Granular Persistence Toggles: When saving a Planet, the Owner can choose whether to persist *Documents + Whiteboards only* or *Documents + Whiteboards + Chat History*.

**Edge Cases & Failure Scenarios**
* **Browser Cache Cleared on Temporary Planet:** Warn users subtly inside temporary Planets (`EPHEMERAL SESSION — EXPORT OR SAVE TO KEEP`) so clearing browser site data doesn't cause unexpected data loss.
* **Concurrent Edits on Reopened Saved Planet:** Load latest snapshot from persistent store and hydrate live CRDT session so returning users merge cleanly.
* **Account Deletion:** Permanently delete owned persistent Planets (or prompt Owner to transfer ownership to another registered member first).

**Acceptance Criteria**
* Signing in from inside an active temporary Planet preserves 100% of live document, whiteboard, chat, and voice connections without page reload.
* Importing an exported `.orbit` backup file faithfully restores all documents and whiteboard elements into a fresh Planet.

---

### 4.6 Public Discovery, Selective Publishing & Moderation

**User Stories**
* *As an explorer*, I want to browse active or published public Planets by category so I can discover creative sessions, study rooms, or shared resources.
* *As a Planet Owner*, I want to publish our finished whiteboard and design doc publicly without exposing our messy private chat history.
* *As a community member*, I want to report abusive or illegal public Planets so Explore stays safe.

**Functional Requirements**
* **[Confirmed]** **Explore Page (`/explore`):**
  * Browse and search public Planets by keyword, category (e.g., *Study & Research*, *Design & Art*, *Engineering*, *Music & Chill*, *Brainstorming*, *Writing*), and sort order (*Active Now*, *Recently Published*, *Popular*).
  * Planet cards display title, short description, category tag, active participant count (if live), and published artefact indicators (`DOC`, `BOARD`, `LIVE`).
* **[Confirmed]** **Explicit Selective Publishing:**
  * Publishing is strictly opt-in and requires a Registered Owner.
  * Owner chooses **Publish Mode**:
    1. *Published Snapshot (Read-Only / Forkable):* Publishes selected Documents and/or Whiteboards only. **Private chat history is excluded by default** and cannot be accidentally leaked.
    2. *Open Live Planet:* Allows public visitors to enter the live room (with configurable default role: *Spectator* vs *Participant*).
  * Pre-publish review screen explicitly lists every artefact that will become public and every artefact that stays private.
* **[Confirmed]** **Unpublishing, Reporting & Moderation:**
  * Owners can unpublish a Planet at any time (removes from Explore index immediately).
  * One-click `Report Planet` button on Explore cards and inside public Planets (categories: Spam, Harassment, Explicit/Illegal Content, Copyright Infringement).
  * Admin/Moderator triage queue capable of delisting, suspending, or locking reported public Planets.

**Edge Cases & Failure Scenarios**
* **Live Room Trolling / Raid on Open Public Planet:** Provide Owner with an instant "Panic / Lock Room" toggle that immediately switches public visitors to Read-Only and disables new joins.
* **Stale / Dead Public Planets:** Separate *Live Now* Planets from *Published Artefacts* so users clicking Explore aren't greeted by empty rooms.
* **Accidental Sensitive Info in Published Whiteboard:** Instant unpublish + cache invalidation ensures removed snapshots stop resolving within seconds.

**Acceptance Criteria**
* By default, publishing a Planet exposes zero chat messages unless the Owner explicitly toggles a live public chat channel.
* Unpublishing removes the Planet from Explore search results within ≤ 5 seconds.
* Every public Planet displays a visible Report action accessible in ≤ 2 clicks.

---

## 5. End-to-End User Journeys & Workflows

### Journey 1: Instant Ephemeral Brainstorm (Core MVP Flow)
1. User lands on Orbit (`orbit.app`), interacts with the 3D Rust/WebGL particle Planet, and clicks **`Create a Planet`**.
2. Landing WebGL/WASM loop suspends cleanly; browser generates local session identity + Planet room ID; workspace loads immediately in split view (Whiteboard + Document + collapsed Chat/Voice dock).
3. User clicks **`Share Link`**, pastes URL to two teammates.
4. Teammates click link → enter temporary callsign (or accept default) → land directly in the workspace.
5. Group toggles **Voice** on, starts a track in **Shared Music**, sketches on the **Whiteboard**, and drafts notes in the **Document Editor**.
6. Session finishes → User clicks **`Export All (.zip)`** to save local copies → everyone closes tabs → Planet dissolves cleanly with zero server residue.

### Journey 2: Converting a Temporary Planet to Persistent
1. Inside an active temporary Planet, the Host sees the subtle top-bar telemetry badge: `MODE: EPHEMERAL`.
2. Host clicks **`Save Planet`** → modal explains what will be stored and prompts optional sign-in (without leaving the room).
3. Host signs in via magic link/OAuth → chooses persistence scope (*Workspace Only* vs *Workspace + Chat*) → confirms.
4. Telemetry badge updates to `MODE: PERSISTENT`. Planet is now listed in Host's Dashboard and reloadable anytime.

### Journey 3: Selective Public Publishing
1. Registered Owner finishes a study guide (Document) and system diagram (Whiteboard) inside a Private Planet containing casual private chat.
2. Owner opens **`Publish Settings`** → checks `[x] Document: System Notes` and `[x] Whiteboard: Architecture`, leaving `[ ] Chat History` unchecked (default).
3. Adds title, short description, and category (`Engineering`) → reviews explicit privacy summary ("2 items public, Chat remains private") → clicks **`Publish to Explore`**.
4. Public visitors discover the Planet on `/explore`, view/export the doc and board, and optionally click **`Clone to New Planet`** (v1.0) without ever seeing the private chat.

---

## 6. Privacy-First Architecture, Data Lifecycle & Security Requirements

### 6.1 Data Residency & Retention Matrix **[Confirmed Direction + Recommended Architecture]**

| Data Type | Temporary Planet (Default) | Persistent Private/Unlisted Planet | Public Published Planet |
| :--- | :--- | :--- | :--- |
| **Chat Messages** | P2P / RAM-only relay; cached locally in IndexedDB; cleared on session end | Stored encrypted only if Owner opts in; otherwise ephemeral | Excluded by default unless live public chat enabled |
| **Document & Whiteboard State** | Synced via P2P CRDT (WebRTC DataChannels) + local IndexedDB | Encrypted snapshot persisted to server DB | Selected artefacts stored publicly for Explore rendering |
| **Voice Audio Streams** | Live WebRTC encrypted in transit (DTLS-SRTP); **never recorded or stored** | Live WebRTC encrypted in transit (DTLS-SRTP); **never recorded or stored** | Live WebRTC encrypted in transit (DTLS-SRTP); **never recorded or stored** |
| **Music Sync Metadata** | Ephemeral room state (Track ID + timestamp) | Saved playlist metadata (Track IDs only; no audio files) | Public playlist metadata if shared |
| **User Identity** | Local browser session key only | Account email/OAuth ID + Planet ownership mapping | Owner public handle (or pseudonymous alias) |

### 6.2 Transparency & User Control Requirements
* **[Confirmed] Live Privacy Telemetry Indicator:** Every Planet displays a clickable privacy status pill in the header (e.g., `LOCAL + P2P` / `ENCRYPTED CLOUD` / `PUBLIC`). Clicking it opens a plain-language drawer stating:
  1. What is currently stored on this device.
  2. What passes through Orbit servers (e.g., signalling, TURN/SFU relay).
  3. What, if anything, is stored persistently.
* **[Confirmed] User Data Controls:**
  * One-click `Clear Local Data` wipes IndexedDB/localStorage for Orbit on the current browser.
  * One-click `Export All` produces portable standard formats (`.md`, `.svg`/`.png`, `.json`, `.txt`).
  * One-click `Delete Planet` permanently purges server-side snapshots for Persistent Planets within a defined SLA (immediate soft-delete, hard-purge within 24 hours).

### 6.3 End-to-End Encryption (E2EE) Architectural Analysis **[Recommended Phasing]**
* **In-Transit Encryption (MVP Mandatory):** All signalling over TLS 1.3 (`wss://`); all WebRTC data/audio encrypted via DTLS-SRTP.
* **Application-Layer E2EE (v1.0 for Private/Unlisted Planets):** Derive a symmetric room key embedded in the URL fragment (`orbit.app/p/abc123#key=...`) — URL fragments are never sent to servers in HTTP requests. Encrypt CRDT updates and saved cloud snapshots client-side before transmission.
* **Known Trade-Offs:**
  * True E2EE prevents server-side full-text search across saved Planets and prevents automated server-side content moderation (**Public Planets cannot be E2EE**).
  * If a user loses their `#key` link for an E2EE Planet without an account recovery key, Orbit cannot recover their data.

---

## 7. Non-Functional Requirements (NFRs)

| Category | Requirement & Target |
| :--- | :--- |
| **Performance — Landing** | First Contentful Paint ≤ 1.5s; `orbit_sim.wasm` + raw WebGL 2.0 instanced renderer maintains ≥ 55 FPS on mid-range integrated GPUs; Vite code-splitting keeps the landing page zero-runtime-dependency and lazy-loads workspace modules only when entering a Planet. |
| **Performance — Workspace** | CRDT text/whiteboard sync latency ≤ 150ms (same region); UI interaction frame rate ≥ 60 FPS during active drawing and panel resizing. |
| **Audio Reliability** | Voice connection setup ≤ 2.5s; packet loss resilience via Opus FEC; graceful auto-reconnect within ≤ 5s on transient network drops. |
| **Concurrency** | MVP target: up to **12 simultaneous participants** per Planet (with voice + workspace). v1.0 SFU target: up to **25–50 participants** in active voice and **100+ spectators** in public Planets. |
| **Browser Compatibility** | Latest 2 major versions of Chrome, Edge, Firefox, and Safari (Desktop + Mobile iOS/Android), with WebGL 2.0 → 2D Canvas fallback already active on landing. |
| **Accessibility** | WCAG 2.1 AA contrast compliance across monochromatic palette (`--text-secondary` `#A1A1AA` on `#0A0A0C` maintains ≥ 7:1 contrast); full keyboard navigation for chat, doc, and voice mute; `prefers-reduced-motion` honoured across 3D canvas and workspace transitions. |
| **Modularity & Extensibility** | Workspace panels registered via a clean internal **Tool Plugin Interface** (`id`, `mount`, `crdtNamespace`, `exportHandler`, `permissions`) so future tools (code editor, timers, community plugins) drop in cleanly. |

---

## 8. Architecture, Current Tech Stack & Dependencies

### 8.1 Confirmed Existing Foundation (Landing Page)
* **Simulation Engine:** Rust (`rustc 1.101.0`, `wasm32-unknown-unknown`, `cdylib`, `opt-level = 3`, `lto = true`) compiled into `public/orbit_sim.wasm` with zero Cargo dependencies.
* **Renderer:** Raw WebGL 2.0 (`GLSL ES 3.00`) single-draw instanced particle engine (`src/orbit-engine.ts`) with zero-copy `Float32Array` WASM memory views (`src/wasm-sim.ts`) and 2D Canvas fallback.
* **Frontend Shell & Build:** Strict TypeScript (`^5.7.3`), Vanilla HTML5/CSS3, Vite (`^6.0.7`), ES2022 production bundle.

### 8.2 Recommended Workspace & Backend Dependencies (Lazy-Loaded Outside Landing Bundle)

| Domain | Recommended Options | Key Considerations & Trade-Offs |
| :--- | :--- | :--- |
| **Workspace UI Framework** | **React 19** (lazy-loaded on `/p/*` and `/explore` routes) or **Vanilla TS + Islands** | Excalidraw (`@excalidraw/excalidraw`) is React-based. Keeping the landing page (`/`) 100% zero-dependency Vanilla TS + WASM while lazy-loading React only for the Planet workspace preserves instant landing load times. |
| **CRDT & Local-First Sync** | **Yjs** (`y-webrtc`, `y-indexeddb`, `y-websocket`) or **Automerge** | **Yjs** has mature bindings for rich-text editors, whiteboards, IndexedDB local persistence, and hybrid P2P/WebSocket fallback. |
| **Document Editor** | **Tiptap (ProseMirror)** or **BlockNote** | Tiptap pairs natively with Yjs (`@tiptap/extension-collaboration`), offers headless monochromatic styling control, and exports clean Markdown/JSON. |
| **Whiteboard Engine** | **Excalidraw (`@excalidraw/excalidraw`)** | Matches confirmed product direction, MIT-licensed, supports custom dark theming, and exports PNG/SVG/JSON cleanly. |
| **Voice / WebRTC** | **SimplePeer / Native WebRTC Mesh (MVP)** → **LiveKit (open-source SFU, v1.0)** | Pure P2P mesh works for 2–6 users at near-zero server cost (STUN/TURN + signalling), but degrades past ~6–8 speakers. Abstracting behind a transport interface allows scaling to LiveKit cleanly. |
| **Music Streaming** | **Option A:** YouTube IFrame API (free, huge catalogue, strict ToS: video player must remain visible, ads break sync for free users).<br>**Option B:** Audius / Jamendo API (free, open licensing, audio-only friendly, smaller mainstream catalogue).<br>**Option C:** Spotify Web Playback SDK (rich catalogue, requires Spotify Premium for *every* participant). | **Highest-risk third-party dependency.** Designing a provider-agnostic `MusicAdapter` interface lets Orbit launch with one free/frictionless provider and add Spotify/Apple Music later without rewriting sync logic. |
| **Authentication (Optional)** | **Lucia / Auth.js / Supabase Auth** | Must support seamless anonymous-session-to-authenticated-account linking without invalidating active WebSocket/WebRTC rooms. |

---

## 9. Unresolved Product Decisions (Decision Log)

The following decisions are intentionally left open rather than silently assumed. Resolving these prior to sprint planning will directly shape architecture, legal compliance, and UX design.

| ID | Decision Area | Open Question | Options to Decide Between | Architectural / Product Impact |
| :--- | :--- | :--- | :--- | :--- |
| **D-01** | **Music Provider (MVP)** | Which music streaming provider should power MVP shared listening given licensing and account-optional constraints? | **A)** YouTube IFrame API (visible mini-player, free for all, ad desync risk)<br>**B)** Audius / Jamendo (100% free, audio-only, indie/royalty-free catalogue)<br>**C)** Dual: Audius default + optional Spotify connect for Premium users | Directly dictates Music UI (mini-video embed vs pure audio bar), legal compliance, and whether account-optional listening works universally. |
| **D-02** | **Temporary Planet Host Exit** | What happens when the Guest Host of a temporary Planet closes their browser while others are still inside? | **A)** Planet remains open without a host (flat permissions)<br>**B)** Host privileges auto-transfer to the next longest-connected peer<br>**C)** Planet locks to read-only after a grace period | Affects room moderation, link revocation, and ability for another peer to later "Save" the Planet. |
| **D-03** | **Voice Scaling Topology** | Should MVP use pure P2P mesh (maximising privacy & minimising server cost, capped at ~6–8 speakers) or an SFU (LiveKit) from day one? | **A)** P2P Mesh for MVP (cap voice at 8), migrate to SFU in v1.0<br>**B)** Hybrid: P2P for ≤ 4 users, auto-upgrade to SFU at 5+<br>**C)** SFU from day one (higher server cost, better mobile reliability) | Impacts privacy claims ("P2P where appropriate"), hosting budget, mobile battery life, and NAT traversal reliability. |
| **D-04** | **Temporary Planet Grace Period** | How long should a temporary Planet stay recoverable if *all* users disconnect (e.g., accidental refresh)? | **A)** 0 seconds (strictly ephemeral; local browser cache still exists for the user)<br>**B)** 5–15 minute signalling grace window<br>**C)** 24-hour TTL in volatile server memory (RAM/Redis) | Balances strict privacy/zero-retention principles against forgiving UX on flaky internet connections. |
| **D-05** | **E2EE Scope & Recovery** | Should Private Persistent Planets use zero-knowledge E2EE by default? | **A)** Opt-in E2EE toggle (standard TLS/encrypted-at-rest default)<br>**B)** E2EE default via URL `#key` (zero recovery if link lost)<br>**C)** E2EE default with user-managed recovery passphrase | Determines whether Orbit can support password-reset recovery, cross-device search, or server-side backups for private rooms. |
| **D-06** | **Music Playback Authority** | Who can pause, skip, or clear the music queue inside a Planet? | **A)** Democratic (anyone can control)<br>**B)** Host-only ("DJ Mode")<br>**C)** Open queue + Host toggle for DJ Mode (Recommended) | Prevents griefing in larger or public Planets while keeping small friend rooms effortless. |
| **D-07** | **Public Planet Live Interaction** | When a Planet is published to Explore, should visitors enter as read-only spectators or active participants by default? | **A)** Read-only snapshot by default (safe, low moderation burden)<br>**B)** Live interactive room with Host-configured cap<br>**C)** Owner chooses per Planet (Snapshot vs Open Live) | Heavily impacts spam/abuse risk, moderation workload, and SFU bandwidth costs. |
| **D-08** | **Storage & Rate Limits** | What limits apply to free persistent Planets (number of saved Planets, max whiteboard size, max attachment/export size)? | Define free-tier quotas (e.g., 3–5 persistent Planets per free account, 50MB total storage) vs unlimited temporary Planets | Necessary for abuse prevention, infrastructure cost forecasting, and future monetisation path. |
| **D-09** | **Semantic Status Colours** | Should Orbit remain 100% strict monochrome (`#FFFFFF` / greys only) or permit ultra-muted semantic accents solely for critical states (live mic, error, destructive delete)? | **A)** Strict 100% monochrome (rely on icons, pulsing dots, and typography)<br>**B)** Monochrome UI + restrained desaturated semantic cues for errors/live mic only | Impacts accessibility (especially error/warning visibility) vs purity of the Minimalist Digital Futurism aesthetic. |
| **D-10** | **Multi-Document / Multi-Board Scope** | Does each Planet contain exactly one Document and one Whiteboard in MVP, or multiple tabs/pages per Planet? | **A)** Single Doc + Single Whiteboard per Planet in MVP (simplest UX & sync)<br>**B)** Multiple Docs/Boards per Planet from day one | Directly affects sidebar/tab navigation complexity and CRDT document schema design. |