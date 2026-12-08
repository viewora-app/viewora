"use strict";

/*
============================================================
 VIEWORA — GLOBAL MESSAGE LISTENER
 Shows new message banner on EVERY page (like incoming calls)
 + notification sound (customizable)
 + browser Notification when tab/app in background

 Include on all main pages (after firebase.js):
   <script src="message-listener.js"></script>

 Sounds (optional):
   localStorage.setItem("viewora_message_sound", "assets/message-tone.mp3");
   localStorage.setItem("viewora_call_ringtone", "assets/call-ringtone.mp3");

 Firebase path listened:
   userChats/{myUid}/{peerUid}
   fields: unread, lastMessage, lastMessageAt, updatedAt, name, photoURL, peerId
============================================================
*/

(() => {
  if (window.__VIEWORA_MESSAGE_LISTENER__) return;
  window.__VIEWORA_MESSAGE_LISTENER__ = true;

  const SOUND_KEY = "viewora_message_sound";
  const DEFAULT_SOUND = "assets/message-notify.mp3";

  let currentUser = null;
  let chatsRef = null;
  let known = {}; // peerId -> { unread, lastAt, lastText }
  let primed = false;
  let bannerEl = null;
  let hideTimer = null;
  let audioEl = null;
  let auth = window.auth || null;
  let db = window.db || null;

  function resolveAuth() {
    if (window.auth) return window.auth;
    try { return firebase.auth(); } catch (_) { return null; }
  }
  function resolveDb() {
    if (window.db) return window.db;
    try { return firebase.database(); } catch (_) { return null; }
  }

  function log() {
    try {
      console.log.apply(console, ["[VIEWORA MSG]"].concat([].slice.call(arguments)));
    } catch (_) {}
  }

  function escapeHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function pageName() {
    return (location.pathname.split("/").pop() || "").toLowerCase();
  }

  function isOnChatWith(peerId) {
    const page = pageName();
    if (page !== "chat.html") return false;
    try {
      const p = new URLSearchParams(location.search);
      const uid = p.get("uid") || p.get("user") || p.get("peer") || "";
      return uid && peerId && uid === peerId;
    } catch (_) {
      return false;
    }
  }

  function isMessagesPage() {
    const p = pageName();
    return p === "messages.html" || p === "chat.html";
  }

  /* ---------- sound ---------- */
  function getSoundSrc() {
    try {
      let src = localStorage.getItem(SOUND_KEY) || DEFAULT_SOUND;
      // Never play call ringtone for messages
      if (!src || src.indexOf("call-ringtone") !== -1 || src.indexOf("call_ringtone") !== -1) {
        src = DEFAULT_SOUND;
      }
      return src;
    } catch (_) {
      return DEFAULT_SOUND;
    }
  }

  function playMessageSound() {
    try {
      if (window.VieworaSounds && typeof window.VieworaSounds.playMessage === "function") {
        window.VieworaSounds.playMessage();
        return;
      }
      if (!audioEl) {
        audioEl = new Audio();
        audioEl.preload = "auto";
      }
      audioEl.src = getSoundSrc();
      audioEl.currentTime = 0;
      const p = audioEl.play();
      if (p && p.catch) p.catch(() => playBeepFallback());
    } catch (_) {
      playBeepFallback();
    }
  }

  function playBeepFallback() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = 880;
      g.gain.value = 0.0001;
      o.connect(g);
      g.connect(ctx.destination);
      const t = ctx.currentTime;
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      o.start(t);
      o.stop(t + 0.3);
      setTimeout(() => {
        try {
          ctx.close();
        } catch (_) {}
      }, 400);
    } catch (_) {}
  }

  /* ---------- system notification ---------- */
  /* ---------- system notification ---------- */
  async function showSystemNotification(title, body, peerId, chatId) {
    try {
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      if (!document.hidden && document.visibilityState === "visible") return;
      if (!("serviceWorker" in navigator)) return;
      const registration = await navigator.serviceWorker.ready;
      if (!registration || typeof registration.showNotification !== "function") return;
      const safePeer = String(peerId || "");
      const target = safePeer ? "chat.html?uid=" + encodeURIComponent(safePeer) : "messages.html";
      await registration.showNotification(title || "New message", {
        body: body || "You have a new message on Viewora",
        icon: "icon-192.png",
        badge: "icon-192.png",
        tag: "chat-" + String(chatId || safePeer || "inbox"),
        renotify: false,
        data: { url: target, type: "chat" }
      });
    } catch (e) {
      log("service worker notification unavailable", e && e.message);
    }
  }

  /* ---------- in-app banner ---------- */
  function ensureStyles() {
    if (document.getElementById("vieworaMsgListenerStyles")) return;
    const style = document.createElement("style");
    style.id = "vieworaMsgListenerStyles";
    style.textContent =
      "#vieworaMsgBanner{position:fixed;top:calc(12px + env(safe-area-inset-top));left:50%;transform:translateX(-50%) translateY(-120%);z-index:99999;width:min(420px,calc(100% - 24px));background:rgba(18,18,24,.96);color:#fff;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:12px 14px;display:flex;gap:12px;align-items:center;box-shadow:0 12px 40px rgba(0,0,0,.45);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);transition:transform .35s cubic-bezier(.2,.9,.2,1);cursor:pointer}" +
      "#vieworaMsgBanner.show{transform:translateX(-50%) translateY(0)}" +
      "#vieworaMsgBanner img{width:44px;height:44px;border-radius:50%;object-fit:cover;background:#333;flex-shrink:0}" +
      "#vieworaMsgBanner .meta{flex:1;min-width:0}" +
      "#vieworaMsgBanner .name{font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      "#vieworaMsgBanner .preview{font-size:13px;color:rgba(255,255,255,.7);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      "#vieworaMsgBanner .closeBtn{border:0;background:rgba(255,255,255,.08);color:#fff;width:28px;height:28px;border-radius:50%;flex-shrink:0}" +
      "[data-theme=light] #vieworaMsgBanner{background:rgba(255,255,255,.96);color:#111;border-color:rgba(0,0,0,.08)}" +
      "[data-theme=light] #vieworaMsgBanner .preview{color:rgba(0,0,0,.55)}" +
      "[data-theme=light] #vieworaMsgBanner .closeBtn{background:rgba(0,0,0,.06);color:#111}";
    document.head.appendChild(style);
  }

  function showBanner(opts) {
    ensureStyles();
    if (!bannerEl) {
      bannerEl = document.createElement("div");
      bannerEl.id = "vieworaMsgBanner";
      document.body.appendChild(bannerEl);
    }

    const name = opts.name || "Someone";
    const text = opts.text || "New message";
    const photo = opts.photo || "";
    const peerId = opts.peerId || "";

    bannerEl.innerHTML =
      (photo
        ? '<img src="' + escapeHtml(photo) + '" alt="">'
        : '<img src="assets/default-avatar.png" alt="">') +
      '<div class="meta"><div class="name">' +
      escapeHtml(name) +
      '</div><div class="preview">' +
      escapeHtml(text) +
      '</div></div><button type="button" class="closeBtn" aria-label="Close">✕</button>';

    bannerEl.onclick = function (e) {
      if (e.target && e.target.classList.contains("closeBtn")) {
        hideBanner();
        return;
      }
      openChatUrl(peerId, name, photo);
    };

    requestAnimationFrame(() => bannerEl.classList.add("show"));
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideBanner, 5500);
  }

  function hideBanner() {
    if (!bannerEl) return;
    bannerEl.classList.remove("show");
  }

  /* ---------- core logic ---------- */
  function lastAtOf(chat) {
    return Number(
      chat.lastMessageAt ||
        chat.updatedAt ||
        chat.timestamp ||
        chat.time ||
        0
    );
  }

  function lastTextOf(chat) {
    const m = chat.lastMessage;
    if (typeof m === "string") return m;
    if (m && typeof m === "object") {
      return m.text || m.message || m.caption || m.type || "New message";
    }
    return chat.lastText || chat.preview || "New message";
  }

  function resolvePeerId(key, chat, myUid) {
    chat = chat || {};
    myUid = String(myUid || "");
    const candidates = [
      chat.peerId,
      chat.otherUid,
      chat.otherId,
      chat.userId,
      chat.uid,
      chat.senderId
    ];
    for (let i = 0; i < candidates.length; i++) {
      const id = String(candidates[i] || "").trim();
      if (id && id !== myUid && id.indexOf("_") === -1) return id;
    }
    // Canonical chatId: uidA_uidB
    const k = String(key || "");
    if (k.indexOf("_") !== -1 && myUid) {
      const parts = k.split("_");
      if (parts.length >= 2) {
        if (parts[0] === myUid) return parts.slice(1).join("_");
        if (parts[parts.length - 1] === myUid) return parts.slice(0, -1).join("_");
        // two-part sorted ids
        if (parts.length === 2) {
          return parts[0] === myUid ? parts[1] : parts[0];
        }
      }
    }
    // Legacy: key itself is peer uid
    if (k && k !== myUid && k.indexOf("_") === -1) return k;
    return "";
  }

  function openChatUrl(peerId, name, photo) {
    peerId = String(peerId || "").trim();
    if (!peerId) {
      location.href = "messages.html";
      return;
    }
    let url = "chat.html?uid=" + encodeURIComponent(peerId);
    if (name) url += "&name=" + encodeURIComponent(name);
    if (photo) url += "&photo=" + encodeURIComponent(photo);
    location.href = url;
  }

  function handleChatSnap(snap) {
    const data = snap.val() || {};
    const keys = Object.keys(data);
    const myUid = currentUser && currentUser.uid ? currentUser.uid : "";

    // First snapshot: only seed, no alerts
    if (!primed) {
      keys.forEach((key) => {
        const c = data[key] || {};
        const peerId = resolvePeerId(key, c, myUid) || key;
        known[key] = {
          unread: Number(c.unread || c.unreadCount || 0),
          lastAt: lastAtOf(c),
          lastText: lastTextOf(c),
          peerId: peerId
        };
      });
      primed = true;
      log("primed", keys.length, "chats");
      return;
    }

    keys.forEach((key) => {
      const c = data[key] || {};
      const peerId = resolvePeerId(key, c, myUid);
      const unread = Number(c.unread || c.unreadCount || 0);
      const lastAt = lastAtOf(c);
      const lastText = lastTextOf(c);
      const prev = known[key] || { unread: 0, lastAt: 0, lastText: "", peerId: "" };

      const isNew =
        (unread > prev.unread && unread > 0) ||
        (lastAt > prev.lastAt && unread > 0);

      known[key] = {
        unread: unread,
        lastAt: lastAt,
        lastText: lastText,
        peerId: peerId || prev.peerId || ""
      };

      if (!isNew) return;

      const openId = peerId || prev.peerId || "";
      if (!openId) {
        log("skip alert — no peerId for key", key);
        return;
      }
      if (isOnChatWith(openId)) return;

      let name = c.name || c.displayName || c.username || c.peerName || "Someone";
      const genericName = ["viewora user", "unknown user", "user", "someone", "new user"].includes(String(name).trim().toLowerCase());
      const photo = c.photoURL || c.avatar || c.profilePic || c.peerPhoto || c.photo || "";
      log("new message from", openId, lastText);
      if (window.VieworaSounds && window.VieworaSounds.onNewMessage) window.VieworaSounds.onNewMessage(openId);
      else playMessageSound();
      const displayAlert = function (resolvedName) {
        showBanner({ name: resolvedName, text: lastText, photo: photo, peerId: openId });
        showSystemNotification(resolvedName, lastText, openId, key);
      };
      if (genericName) {
        db.ref("users/" + openId).once("value").then(function (profile) {
          const u = profile.val() || {};
          displayAlert(u.displayName || u.fullName || u.name || u.username || "Someone");
        }).catch(function () { displayAlert("Someone"); });
      } else displayAlert(name);
    });
  }

  async function start() {
    // Wait for firebase.js to expose auth/db
    for (let i = 0; i < 20; i++) {
      auth = resolveAuth();
      db = resolveDb();
      if (auth && db) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!auth || !db) {
      console.warn("[VIEWORA MSG] Firebase not ready — retry in 2s");
      setTimeout(start, 2000);
      return;
    }
    window.auth = auth;
    window.db = db;

    try {
      currentUser = auth.currentUser;
      if (!currentUser) {
        await new Promise((resolve) => {
          let done = false;
          const t = setTimeout(function () {
            if (done) return;
            done = true;
            try { unsub(); } catch (_) {}
            resolve(null);
          }, 6000);
          const unsub = auth.onAuthStateChanged((u) => {
            if (done) return;
            done = true;
            clearTimeout(t);
            try { unsub(); } catch (_) {}
            currentUser = u || null;
            resolve(currentUser);
          });
        });
      }
      if (!currentUser) {
        log("not logged in — message listener idle");
        return;
      }
    } catch (_) {
      log("not logged in — listener idle");
      return;
    }

    // Permission is requested only from the explicit Notification Settings action.
    // This listener never prompts automatically during page load.

    if (chatsRef) {
      try {
        chatsRef.off();
      } catch (_) {}
    }

    chatsRef = db.ref("userChats/" + currentUser.uid);
    chatsRef.on("value", handleChatSnap, (err) => {
      console.warn("[VIEWORA MSG] listen error", err);
    });

    log("listening userChats/" + currentUser.uid);

    // pendingInbox fallback — promote to userChats when peer write was denied for sender
    try {
      var pendRef = db.ref("pendingInbox/" + currentUser.uid);
      pendRef.on("child_added", function (snap) {
        var item = snap.val() || {};
        var chatId = item.chatId;
        if (!chatId) {
          snap.ref.remove().catch(function () {});
          return;
        }
        var patch = {
          chatId: chatId,
          userId: item.userId || item.fromUid || item.peerId || "",
          peerId: item.peerId || item.fromUid || item.userId || "",
          peerUid: item.peerUid || item.fromUid || item.userId || "",
          name: item.name || "Someone",
          username: item.username || "",
          photoURL: item.photoURL || item.profilePhoto || "",
          profilePhoto: item.profilePhoto || item.photoURL || "",
          lastMessage: item.lastMessage || "New message",
          lastMessageTime: item.lastMessageTime || item.lastMessageAt || Date.now(),
          lastMessageAt: item.lastMessageAt || item.lastMessageTime || Date.now(),
          lastSenderId: item.lastSenderId || item.fromUid || "",
          updatedAt: Date.now(),
          unread: 1,
          unreadCount: 1,
          read: false,
          seen: false
        };
        db.ref("userChats/" + currentUser.uid + "/" + chatId)
          .transaction(function (cur) {
            cur = cur || {};
            var prevUnread = Number(cur.unread || cur.unreadCount || 0);
            cur.chatId = patch.chatId;
            cur.userId = patch.userId || cur.userId;
            cur.peerId = patch.peerId || cur.peerId;
            cur.peerUid = patch.peerUid || cur.peerUid;
            if (patch.name) cur.name = patch.name;
            if (patch.photoURL) {
              cur.photoURL = patch.photoURL;
              cur.profilePhoto = patch.photoURL;
            }
            cur.lastMessage = patch.lastMessage;
            cur.lastMessageTime = patch.lastMessageTime;
            cur.lastMessageAt = patch.lastMessageAt;
            cur.lastSenderId = patch.lastSenderId;
            cur.updatedAt = Date.now();
            cur.unread = prevUnread + 1;
            cur.unreadCount = prevUnread + 1;
            cur.read = false;
            cur.seen = false;
            return cur;
          })
          .then(function () {
            return snap.ref.remove();
          })
          .catch(function (e) {
            console.warn("[VIEWORA MSG] pendingInbox promote", e);
          });
      });
      log("listening pendingInbox/" + currentUser.uid);
    } catch (e) {
      console.warn("[VIEWORA MSG] pendingInbox setup", e);
    }
  }

  // Public helpers for settings page
  window.VieworaMessageSounds = {
    setMessageSound: function (url) {
      try {
        localStorage.setItem(SOUND_KEY, url || DEFAULT_SOUND);
      } catch (_) {}
    },
    setCallRingtone: function (url) {
      try {
        localStorage.setItem("viewora_call_ringtone", url || "assets/call-ringtone.mp3");
      } catch (_) {}
    },
    getMessageSound: getSoundSrc,
    getCallRingtone: function () {
      try {
        return localStorage.getItem("viewora_call_ringtone") || "assets/call-ringtone.mp3";
      } catch (_) {
        return "assets/call-ringtone.mp3";
      }
    },
    testMessageSound: playMessageSound
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();


/* VIEWORA_MSG_RECONNECT — re-prime listener after offline */
(function () {
  "use strict";
  var t = null;
  function kick() {
    try {
      if (typeof window.__vieworaMsgReprime === "function") {
        window.__vieworaMsgReprime();
        return;
      }
      // soft reload listener by dispatching auth user again
      if (window.firebase && firebase.auth && firebase.auth().currentUser) {
        var u = firebase.auth().currentUser;
        firebase.auth().updateCurrentUser(u).catch(function () {});
      }
    } catch (_) {}
  }
  window.addEventListener("online", function () {
    clearTimeout(t);
    t = setTimeout(kick, 600);
  });
  try {
    if (window.firebase && firebase.database) {
      firebase.database().ref(".info/connected").on("value", function (s) {
        if (s.val() === true) {
          clearTimeout(t);
          t = setTimeout(kick, 400);
        }
      });
    }
  } catch (_) {}
})();
