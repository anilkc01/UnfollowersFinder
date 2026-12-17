// Injected into an instagram.com tab to read the logged-in user's own username.
// Used as a fallback when the API lookup doesn't return it. Tries several
// sources, newest Instagram markup first.
(() => {
  const clean = (s) => (s || "").trim().replace(/^@/, "");

  // 1) Profile-picture alt text: "<username>'s profile picture"
  //    (straight or curly apostrophe).
  const imgs = document.querySelectorAll('img[alt*="profile picture"]');
  for (const img of imgs) {
    const m = img.alt.match(/^(.+?)['’]s profile picture/i);
    if (m) return clean(m[1]);
  }

  // 2) The viewer object embedded in the page's scripts.
  const html = document.documentElement.innerHTML;
  const viewer =
    html.match(/"viewer"\s*:\s*\{[^}]*?"username"\s*:\s*"([^"]+)"/) ||
    html.match(/"viewerId"[\s\S]{0,400}?"username"\s*:\s*"([^"]+)"/);
  if (viewer) return clean(viewer[1]);

  // 3) A profile link in the nav that points at the user's own page.
  const link = document.querySelector('a[role="link"][href^="/"][href$="/"]');
  if (link) {
    const seg = link.getAttribute("href").replace(/\//g, "");
    if (/^[a-z0-9._]{1,30}$/i.test(seg)) return clean(seg);
  }

  return null;
})();
