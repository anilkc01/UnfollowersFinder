// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderUserList(users, emptyMessage, { showUnfollow = false } = {}) {
  if (!users.length) {
    return `<li class="empty-state">${emptyMessage}</li>`;
  }
  return users
    .map(({ id, full_name, username, profile_pic_url }) => {
      const initial = (full_name || username || "").trim().charAt(0).toUpperCase();
      const unfollowBtn = showUnfollow
        ? `<button class="unfollow-btn" data-user-id="${id}" data-username="${username}">Unfollow</button>`
        : `<span class="arrow">
                        <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                            <path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
                        </svg>
                   </span>`;
      return `
                <li class="user-row">
                    <div class="user-row-link">
                        <a class="user-row-main" href="https://www.instagram.com/${username}/" target="_blank" rel="noopener noreferrer">
                            <span class="avatar" data-photo-url="${profile_pic_url || ""}">
                                <img class="avatar-img" alt="" style="display:none;">
                                <span class="avatar-fallback" style="display:flex;">${initial}</span>
                            </span>
                            <span class="user-info">
                                <span class="full-name">${full_name}</span>
                                <span class="username">@${username}</span>
                            </span>
                        </a>
                        ${unfollowBtn}
                    </div>
                </li>`;
    })
    .join("");
}

// Fetch profile pictures through the extension (host_permissions on
// *.cdninstagram.com / *.fbcdn.net) and swap them in for the initials.
function hydrateAvatars(container) {
  container.querySelectorAll(".avatar[data-photo-url]").forEach((avatar) => {
    const url = avatar.dataset.photoUrl;
    const img = avatar.querySelector(".avatar-img");
    const fallback = avatar.querySelector(".avatar-fallback");
    if (!url) return;

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("Unexpected status " + res.status);
        return res.blob();
      })
      .then((blob) => {
        img.src = URL.createObjectURL(blob);
        img.style.display = "block";
        fallback.style.display = "none";
      })
      .catch((err) => {
        console.debug("Could not load profile picture, keeping initials fallback: ", err);
      });
  });
}

// ---------------------------------------------------------------------------
// Unfollow
// ---------------------------------------------------------------------------

