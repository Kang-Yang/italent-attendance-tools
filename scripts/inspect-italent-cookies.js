(() => {
  const host = location.hostname;
  if (!/(^|\.)italent\.cn$/i.test(host)) {
    console.warn("[cookie-inspect] 请在 *.italent.cn 页面执行，当前是:", location.href);
  }

  const fmt = (v) => {
    if (v == null || v === "") return "(无)";
    if (typeof v === "number") {
      if (!Number.isFinite(v) || v <= 0) return "Session/未知";
      try { return new Date(v).toISOString() + "  |  local: " + new Date(v).toString(); }
      catch { return String(v); }
    }
    return String(v);
  };

  const summarize = (c) => ({
    name: c.name,
    valuePreview: String(c.value ?? "").slice(0, 80),
    valueLength: String(c.value ?? "").length,
    domain: c.domain || "(document)",
    path: c.path || "/",
    expires: fmt(c.expires),
    expiresRaw: c.expires ?? null,
    secure: c.secure ?? null,
    sameSite: c.sameSite ?? null,
    httpOnly: c.httpOnly ?? "(页面不可见则为可能 HttpOnly)",
    keyedLikeLogin: /^key-\d+$/i.test(c.name || "")
  });

  const fromDocument = String(document.cookie || "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf("=");
      const name = i >= 0 ? pair.slice(0, i) : pair;
      const value = i >= 0 ? pair.slice(i + 1) : "";
      return summarize({ name, value });
    });

  const print = (title, list) => {
    console.log("\n========== " + title + " ==========");
    console.log("page:", location.href);
    console.log("time:", new Date().toISOString());
    console.log("count:", list.length);
    if (!list.length) {
      console.log("(空) 若 Application 里看得到，多半是 HttpOnly，页面脚本读不到");
      return;
    }
    console.table(list.map((c) => ({
      name: c.name,
      keyedLikeLogin: c.keyedLikeLogin,
      expires: c.expires,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      sameSite: c.sameSite,
      httpOnly: c.httpOnly,
      valueLength: c.valueLength,
      valuePreview: c.valuePreview
    })));
    const loginKeys = list.filter((c) => c.keyedLikeLogin);
    console.log("疑似登录 key-* :", loginKeys.length ? loginKeys : "(无)");
    console.log("JSON 全文（可复制发给我）:");
    console.log(JSON.stringify({ page: location.href, inspectedAt: new Date().toISOString(), cookies: list }, null, 2));
  };

  print("document.cookie（无 Expires/HttpOnly）", fromDocument);

  if (globalThis.cookieStore && typeof cookieStore.getAll === "function") {
    return cookieStore.getAll().then((all) => {
      const list = (all || []).map((c) => summarize({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        expires: c.expires,
        secure: c.secure,
        sameSite: c.sameSite,
        httpOnly: false
      }));
      print("cookieStore.getAll（非 HttpOnly，含 expires）", list);
      console.log("\n[说明] HttpOnly 认证 cookie 不会出现在上面；请再打开 F12 → Application → Cookies，把同域名下带 Expires 的行一起截图/抄给我。");
      return list;
    }).catch((e) => {
      console.warn("[cookie-inspect] cookieStore 失败:", e);
    });
  }

  console.warn("[cookie-inspect] 当前环境无 cookieStore，只有 document.cookie。过期时间请看 Application → Cookies。");
})();
