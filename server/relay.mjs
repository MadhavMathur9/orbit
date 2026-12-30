import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT || 4174);
const HOST = process.env.HOST || "127.0.0.1";
const GRACE_MS = 15 * 60 * 1000;
const MAX_ROOM_UPDATES = 400;

/**
 * Ephemeral RAM-only WebSocket relay + WebRTC signalling broker for Orbit Planets.
 * Stores no messages or state on disk; auto-purges empty rooms after the 15-minute grace window.
 */
const rooms = new Map();

function getOrCreateRoom(slug) {
  let room = rooms.get(slug);
  if (!room) {
    room = {
      peers: new Map(),
      updates: [],
      timer: null,
    };
    rooms.set(slug, room);
  }
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
  return room;
}

function sendJson(ws, payload) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(room, excludePeerId, payload) {
  const encoded = JSON.stringify(payload);
  for (const [peerId, peer] of room.peers.entries()) {
    if (peerId !== excludePeerId && peer.ws.readyState === 1) {
      peer.ws.send(encoded);
    }
  }
}

const wss = new WebSocketServer({ host: HOST, port: PORT });

wss.on("connection", (ws, req) => {
  let slug = "";
  let peerId = "";

  try {
    const parsed = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    slug = (parsed.searchParams.get("room") || "default").slice(0, 64);
    peerId = (parsed.searchParams.get("peer") || "").slice(0, 64);
  } catch {
    ws.close(1008, "Invalid connection URL");
    return;
  }

  if (!slug || !peerId) {
    ws.close(1008, "Missing room or peer parameter");
    return;
  }

  const room = getOrCreateRoom(slug);
  room.peers.set(peerId, { ws, meta: { peerId } });

  const peerSnapshot = [];
  for (const [id, entry] of room.peers.entries()) {
    if (id !== peerId) {
      peerSnapshot.push({ peerId: id, meta: entry.meta });
    }
  }

  sendJson(ws, {
    type: "yjs-sync-res",
    updates: room.updates,
    peers: peerSnapshot,
  });

  broadcast(room, peerId, {
    type: "peer-joined",
    peerId,
  });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "yjs-update": {
        if (typeof msg.update === "string") {
          room.updates.push(msg.update);
          if (room.updates.length > MAX_ROOM_UPDATES) {
            room.updates.splice(0, room.updates.length - MAX_ROOM_UPDATES);
          }
          broadcast(room, peerId, {
            type: "yjs-update",
            from: peerId,
            update: msg.update,
          });
        }
        break;
      }
      case "yjs-sync-req": {
        sendJson(ws, {
          type: "yjs-sync-res",
          updates: room.updates,
          peers: Array.from(room.peers.entries())
            .filter(([id]) => id !== peerId)
            .map(([id, entry]) => ({ peerId: id, meta: entry.meta })),
        });
        break;
      }
      case "awareness": {
        const entry = room.peers.get(peerId);
        if (entry && msg.meta && typeof msg.meta === "object") {
          entry.meta = { ...msg.meta, peerId };
        }
        broadcast(room, peerId, {
          type: "awareness",
          peerId,
          meta: msg.meta,
        });
        break;
      }
      case "rtc-offer":
      case "rtc-answer":
      case "rtc-ice": {
        const target = typeof msg.to === "string" ? room.peers.get(msg.to) : null;
        if (target) {
          sendJson(target.ws, {
            type: msg.type,
            from: peerId,
            payload: msg.payload,
          });
        }
        break;
      }
      case "room-revoke":
      case "room-lock":
      case "crew-kick":
      case "crew-mute": {
        broadcast(room, peerId, {
          type: msg.type,
          from: peerId,
          payload: msg.payload,
        });
        break;
      }
      default:
        break;
    }
  });

  ws.on("close", () => {
    room.peers.delete(peerId);
    broadcast(room, peerId, {
      type: "peer-left",
      peerId,
    });

    if (room.peers.size === 0) {
      room.timer = setTimeout(() => {
        if (room.peers.size === 0) {
          rooms.delete(slug);
        }
      }, GRACE_MS);
    }
  });
});

wss.on("listening", () => {
  console.log(`[orbit-relay] listening on ws://${HOST}:${PORT}`);
});