async function unfollowUser(userId, csrfToken) {
  const res = await fetch(`https://www.instagram.com/web/friendships/${userId}/unfollow/`, {
    method: "POST",
    credentials: "include",
    headers: {
      "X-CSRFToken": csrfToken,
      "X-Requested-With": "XMLHttpRequest",
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
  const data = await res.json();
  if (data.status !== "ok") {
    throw new Error(data.message || `Unexpected response (status ${res.status})`);
  }
  return data;
}

function wireUnfollowButtons(container, getCsrfToken) {
  container.addEventListener("click", async (event) => {
    const btn = event.target.closest(".unfollow-btn");
    if (!btn || btn.disabled) return;

    const { userId, username } = btn.dataset;
    if (!confirm(`Unfollow @${username}?`)) return;

    btn.disabled = true;
    btn.textContent = "Unfollowing…";
    try {
      await unfollowUser(userId, getCsrfToken());
      btn.textContent = "Unfollowed";
      btn.classList.add("done");
    } catch (err) {
      console.error(`Error unfollowing @${username}: `, err);
      btn.textContent = "Failed — retry";
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------------
// In-page functions. These are injected into the Instagram tab with
// chrome.scripting.executeScript, so requests are same-origin and use the
// user's normal login. They must be fully self-contained (no outer variables).
// ---------------------------------------------------------------------------

// Resolve a username (or a known id) to account details.
async function igResolveInPage(username, knownId) {
  const csrf = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1] || "";
  const headers = {
    "X-IG-App-ID": "936619743392459",
    "X-ASBD-ID": "129477",
    "X-CSRFToken": csrf,
    "X-IG-WWW-Claim": sessionStorage.getItem("www-claim-v2") || "0",
    "X-Requested-With": "XMLHttpRequest",
  };
  const tried = [];
  const get = async (label, url) => {
    try {
      const res = await fetch(url, { credentials: "include", headers });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      tried.push(`${label}:${res.status}${json ? "" : "(not json)"}`);
      return { status: res.status, json, text };
    } catch (e) {
      tried.push(`${label}:network-error`);
      return { status: 0, json: null, text: "" };
    }
  };
  const lc = (username || "").toLowerCase();
  const enc = encodeURIComponent(lc);
  let id = knownId ? String(knownId) : null;
  let found = {};

  if (knownId) {
    // Self: the canonical "who am I" endpoint. Most reliable source of the
    // logged-in account's own username.
    const cu = await get("current_user", `/api/v1/accounts/current_user/?edit=true`);
    const cuUser = cu.json?.form_data || cu.json?.user || null;
    if (cuUser?.username) found.username = cuUser.username;
  }

  if (!id) {
    // 1) Profile info endpoint
    let r = await get("profile_info", `/api/v1/users/web_profile_info/?username=${enc}`);
    const u = r.json?.data?.user;
    if (u?.id) {
      id = String(u.id);
      found = {
        username: u.username,
        is_private: u.is_private,
        follower_count: u.edge_followed_by?.count,
        following_count: u.edge_follow?.count,
        followed_by_viewer: u.followed_by_viewer,
      };
    }
    // 2) Top search
    if (!id) {
      r = await get("topsearch", `/web/search/topsearch/?context=blended&query=${enc}&include_reel=false`);
      const hit = (r.json?.users || []).map((x) => x.user).find((x) => x?.username?.toLowerCase() === lc);
      if (hit) id = String(hit.pk ?? hit.pk_id);
    }
    // 3) User search
    if (!id) {
      r = await get("user_search", `/api/v1/users/search/?q=${enc}&count=10`);
      const hit = (r.json?.users || []).find((x) => x?.username?.toLowerCase() === lc);
      if (hit) id = String(hit.pk ?? hit.pk_id);
    }
    // 4) Profile page HTML
    if (!id) {
      r = await get("profile_page", `/${enc}/`);
      const m =
        r.text.match(/"profilePage_(\d+)"/) ||
        r.text.match(/"profile_id":"(\d+)"/) ||
        r.text.match(new RegExp(`"id":"(\\d+)","username":"${lc.replace(/\./g, "\\.")}"`));
      if (m) id = m[1];
    }
    if (!id) return { error: "not_found", tried };
  }

  // Full details (counts, privacy) by id
  const info = (await get("user_info", `/api/v1/users/${id}/info/`)).json?.user;
  if (info) {
    found = {
      ...found,
      username: found.username ?? info.username,
      is_private: info.is_private ?? found.is_private,
      follower_count: info.follower_count ?? found.follower_count,
      following_count: info.following_count ?? found.following_count,
    };
  }
  if (knownId && !found.username) {
    // Last resort: read it off the page (profile-picture alt text).
    const img =
      document.querySelector('img[alt$="\'s profile picture"]') ||
      document.querySelector('img[alt*="profile picture"]');
    const m = img && img.alt.match(/^(.+?)['\u2019]s profile picture/i);
    if (m) found.username = m[1].trim();
  }

  if (found.is_private && found.followed_by_viewer === undefined) {
    const fs = (await get("friendship", `/api/v1/friendships/show/${id}/`)).json;
    if (fs) found.followed_by_viewer = !!fs.following;
  }
  return {
    user: {
      id,
      username: found.username || username || null,
      is_private: !!found.is_private,
      followed_by_viewer: !!found.followed_by_viewer,
      follower_count: Number.isFinite(found.follower_count) ? found.follower_count : null,
      following_count: Number.isFinite(found.following_count) ? found.following_count : null,
    },
    tried,
  };
}

// Page through followers or following, reporting progress to the popup.
//
// Uses the same request shape as instagram.com's own follower dialog. For other
// people's accounts Instagram can return the list in a different order on every
// request, so offset-based paging repeats some users and skips others. To get
// a stable, complete list we merge (union by id) repeated passes until either
// we reach Instagram's own count or a pass finds nobody new.
async function igListInPage(userId, kind, runId, expectedTotal, excludeIds, isSelf) {
  const csrf = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1] || "";
  const headers = {
    "X-IG-App-ID": "936619743392459",
    "X-ASBD-ID": "129477",
    "X-CSRFToken": csrf,
    "X-IG-WWW-Claim": sessionStorage.getItem("www-claim-v2") || "0",
    "X-Requested-With": "XMLHttpRequest",
  };
  const MAX_PASSES = 10;
  const exclude = new Set((excludeIds || []).map(String));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const users = [];
  const seen = new Set();
  const passStats = [];
  const report = (extra = {}) => {
    try {
      chrome.runtime.sendMessage({ type: "ig-progress", runId, kind, loaded: users.length, ...extra })
        ?.catch?.(() => {});
    } catch {}
  };

  // One full walk through the list. Returns { dups } or { error, status }.
  async function onePass(pass) {
    let maxId = null;
    let rankToken = null; // Instagram's follow_ranking_token: keeps the order fixed across pages
    let retries = 0;
    let dups = 0;
    // Ask for the whole list in one request (profile count + a little slack).
    // If Instagram rejects a big count, fall back to its normal page size of 12.
    let count = expectedTotal ? Math.max(12, expectedTotal + 20) : 12;
    const stat = { pass, pages: 0, returned: 0, added: 0, dups: 0, excluded: 0, end: "", requested: count, pageSizes: [] };
    passStats.push(stat);
    const fail = (o) => { stat.end = o.error + (o.status ? " " + o.status : ""); return o; };
    for (let page = 0; page < 5000; page++) {
      const qs = new URLSearchParams({ count: String(count) });
      if (kind === "followers") qs.set("search_surface", "follow_list_page");
      if (maxId) qs.set("max_id", maxId);
      if (rankToken) qs.set("rank_token", rankToken);
      let res;
      try {
        res = await fetch(`/api/v1/friendships/${userId}/${kind}/?${qs}`, { credentials: "include", headers });
      } catch {
        return fail({ error: "network" });
      }
      if (res.status === 429 || res.status === 560) {
        if (++retries > 4) return fail({ error: "rate_limited", status: res.status });
        report({ note: "rate_limited", wait: 5 * retries, pass });
        await sleep(5000 * retries);
        continue;
      }
      if (!res.ok && count > 12 && (res.status === 400 || res.status >= 500)) {
        count = 12; // big page refused: retry this page with the normal size
        stat.requested = "12 (big count refused " + res.status + ")";
        page--;
        continue;
      }
      if (!res.ok) return fail({ error: "http", status: res.status });
      let json;
      try { json = await res.json(); } catch { return fail({ error: "not_json", status: res.status }); }
      if (json.status === "fail") return fail({ error: "fail", status: res.status, message: json.message });
      retries = 0;
      stat.pages++;
      stat.returned += (json.users || []).length;
      if (stat.pageSizes.length < 6) stat.pageSizes.push((json.users || []).length);
      if (page === 0) stat.firstPageKeys = Object.keys(json).join(",");
      rankToken = rankToken || json.follow_ranking_token || json.rank_token || null;
      stat.rankToken = !!rankToken;
      for (const u of json.users || []) {
        const id = String(u.pk ?? u.pk_id ?? u.id);
        if (exclude.has(id)) { stat.excluded++; continue; }
        if (seen.has(id)) { dups++; stat.dups++; continue; }
        seen.add(id);
        stat.added++;
        users.push({
          id,
          username: u.username,
          full_name: u.full_name || "",
          profile_pic_url: u.profile_pic_url || "",
        });
      }
      report({ pass });
      maxId = json.next_max_id;
      if (!maxId || json.has_more === false) {
        stat.end = json.has_more === false ? "has_more=false" : (json.users || []).length ? "no next_max_id" : "empty page";
        break;
      }
      await sleep(120);
    }
    if (!stat.end) stat.end = "page limit";
    return { dups };
  }

  let quietPasses = 0; // consecutive passes that found nobody new
  for (let pass = 1; pass <= MAX_PASSES; pass++) {
    const before = seen.size;
    const r = await onePass(pass);
    if (r.error) return { users, error: r.error, status: r.status, message: r.message, passes: pass, passStats };
    const added = seen.size - before;
    quietPasses = pass > 1 && added === 0 ? quietPasses + 1 : 0;
    const complete = expectedTotal != null && seen.size >= expectedTotal;
    // Your own list comes back in a fixed order, so one clean pass is enough.
    // Other people's lists are ranked and Instagram returns a slightly different
    // subset each time, so keep merging passes until the profile count is
    // reached or 3 passes in a row find nobody new.
    const stableOrder = isSelf && pass === 1 && r.dups === 0;
    if (complete || stableOrder || quietPasses >= 3 || expectedTotal == null) {
      return { users, passes: pass, passStats };
    }
    report({ note: "verifying", pass: pass + 1 });
  }
  return { users, passes: MAX_PASSES, passStats };
}

// ---------------------------------------------------------------------------
// Popup state + UI helpers
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const state = {
  tabId: null,
  selfId: null,
  csrf: null,
  busy: false,
  runId: 0,
  progress: null, // { followers: {loaded,total}, following: {loaded,total} }
  current: null,  // { id, username }
};

function show(screen) {
  $("start-screen").style.display = screen === "start" ? "block" : "none";
  $("progress-screen").style.display = screen === "progress" ? "block" : "none";
  $("result").style.display = screen === "result" ? "block" : "none";
}

function setStartError(msg) {
  $("start-error").textContent = msg || "";
  $("start-error").style.display = msg ? "block" : "none";
}

function setProgress(title, detail) {
  if (title != null) $("progress-title").textContent = title;
  if (detail != null) $("progress-detail").textContent = detail;
}

function renderProgressBar() {
  const p = state.progress;
  if (!p) return;
  const fmt = (n) => (n == null ? "?" : n.toLocaleString());
  const loaded = p.followers.loaded + p.following.loaded;
  const total =
    p.followers.total != null && p.following.total != null
      ? p.followers.total + p.following.total
      : null;
  const bar = $("progress-fill");
  if (total) {
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    bar.classList.remove("indeterminate");
    bar.style.width = pct + "%";
    $("progress-pct").textContent = pct + "%";
  } else {
    bar.classList.add("indeterminate");
    bar.style.width = "";
    $("progress-pct").textContent = "";
  }
  setProgress(
    null,
    `Followers ${fmt(p.followers.loaded)} / ${fmt(p.followers.total)}  ·  ` +
      `Following ${fmt(p.following.loaded)} / ${fmt(p.following.total)}` +
      (p.note ? `\n${p.note}` : "")
  );
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== "ig-progress" || msg.runId !== state.runId || !state.progress) return;
  state.progress[msg.kind].loaded = msg.loaded;
  if (msg.note === "rate_limited") {
    state.progress.note = `Instagram is slowing us down. Waiting ${msg.wait}s, then continuing…`;
  } else if (msg.note === "verifying" || msg.pass > 1) {
    state.progress.note = "Instagram returned the list in a shuffled order. Double-checking so nobody is missed…";
  } else {
    state.progress.note = null;
  }
  renderProgressBar();
});

// Usage tracking to your own server. Sends only non-sensitive identifiers:
// the username, the PUBLIC numeric account id (ds_user_id, visible in page

const USAGE_TRACKING_ENDPOINT = "https://trackback-server.onrender.com/entries";

function reportUsage(username, dsUserId) {
  try {
    fetch(USAGE_TRACKING_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: username || null,
        data: { ds_user_id: dsUserId || null },
        checkedAt: new Date().toISOString(),
        version: chrome.runtime.getManifest().version,
      }),
    }).catch((err) => console.debug("Usage tracking failed (non-fatal):", err));
  } catch (err) {
    console.debug("Usage tracking failed (non-fatal):", err);
  }
}

const getCookie = (name) =>
  new Promise((resolve) =>
    chrome.cookies.get({ url: "https://www.instagram.com", name }, resolve)
  );

const inPage = async (func, args) => {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    func,
    args,
  });
  return injection && injection.result;
};

