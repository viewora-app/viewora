/* Viewora Service Worker
 * One worker + one scope for PWA shell and Firebase Cloud Messaging.
 * Keep the Firebase project config in sync with the main app.
 */

const CACHE = "viewora-shell-v7-notifications";
const SHELL = [
  "./",
  "./index.html",
  "./login.html",
  "./signup.html",
  "./manifest.webmanifest",
  "./icon-192.png"
];

/* Firebase Messaging background handler */
try {
  importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
  importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");

  if (!firebase.apps.length) {
    firebase.initializeApp({
      apiKey: "AIzaSyByS4lox5JHhG2u4qazZSvwecVjzJRP0mc",
      authDomain: "viewora-cc4ac.firebaseapp.com",
      databaseURL: "https://viewora-cc4ac-default-rtdb.firebaseio.com",
      projectId: "viewora-cc4ac",
      storageBucket: "viewora-cc4ac.appspot.com",
      messagingSenderId: "988622911735",
      appId: "1:988622911735:web:e30c97dd88d5ac87c93bf2"
    });
  }

  const messaging = firebase.messaging();

  messaging.onBackgroundMessage(function (payload) {
    const data = (payload && payload.data) || {};
    const notification = (payload && payload.notification) || {};

    const title = notification.title || data.title || "Viewora";
    const body = notification.body || data.body || "You have a new notification.";
    const rawLink = data.link || data.url || data.click_action || "./index.html";

    // Use only same-origin destinations to prevent untrusted push data
    // from navigating the app to an external website.
    let safeUrl = new URL("./index.html", self.registration.scope).href;
    try {
      const candidate = new URL(rawLink, self.registration.scope);
      if (candidate.origin === self.location.origin) {
        safeUrl = candidate.href;
      }
    } catch (_) {}

    // Backend should send a unique eventId/tag for each notification event.
    // A stable tag may intentionally replace an older notification.
    const tag = data.tag || (data.eventId ? "viewora-" + data.eventId : "viewora-" + Date.now());

    return self.registration.showNotification(title, {
      body: body,
      icon: "./icon-192.png",
      badge: "./icon-192.png",
      data: {
        url: safeUrl,
        type: data.type || "general",
        storyId: data.storyId || "",
        eventId: data.eventId || ""
      },
      tag: tag,
      renotify: false,
      silent: false,
      vibrate: [180, 100, 180],
      timestamp: Date.now()
    });
  });
} catch (error) {
  console.warn("[Viewora SW] Firebase Messaging unavailable:", error);
}

/* Notification tap: focus an existing Viewora tab or open a new one. */
self.addEventListener("notificationclick", function (event) {
  event.notification.close();

  const storedUrl = event.notification.data && event.notification.data.url;
  let targetUrl = new URL("./index.html", self.registration.scope).href;

  try {
    const candidate = new URL(storedUrl || "./index.html", self.registration.scope);
    if (candidate.origin === self.location.origin) targetUrl = candidate.href;
  } catch (_) {}

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (windows) {
      for (const client of windows) {
        if (client.url && new URL(client.url).origin === self.location.origin) {
          if ("navigate" in client) {
            return client.navigate(targetUrl).then(function (navigated) {
              return (navigated || client).focus();
            });
          }
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});

/* PWA install */
self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) {
        return cache.addAll(SHELL).catch(function (error) {
          console.warn("[Viewora SW] Some shell files were not cached:", error);
        });
      })
      .then(function () {
        return self.skipWaiting();
      })
  );
});

/* Activate this worker; delete only old Viewora shell caches. */
self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (key) {
            return key.indexOf("viewora-shell-") === 0 && key !== CACHE;
          })
          .map(function (key) {
            return caches.delete(key);
          })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

/* Network-first for HTML; cache fallback for offline use. */
self.addEventListener("fetch", function (event) {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const accept = request.headers.get("accept") || "";
  const isHtml = request.mode === "navigate" || accept.indexOf("text/html") !== -1;

  if (isHtml) {
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(function (cache) {
            cache.put(request, copy);
          }).catch(function () {});
        }
        return response;
      }).catch(function () {
        return caches.match(request).then(function (cached) {
          return cached || caches.match("./index.html");
        });
      })
    );
    return;
  }

  if (/\.(css|js|png|jpg|jpeg|webp|svg|woff2?)$/i.test(url.pathname)) {
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(function (cache) {
            cache.put(request, copy);
          }).catch(function () {});
        }
        return response;
      }).catch(function () {
        return caches.match(request);
      })
    );
  }
});
