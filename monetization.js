/**
 * Viewora Monetization — AdSense earnings (real balance only)
 * Default: $0.00 until users/{uid}/earnings has credited amounts.
 */
(function () {
  "use strict";
  if (window.__VIEWORA_MONO_ADSENSE__) return;
  window.__VIEWORA_MONO_ADSENSE__ = true;

  var $ = function (id) { return document.getElementById(id); };
  var MONEY_SOUND = "assets/sounds/money-circle.mp3";

  var CURRENCIES = {
    USD: { code: "USD", symbol: "$", name: "US Dollar", rate: 1 },
    INR: { code: "INR", symbol: "₹", name: "Indian Rupee", rate: 84 },
    EUR: { code: "EUR", symbol: "€", name: "Euro", rate: 0.92 },
    GBP: { code: "GBP", symbol: "£", name: "British Pound", rate: 0.79 },
    USDT: { code: "USDT", symbol: "₮", name: "Tether", rate: 1 },
    AED: { code: "AED", symbol: "د.إ", name: "UAE Dirham", rate: 3.67 },
    JPY: { code: "JPY", symbol: "¥", name: "Japanese Yen", rate: 150 },
    KRW: { code: "KRW", symbol: "₩", name: "Korean Won", rate: 1380 }
  };

  var MIN_WITHDRAW_USD = 10;
  var state = {
    uid: null,
    totalUsd: 0,
    adsenseUsd: 0,
    monthUsd: 0,
    views: 0,
    eligible: false,
    monetizationEnabled: false,
    currency: "USD",
    calculating: false,
    profile: null
  };

  function toast(msg) {
    var el = $("monoToast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.add("hidden"); }, 2800);
  }

  function cur() {
    return CURRENCIES[state.currency] || CURRENCIES.USD;
  }

  function fmt(usd) {
    var c = cur();
    var n = Number(usd) * (c.rate || 1);
    if (c.code === "JPY" || c.code === "KRW" || c.code === "VND") return n.toFixed(0);
    return n.toFixed(2);
  }

  function paintAmount(usd) {
    if ($("displayAmount")) $("displayAmount").textContent = fmt(usd);
    if ($("currencySymbol")) $("currencySymbol").textContent = cur().symbol;
    if ($("btnCurrencyLabel")) $("btnCurrencyLabel").textContent = cur().symbol;
    if ($("lblPeriod")) $("lblPeriod").textContent = "From Viewora AdSense · " + cur().code;
    if ($("statAdsense")) $("statAdsense").textContent = cur().symbol + fmt(state.adsenseUsd);
    if ($("statMonth")) $("statMonth").textContent = cur().symbol + fmt(state.monthUsd);
    if ($("statViews")) $("statViews").textContent = String(state.views || 0);
  }

  function setReq(id, ok) {
    var li = document.querySelector('[data-req="' + id + '"]');
    if (!li) return;
    li.classList.toggle("ok", !!ok);
    var icon = li.querySelector("i");
    if (icon) icon.className = ok ? "fa-solid fa-circle-check" : "fa-regular fa-circle";
  }

  function paintStatus() {
    var title = $("statusTitle");
    var desc = $("statusDesc");
    var dot = $("statusDot");
    var hint = $("emptyHint");
    var enabled = !!state.monetizationEnabled;
    var hasBalance = state.totalUsd > 0;

    setReq("account", !!state.uid);
    setReq("content", (state.profile && (state.profile.postsCount || state.profile.videosCount || state.profile.hasContent)) || state.views > 0);
    setReq("views", state.views > 0);
    setReq("policy", true);

    if (!state.uid) {
      if (title) title.textContent = "Sign in required";
      if (desc) desc.textContent = "Log in to see AdSense earnings.";
      if (dot) dot.className = "mono-status-dot off";
      return;
    }
    if (enabled || hasBalance) {
      if (title) title.textContent = "Monetization active";
      if (desc) desc.textContent = hasBalance
        ? "AdSense share is credited to your balance."
        : "Eligible — earnings appear when ads run on your content.";
      if (dot) dot.className = "mono-status-dot on";
      state.eligible = true;
    } else {
      if (title) title.textContent = "Not monetized yet (default)";
      if (desc) desc.textContent = "Create content. When Viewora AdSense runs on your videos, earnings show here.";
      if (dot) dot.className = "mono-status-dot off";
      state.eligible = false;
    }
    if (hint) {
      if (hasBalance) hint.textContent = "Balance updates when AdSense revenue is settled.";
      else hint.textContent = "Balance stays $0.00 until AdSense revenue is credited — no demo money.";
    }
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  /** Read ONLY real credited fields — never invent large balances */
  function applyEarnings(earningNode, userNode) {
    earningNode = earningNode || {};
    userNode = userNode || {};
    // Prefer explicit AdSense / available balance written by backend or admin
    var adsense = num(
      earningNode.adsense ||
      earningNode.adsenseUsd ||
      earningNode.adRevenue ||
      userNode.adsenseEarnings
    );
    var available = num(
      earningNode.available ||
      earningNode.balance ||
      earningNode.totalUsd ||
      earningNode.total ||
      userNode.earningsBalance
    );
    var month = num(earningNode.monthUsd || earningNode.thisMonth || earningNode.month);
    var views = num(
      earningNode.monetizedViews ||
      earningNode.views ||
      userNode.totalViews ||
      userNode.viewsCount
    );

    // If only a nested total exists
    if (!available && !adsense && earningNode.total != null) available = num(earningNode.total);

    state.adsenseUsd = adsense || (available > 0 ? available : 0);
    state.totalUsd = available > 0 ? available : state.adsenseUsd;
    state.monthUsd = month;
    state.views = views;
    state.monetizationEnabled =
      userNode.monetizationEnabled === true ||
      earningNode.enabled === true ||
      state.totalUsd > 0;
  }

  function loadFromFirebase() {
    return new Promise(function (resolve) {
      try {
        if (typeof firebase === "undefined" || !firebase.auth) {
          resolve(false);
          return;
        }
        firebase.auth().onAuthStateChanged(function (user) {
          if (!user) {
            state.uid = null;
            state.totalUsd = 0;
            paintAmount(0);
            paintStatus();
            resolve(false);
            return;
          }
          state.uid = user.uid;
          var db = firebase.database();
          Promise.all([
            db.ref("users/" + user.uid).once("value"),
            db.ref("earnings/" + user.uid).once("value")
          ]).then(function (snaps) {
            var u = (snaps[0] && snaps[0].val()) || {};
            var e = (snaps[1] && snaps[1].val()) || {};
            // Also accept users/uid/earnings object
            if (u.earnings && typeof u.earnings === "object" && !Array.isArray(u.earnings)) {
              e = Object.assign({}, e, u.earnings);
            }
            state.profile = u;
            applyEarnings(e, u);
            paintAmount(state.totalUsd);
            paintStatus();
            resolve(true);
          }).catch(function () {
            paintStatus();
            resolve(false);
          });
        });
      } catch (err) {
        paintStatus();
        resolve(false);
      }
    });
  }

  function playSound(src, volume) {
    try {
      var a = new Audio(src);
      a.volume = volume == null ? 0.7 : volume;
      a.play().catch(function () {});
      return a;
    } catch (e) {
      return null;
    }
  }

  function spawnCoins(count) {
    var zone = $("jarCoins") || $("dropZone");
    if (!zone) return;
    count = Math.min(Math.max(count, 3), 18);
    for (var i = 0; i < count; i++) {
      (function (delay) {
        setTimeout(function () {
          var c = document.createElement("span");
          c.className = "mono-coin";
          c.textContent = "●";
          c.style.left = 20 + Math.random() * 60 + "%";
          zone.appendChild(c);
          setTimeout(function () { try { c.remove(); } catch (_) {} }, 1600);
        }, delay);
      })(i * 80);
    }
  }

  function animateCount(from, to, ms) {
    var start = Date.now();
    function frame() {
      var t = Math.min(1, (Date.now() - start) / ms);
      var eased = 1 - Math.pow(1 - t, 3);
      var v = from + (to - from) * eased;
      paintAmount(v);
      if (t < 1) requestAnimationFrame(frame);
      else paintAmount(to);
    }
    requestAnimationFrame(frame);
  }

  function calculateMyMoney() {
    if (state.calculating) return;
    state.calculating = true;
    var btn = $("btnCalculate");
    if (btn) btn.disabled = true;
    if ($("lblCalculate")) $("lblCalculate").textContent = "Calculating…";

    var aura = $("greenAura");
    var crack = $("glassCrack");
    if (aura) aura.classList.add("on");
    if (crack) crack.classList.add("hidden");

    loadFromFirebase().then(function () {
      var amount = state.totalUsd;
      var duration = amount < 1 ? 3200 : Math.min(10000, 4000 + amount * 200);

      playSound(MONEY_SOUND, 0.55);
      spawnCoins(amount < 1 ? 4 : 12);
      animateCount(0, amount, Math.min(duration, 5000));

      setTimeout(function () {
        if (amount < 1) {
          if (crack) crack.classList.remove("hidden");
          toast("Keep creating — AdSense pays when ads run on your content.");
          trySpeak("Your balance is still zero. Keep creating content on Viewora.");
        } else {
          toast("AdSense earnings: " + cur().symbol + fmt(amount));
          trySpeak("Congratulations! Your total earnings are " + cur().symbol + " " + fmt(amount));
        }
        if (aura) aura.classList.remove("on");
        if (btn) btn.disabled = false;
        if ($("lblCalculate")) $("lblCalculate").textContent = "Calculate My Money";
        state.calculating = false;
        paintStatus();
      }, duration);
    });
  }

  function trySpeak(text) {
    try {
      if (!window.speechSynthesis) return;
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      u.rate = 1;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  function buildCurrencyGrid() {
    var grid = $("currencyGrid");
    if (!grid) return;
    grid.innerHTML = "";
    Object.keys(CURRENCIES).forEach(function (code) {
      var c = CURRENCIES[code];
      var b = document.createElement("button");
      b.type = "button";
      b.className = "mono-cur-btn" + (state.currency === code ? " active" : "");
      b.innerHTML = "<strong>" + c.symbol + " " + c.code + "</strong><span>" + c.name + "</span>";
      b.onclick = function () {
        state.currency = code;
        try { localStorage.setItem("viewora_mono_currency", code); } catch (_) {}
        paintAmount(state.totalUsd);
        closeCur();
        buildCurrencyGrid();
      };
      grid.appendChild(b);
    });
  }

  function openCur() {
    var s = $("currencySheet");
    if (s) s.classList.remove("hidden");
  }
  function closeCur() {
    var s = $("currencySheet");
    if (s) s.classList.add("hidden");
  }

  function onWithdraw() {
    if (state.totalUsd < MIN_WITHDRAW_USD) {
      toast("Minimum withdraw is " + cur().symbol + fmt(MIN_WITHDRAW_USD) + ". Add payout method in Settings.");
      return;
    }
    try {
      location.href = "settings.html#payments";
    } catch (_) {
      toast("Open Settings → Payments to set UPI / PayPal / bank.");
    }
  }

  function wire() {
    if ($("btnBack")) {
      $("btnBack").onclick = function () {
        if (history.length > 1) history.back();
        else location.href = "settings.html";
      };
    }
    if ($("btnCurrency")) $("btnCurrency").onclick = openCur;
    if ($("btnCalculate")) $("btnCalculate").onclick = calculateMyMoney;
    if ($("btnWithdraw")) $("btnWithdraw").onclick = onWithdraw;
    document.querySelectorAll("[data-close=cur]").forEach(function (el) {
      el.addEventListener("click", closeCur);
    });
    try {
      var saved = localStorage.getItem("viewora_mono_currency");
      if (saved && CURRENCIES[saved]) state.currency = saved;
    } catch (_) {}
    buildCurrencyGrid();
  }

  function boot() {
    wire();
    state.totalUsd = 0;
    paintAmount(0);
    paintStatus();
    loadFromFirebase();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.VieworaMonetization = {
    calculate: calculateMyMoney,
    reload: loadFromFirebase
  };
})();