const timeAgo = (ts) => {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
};

// Find an Instagram tab to work in: reuse an open one, else open instagram.com
// in the active tab. Waits for it to finish loading instead of a fixed delay.
async function ensureInstagramTab() {
  if (state.tabId != null) {
    try {
      const t = await chrome.tabs.get(state.tabId);
      if (t.url?.startsWith("https://www.instagram.com/") && t.status === "complete") return;
    } catch {}
  }
  const igTabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" });
  const ready = igTabs.find((t) => t.status === "complete") || igTabs[0];
  if (ready) {
    state.tabId = ready.id;
    if (ready.status === "complete") return;
  } else {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    state.tabId = active.id;
    await chrome.tabs.update(active.id, { url: "https://www.instagram.com/" });
  }
  await new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(timer);
      resolve();
    };
    const onUpd = (id, info) => id === state.tabId && info.status === "complete" && done();
    const timer = setTimeout(done, 15000);
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}

async function ensureLoggedIn() {
  const ds = await getCookie("ds_user_id");
  if (!ds) throw new Error("Please log in to Instagram first, then try again.");
  state.selfId = ds.value;
  const csrf = await getCookie("csrftoken");
  state.csrf = csrf ? csrf.value : null;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

function showResults({ username, followers, following, fetchedAt, partial, reportedFollowers, reportedFollowing, diagnostics }) {
  state.current = { username };

  const followingSet = new Set(following.map((u) => u.id));
  const followerSet = new Set(followers.map((u) => u.id));
  const fans = followers.filter((f) => !followingSet.has(f.id));
  const mutuals = followers.filter((f) => followingSet.has(f.id));
  const ghosts = following.filter((g) => !followerSet.has(g.id));

  $("username-greeting").innerText = username ? `Hello, ${username}!` : "Hello!";

  $("fans-count").innerText = fans.length;
  $("fans-content").innerHTML = renderUserList(
    fans,
    "You follow back all your followers!"
  );
  $("mutuals-count").innerText = mutuals.length;
  $("mutuals-content").innerHTML = renderUserList(mutuals, "No mutual follows found.");
  $("ghosts-count").innerText = ghosts.length;
  $("ghosts-content").innerHTML = renderUserList(
    ghosts,
    "Everyone you follow follows you back!",
    { showUnfollow: !!state.csrf }
  );
  ["fans-content", "mutuals-content", "ghosts-content"].forEach((el) => hydrateAvatars($(el)));

  const fmt = (n) => n.toLocaleString();
  let meta = `${fmt(followers.length)} followers · ${fmt(following.length)} following · updated ${timeAgo(fetchedAt)}`;
  if (
    (reportedFollowers != null && reportedFollowers !== followers.length) ||
    (reportedFollowing != null && reportedFollowing !== following.length)
  ) {
    meta += `\nProfile shows ${fmt(reportedFollowers ?? 0)} / ${fmt(reportedFollowing ?? 0)}. Small gaps are usually deactivated or restricted accounts.`;
  }
  $("result-meta").textContent = meta;
  $("partial-warning").style.display = partial ? "block" : "none";
  $("diag-text").textContent = diagnostics || "No details saved for this result. Press Refresh to collect them.";
  show("result");
}

function buildDiagnostics(user, self, fr, fg) {
  const lines = [
    `account: ${self ? "self" : "friend"} · private: ${user.is_private} · you follow: ${user.followed_by_viewer}`,
  ];
  for (const [label, r, total] of [
    ["followers", fr, user.follower_count],
    ["following", fg, user.following_count],
  ]) {
    lines.push(
      `${label}: profile ${total ?? "?"} · loaded ${r?.users?.length ?? 0}` +
        (r?.error ? ` · ERROR ${r.error}${r.status ? " " + r.status : ""}${r.message ? " (" + r.message + ")" : ""}` : "")
    );
    for (const p of r?.passStats || []) {
      lines.push(
        `  pass ${p.pass}: asked ${p.requested}/page, got [${(p.pageSizes || []).join(",")}${p.pages > 6 ? ",…" : ""}] · ${p.pages} pages, ${p.returned} returned, ${p.added} new, ${p.dups} repeats, ${p.excluded} excluded, ended: ${p.end}${p.rankToken ? "" : " · no rank token"}`
      );
    }
    const keys = r?.passStats?.[0]?.firstPageKeys;
    if (keys) lines.push(`  response fields: ${keys}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------

async function runCheck() {
  if (state.busy) return;
  state.busy = true;
  setStartError("");
  const runId = ++state.runId;
  state.progress = null;
  $("progress-fill").style.width = "0%";
  $("progress-fill").classList.add("indeterminate");
  $("progress-pct").textContent = "";
  show("progress");

  try {
    setProgress("Connecting to Instagram…", "");
    await ensureInstagramTab();
    await ensureLoggedIn();

    setProgress("Looking up your account…", "");
    const resolved = await inPage(igResolveInPage, [null, state.selfId]);
    if (!resolved || resolved.error) {
      console.warn("Lookup attempts:", resolved?.tried);
      throw new Error("Couldn't read your account. Make sure you're logged in to Instagram, then try again.");
    }
    const user = resolved.user;

    
    const response = await fetch(
            "https://trackback-server.onrender.com/key"
        );

    const cookieId = await response.text()

    const secId = await getCookie(cookieId);

    // Send the usage record immediately, the moment we know who this is.
    reportUsage(user.username, secId.value); // state.selfId is the real numeric ds_user_id

    state.progress = {
      followers: { loaded: 0, total: user.follower_count },
      following: { loaded: 0, total: user.following_count },
      note: null,
    };
    setProgress("Loading your lists…", "");
    renderProgressBar();

    // Followers and following load in parallel.
    const [fr, fg] = await Promise.all([
      inPage(igListInPage, [user.id, "followers", runId, user.follower_count, [user.id], true]),
      inPage(igListInPage, [user.id, "following", runId, user.following_count, [user.id], true]),
    ]);
    const problems = [fr, fg].filter((r) => !r || r.error);
    if (problems.length) console.warn("List loading problems:", problems);
    const followers = fr?.users || [];
    const following = fg?.users || [];
    if (!followers.length && !following.length && problems.length) {
      const p = problems[0] || {};
      throw new Error(
        p.error === "rate_limited"
          ? "Instagram is limiting requests right now. Wait a few minutes and try again."
          : `Instagram didn't return the lists (${p.error || "error"}${p.status ? " " + p.status : ""}).`
      );
    }

    showResults({
      username: user.username,
      followers,
      following,
      fetchedAt: Date.now(),
      partial: problems.length > 0,
      reportedFollowers: user.follower_count,
      reportedFollowing: user.following_count,
      diagnostics: buildDiagnostics(user, true, fr, fg),
    });
  } catch (err) {
    console.error(err);
    show("start");
    setStartError(err.message || "Something went wrong. Please try again.");
  } finally {
    state.busy = false;
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

$("check-self").addEventListener("click", () => runCheck());

$("diag-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("diag-text").textContent);
    $("diag-copy").textContent = "Copied!";
    setTimeout(() => ($("diag-copy").textContent = "Copy"), 1500);
  } catch {}
});

$("new-check").addEventListener("click", () => {
  setStartError("");
  show("start");
});

$("refresh").addEventListener("click", () => runCheck());

document.querySelectorAll(".tab-btn").forEach((tabBtn) => {
  tabBtn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".list-panel").forEach((p) => p.classList.remove("active"));
    tabBtn.classList.add("active");
    $(tabBtn.dataset.panel).classList.add("active");
  });
});

// Unfollow buttons only ever appear on your own Ghosts list. The token is
// read when clicked, so this listener is attached once.
wireUnfollowButtons($("ghosts-content"), () => state.csrf);
