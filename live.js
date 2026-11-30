"use strict";

  // Live format: story | shorts | video (3 types)
  (function applyLiveFormat() {
    try {
      var params = new URLSearchParams(location.search);
      var format = (params.get("format") || params.get("type") || "").toLowerCase();
      var aspect = (params.get("aspect") || "").toLowerCase().replace(":", "x");
      if (format === "video" || format === "long" || format === "stream") {
        format = "video";
      } else if (format === "shorts" || format === "short") {
        format = "shorts";
      } else if (format === "story" || format === "stories") {
        format = "story";
      } else if (aspect === "16x9" || aspect.indexOf("16x9") !== -1) {
        format = "video";
      } else if (aspect === "9x16" || aspect.indexOf("9x16") !== -1) {
        // default vertical without explicit format → story
        format = "story";
      } else {
        format = "story";
      }
      document.body.classList.remove(
        "live-format-video",
        "live-format-story",
        "live-format-shorts"
      );
      document.body.classList.add("live-format-" + format);
      document.body.setAttribute("data-live-format", format);
      window.__VIEWORA_LIVE_FORMAT = format;
      var titles = {
        video: "Video Live • Viewora",
        shorts: "Shorts Live • Viewora",
        story: "Stories Live • Viewora"
      };
      var t = document.querySelector("title");
      if (t) t.textContent = titles[format] || titles.story;
    } catch (_) {
      document.body.classList.add("live-format-story");
      window.__VIEWORA_LIVE_FORMAT = "story";
    }
  })();


/*
============================================================
 VIEWORA LIVE
 • Host starts live → live/{uid} active
 • Story rings turn RED (CSS class .live + live-ring-helper)
 • Viewers open live.html?uid=HOST_UID
 • Live comments in Firebase
 • Host camera preview (getUserMedia)
 Note: Full multi-viewer WebRTC SFU needs a media server later.
        This version: presence + red rings + room UI + host cam + comments.
============================================================
*/

