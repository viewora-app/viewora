/* Viewora FCM client — uses the single PWA worker (sw.js). */
(function (global) {
  "use strict";

  if (global.__VIEWORA_FCM_CLIENT__) return;
  global.__VIEWORA_FCM_CLIENT__ = true;

  var VAPID_KEY = "BMDVErTurk8DSxivY3w8BdtbJGBTo3pdWooa6bRPp9x2taNSisj-15w5hHNJ_ctYqDWQGx2lZBFb7j6Gb45610Q";
  var TOKEN_PATH = "fcmTokens";
  var messagingInstance = null;
  var foregroundBound = false;
  var authBound = false;

  function log() {
    try { console.log.apply(console, ["[Viewora FCM]"].concat([].slice.call(arguments))); } catch (_) {}
  }

  function firebaseReady() {
    return typeof firebase !== "undefined" &&
      firebase.apps && firebase.apps.length > 0 &&
      typeof firebase.auth === "function" &&
      typeof firebase.database === "function";
  }

  function supported() {
    return firebaseReady() &&
      typeof firebase.messaging === "function" &&
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator &&
      typeof window !== "undefined" &&
      window.isSecureContext &&
      typeof Notification !== "undefined";
  }

  function getMessaging() {
    if (!firebaseReady() || typeof firebase.messaging !== "function") return null;
    try {
      if (!messagingInstance) messagingInstance = firebase.messaging();
      return messagingInstance;
    } catch (error) {
      log("Messaging unavailable:", error && (error.code || error.message || error));
      return null;
    }
  }

  function tokenKey(token) {
    var hash = 0;
    for (var i = 0; i < token.length; i++) {
      hash = (Math.imul(31, hash) + token.charCodeAt(i)) | 0;
    }
    return "t" + (hash >>> 0).toString(16);
  }

  function saveToken(uid, token) {
    if (!uid || !token || !firebaseReady()) return Promise.resolve(false);
    var ref = firebase.database().ref("users/" + uid + "/" + TOKEN_PATH + "/" + tokenKey(token));
    return ref.set({
      token: token,
      updatedAt: firebase.database.ServerValue.TIMESTAMP,
      platform: "web",
      userAgent: (navigator.userAgent || "").slice(0, 180)
    }).then(function () {
      return firebase.database().ref("users/" + uid + "/fcmToken").set(token);
    }).then(function () {
      log("Token saved for current user.");
      return true;
    }).catch(function (error) {
      log("Token save failed:", error && (error.code || error.message || error));
      return false;
    });
  }

  function getWorkerRegistration() {
    if (!("serviceWorker" in navigator)) {
      return Promise.reject(new Error("Service workers are not supported."));
    }
    return navigator.serviceWorker.register("./sw.js", { scope: "./" })
      .then(function (registration) {
        return navigator.serviceWorker.ready.then(function (readyRegistration) {
          return readyRegistration || registration;
        });
      });
  }

  function obtainAndSaveToken() {
    if (!supported()) {
      log("Push is not supported in this browser/context.");
      return Promise.resolve(null);
    }
    if (Notification.permission !== "granted") {
      log("Permission has not been granted by the user.");
      return Promise.resolve(null);
    }

    var messaging = getMessaging();
    if (!messaging) return Promise.resolve(null);

    return getWorkerRegistration().then(function (registration) {
      return messaging.getToken({
        vapidKey: VAPID_KEY,
        serviceWorkerRegistration: registration
      });
    }).then(function (token) {
      if (!token) {
        log("FCM did not return a token.");
        return null;
      }
      var user = firebase.auth().currentUser;
      if (!user) return token;
      return saveToken(user.uid, token).then(function () { return token; });
    }).catch(function (error) {
      log("Token registration failed:", error && (error.code || error.message || error));
      return null;
    });
  }

  /* Call this only from a clear user action, e.g. Settings > Push Notifications. */
  function enablePush() {
    if (!supported()) {
      log("Push is unavailable here. Use HTTPS and a supported browser.");
      return Promise.resolve(null);
    }

    var permissionPromise;
    if (Notification.permission === "granted") {
      permissionPromise = Promise.resolve("granted");
    } else if (Notification.permission === "default") {
      try {
        permissionPromise = Notification.requestPermission();
      } catch (error) {
        log("Permission request failed:", error);
        return Promise.resolve(null);
      }
    } else {
      log("Notifications are blocked in browser settings.");
      return Promise.resolve(null);
    }

    return Promise.resolve(permissionPromise).then(function (permission) {
      if (permission !== "granted") {
        log("Permission result:", permission);
        return null;
      }
      return obtainAndSaveToken();
    }).catch(function (error) {
      log("Enable push failed:", error && (error.code || error.message || error));
      return null;
    });
  }

  function showForegroundNotification(payload) {
    var data = (payload && payload.data) || {};
    var notification = (payload && payload.notification) || {};
    var title = notification.title || data.title || "Viewora";
    var body = notification.body || data.body || "You have a new notification.";

    return getWorkerRegistration().then(function (registration) {
      var rawUrl = data.link || data.url || "index.html";
      var safeUrl = new URL("./index.html", registration.scope).href;
      try {
        var candidate = new URL(rawUrl, registration.scope);
        if (candidate.origin === location.origin) safeUrl = candidate.href;
      } catch (_) {}

      var eventId = data.eventId || data.tag || ("fg-" + Date.now());
      return registration.showNotification(title, {
        body: body,
        icon: "./icon-192.png",
        badge: "./icon-192.png",
        tag: "viewora-" + eventId,
        renotify: false,
        data: { url: safeUrl, type: data.type || "general", eventId: eventId }
      });
    }).catch(function (error) {
      log("Could not show foreground notification:", error && error.message);
    });
  }

  function bindForeground() {
    if (foregroundBound) return;
    var messaging = getMessaging();
    if (!messaging || typeof messaging.onMessage !== "function") return;
    foregroundBound = true;
    messaging.onMessage(function (payload) {
      log("Foreground message received.");
      /* On mobile, use the ServiceWorkerRegistration API instead of new Notification(). */
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        showForegroundNotification(payload);
      }
    });
  }

  function bindAuth() {
    if (authBound || !firebaseReady()) return;
    authBound = true;
    firebase.auth().onAuthStateChanged(function (user) {
      if (!user) return;
      bindForeground();
      /* Never trigger a permission prompt automatically. Only sync an already-approved token. */
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        obtainAndSaveToken();
      }
    });
  }

  global.VieworaFCM = {
    enablePush: enablePush,
    saveToken: saveToken,
    syncToken: obtainAndSaveToken
  };

  function start() {
    if (!firebaseReady()) {
      global.setTimeout(start, 800);
      return;
    }
    bindForeground();
    bindAuth();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : this);
