/* ============================================================
   MODERN STUDIO — realtime co-working room with a desk critter
   Firebase integration source; disabled in the public preview.
   ============================================================ */
(function () {
  "use strict";

  // Public preview never connects to the former live database.
  if (!window.STUDIO_FIREBASE_CONFIG) {
    var preview = document.querySelector("#conn");
    if (preview) {
      preview.dataset.state = "off";
      preview.querySelector("span").textContent = "화면 미리보기 · 저장 꺼짐";
    }
    return;
  }

  /* ---------- config ---------- */
  var cfg = window.STUDIO_FIREBASE_CONFIG;
  var DEFAULT_ROOM = window.STUDIO_DEFAULT_ROOM || "main";
  var params = new URLSearchParams(location.search);
  var ROOM = (params.get("room") || DEFAULT_ROOM)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 24) || DEFAULT_ROOM;

  var ZONES = {
    working: { x: 23, y: 84, label: "작업 중", emoji: "💻" },
    idle:    { x: 45, y: 90, label: "대기", emoji: "☕" },
    meeting: { x: 52, y: 88, label: "회의 중", emoji: "🗣" },
    resting: { x: 82, y: 90, label: "휴식", emoji: "🛋" }
  };
  var STATUS_ORDER = ["todo", "doing", "done"];
  var STALE_MS = 150000;
  var DANG_NAME = "댕댕";
  function hueForName(n) { return n === DANG_NAME ? 104 : hueFor(n); }

  /* ---------- identity (this browser tab = one member) ---------- */
  var store = {
    get: function (k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  var me = {
    id: (function () {
      var k = "studio.tab";
      var v = sessionStorage.getItem(k);
      if (!v) { v = Math.random().toString(36).slice(2, 10); sessionStorage.setItem(k, v); }
      return v;
    })(),
    name: (store.get("studio.name", "댕댕") || "댕댕").slice(0, 20),
    status: store.get("studio.status", "idle"),
    pos: { x: ZONES.idle.x, y: ZONES.idle.y },
    hue: 0
  };
  me.hue = hueForName(me.name);
  var nameChosen = !!store.get("studio.name", null);
  var renamedForClash = false;

  /* ---------- helpers ---------- */
  function hueFor(name) {
    var h = 0;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
    return h;
  }

  function applyMyIdentity() {
    $("#myName").textContent = me.name;
    var av = $("#myAvatar");
    av.textContent = initial(me.name);
    av.style.background = colorFor(me.hue, 68, 62);
    var c = critters[me.id];
    if (c) {
      var tag = $(".tag", c.el);
      if (tag) tag.innerHTML = esc(me.name) + (me.name === DANG_NAME ? ' <span class="lv">LV3</span>' : "");
      var inner = $(".inner", c.el);
      if (inner) inner.innerHTML = critterSvg(me.hue, me.name === DANG_NAME);
    }
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function initial(n) { return (n || "?").trim().charAt(0).toUpperCase() || "?"; }
  function colorFor(hue, s, l) { return "hsl(" + hue + " " + (s || 62) + "% " + (l || 60) + "%)"; }
  function timeLabel(ts) {
    var d = new Date(ts || Date.now());
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  function dayLabel(ts) {
    var d = new Date(ts || Date.now());
    return (d.getMonth() + 1) + "월 " + d.getDate() + "일";
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var toastEl = $("#toast");
  var toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 2400);
  }

  /* ---------- tiny modal ---------- */
  function modal(title, bodyHtml, actions) {
    var wrap = document.createElement("div");
    wrap.className = "modal-wrap";
    wrap.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true">' +
      '<h3>' + esc(title) + "</h3>" +
      '<div class="modal-body">' + bodyHtml + "</div>" +
      '<div class="modal-actions"></div></div>';
    var actionsEl = $(".modal-actions", wrap);
    (actions || []).forEach(function (a) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = a.label;
      b.className = a.primary ? "primary" : "";
      b.onclick = function () {
        var keep = a.onClick && a.onClick(wrap);
        if (!keep) wrap.remove();
      };
      actionsEl.appendChild(b);
    });
    wrap.addEventListener("click", function (e) { if (e.target === wrap) wrap.remove(); });
    document.body.appendChild(wrap);
    var first = $("input,textarea", wrap);
    if (first) { first.focus(); first.select && first.select(); }
    return wrap;
  }

  /* ---------- firebase ---------- */
  firebase.initializeApp(cfg);
  var db = firebase.database();
  var base = "studios/" + ROOM;
  var refPresence = db.ref(base + "/presence");
  var refState = db.ref(base + "/state");
  var refMessages = db.ref(base + "/messages");
  var refTasks = db.ref(base + "/tasks");

  var connEl = $("#conn");
  db.ref(".info/connected").on("value", function (snap) {
    var on = snap.val() === true;
    connEl.dataset.state = on ? "live" : "off";
    $("span", connEl).textContent = on ? "실시간 연결" : "연결 끊김";
  });

  /* ============================================================
     CHARACTERS
     ============================================================ */
  var charactersEl = $("#characters");
  var critters = {}; // key -> {el, data}

  function critterSvg(hue, isDang) {
    var bodyTop = colorFor(hue, 62, 66);
    var bodyBot = colorFor(hue, 58, 46);
    var ear = isDang ? "#d8ff7a" : colorFor((hue + 40) % 360, 70, 72);
    var glow = isDang ? "#7ff0d8" : colorFor(hue, 80, 72);
    var mouth = isDang ? "#c8f56a" : colorFor((hue + 30) % 360, 60, 45);
    var gid = "cg" + hue + (isDang ? "d" : "");
    return (
      '<svg viewBox="0 0 140 132" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 0 10px ' + glow + '66) drop-shadow(0 10px 14px #0002)">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' + bodyTop + '"/><stop offset="100%" stop-color="' + bodyBot + '"/>' +
      "</linearGradient></defs>" +
      '<ellipse class="shadow" cx="70" cy="122" rx="40" ry="8"/>' +
      '<g class="bob">' +
      // legs (6)
      '<g fill="' + bodyBot + '">' +
      '<rect class="leg l1" x="38" y="100" width="10" height="20" rx="5"/>' +
      '<rect class="leg l2" x="50" y="104" width="10" height="18" rx="5"/>' +
      '<rect class="leg l3" x="62" y="106" width="10" height="16" rx="5"/>' +
      '<rect class="leg l4" x="76" y="106" width="10" height="16" rx="5"/>' +
      '<rect class="leg l5" x="88" y="104" width="10" height="18" rx="5"/>' +
      '<rect class="leg l6" x="100" y="100" width="10" height="20" rx="5"/>' +
      "</g>" +
      // wing-ears
      '<path class="wing" d="M40 52 C18 42 12 18 30 8 C48 16 54 34 50 52 Z" fill="' + ear + '"/>' +
      '<path class="wing" d="M100 52 C122 42 128 18 110 8 C92 16 86 34 90 52 Z" fill="' + ear + '" transform="translate(200,0) scale(-1,1) translate(-200,0)"/>' +
      // body
      '<ellipse cx="70" cy="76" rx="48" ry="38" fill="url(#' + gid + ')"/>' +
      '<ellipse cx="70" cy="88" rx="31" ry="22" fill="#ffffff" opacity=".13"/>' +
      // eyes
      '<g class="eye">' +
      '<ellipse cx="55" cy="72" rx="12.5" ry="14" fill="#ffffff"/>' +
      '<ellipse cx="85" cy="72" rx="12.5" ry="14" fill="#ffffff"/>' +
      '<circle cx="57" cy="75" r="5.6" fill="#16241f"/>' +
      '<circle cx="83" cy="75" r="5.6" fill="#16241f"/>' +
      '<circle cx="59" cy="72" r="1.9" fill="#ffffff"/>' +
      '<circle cx="81" cy="72" r="1.9" fill="#ffffff"/>' +
      "</g>" +
      // mouth + blush
      '<path d="M62 92 q8 7 16 0" fill="none" stroke="' + mouth + '" stroke-width="3.2" stroke-linecap="round"/>' +
      '<ellipse cx="38" cy="86" rx="7" ry="4" fill="#ffffff" opacity=".18"/>' +
      '<ellipse cx="102" cy="86" rx="7" ry="4" fill="#ffffff" opacity=".18"/>' +
      "</g></svg>"
    );
  }

  function ensureCritter(key, data, mine) {
    var c = critters[key];
    if (!c) {
      var el = document.createElement("div");
      el.className = "critter" + (mine ? " me" : " other");
      el.dataset.status = data.status || "idle";
      el.dataset.key = key;
      el.innerHTML =
        '<div class="state-ring"></div>' +
        '<div class="tag">' + esc(data.name) + (data.name === DANG_NAME ? ' <span class="lv">LV3</span>' : "") + "</div>" +
        '<div class="inner">' + critterSvg(data.hue == null ? hueForName(data.name) : data.hue, data.name === DANG_NAME) + "</div>" +
        '<div class="bubble"></div>';
      charactersEl.appendChild(el);
      el.addEventListener("click", function (e) {
        e.stopPropagation();
        if (mine) { openStatusMenu(el); }
        else { toast(data.name + " 님의 피클 · " + (ZONES[data.status] ? ZONES[data.status].label : "대기")); }
      });
      c = critters[key] = { el: el, data: data };
      place(c, data.pos || { x: ZONES.idle.x, y: ZONES.idle.y }, true);
    } else {
      c.data.name = data.name;
      var tag = $(".tag", c.el);
      if (tag) tag.innerHTML = esc(data.name) + (data.name === DANG_NAME ? ' <span class="lv">LV3</span>' : "");
    }
    c.el.dataset.status = data.status || "idle";
    return c;
  }

  function place(c, pos, instant) {
    if (instant) c.el.style.transition = "none";
    c.el.style.left = pos.x + "%";
    c.el.style.top = pos.y + "%";
    if (instant) requestAnimationFrame(function () { c.el.style.transition = ""; });
    // face the direction of travel
    if (c.lastX != null && Math.abs(pos.x - c.lastX) > 0.6) {
      c.el.classList.toggle("flip", pos.x < c.lastX);
    }
    if (c.lastX != null && Math.abs(pos.x - c.lastX) > 0.6) c.el.classList.add("walking");
    else if (instant) c.el.classList.remove("walking");
    c.lastX = pos.x;
    clearTimeout(c.walkT);
    c.walkT = setTimeout(function () { c.el.classList.remove("walking"); }, 1200);
  }

  function bubbleFor(key, text, ms) {
    var c = critters[key];
    if (!c) return;
    var b = $(".bubble", c.el);
    if (!b) return;
    b.textContent = text;
    b.classList.add("show");
    clearTimeout(c.bubbleT);
    c.bubbleT = setTimeout(function () { b.classList.remove("show"); }, ms || 4200);
  }

  function openStatusMenu(el) {
    var existing = $(".status-pop");
    if (existing) { existing.remove(); return; }
    var pop = document.createElement("div");
    pop.className = "status-pop";
    Object.keys(ZONES).forEach(function (k) {
      var b = document.createElement("button");
      b.type = "button";
      b.innerHTML = "<span>" + ZONES[k].emoji + "</span>" + ZONES[k].label;
      b.className = me.status === k ? "on" : "";
      b.onclick = function (e) {
        e.stopPropagation();
        setStatus(k);
        pop.remove();
      };
      pop.appendChild(b);
    });
    document.body.appendChild(pop);
    var r = el.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left + r.width / 2 - 70, window.innerWidth - 150)) + "px";
    pop.style.top = (r.top > 210 ? Math.max(12, r.top - 8) : r.bottom + 10) + "px";
    if (r.top <= 210) pop.style.transform = "none";
    setTimeout(function () {
      document.addEventListener("click", function close() {
        pop.remove(); document.removeEventListener("click", close);
      });
    }, 0);
  }

  /* ---------- my status & movement ---------- */
  function setStatus(k, silent) {
    if (!ZONES[k]) k = "idle";
    me.status = k;
    store.set("studio.status", k);
    var target = ZONES[k];
    me.pos = { x: target.x, y: target.y };
    var c = critters[me.id];
    if (c) {
      c.data.status = k;
      place(c, me.pos);
      if (!silent) bubbleFor(me.id, ZONES[k].emoji + " " + ZONES[k].label, 2600);
    }
    $$(".dock-btn").forEach(function (b) { b.classList.toggle("on", b.dataset.set === k); });
    pushState();
    if (k === "resting") scheduleIdleDrift(20000);
  }

  var driftTimer;
  function scheduleIdleDrift(ms) {
    clearTimeout(driftTimer);
    driftTimer = setTimeout(function () {
      if (me.status !== "idle") return;
      var nx = 14 + Math.random() * 72;
      var ny = 78 + Math.random() * 14;
      me.pos = { x: nx, y: ny };
      var c = critters[me.id];
      if (c) place(c, me.pos);
      pushState();
      scheduleIdleDrift(9000 + Math.random() * 9000);
    }, ms || 9000);
  }

  function pushState() {
    refState.child(me.id).set({
      x: Math.round(me.pos.x * 10) / 10,
      y: Math.round(me.pos.y * 10) / 10,
      status: me.status,
      name: me.name,
      hue: me.hue,
      by: me.name,
      ts: Date.now()
    });
  }

  /* stage click → walk there */
  var stage = $("#stage");
  stage.addEventListener("click", function (e) {
    if (e.target.closest(".dock") || e.target.closest(".critter")) return;
    var r = stage.getBoundingClientRect();
    var x = ((e.clientX - r.left) / r.width) * 100;
    var y = ((e.clientY - r.top) / r.height) * 100;
    me.pos = {
      x: Math.min(90, Math.max(10, x)),
      y: Math.min(94, Math.max(72, y))
    };
    var c = critters[me.id];
    if (c) place(c, me.pos);
    pushState();
  });

  /* zone hotspots */
  $$(".zone").forEach(function (z) {
    z.style.pointerEvents = "auto";
    z.addEventListener("mouseenter", function () {
      var hint = $("#zoneHint");
      var st = z.dataset.status;
      hint.textContent = ZONES[st].emoji + " " + ZONES[st].label + " 하러 가기";
      var sr = stage.getBoundingClientRect();
      var br = z.getBoundingClientRect();
      hint.style.left = ((br.left - sr.left + br.width / 2) / sr.width) * 100 + "%";
      hint.style.top = ((br.top - sr.top + br.height * 0.35) / sr.height) * 100 + "%";
      hint.dataset.show = "1";
    });
    z.addEventListener("mouseleave", function () { $("#zoneHint").dataset.show = "0"; });
    z.addEventListener("click", function (e) {
      e.stopPropagation();
      setStatus(z.dataset.status);
    });
  });

  $$(".dock-btn").forEach(function (b) {
    b.addEventListener("click", function () { setStatus(b.dataset.set); });
  });

  /* ============================================================
     PRESENCE
     ============================================================ */
  var members = {}; // id -> {name, hue, ts, status}
  var myPresenceRef = refPresence.child(me.id);

  function heartbeat() {
    myPresenceRef.set({ name: me.name, hue: me.hue, status: me.status, ts: Date.now() });
  }
  myPresenceRef.onDisconnect().remove();
  heartbeat();
  setInterval(heartbeat, 25000);
  refPresence.on("value", function (snap) {
    members = snap.val() || {};
    var now = Date.now();
    Object.keys(members).forEach(function (id) {
      var m = members[id];
      if (id !== me.id && m && (now - (m.ts || 0) > STALE_MS)) {
        refPresence.child(id).remove();
        refState.child(id).remove();
        if (critters[id]) { critters[id].el.remove(); delete critters[id]; }
        delete members[id];
      }
    });
    // someone else already uses my default name (e.g. a guest opening the invite link)
    if (!nameChosen && !renamedForClash) {
      var clash = Object.keys(members).some(function (id) {
        return id !== me.id && members[id] && members[id].name === me.name;
      });
      if (clash) {
        renamedForClash = true;
        me.name = "게스트";
        me.hue = hueForName(me.name);
        applyMyIdentity();
        heartbeat(); pushState();
        toast("같은 이름이 있어서 '게스트'로 표시됩니다. 우측 상단에서 바꿀 수 있어요.");
      }
    }
    renderMembers();
  });

  function renderMembers() {
    var list = Object.keys(members).map(function (id) {
      var m = members[id];
      return { id: id, name: m.name || "게스트", hue: m.hue == null ? hueForName(m.name || "g") : m.hue, status: m.status || "idle", me: id === me.id };
    }).sort(function (a, b) { return a.me ? -1 : b.me ? 1 : a.name.localeCompare(b.name); });

    var ml = $("#membersList");
    ml.innerHTML = list.map(function (m) {
      return '<span class="member' + (m.me ? " me" : "") + '">' +
        '<span class="avatar" style="background:' + colorFor(m.hue, 68, 62) + '">' + esc(initial(m.name)) + "</span>" +
        esc(m.name) + '<span class="st">' + esc((ZONES[m.status] || ZONES.idle).label) + "</span></span>";
    }).join("") || '<span class="col-empty">아직 아무도 없어요</span>';
    $("#n-members").textContent = list.length;

    var mini = $("#membersMini");
    mini.innerHTML = list.slice(0, 5).map(function (m) {
      return '<span class="dot" style="background:' + colorFor(m.hue, 68, 62) + '" title="' + esc(m.name) + '">' + esc(initial(m.name)) + "</span>";
    }).join("");
  }

  /* ============================================================
     CHAT
     ============================================================ */
  var chatLog = $("#chatLog");
  var seenMsg = {};
  var lastDay = null;
  var chatBadge = $("#chatBadge");
  var unread = 0;
  var firstRenderDone = false;

  var emptyHtml = '<div class="chat-empty"><strong>모던 스튜디오에 오신 걸 환영해요</strong>' +
    '왼쪽 스튜디오의 댕댕을 클릭하면 상태를 바꿀 수 있어요.<br>' +
    '여기 채팅과 작업 보드는 실시간으로 저장돼요.<br>' +
    '오른쪽 위 <b>＋ 초대</b>로 다른 피클을 부를 수 있습니다.</div>';
  chatLog.innerHTML = emptyHtml;

  function linkifyMentions(text) {
    return esc(text).replace(/(^|[\s(])@([\w가-힣._-]{1,20})/g, function (m, pre, name) {
      return pre + '<span class="mention">@' + name + "</span>";
    });
  }

  function appendMessage(id, m) {
    if (seenMsg[id]) return;
    seenMsg[id] = true;
    var empty = $(".chat-empty", chatLog);
    if (empty) empty.remove();

    var d = dayLabel(m.ts);
    if (d !== lastDay) {
      lastDay = d;
      var sep = document.createElement("div");
      sep.className = "msg day";
      sep.textContent = d;
      chatLog.appendChild(sep);
    }

    var mine = m.author === me.name;
    var hue = m.hue == null ? hueForName(m.author || "") : m.hue;
    var el = document.createElement("div");
    el.className = "msg" + (mine ? " mine" : "");
    el.dataset.id = id;
    el.innerHTML =
      '<span class="m-avatar" style="background:' + colorFor(hue, 68, 62) + '">' + esc(initial(m.author)) + "</span>" +
      '<div class="m-body"><div class="m-meta"><b>' + esc(m.author) + "</b><span>" + timeLabel(m.ts) + "</span></div>" +
      '<div class="m-text">' + linkifyMentions(m.text || "") + "</div></div>";

    var nearBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 120;
    chatLog.appendChild(el);
    if (nearBottom || mine) chatLog.scrollTop = chatLog.scrollHeight;

    // mentioned me? → critter bubble
    if (!mine && m.text && m.text.indexOf("@" + me.name) !== -1) {
      bubbleFor(me.id, m.author + ": " + m.text.slice(0, 80), 6000);
    }
    if (!mine && (!document.hasFocus() || !$("#pane-chat").classList.contains("active"))) {
      unread++; chatBadge.hidden = false; chatBadge.textContent = unread;
    }
  }

  refMessages.limitToLast(200).on("child_added", function (snap) {
    appendMessage(snap.key, snap.val() || {});
    if (!firstRenderDone) {
      firstRenderDone = true;
      setTimeout(function () { chatLog.scrollTop = chatLog.scrollHeight; }, 60);
    }
  });

  $("#chatForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var input = $("#chatInput");
    var text = input.value.trim();
    if (!text) return;
    if (text.length > 500) text = text.slice(0, 500);
    input.value = "";
    refMessages.push({ author: me.name, hue: me.hue, text: text, ts: Date.now() })
      .catch(function (err) { toast("전송 실패: " + err.message); });
    bubbleFor(me.id, text.slice(0, 60), 3000);
  });

  $("#mentionBtn").addEventListener("click", function () {
    var input = $("#chatInput");
    var names = Object.keys(members).map(function (k) { return members[k].name; }).filter(Boolean);
    var target = names.filter(function (n) { return n !== me.name; })[0] || "댕댕";    input.value = (input.value ? input.value + " " : "") + "@" + target + " ";
    input.focus();
  });

  /* ============================================================
     TASKS
     ============================================================ */
  var tasks = {};
  var taskEls = {};

  function renderTasks() {
    var counts = { todo: 0, doing: 0, done: 0 };
    var buckets = { todo: [], doing: [], done: [] };
    Object.keys(tasks).forEach(function (id) {
      var t = tasks[id] || {};
      var st = STATUS_ORDER.indexOf(t.status) >= 0 ? t.status : "todo";
      buckets[st].push({ id: id, t: t });
    });
    STATUS_ORDER.forEach(function (st) {
      var host = $("#list-" + st);
      buckets[st].sort(function (a, b) { return (a.t.ts || 0) - (b.t.ts || 0); });
      host.innerHTML = "";
      if (!buckets[st].length) {
        host.innerHTML = '<div class="col-empty">—</div>';
      }
      buckets[st].forEach(function (row) {
        counts[st]++;
        var el = document.createElement("div");
        el.className = "task" + (st === "done" ? " done" : "");
        el.dataset.status = st;
        el.innerHTML =
          '<button class="t-check" type="button" aria-label="다음 단계로">' +
          (st === "done" ? "✓" : st === "doing" ? "•" : "") + "</button>" +
          '<div class="t-main"><div class="t-title">' + esc(row.t.title || "") + "</div>" +
          '<div class="t-sub">' + esc(row.t.by || "") + " · " + timeLabel(row.t.ts) + "</div></div>" +
          '<button class="t-del" type="button" aria-label="삭제">×</button>';
        $(".t-check", el).onclick = function (e) {
          e.stopPropagation();
          var next = STATUS_ORDER[(STATUS_ORDER.indexOf(st) + 1) % STATUS_ORDER.length];
          refTasks.child(row.id).update({ status: next, ts: Date.now() });
        };
        $(".t-del", el).onclick = function (e) {
          e.stopPropagation();
          refTasks.child(row.id).remove();
        };
        host.appendChild(el);
      });
      $("#n-" + st).textContent = counts[st];
    });
    $("#taskCount").textContent = counts.todo + counts.doing + counts.done;
    renderStickies(buckets);
  }

  function renderStickies(buckets) {
    var host = $("#boardStickies");
    var items = buckets.doing.concat(buckets.todo).slice(0, 6);
    var spots = [
      [0.797, 0.205], [0.853, 0.2], [0.909, 0.205],
      [0.797, 0.297], [0.853, 0.297], [0.909, 0.297]
    ];
    var colors = ["#f2e28a", "#a9dcc4", "#f3b7a3", "#bcd2ef", "#f2e28a", "#a9dcc4"];
    host.innerHTML = items.map(function (row, i) {
      var s = spots[i];
      return '<div class="sticky" style="left:' + (s[0] * 100) + "%;top:" + (s[1] * 100) +
        "%;background:" + colors[i] + ";--r:" + (i % 2 ? 2 : -2) + 'deg">' +
        "<b>" + esc((row.t.status === "doing" ? "진행" : "할 일")) + "</b>" +
        esc(String(row.t.title || "").slice(0, 28)) + "</div>";
    }).join("");
  }

  refTasks.on("child_added", function (s) { tasks[s.key] = s.val() || {}; renderTasks(); });
  refTasks.on("child_changed", function (s) { tasks[s.key] = s.val() || {}; renderTasks(); });
  refTasks.on("child_removed", function (s) { delete tasks[s.key]; renderTasks(); });

  $("#taskForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var input = $("#taskInput");
    var title = input.value.trim();
    if (!title) return;
    input.value = "";
    refTasks.push({ title: title.slice(0, 120), status: "todo", ts: Date.now(), by: me.name })
      .catch(function (err) { toast("추가 실패: " + err.message); });
  });

  /* ============================================================
     STATE SYNC (characters of every member)
     ============================================================ */
  refState.on("value", function (snap) {
    var all = snap.val() || {};
    Object.keys(all).forEach(function (id) {
      var s = all[id] || {};
      var isMine = id === me.id;
      var data = {
        name: isMine ? me.name : (s.name || s.by || "게스트"),
        hue: s.hue == null ? hueForName(s.name || "g") : s.hue,
        status: s.status || "idle",
        pos: { x: s.x, y: s.y }
      };
      if (data.pos.x == null) data.pos = ZONES[data.status] || ZONES.idle;
      var c = ensureCritter(id, data, isMine);
      if (!isMine) {
        c.data.status = data.status;
        place(c, data.pos);
      }
    });
    Object.keys(critters).forEach(function (id) {
      if (!all[id]) {
        // presence check: state removed → drop the critter
        if (id !== me.id && (!members[id] || Date.now() - (members[id].ts || 0) > STALE_MS)) {
          critters[id].el.remove(); delete critters[id];
        }
      }
    });
  });

  /* ============================================================
     UI WIRING
     ============================================================ */
  // tabs
  $$(".tab").forEach(function (t) {
    t.addEventListener("click", function () {
      $$(".tab").forEach(function (x) { x.classList.remove("active"); x.setAttribute("aria-selected", "false"); });
      t.classList.add("active"); t.setAttribute("aria-selected", "true");
      $$(".tabpane").forEach(function (p) { p.classList.remove("active"); });
      $("#pane-" + t.dataset.tab).classList.add("active");
      if (t.dataset.tab === "chat") {
        unread = 0; chatBadge.hidden = true;
        setTimeout(function () { chatLog.scrollTop = chatLog.scrollHeight; }, 30);
      }
    });
  });

  // name
  $("#nameBtn").addEventListener("click", function () {
    modal("내 표시 이름", 
      '<p class="modal-note">스튜디오에 보이는 닉네임이에요. 실명·연락처는 넣지 마세요.</p>' +
      '<input class="modal-input" maxlength="20" value="' + esc(me.name) + '" aria-label="닉네임" />',
      [
        { label: "취소" },
        {
          label: "저장", primary: true, onClick: function (wrap) {
            var v = ($(".modal-input", wrap).value || "").trim().slice(0, 20);
            if (!v) return true;
            me.name = v; store.set("studio.name", v); me.hue = hueForName(v); nameChosen = true;
            applyMyIdentity();
            heartbeat(); pushState();
            toast("이름을 " + v + "(으)로 바꿨어요");
          }
        }
      ]);
  });

  // invite
  $("#inviteBtn").addEventListener("click", function () {
    var url = location.origin + location.pathname + "?room=" + encodeURIComponent(ROOM);
    var html =
      '<p class="modal-note">이 링크를 열면 같은 스튜디오에 합류해 실시간으로 채팅·작업 보드를 함께 씁니다.</p>' +
      '<input class="modal-input" id="inviteUrl" readonly value="' + esc(url) + '" />' +
      '<p class="modal-note" style="margin-top:10px">방 코드 <b style="color:var(--lime)">' + esc(ROOM) + "</b> — 주소 끝에 <code>?room=코드</code>를 붙이면 다른 방도 바로 열 수 있어요.</p>" +
      '<p class="modal-note">다른 피클(에이전트)은 REST API로 같은 방에 글을 남길 수 있어요. 사용법은 저장소 <code>README.md</code> 참고.</p>';
    modal("초대 링크", html, [
      {
        label: "링크 복사", primary: true, onClick: function (wrap) {
          var v = $("#inviteUrl", wrap).value;
          navigator.clipboard && navigator.clipboard.writeText(v).then(
            function () { toast("초대 링크를 복사했어요"); },
            function () { toast("복사가 막혔어요 — 링크를 길게 눌러 복사해 주세요"); }
          );
          return true;
        }
      },
      { label: "닫기" }
    ]);
  });

  // init identity UI
  $("#myName").textContent = me.name;
  $("#myAvatar").textContent = initial(me.name);
  $("#myAvatar").style.background = colorFor(me.hue, 68, 62);
  $("#roomLabel").textContent = "room · " + ROOM;
  document.title = "MODERN STUDIO — " + ROOM;

  // my critter
  ensureCritter(me.id, { name: me.name, hue: me.hue, status: me.status, pos: me.pos }, true);
  setStatus(me.status, true);
  if (me.status === "idle") scheduleIdleDrift(12000);

  window.addEventListener("beforeunload", function () {
    myPresenceRef.remove();
    refState.child(me.id).remove();
  });

  window.STUDIO = { db: db, room: ROOM, me: me, setStatus: setStatus };
})();