(() => {
  if (window.__VIEWORA_LIVE__) return;
  window.__VIEWORA_LIVE__ = true;

  const $ = (id) => document.getElementById(id);

  const params = new URLSearchParams(location.search);
  const hostUidParam = params.get("uid") || params.get("host") || "";
  const wantStart = params.get("start") === "1" || params.get("mode") === "host";

  let me = null;
  let hostUid = hostUidParam;
  let isHost = false;
  let liveRef = null;
  let commentsRef = null;
  let viewersRef = null;
  let localStream = null;
  let ended = false;
  var auth = window.auth || null;
  var db = window.db || null;

  function toast(msg) {
    try { console.log("[LIVE]", msg); } catch (_) {}
    try {
      var el = document.getElementById("liveToast");
      if (!el) {
        el = document.createElement("div");
        el.id = "liveToast";
        el.setAttribute("role", "status");
        el.style.cssText = "position:fixed;left:50%;bottom:calc(88px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:9999;max-width:86vw;padding:12px 16px;border-radius:14px;background:rgba(28,28,30,.94);color:#fff;font:600 13px/1.35 Inter,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.45);backdrop-filter:blur(10px);pointer-events:none;opacity:0;transition:opacity .2s ease;";
        document.body.appendChild(el);
      }
      el.textContent = String(msg || "");
      el.style.opacity = "1";
      clearTimeout(el._t);
      el._t = setTimeout(function () { el.style.opacity = "0"; }, 2600);
    } catch (_) {
      try { alert(msg); } catch (__) {}
    }
  }

  function confirmSheet(title, message, onOk) {
    try {
      var old = document.getElementById("liveConfirmSheet");
      if (old) old.remove();
      var wrap = document.createElement("div");
      wrap.id = "liveConfirmSheet";
      wrap.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;";
      wrap.innerHTML = '<div style="width:100%;max-width:480px;background:#1c1c1e;border-radius:18px 18px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));color:#fff;font-family:Inter,system-ui,sans-serif">'
        + '<div style="width:36px;height:4px;border-radius:4px;background:#555;margin:0 auto 12px"></div>'
        + '<strong style="display:block;font-size:16px;margin-bottom:6px">' + String(title || "Confirm") + '</strong>'
        + '<p style="margin:0 0 14px;color:#aaa;font-size:13px;word-break:break-all">' + String(message || "") + '</p>'
        + '<div style="display:flex;gap:8px">'
        + '<button type="button" data-act="cancel" style="flex:1;border:0;border-radius:12px;padding:12px;background:rgba(255,255,255,.08);color:#fff;font-weight:600">Cancel</button>'
        + '<button type="button" data-act="ok" style="flex:1;border:0;border-radius:12px;padding:12px;background:#25d366;color:#053b1a;font-weight:800">OK</button>'
        + '</div></div>';
      document.body.appendChild(wrap);
      wrap.addEventListener("click", function (e) {
        var t = e.target;
        if (t === wrap || (t && t.getAttribute("data-act") === "cancel")) {
          wrap.remove();
        } else if (t && t.getAttribute("data-act") === "ok") {
          wrap.remove();
          try { onOk && onOk(); } catch (_) {}
        }
      });
    } catch (_) {
      if (confirm(String(title || "") + "\n" + String(message || ""))) try { onOk && onOk(); } catch (__) {}
    }
  }

  function escapeHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function resolveAuth() {
    if (window.auth) return window.auth;
    try { return firebase.auth(); } catch (_) { return null; }
  }
  function resolveDb() {
    if (window.db) return window.db;
    try { return firebase.database(); } catch (_) { return null; }
  }

  async function waitAuth() {
    let a = resolveAuth();
    let d = resolveDb();
    for (let i = 0; i < 8 && (!a || !d); i++) {
      await new Promise((r) => setTimeout(r, 400));
      a = resolveAuth();
      d = resolveDb();
    }
    if (!a || !d) throw new Error("Firebase not ready");
    window.auth = a;
    window.db = d;
    // use globals expected by rest of file
    // eslint-disable-next-line no-global-assign
    auth = a;
    // eslint-disable-next-line no-global-assign
    db = d;

    if (a.currentUser) {
      me = a.currentUser;
      return me;
    }
    return new Promise((resolve, reject) => {
      const unsub = a.onAuthStateChanged((u) => {
        unsub();
        if (u) {
          me = u;
          resolve(u);
        } else reject(new Error("Login required"));
      });
    });
  }

  async function loadUser(uid) {
    try {
      const snap = await db.ref("users/" + uid).once("value");
      return snap.exists() ? snap.val() || {} : {};
    } catch (_) {
      return {};
    }
  }

  function isBadLiveName(n) {
    n = String(n || "").trim();
    if (!n) return true;
    var low = n.toLowerCase();
    return low === "user" || low === "viewora user" || low === "viewer" || low === "host" || low === "unknown" || low === "unknown user";
  }

  async function resolveLiveName(uid, fallback) {
    var name = fallback || "";
    try {
      if (uid) {
        var u = await loadUser(uid);
        name =
          u.displayName ||
          u.name ||
          u.fullName ||
          u.username ||
          u.userName ||
          u.handle ||
          name;
      }
    } catch (_) {}
    if (isBadLiveName(name) && me && uid === me.uid) {
      name = me.displayName || (me.email && me.email.split("@")[0]) || name;
    }
    if (isBadLiveName(name)) name = "User";
    return String(name).slice(0, 40);
  }

  /* ---------- Media ---------- */
  async function getCam(facing) {
    // Soft constraints — avoid extreme aspectRatio (causes face zoom / crop)
    var face = facing || (typeof usingFront !== "undefined" && usingFront === false ? "environment" : "user");
    var tries = [
      {
        audio: { echoCancellation: true, noiseSuppression: true },
        video: {
          facingMode: { ideal: face },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30, max: 30 }
        }
      },
      {
        audio: true,
        video: { facingMode: face, width: { ideal: 960 }, height: { ideal: 540 } }
      },
      { audio: true, video: { facingMode: face } },
      { audio: true, video: true }
    ];
    var stream = null;
    var lastErr = null;
    for (var i = 0; i < tries.length; i++) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(tries[i]);
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!stream) throw lastErr || new Error("Camera unavailable");
    localStream = stream;
    return stream;
  }

  function bindPreviewVideo(videoEl, stream, opts) {
    if (!videoEl || !stream) return;
    opts = opts || {};
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.setAttribute("playsinline", "true");
    videoEl.setAttribute("webkit-playsinline", "true");
    videoEl.playsInline = true;
    // Front camera HOST preview: mirror so left hand = left side (WhatsApp/IG style)
    // Back camera / viewer remote: never mirror
    var mirror = opts.mirror === true;
    if (opts.mirror == null && typeof usingFront !== "undefined") {
      mirror = !!usingFront; // default: mirror front only
    }
    videoEl.style.transform = mirror ? "scaleX(-1)" : "none";
    videoEl.style.objectFit = "contain";
    videoEl.style.width = "100%";
    videoEl.style.height = "100%";
    videoEl.style.background = "#000";
    videoEl.play().catch(function () {});
  }

  function stopCam() {
    if (localStream) {
      localStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) {}
      });
      localStream = null;
    }
  }

  /* ---------- Firebase live node ---------- */
  async function createLiveSession(title) {
    const uid = me.uid;
    const user = await loadUser(uid);
    const payload = {
      active: true,
      uid: uid,
      hostId: uid,
      hostUid: uid,
      title: title || "Live",
      hostName:
        user.displayName || user.name || user.username || me.displayName || "Host",
      hostPhoto:
        user.photoURL || user.avatar || user.profilePhoto || user.profilePic || "",
      startedAt: firebase.database.ServerValue.TIMESTAMP,
      viewerCount: 0
    };
    payload.liveFormat = window.__VIEWORA_LIVE_FORMAT || "story";
    payload.aspect = payload.liveFormat === "video" ? "16:9" : "9:16";
    payload.isStoryLive = payload.liveFormat === "story";
    payload.isShortsLive = payload.liveFormat === "shorts";
    payload.isVideoLive = payload.liveFormat === "video";
    await db.ref("live/" + uid).set(payload);

    // User flags — story ring ONLY for Stories Live
    const updates = {
      liveFormat: payload.liveFormat,
      liveAt: firebase.database.ServerValue.TIMESTAMP,
      liveTitle: payload.title || "Live"
    };
    if (payload.isStoryLive) {
      updates.isLive = true;
      updates.storyLive = true;
    } else {
      updates.isLive = false;
      updates.storyLive = false;
    }
    // shorts / video still mark activity for discovery
    updates.isShortsLive = !!payload.isShortsLive;
    updates.isVideoLive = !!payload.isVideoLive;
    await db.ref("users/" + uid).update(updates);

    // Feed cards
    const card = {
      active: true,
      hostUid: uid,
      uid: uid,
      title: payload.title || "Live",
      hostName: payload.hostName,
      hostPhoto: payload.hostPhoto,
      liveFormat: payload.liveFormat,
      aspect: payload.aspect,
      startedAt: Date.now(),
      viewerCount: 0,
      type: "live",
      isLive: true
    };

    if (payload.isShortsLive) {
      await db.ref("feedLive/shorts/" + uid).set(card);
      await db.ref("shortsLive/" + uid).set(card);
    } else {
      await db.ref("feedLive/shorts/" + uid).remove().catch(function () {});
      await db.ref("shortsLive/" + uid).remove().catch(function () {});
    }

    if (payload.isVideoLive) {
      await db.ref("feedLive/videos/" + uid).set(card);
      await db.ref("videosLive/" + uid).set(card);
    } else {
      await db.ref("feedLive/videos/" + uid).remove().catch(function () {});
      await db.ref("videosLive/" + uid).remove().catch(function () {});
    }

    if (payload.isStoryLive) {
      await db.ref("feedLive/stories/" + uid).set(card);
    } else {
      await db.ref("feedLive/stories/" + uid).remove().catch(function () {});
    }

    return payload;
  }

  async function endLiveSession() {
    if (!me) return;
    const uid = hostUid || me.uid;
    try {
      const liveSnap = await db.ref("live/" + uid).once("value");
      const live = liveSnap.val() || {};
      const startedAt = Number(live.startedAt || 0);
      const endedAt = Date.now();
      const durationSec = startedAt
        ? Math.max(0, Math.round((endedAt - startedAt) / 1000))
        : 0;
      let peakViewers = Number(live.viewerCount || 0);
      try {
        const vSnap = await db.ref("live/" + uid + "/viewers").once("value");
        if (vSnap.exists()) peakViewers = Math.max(peakViewers, vSnap.numChildren());
      } catch (_) {}

      const user = await loadUser(uid);
      const hostName =
        live.hostName ||
        user.displayName ||
        user.name ||
        user.username ||
        me.displayName ||
        "Host";
      const hostPhoto =
        live.hostPhoto ||
        user.photoURL ||
        user.avatar ||
        user.profilePhoto ||
        user.profilePic ||
        "";
      const title = live.title || "Live";
      const format =
        live.liveFormat ||
        window.__VIEWORA_LIVE_FORMAT ||
        (live.isVideoLive ? "video" : live.isShortsLive ? "shorts" : "story");

      const replayId = db.ref("liveReplays").push().key;
      const payload = {
        id: replayId,
        uid: uid,
        userId: uid,
        type: "live_replay",
        liveFormat: format,
        isLiveReplay: true,
        isStoryLive: format === "story",
        isShortsLive: format === "shorts",
        isVideoLive: format === "video",
        title: title,
        caption: title,
        description: "Live · " + formatDuration(durationSec),
        hostName: hostName,
        hostPhoto: hostPhoto,
        photoURL: hostPhoto,
        thumbnail: hostPhoto,
        name: hostName,
        username: user.username || "",
        duration: durationSec,
        viewerCount: peakViewers,
        views: peakViewers,
        likesCount: 0,
        commentsCount: 0,
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        timestamp: endedAt,
        liveStartedAt: startedAt || null,
        liveEndedAt: endedAt,
        status: "public",
        // no fake image/video URL — UI uses live replay card
        hasMedia: false
      };

      // Always archive under liveReplays (profile Live tab + admin)
      await db.ref("liveReplays/" + replayId).set(payload);
      await db.ref("users/" + uid + "/liveReplays/" + replayId).set({
        id: replayId,
        title: title,
        liveFormat: format,
        duration: durationSec,
        endedAt: endedAt,
        viewerCount: peakViewers,
        thumbnail: hostPhoto
      });

      // Route by format — NEVER write empty "posts" without media
      if (format === "video") {
        await db.ref("videos/" + replayId).set({
          ...payload,
          type: "live_replay",
          wasLive: true,
          isLive: false
        });
      } else if (format === "shorts") {
        await db.ref("shorts/" + replayId).set({
          ...payload,
          type: "live_replay",
          wasLive: true,
          isLive: false,
          isShort: true
        });
      }
      // story live → only liveReplays (stories ring / highlights flow), not posts grid

      // Close live flags & feed cards
      await db.ref("users/" + uid).update({
        isLive: false,
        storyLive: false,
        isShortsLive: false,
        isVideoLive: false,
        liveFormat: null,
        liveAt: null,
        liveTitle: null
      });
      await db.ref("live/" + uid).update({
        active: false,
        endedAt: endedAt,
        duration: durationSec
      });
      try {
        await db.ref("feedLive/stories/" + uid).remove();
        await db.ref("feedLive/shorts/" + uid).remove();
        await db.ref("feedLive/videos/" + uid).remove();
        await db.ref("shortsLive/" + uid).remove();
        await db.ref("videosLive/" + uid).remove();
        await db.ref("storiesLive/" + uid).remove();
        await db.ref("live/" + uid + "/viewers").remove();
        await db.ref("live/" + uid + "/signal").remove();
        await db.ref("live/" + uid + "/comments").remove();
        await db.ref("live/" + uid + "/reactions").remove();
      } catch (_) {}

      console.log("[LIVE] Replay saved", replayId, format);
      try {
        toast("Live ended · saved to " + (format === "video" ? "Videos" : format === "shorts" ? "Shorts" : "Live history"));
      } catch (_) {}
    } catch (e) {
      console.warn("endLiveSession", e);
      try {
        await db.ref("users/" + (hostUid || me.uid) + "/isLive").set(false);
        await db.ref("live/" + (hostUid || me.uid)).update({ active: false });
      } catch (_) {}
    }
  }

  function formatDuration(sec) {
    sec = Number(sec) || 0;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m <= 0) return s + "s";
    return m + "m " + (s < 10 ? "0" : "") + s + "s";
  }

  /* ---------- UI ---------- */
  function showSetup() {
    $("liveSetup")?.classList.remove("hidden");
    $("liveRoom")?.classList.add("hidden");
  }

  function showRoom() {
    $("liveSetup")?.classList.add("hidden");
    $("liveRoom")?.classList.remove("hidden");
  }

  async function fillHostChrome(uid) {
    const u = await loadUser(uid);
    const name = u.displayName || u.name || u.username || "Host";
    const photo =
      u.photoURL || u.avatar || u.profilePhoto || "https://ui-avatars.com/api/?name=H&background=7c3aed&color=fff&size=128";
    if ($("hostName")) $("hostName").textContent = name;
    if ($("hostAvatar")) {
      $("hostAvatar").src = photo;
      $("hostAvatar").onerror = function () {
        this.src = "https://ui-avatars.com/api/?name=H&background=7c3aed&color=fff&size=128";
      };
    }
  }

  const seenCommentKeys = {};
  function liveTickHtml(u) {
    if (!u) return "";
    var red = u.redTick === true || u.redTickForce === true || u.vip === true || u.elite === true || String(u.tickType || "").toLowerCase() === "red";
    var white = u.whiteTick === true || u.whiteTickForce === true || String(u.tickType || "").toLowerCase() === "white";
    var blue = u.blueTick === true || u.verified === true || u.isVerified === true;
    if (red) return '<i class="fa-solid fa-certificate live-tick live-tick-red" title="VIP"></i>';
    if (white) return '<i class="fa-solid fa-circle-check live-tick live-tick-white" title="Verified"></i>';
    if (blue) return '<i class="fa-solid fa-circle-check live-tick live-tick-blue" title="Verified"></i>';
    return "";
  }

  function addComment(name, text, key, meta) {
    const box = $("liveComments");
    if (!box) return;
    meta = meta || {};
    if (key) {
      if (seenCommentKeys[key]) return;
      seenCommentKeys[key] = true;
    }
    const sig = String(name) + "|" + String(text);
    const now = Date.now();
    // Allow host + different users; only block exact duplicate spam from same render
    if (addComment._lastSig === sig && now - (addComment._lastAt || 0) < 800) {
      return;
    }
    addComment._lastSig = sig;
    addComment._lastAt = now;

    if (!window.__liveCommentCounts) window.__liveCommentCounts = {};
    var counts = window.__liveCommentCounts;
    var nkey = String(meta.uid || name || "User");
    counts[nkey] = (counts[nkey] || 0) + 1;
    var ranked = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 3);
    var rank = ranked.indexOf(nkey);

    var isHostComment = false;
    try {
      if (meta.uid && hostUid && meta.uid === hostUid) isHostComment = true;
      if (meta.uid && me && isHost && meta.uid === me.uid) isHostComment = true;
      if (window.__liveHostName && name === window.__liveHostName) isHostComment = true;
    } catch (_) {}

    const el = document.createElement("div");
    el.className = "live-comment" + (isHostComment ? " is-host" : "") + (rank === 0 ? " top1" : rank === 1 ? " top2" : rank === 2 ? " top3" : "");
    if (key) el.dataset.key = key;
    var badge = "";
    if (isHostComment) badge = '<i class="live-badge-host">Creator</i>';
    else if (rank === 0) badge = '<i class="live-badge-top t1">Top 1</i>';
    else if (rank === 1) badge = '<i class="live-badge-top t2">Top 2</i>';
    else if (rank === 2) badge = '<i class="live-badge-top t3">Top 3</i>';
    var tick = liveTickHtml(meta);
    el.innerHTML =
      badge +
      "<b>" + escapeHtml(name || "User") + "</b>" +
      tick +
      " <span>" + escapeHtml(text) + "</span>";
    box.appendChild(el);
    while (box.children.length > 60) {
      box.removeChild(box.firstChild);
    }
    box.scrollTop = box.scrollHeight;
  }


  /* ---------- Host flow ---------- */
  async function prepareSetup() {
    isHost = true;
    hostUid = me.uid;
    showSetup();
    try {
      const stream = await getCam();
      const v = $("setupPreview");
      if (v) bindPreviewVideo(v, stream, { mirror: true });
    } catch (e) {
      toast("Camera/mic permission needed to go live.");
      console.error(e);
    }
  }

  async function startLive() {
    try {
      let title = ($("liveTitleInput")?.value || "").trim();
      if (!title) {
        try {
          const t = new URLSearchParams(location.search).get("title");
          if (t) title = t;
        } catch (_) {}
      }
      if (!title) {
        try {
          const raw = sessionStorage.getItem("vieworaLiveData");
          if (raw) {
            const d = JSON.parse(raw);
            if (d && d.title) title = d.title;
          }
        } catch (_) {}
      }
      title = title || "Live";
      if (!localStream) await getCam();
      await createLiveSession(title);
      showRoom();
      const preview = $("livePreview");
      if (preview && localStream) {
        preview.classList.remove("hidden");
        bindPreviewVideo(preview, localStream);
      }
      if ($("liveTitleLabel")) $("liveTitleLabel").textContent = title;
      await fillHostChrome(me.uid);
      $("endLiveBtn")?.classList.remove("hidden");
      attachLiveListeners(me.uid);
      try { wireHostControls(); } catch (_) {}
      try { hostWatchViewersForWebrtc(me.uid); } catch (e) { console.warn("host webrtc watch", e); }
      try {
        var mainV = $("liveVideo");
        if (mainV && localStream) {
          mainV.srcObject = localStream;
          mainV.muted = true;
          mainV.play().catch(function () {});
        }
      } catch (_) {}
    } catch (e) {
      console.error(e);
      toast("Could not start live. Try again.");
    }
  }

  /* ---------- Viewer flow ---------- */
  async function joinAsViewer(uid) {
    isHost = false;
    hostUid = uid;
    showRoom();
    $("liveWaiting")?.classList.remove("hidden");
    $("endLiveBtn")?.classList.add("hidden");

    const snap = await db.ref("live/" + uid).once("value");
    if (!snap.exists() || !snap.val().active) {
      toast("This live has ended.");
      location.href = "index.html";
      return;
    }
    const data = snap.val() || {};
    if ($("liveTitleLabel")) $("liveTitleLabel").textContent = data.title || "Live";
    if ($("hostName")) $("hostName").textContent = data.hostName || "Host";
    if ($("hostAvatar")) {
      $("hostAvatar").src = data.hostPhoto || "https://ui-avatars.com/api/?name=H&background=7c3aed&color=fff&size=128";
    }
    await fillHostChrome(uid);

    attachLiveListeners(uid);
    // WebRTC registers viewer + connects (order-safe)
    try {
      await viewerJoinWebrtc(uid);
    } catch (e) {
      console.warn("viewer webrtc", e);
      toast("Video connecting…");
    }
    // Keep waiting UI until ontrack hides it
    setTimeout(function () {
      try { $("liveWaiting")?.classList.add("hidden"); } catch (_) {}
    }, 8000);
  }

  
  /* ---------- Reactions + stickers ---------- */
  function spawnFloatEmoji(emoji) {
    var layer = $("liveFloatLayer");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "liveFloatLayer";
      layer.className = "live-float-layer";
      var room = $("liveRoom") || document.body;
      room.appendChild(layer);
    }
    const el = document.createElement("span");
    el.className = "live-float-emoji";
    el.textContent = emoji || "❤️";
    el.style.left = (12 + Math.floor(Math.random() * 70)) + "%";
    el.style.bottom = "90px";
    layer.appendChild(el);
    requestAnimationFrame(function () {
      el.classList.add("go");
    });
    setTimeout(function () {
      try { el.remove(); } catch (_) {}
    }, 2800);
  }

  async function sendLiveReaction(emoji, kind) {
    if (!me || !emoji) return;
    var hid = hostUid || hostUidParam || (isHost && me ? me.uid : "");
    if (!hid) {
      toast("Live not ready");
      return;
    }
    // Always show locally first
    spawnFloatEmoji(emoji);
    try {
      await db.ref("live/" + hid + "/reactions").push({
        uid: me.uid,
        emoji: emoji,
        kind: kind || "reaction",
        at: Date.now()
      });
    } catch (e) {
      console.warn("[LIVE] reaction", e);
      toast("Reaction failed");
    }
  }

  function bindReactionsUI() {
    var bar = $("liveReactions") || document.querySelector(".live-reactions");
    if (bar && !bar.__rxBound) {
      bar.__rxBound = true;
      bar.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest ? e.target.closest(".live-rx[data-rx]") : null;
        if (!btn) return;
        e.preventDefault();
        var em = btn.getAttribute("data-rx");
        if (em) sendLiveReaction(em, "reaction");
      });
    }
    document.querySelectorAll(".live-rx[data-rx]").forEach(function (btn) {
      if (btn.dataset.rxBound) return;
      btn.dataset.rxBound = "1";
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        sendLiveReaction(btn.getAttribute("data-rx"), "reaction");
      });
    });
    const stickerBtn = $("liveStickerBtn");
    const panel = $("liveStickerPanel");
    if (stickerBtn && panel) {
      stickerBtn.addEventListener("click", function () {
        panel.classList.toggle("hidden");
      });
      panel.querySelectorAll("[data-sticker]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          sendLiveReaction(btn.getAttribute("data-sticker"), "sticker");
          panel.classList.add("hidden");
        });
      });
    }
  }

  let reactionsRef = null;
  function attachReactions(uid) {
    if (reactionsRef) {
      try { reactionsRef.off(); } catch (_) {}
    }
    reactionsRef = db.ref("live/" + uid + "/reactions").limitToLast(30);
    reactionsRef.on("child_added", function (snap) {
      const d = snap.val() || {};
      if (!d.emoji) return;
      // skip own very recent (already floated)
      if (d.uid && me && d.uid === me.uid && Date.now() - Number(d.at || 0) < 2500) {
        return;
      }
      spawnFloatEmoji(d.emoji);
    });
  }

  
  function showViewerPlaceholder(host) {
    const stage = document.querySelector(".live-stage") || $("liveRoom");
    if (!stage) return;
    let ph = document.getElementById("viewerLivePlaceholder");
    if (!ph) {
      ph = document.createElement("div");
      ph.id = "viewerLivePlaceholder";
      ph.className = "viewer-live-placeholder";
      stage.insertBefore(ph, stage.firstChild);
    }
    const photo = (host && (host.hostPhoto || host.photoURL || host.avatar)) || "https://ui-avatars.com/api/?name=H&background=7c3aed&color=fff&size=128";
    const name = (host && (host.hostName || host.name)) || "Host";
    const title = (host && host.title) || "Live";
    ph.innerHTML =
      '<img class="vlp-bg" src="' + String(photo).replace(/"/g, "") + '" alt="" onerror="this.style.display=\'none\'">' +
      '<div class="vlp-center">' +
      '<img class="vlp-avatar" src="' + String(photo).replace(/"/g, "") + '" alt="" onerror="this.src=\'assets/default-avatar.png\">' +
      '<strong>' + String(name).replace(/</g, "") + '</strong>' +
      '<span class="vlp-live"><i class="fa-solid fa-circle"></i> LIVE</span>' +
      '<p>' + String(title).replace(/</g, "") + '</p>' +
      '<small>Connecting to stream…</small>' +
      '</div>';
  }

  function attachLiveListeners(uid) {
    liveRef = db.ref("live/" + uid);
    liveRef.on("value", (snap) => {
      const d = snap.val();
      if (!d || d.active === false) {
        if (!ended && !isHost) {
          ended = true;
          toast("Live ended");
          setTimeout(() => {
            location.href = "index.html";
          }, 500);
        }
        return;
      }
      if (!isHost) {
        try {
          var f = d.liveFormat || "story";
          document.body.classList.remove("live-format-video","live-format-story","live-format-shorts");
          document.body.classList.add("live-format-" + f);
          document.body.setAttribute("data-live-format", f);
          window.__VIEWORA_LIVE_FORMAT = f;
        } catch (_) {}
        // Don't re-cover the video once WebRTC stream is playing
        if (!document.body.classList.contains("live-streaming")) {
          showViewerPlaceholder(d);
        }
        if ($("hostName")) $("hostName").textContent = d.hostName || "Host";
        if ($("liveTitleLabel")) $("liveTitleLabel").textContent = d.title || "Live";
        if ($("hostAvatar") && d.hostPhoto) {
          $("hostAvatar").src = d.hostPhoto;
        }
      }
      if ($("viewerCount")) {
        const vc = d && d.viewers ? Object.keys(d.viewers).length : Number(d?.viewerCount || 0);
        $("viewerCount").textContent = String(vc);
      }
    });

    viewersRef = db.ref("live/" + uid + "/viewers");
    viewersRef.on("value", (snap) => {
      const n = snap.exists() ? snap.numChildren() : 0;
      if ($("viewerCount")) $("viewerCount").textContent = String(n);
      db.ref("live/" + uid + "/viewerCount").set(n).catch(() => {});
    });

    if (commentsRef) {
      try { commentsRef.off(); } catch (_) {}
    }
    commentsRef = db.ref("live/" + uid + "/comments").limitToLast(40);
    commentsRef.on("child_added", async (snap) => {
      const c = snap.val() || {};
      var nm = c.name || c.displayName || c.username || "";
      var meta = {
        uid: c.uid || "",
        blueTick: !!c.blueTick,
        redTick: !!c.redTick,
        whiteTick: !!c.whiteTick,
        verified: !!c.verified,
        vip: !!c.vip,
        elite: !!c.elite,
        tickType: c.tickType || ""
      };
      if (c.uid) {
        try {
          var u = await loadUser(c.uid);
          if (u) {
            if (isBadLiveName(nm)) {
              nm = u.displayName || u.name || u.username || nm;
            }
            meta.blueTick = meta.blueTick || !!u.blueTick || !!u.verified || !!u.isVerified;
            meta.redTick = meta.redTick || !!u.redTick || !!u.vip || !!u.elite;
            meta.whiteTick = meta.whiteTick || !!u.whiteTick;
            meta.vip = meta.vip || !!u.vip;
            meta.elite = meta.elite || !!u.elite;
            meta.tickType = meta.tickType || u.tickType || "";
            meta.verified = meta.verified || !!u.verified || !!u.isVerified;
          }
        } catch (_) {}
      }
      if (isBadLiveName(nm)) nm = "User";
      addComment(nm, c.text || "", snap.key, meta);
    });
    attachReactions(uid);
  }

  let sendingComment = false;
  async function sendComment() {
    const input = $("liveCommentInput") || document.querySelector("#liveCommentInput");
    const text = (input && input.value ? String(input.value) : "").trim();
    if (!text || !me) return;
    var hid = hostUid || hostUidParam || (isHost && me ? me.uid : "");
    if (!hid) {
      toast("Live not ready");
      return;
    }
    if (sendingComment) return;
    sendingComment = true;
    if (input) {
      input.value = "";
      try { input.setAttribute("value", ""); } catch (_) {}
    }
    try {
      var name = await resolveLiveName(me.uid, me.displayName || "");
      var photo = "";
      var tickMeta = {};
      try {
        const u = await loadUser(me.uid);
        if (u) {
          photo = u.profilePhoto || u.photoURL || u.avatar || me.photoURL || "";
          tickMeta = {
            blueTick: !!(u.blueTick || u.verified || u.isVerified),
            redTick: !!(u.redTick || u.vip || u.elite),
            whiteTick: !!u.whiteTick,
            verified: !!(u.verified || u.isVerified),
            vip: !!u.vip,
            elite: !!u.elite,
            tickType: u.tickType || ""
          };
        }
      } catch (_) {}
      var payload = Object.assign({
        uid: me.uid,
        name: name,
        text: text,
        photo: photo,
        at: Date.now()
      }, tickMeta);
      await db.ref("live/" + hid + "/comments").push(payload);
      // local echo with ticks (listener may skip self briefly)
      try {
        addComment(name, text, "local-" + Date.now(), Object.assign({ uid: me.uid }, tickMeta));
      } catch (_) {}
      if (input) {
        input.value = "";
        setTimeout(function () {
          try { input.focus(); } catch (_) {}
        }, 50);
      }
    } catch (e) {
      console.error("[LIVE] comment", e);
      toast("Comment failed");
      if (input) input.value = text;
    } finally {
      sendingComment = false;
    }
  }

  async function leave() {
    if (isHost && !ended) {
      // Confirm before ending — ask to save / upload replay
      showEndLiveSheet(function (saveReplay) {
        window.__vieworaSaveLiveReplay = !!saveReplay;
        doLeave();
      });
      return;
    }
    doLeave();
  }

  function showEndLiveSheet(cb) {
    try {
      var old = document.getElementById("liveEndSheet");
      if (old) old.remove();
      var wrap = document.createElement("div");
      wrap.id = "liveEndSheet";
      wrap.style.cssText = "position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center;";
      wrap.innerHTML =
        '<div style="width:100%;max-width:480px;background:#1c1c1e;border-radius:18px 18px 0 0;padding:18px 16px calc(18px + env(safe-area-inset-bottom));color:#fff;font-family:Inter,system-ui,sans-serif">' +
        '<div style="width:36px;height:4px;border-radius:4px;background:#555;margin:0 auto 14px"></div>' +
        '<strong style="display:block;font-size:17px;margin-bottom:6px">End live?</strong>' +
        '<p style="margin:0 0 14px;color:#aaa;font-size:13px">Viewers will be disconnected.</p>' +
        '<label style="display:flex;align-items:center;gap:10px;padding:12px;border-radius:12px;background:rgba(255,255,255,.06);margin-bottom:14px;cursor:pointer">' +
        '<input type="checkbox" id="liveSaveReplayTick" checked style="width:18px;height:18px;accent-color:#25d366">' +
        '<span style="font-size:14px;font-weight:600">Save live video to my profile</span>' +
        '</label>' +
        '<div style="display:flex;gap:8px">' +
        '<button type="button" data-act="cancel" style="flex:1;border:0;border-radius:12px;padding:13px;background:rgba(255,255,255,.08);color:#fff;font-weight:700">Keep live</button>' +
        '<button type="button" data-act="end" style="flex:1;border:0;border-radius:12px;padding:13px;background:#ff3b30;color:#fff;font-weight:800">End live</button>' +
        '</div></div>';
      document.body.appendChild(wrap);
      wrap.addEventListener("click", function (e) {
        var t = e.target;
        if (!t) return;
        var act = t.getAttribute && t.getAttribute("data-act");
        if (t === wrap || act === "cancel") {
          wrap.remove();
          return;
        }
        if (act === "end") {
          var tick = document.getElementById("liveSaveReplayTick");
          var save = !!(tick && tick.checked);
          wrap.remove();
          try { cb && cb(save); } catch (_) {}
        }
      });
    } catch (e) {
      if (confirm("End live?")) try { cb && cb(true); } catch (_) {}
    }
  }

  async function doLeave() {
    ended = true;
    if (isHost) {
      try { await endLiveSession(); } catch (e) { console.warn(e); }
    } else if (hostUid && me) {
      try {
        await db.ref("live/" + hostUid + "/viewers/" + me.uid).remove();
      } catch (_) {}
    }
    try { closeAllWebrtc(); } catch (_) {}
    try { stopCam(); } catch (_) {}
    if (liveRef) try { liveRef.off(); } catch (_) {}
    if (commentsRef) try { commentsRef.off(); } catch (_) {}
    if (reactionsRef) try { reactionsRef.off(); } catch (_) {}
    if (viewersRef) try { viewersRef.off(); } catch (_) {}
    location.href = "index.html";
  }

  /* ---------- Boot ---------- */
  async function boot() {
    try {
      await waitAuth();
    } catch (_) {
      location.href = "login.html";
      return;
    }

    $("setupBack")?.addEventListener("click", () => {
      stopCam();
      history.back();
    });
    $("startLiveBtn")?.addEventListener("click", startLive);
    try { /* host controls wired after go-live */ } catch (_) {}
    $("endLiveBtn")?.addEventListener("click", leave);
    $("closeLiveBtn")?.addEventListener("click", leave);
    (function wireCommentUI() {
      var btn = $("sendCommentBtn");
      var inp = $("liveCommentInput");
      if (btn && !btn.dataset.bound) {
        btn.dataset.bound = "1";
        btn.addEventListener("click", function (e) {
          e.preventDefault();
          sendComment();
        });
      }
      if (inp && !inp.dataset.bound) {
        inp.dataset.bound = "1";
        inp.addEventListener("keydown", function (e) {
          if (e.key === "Enter") {
            e.preventDefault();
            sendComment();
          }
        });
      }
    })();
    try { bindReactionsUI(); } catch (_) {}

    window.addEventListener("beforeunload", () => {
      if (isHost) endLiveSession();
      stopCam();
    });

    if (wantStart || (!hostUidParam && !hostUid)) {
      // Host from Create/Upload — open setup, prefill title, optional auto-start
      await prepareSetup();
      try {
        const t = new URLSearchParams(location.search).get("title");
        if (t && $("liveTitleInput")) $("liveTitleInput").value = t;
        else {
          const raw = sessionStorage.getItem("vieworaLiveData");
          if (raw) {
            const d = JSON.parse(raw);
            if (d && d.title && $("liveTitleInput")) $("liveTitleInput").value = d.title;
          }
        }
      } catch (_) {}
      // From upload with start=1 → go live automatically after camera ready
      if (wantStart) {
        setTimeout(() => { startLive().catch(() => {}); }, 600);
      }
    } else if (hostUidParam) {
      if (hostUidParam === me.uid) await prepareSetup();
      else await joinAsViewer(hostUidParam);
    } else {
      await prepareSetup();
    }
  }



  /* ============================================================
     WEBRTC BROADCAST (host → each viewer, 1-way)
     No SFU required. Host holds N peer connections (practical ~8–12).
     ============================================================ */
  var hostPeers = {}; // viewerUid -> { pc }
  var viewerPc = null;
  var usingFront = true;
  var micMuted = false;
  var MAX_LIVE_VIEWER_PEERS = 12;

  function liveIceServers() {
    var servers = [
      { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
      // Public TURN fallbacks (mobile 4G/5G need TURN, STUN alone often fails)
      {
        urls: [
          "turn:openrelay.metered.ca:80",
          "turn:openrelay.metered.ca:443",
          "turn:openrelay.metered.ca:443?transport=tcp",
          "turns:openrelay.metered.ca:443"
        ],
        username: "openrelayproject",
        credential: "openrelayproject"
      },
      {
        urls: [
          "turn:relay1.expressturn.com:3478",
          "turn:relay1.expressturn.com:3478?transport=tcp"
        ],
        username: "ef4J4P4Y0Q8Q8Q8Q8Q",
        credential: "ef4J4P4Y0Q8Q8Q8Q8Q"
      }
    ];
    try {
      var custom = window.VieworaTurnConfig;
      if (!custom) {
        var raw = localStorage.getItem("viewora_turn_config");
        if (raw) custom = JSON.parse(raw);
      }
      if (custom && custom.urls) {
        servers.push({
          urls: Array.isArray(custom.urls) ? custom.urls : [custom.urls],
          username: custom.username || "",
          credential: custom.credential || ""
        });
      }
    } catch (_) {}
    return {
      iceServers: servers,
      iceCandidatePoolSize: 10,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
      iceTransportPolicy: "all"
    };
  }

  function setLiveStatus(msg) {
    try {
      var el = document.getElementById("liveConnStatus");
      if (!el) {
        el = document.createElement("div");
        el.id = "liveConnStatus";
        el.style.cssText = "position:absolute;left:50%;top:48%;transform:translate(-50%,-50%);z-index:5;color:#fff;font:600 13px Inter,system-ui,sans-serif;text-align:center;padding:10px 14px;border-radius:12px;background:rgba(0,0,0,.45);pointer-events:none;max-width:80vw";
        var room = document.getElementById("liveRoom") || document.body;
        room.appendChild(el);
      }
      if (!msg) { el.style.display = "none"; el.textContent = ""; return; }
      el.style.display = "block";
      el.textContent = msg;
    } catch (_) {}
  }

  function signalRef(hostId, viewerId) {
    return db.ref("live/" + hostId + "/signal/" + viewerId);
  }

  async function hostCreatePeerForViewer(viewerUid) {
    if (!isHost || !localStream || !viewerUid || viewerUid === me.uid) return;
    if (Object.keys(hostPeers).length >= MAX_LIVE_VIEWER_PEERS) {
      console.warn("[Live] max viewer peers reached");
      return;
    }
    // Close previous PC for this viewer (re-offer)
    if (hostPeers[viewerUid] && hostPeers[viewerUid].pc) {
      try { hostPeers[viewerUid].pc.close(); } catch (_) {}
      delete hostPeers[viewerUid];
    }
    var hid = hostUid || me.uid;
    var sref = signalRef(hid, viewerUid);
    var pc = new RTCPeerConnection(liveIceServers());
    hostPeers[viewerUid] = { pc: pc };
    try {
      // Prefer addTrack; also ensure sendonly direction
      localStream.getTracks().forEach(function (track) {
        try {
          var sender = pc.addTrack(track, localStream);
        } catch (e) { console.warn(e); }
      });
      try {
        pc.getTransceivers().forEach(function (t) {
          try {
            if (t.sender && t.sender.track) t.direction = "sendonly";
          } catch (_) {}
        });
      } catch (_) {}
    } catch (e) {
      console.warn("addTrack", e);
    }

    pc.onicecandidate = function (ev) {
      if (ev.candidate) {
        sref.child("hostCandidates").push(ev.candidate.toJSON()).catch(function () {});
      }
    };
    pc.onconnectionstatechange = function () {
      var st = pc.connectionState;
      if (st === "failed" || st === "closed") {
        try { pc.close(); } catch (_) {}
        delete hostPeers[viewerUid];
      } else if (st === "disconnected") {
        // soft — ICE may recover
        setTimeout(function () {
          if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
            try { pc.close(); } catch (_) {}
            delete hostPeers[viewerUid];
            // re-offer if viewer still present
            db.ref("live/" + hid + "/viewers/" + viewerUid).once("value").then(function (s) {
              if (s.exists()) hostCreatePeerForViewer(viewerUid);
            }).catch(function () {});
          }
        }, 2500);
      }
    };

    try {
      var offer = await pc.createOffer({
        offerToReceiveAudio: false,
        offerToReceiveVideo: false
      });
      await pc.setLocalDescription(offer);
      // Write offer WITHOUT wiping answer listeners path partially — update offer + clear old answer
      await sref.update({
        offer: { type: offer.type, sdp: offer.sdp },
        answer: null,
        hostUid: me.uid,
        at: Date.now()
      });
      try { await sref.child("hostCandidates").remove(); } catch (_) {}
      try { await sref.child("viewerCandidates").remove(); } catch (_) {}

      sref.child("answer").off();
      sref.child("answer").on("value", async function (snap) {
        var ans = snap.val();
        if (!ans || !ans.sdp) return;
        try {
          if (pc.signalingState === "closed") return;
          if (!pc.currentRemoteDescription) {
            await pc.setRemoteDescription(new RTCSessionDescription(ans));
          }
        } catch (e) { console.warn("setRemote answer", e); }
      });
      sref.child("viewerCandidates").off();
      sref.child("viewerCandidates").on("child_added", async function (snap) {
        var c = snap.val();
        if (!c) return;
        try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
      });
    } catch (e) {
      console.error("[Live] host peer", e);
      try { pc.close(); } catch (_) {}
      delete hostPeers[viewerUid];
    }
  }

  function hostWatchViewersForWebrtc(uid) {
    // Existing viewers
    db.ref("live/" + uid + "/viewers").once("value", function (snap) {
      if (!snap.exists()) return;
      snap.forEach(function (ch) {
        var vid = ch.key;
        if (vid && vid !== me.uid) hostCreatePeerForViewer(vid);
      });
    });
    db.ref("live/" + uid + "/viewers").on("child_added", function (snap) {
      var vid = snap.key;
      if (vid && vid !== me.uid) {
        // slight delay so viewer can attach offer listeners first
        setTimeout(function () { hostCreatePeerForViewer(vid); }, 400);
      }
    });
    // Viewer requests fresh offer
    db.ref("live/" + uid + "/signal").on("child_changed", function (snap) {
      var vid = snap.key;
      var val = snap.val() || {};
      if (val && val.needOffer === true && vid && vid !== me.uid) {
        hostCreatePeerForViewer(vid);
      }
    });
    db.ref("live/" + uid + "/viewers").on("child_removed", function (snap) {
      var vid = snap.key;
      var entry = hostPeers[vid];
      if (entry && entry.pc) {
        try { entry.pc.close(); } catch (_) {}
      }
      delete hostPeers[vid];
      try { signalRef(uid, vid).remove(); } catch (_) {}
    });
  }

  async function viewerJoinWebrtc(hostId) {
    if (!me || !hostId) return;
    try {
      if (viewerPc) { try { viewerPc.close(); } catch (_) {} viewerPc = null; }
      viewerPc = new RTCPeerConnection(liveIceServers());
      try {
        viewerPc.addTransceiver("video", { direction: "recvonly" });
        viewerPc.addTransceiver("audio", { direction: "recvonly" });
      } catch (_) {}
      var sref = signalRef(hostId, me.uid);
      var pendingHostIce = [];
      var remoteSet = false;
      var answeredSdp = "";
      setLiveStatus("Connecting to live…");

      function attachViewerStream(stream) {
        var v = $("liveVideo");
        if (!v || !stream) return;
        // Prefer liveVideo; hide host-only preview if any
        try {
          var prev = $("livePreview");
          if (prev) { prev.classList.add("hidden"); prev.style.display = "none"; }
        } catch (_) {}
        v.classList.remove("hidden");
        v.style.display = "block";
        v.style.opacity = "1";
        v.style.background = "#000";
        v.srcObject = stream;
        v.muted = true; // start muted for autoplay policy
        v.volume = 1;
        v.playsInline = true;
        v.setAttribute("playsinline", "true");
        v.setAttribute("webkit-playsinline", "true");
        v.style.objectFit = "contain";
        v.style.transform = "none";
        v.style.zIndex = "3";
        var tryPlay = function () {
          var p = v.play();
          if (p && p.catch) {
            p.catch(function () {
              v.muted = true;
              v.play().then(function () {
                setTimeout(function () {
                  try { v.muted = false; } catch (_) {}
                }, 300);
              }).catch(function () {});
            });
          } else {
            setTimeout(function () { try { v.muted = false; } catch (_) {} }, 500);
          }
        };
        tryPlay();
        // unmute on first tap
        if (!v.__unmuteBound) {
          v.__unmuteBound = true;
          var unlock = function () {
            try { v.muted = false; v.play().catch(function () {}); } catch (_) {}
          };
          document.addEventListener("click", unlock, { once: true });
          document.addEventListener("touchstart", unlock, { once: true });
        }
        document.body.classList.add("live-streaming");
        setLiveStatus("");
        var ph = document.querySelector(".viewer-live-placeholder");
        if (ph) { ph.style.display = "none"; try { ph.remove(); } catch (_) {} }
        var wait = $("liveWaiting");
        if (wait) wait.classList.add("hidden");
        toast("Live connected");
      }

      viewerPc.ontrack = function (ev) {
        var stream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
        if (ev.track) {
          ev.track.onunmute = function () { attachViewerStream(stream); };
        }
        attachViewerStream(stream);
      };

      viewerPc.onconnectionstatechange = function () {
        var st = viewerPc && viewerPc.connectionState;
        if (st === "connected") {
          toast("Connected to live");
        } else if (st === "failed") {
          toast("Reconnecting…");
          setTimeout(function () {
            try { viewerJoinWebrtc(hostId); } catch (_) {}
          }, 1800);
        }
      };

      viewerPc.onicecandidate = function (ev) {
        if (ev.candidate) {
          sref.child("viewerCandidates").push(ev.candidate.toJSON()).catch(function () {});
        }
      };

      // Listen for offer BEFORE requesting one (fixes black screen race)
      sref.child("offer").off();
      sref.child("offer").on("value", async function (snap) {
        var off = snap.val();
        if (!off || !off.sdp || !viewerPc) return;
        try {
          if (answeredSdp === off.sdp) return;
          if (viewerPc.signalingState === "closed") return;
          // renegotiate if needed
          if (viewerPc.signalingState !== "stable" && viewerPc.currentRemoteDescription) {
            // ignore mid-flight
          }
          await viewerPc.setRemoteDescription(new RTCSessionDescription(off));
          remoteSet = true;
          while (pendingHostIce.length) {
            try { await viewerPc.addIceCandidate(new RTCIceCandidate(pendingHostIce.shift())); } catch (_) {}
          }
          var answer = await viewerPc.createAnswer();
          await viewerPc.setLocalDescription(answer);
          answeredSdp = off.sdp;
          await sref.update({
            answer: { type: answer.type, sdp: answer.sdp },
            answeredAt: Date.now(),
            needOffer: false
          }).catch(function (err) {
            console.error("[Live] answer write failed (check Firebase rules for live/signal)", err);
            setLiveStatus("Connection blocked — update Live rules");
            toast("Live signal blocked by rules");
          });
        } catch (e) {
          console.warn("viewer answer", e);
        }
      });

      sref.child("hostCandidates").off();
      sref.child("hostCandidates").on("child_added", async function (snap) {
        var c = snap.val();
        if (!c || !viewerPc) return;
        if (!remoteSet) { pendingHostIce.push(c); return; }
        try { await viewerPc.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
      });

      // Register viewer + request offer (host creates peer)
      var vName = await resolveLiveName(me.uid, me.displayName || "");
      await db.ref("live/" + hostId + "/viewers/" + me.uid).set({
        uid: me.uid,
        name: vName,
        photo: me.photoURL || "",
        at: Date.now()
      });
      try {
        db.ref("live/" + hostId + "/viewers/" + me.uid).onDisconnect().remove();
      } catch (_) {}

      // Ask host for offer without wiping path
      await sref.update({
        needOffer: true,
        viewerUid: me.uid,
        at: Date.now()
      });

      // Timeout retry if no track in 6s
      setTimeout(function () {
        try {
          var v = $("liveVideo");
          var has = v && v.srcObject && v.srcObject.getVideoTracks && v.srcObject.getVideoTracks().length;
          if (!has) {
            sref.update({ needOffer: true, retry: Date.now() }).catch(function () {});
            toast("Still connecting…");
          }
        } catch (_) {}
      }, 6000);
    } catch (e) {
      console.error("[Live] viewer webrtc", e);
      toast("Could not connect to live video");
    }
  }

  function closeAllWebrtc() {
    Object.keys(hostPeers).forEach(function (id) {
      try { hostPeers[id].pc.close(); } catch (_) {}
    });
    hostPeers = {};
    if (viewerPc) {
      try { viewerPc.close(); } catch (_) {}
      viewerPc = null;
    }
  }

  /* Host controls */
  function wireHostControls() {
    var bar = $("liveHostControls");
    if (isHost && bar) bar.classList.remove("hidden");
    $("liveMuteBtn")?.addEventListener("click", function () {
      if (!localStream) return;
      micMuted = !micMuted;
      localStream.getAudioTracks().forEach(function (tr) { tr.enabled = !micMuted; });
      var btn = $("liveMuteBtn");
      if (btn) {
        btn.classList.toggle("active", micMuted);
        btn.innerHTML = micMuted
          ? '<i class="fa-solid fa-microphone-slash"></i>'
          : '<i class="fa-solid fa-microphone"></i>';
      }
      toast(micMuted ? "Mic muted" : "Mic on");
    });
    $("liveFlipBtn")?.addEventListener("click", async function () {
      if (!localStream || !isHost) {
        toast("Only host can flip camera");
        return;
      }
      var btn = $("liveFlipBtn");
      if (btn) btn.disabled = true;
      try {
        var old = localStream.getVideoTracks()[0];
        if (!old) {
          toast("No camera");
          return;
        }
        usingFront = !usingFront;
        var facing = usingFront ? "user" : "environment";
        var nt = null;
        // Try facingMode first (mobile)
        try {
          var ns = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: facing },
              width: { ideal: 1280 },
              height: { ideal: 720 }
            }
          });
          nt = ns.getVideoTracks()[0];
          // stop extra tracks from temp stream later
          ns.getTracks().forEach(function (tr) {
            if (nt && tr.id !== nt.id) try { tr.stop(); } catch (_) {}
          });
        } catch (e1) {
          // Fallback: cycle deviceId
          var devices = await navigator.mediaDevices.enumerateDevices();
          var cams = devices.filter(function (d) { return d.kind === "videoinput"; });
          if (cams.length < 2) throw e1 || new Error("Only one camera");
          var curId = "";
          try { curId = old.getSettings().deviceId || ""; } catch (_) {}
          var idx = cams.findIndex(function (d) { return d.deviceId === curId; });
          if (idx < 0) idx = 0;
          var next = cams[(idx + 1) % cams.length];
          var ns2 = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { deviceId: { exact: next.deviceId } }
          });
          nt = ns2.getVideoTracks()[0];
          ns2.getTracks().forEach(function (tr) {
            if (nt && tr.id !== nt.id) try { tr.stop(); } catch (_) {}
          });
          var lab = String(next.label || "").toLowerCase();
          usingFront = !(/back|rear|environment/.test(lab));
        }
        if (!nt) {
          toast("Could not switch camera");
          usingFront = !usingFront;
          return;
        }
        // Replace on all peer connections
        Object.keys(hostPeers).forEach(function (id) {
          try {
            var pc = hostPeers[id].pc;
            if (!pc) return;
            var sender = pc.getSenders().find(function (s) {
              return s.track && s.track.kind === "video";
            });
            if (sender) sender.replaceTrack(nt).catch(function () {});
          } catch (_) {}
        });
        try { localStream.removeTrack(old); } catch (_) {}
        try { old.stop(); } catch (_) {}
        localStream.addTrack(nt);
        var prev = $("livePreview") || $("liveVideo");
        if (prev) {
          prev.srcObject = localStream;
          bindPreviewVideo(prev, localStream, { mirror: !!usingFront });
          prev.play().catch(function () {});
        }
        toast(usingFront ? "Front camera" : "Back camera");
      } catch (e) {
        console.warn("flip", e);
        usingFront = !usingFront;
        toast("Could not flip camera");
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $("liveShareBtn")?.addEventListener("click", async function () {
      var url = location.origin + location.pathname + "?uid=" + encodeURIComponent(hostUid || me.uid);
      try {
        if (navigator.share) {
          await navigator.share({ title: "Viewora Live", url: url });
        } else {
          await navigator.clipboard.writeText(url);
          toast("Live link copied");
        }
      } catch (_) {
        try {
          await navigator.clipboard.writeText(url);
          toast("Live link copied");
        } catch (__) {
          confirmSheet("Live link", url, function () {
            try { navigator.clipboard.writeText(url); toast("Copied"); } catch (____) {}
          });
        }
      }
    });
  }


  /* Public helper: is user live? */
  window.VieworaLive = {
    openHost: () => {
      location.href = "live.html?start=1";
    },
    openViewer: (uid) => {
      location.href = "live.html?uid=" + encodeURIComponent(uid);
    },
    async isLive(uid) {
      try {
        const s = await db.ref("live/" + uid + "/active").once("value");
        return s.val() === true;
      } catch (_) {
        return false;
      }
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
