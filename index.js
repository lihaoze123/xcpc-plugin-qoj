const QOJ_ORIGIN = "https://qoj.ac";
const QOJ_USER_AGENT = "XCPC-Workstation/0.8";
const QOJ_MAX_PAGES = 50;
const QOJ_MAX_ENRICH_PER_SYNC = 80;

const COOKIE_AUTH_ERROR =
  "QOJ 触发了安全校验或登录态已失效，请从浏览器重新复制 Cookie 并更新凭据";

const HANDLE_EMPTY_ERROR =
  "请输入 QOJ 用户名或个人主页链接（如 Qingyu 或 https://qoj.ac/user/profile/Qingyu）";

const HANDLE_FORMAT_ERROR =
  "无效的 QOJ 用户名格式：请填写用户名或个人主页链接（https://qoj.ac/user/profile/<handle>）";

function getCookie() {
  try {
    if (
      typeof host !== "undefined" &&
      host &&
      host.credentials &&
      typeof host.credentials.get === "function"
    ) {
      const raw = host.credentials.get("cookie");
      if (typeof raw === "string") {
        const cleaned = raw.trim().replace(/^cookie\s*:\s*/i, "").trim();
        return cleaned.length > 0 ? cleaned : null;
      }
    }
  } catch (_) {}
  return null;
}

function hasWebSession() {
  try {
    return Boolean(
      typeof host !== "undefined" &&
        host &&
        host.session &&
        typeof host.session.isLoggedIn === "function" &&
        host.session.isLoggedIn()
    );
  } catch (_) {
    return false;
  }
}

function kvGetJson(key) {
  try {
    if (
      typeof host !== "undefined" &&
      host &&
      host.kv &&
      typeof host.kv.get === "function"
    ) {
      const raw = host.kv.get(key);
      if (typeof raw === "string" && raw.length > 0) {
        return JSON.parse(raw);
      }
    }
  } catch (_) {}
  return null;
}

function kvSetJson(key, value) {
  try {
    if (
      typeof host !== "undefined" &&
      host &&
      host.kv &&
      typeof host.kv.set === "function"
    ) {
      host.kv.set(key, JSON.stringify(value));
    }
  } catch (_) {}
}

function decodeHtmlEntities(str) {
  if (typeof str !== "string" || !str) return "";
  return str
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function isCloudflareChallenge(status, body) {
  const s = String(body || "");
  if (status === 403 || status === 503) {
    if (
      /<title[^>]*>\s*Just a moment\.\.\.\s*<\/title>/i.test(s) ||
      /cf-browser-verification|challenge-platform|Attention Required!\s*\|\s*Cloudflare/i.test(s)
    ) {
      return true;
    }
    if (status === 403) {
      return true;
    }
  }
  return false;
}

function isLoginPageHtml(body) {
  const s = String(body || "");
  if (!s) return false;
  return (
    /<title[^>]*>[^<]*(?:Login|登录)\s*-\s*QOJ/i.test(s) ||
    /name=["']login_username["']/i.test(s) ||
    /action=["']\/login["']/i.test(s)
  );
}

function buildHeaders(cookie, extra) {
  const headers = {
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "User-Agent": QOJ_USER_AGENT,
    Referer: QOJ_ORIGIN + "/",
  };
  if (cookie) {
    headers.Cookie = cookie;
  }
  if (extra && typeof extra === "object") {
    for (const k of Object.keys(extra)) {
      headers[k] = extra[k];
    }
  }
  return headers;
}

function httpGet(url, cookie) {
  if (
    typeof host === "undefined" ||
    !host ||
    !host.http ||
    typeof host.http.fetch !== "function"
  ) {
    throw new Error("插件宿主未提供 HTTP 请求能力");
  }
  const req = {
    url,
    method: "GET",
    headers: buildHeaders(cookie),
  };
  return host.http.fetch(req);
}

function normalizeHandle(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) {
    return { ok: false, message: HANDLE_EMPTY_ERROR };
  }

  const urlMatch = text.match(
    /^https?:\/\/(?:www\.)?qoj\.ac\/user\/profile\/([^/?#]+)(?:\/)?(?:[?#].*)?$/i
  );
  let candidate = text;
  if (urlMatch) {
    try {
      candidate = decodeURIComponent(urlMatch[1]).trim();
    } catch (_) {
      candidate = urlMatch[1].trim();
    }
  } else if (/^https?:\/\//i.test(text)) {
    return { ok: false, message: HANDLE_FORMAT_ERROR };
  }

  if (!/^[A-Za-z0-9_.\-]{1,64}$/.test(candidate)) {
    return { ok: false, message: HANDLE_FORMAT_ERROR };
  }

  return { ok: true, handle: candidate };
}

function formatProblemId(numId) {
  return "QOJ" + String(numId);
}

function extractNumericProblemId(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) return null;

  const urlMatch = text.match(
    /^https?:\/\/(?:www\.)?qoj\.ac\/(?:contest\/\d+\/)?problem\/(\d+)(?:[/?#].*)?$/i
  );
  if (urlMatch) {
    return urlMatch[1];
  }

  const prefixed = text.match(/^(?:qoj|#)\s*(\d+)$/i);
  if (prefixed) {
    return prefixed[1];
  }

  if (/^\d+$/.test(text)) {
    return text;
  }

  return null;
}

function parseProblemUrl(url) {
  const text = String(url == null ? "" : url).trim();
  if (!text) return null;

  const urlMatch = text.match(
    /^https?:\/\/(?:www\.)?qoj\.ac\/(?:contest\/\d+\/)?problem\/(\d+)(?:[/?#].*)?$/i
  );
  if (urlMatch) {
    const pid = urlMatch[1];
    return {
      platform: "qoj",
      problem_id: formatProblemId(pid),
      url: QOJ_ORIGIN + "/problem/" + pid,
    };
  }

  const prefixed = text.match(/^qoj\s*(\d+)$/i);
  if (prefixed) {
    const pid = prefixed[1];
    return {
      platform: "qoj",
      problem_id: formatProblemId(pid),
      url: QOJ_ORIGIN + "/problem/" + pid,
    };
  }

  return null;
}

function parseDateTimeToUnix(str) {
  const text = String(str || "").trim();
  if (!text || text === "-") return null;

  // ISO-8601 with timezone offset, e.g. "2026-12-04T19:00:00+08:00"
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const ms = Date.parse(text);
    if (Number.isFinite(ms)) {
      return Math.floor(ms / 1000);
    }
  }

  // Fallback "YYYY-MM-DD HH:MM:SS" (QOJ server time is UTC+8)
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const iso =
      m[1] +
      "-" +
      m[2] +
      "-" +
      m[3] +
      "T" +
      m[4] +
      ":" +
      m[5] +
      ":" +
      (m[6] || "00") +
      "+08:00";
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) {
      return Math.floor(ms / 1000);
    }
  }

  return null;
}

function parseDurationSeconds(text) {
  const s = String(text || "").trim().toLowerCase();
  if (!s) return 0;

  let total = 0;
  let matched = false;

  const days = s.match(/(\d+)\s*(?:days?|天)/);
  if (days) {
    total += parseInt(days[1], 10) * 86400;
    matched = true;
  }
  const hours = s.match(/(\d+)\s*(?:hours?|hrs?|h|小时)/);
  if (hours) {
    total += parseInt(hours[1], 10) * 3600;
    matched = true;
  }
  const minutes = s.match(/(\d+)\s*(?:minutes?|mins?|m|分钟)/);
  if (minutes) {
    total += parseInt(minutes[1], 10) * 60;
    matched = true;
  }
  const seconds = s.match(/(\d+)\s*(?:seconds?|secs?|s|秒)/);
  if (seconds) {
    total += parseInt(seconds[1], 10);
    matched = true;
  }

  if (matched) return total;

  // Fallback HH:MM(:SS)
  const hms = s.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (hms) {
    return (
      parseInt(hms[1], 10) * 3600 +
      parseInt(hms[2], 10) * 60 +
      (hms[3] ? parseInt(hms[3], 10) : 0)
    );
  }

  return 0;
}

function parseDifficultyFromProblemHtml(html) {
  const s = String(html || "");
  const badgeIdx = s.indexOf('id="difficulty-badge"');
  if (badgeIdx < 0) {
    return null;
  }
  const windowStr = s.slice(badgeIdx, badgeIdx + 900);
  if (!/id=["']difficulty-progress["']/i.test(windowStr)) {
    return null;
  }
  const valMatch = windowStr.match(/aria-valuenow=["'](\d+)["']/i);
  if (!valMatch) {
    return null;
  }
  const value = parseInt(valMatch[1], 10);
  if (!Number.isFinite(value) || value < 0 || value > 10) {
    return null;
  }
  return value;
}

function parseTitleFromProblemHtml(html, pid) {
  const s = String(html || "");

  // QOJ heading: <h1 class="page-header text-center">#9568. Left Shifting 3</h1>
  const headingRegex = /<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi;
  let m;
  while ((m = headingRegex.exec(s)) !== null) {
    const text = stripTags(m[1]);
    if (!text) continue;
    const prefixRe = new RegExp("^#" + pid + "\\.?\\s*", "i");
    if (prefixRe.test(text)) {
      const cleaned = text.replace(prefixRe, "").trim();
      if (cleaned) return cleaned;
    }
  }

  const titleMatch = s.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const t = stripTags(titleMatch[1])
      .replace(/\s*-\s*Problem\s*-\s*QOJ(?:\.ac)?\s*$/i, "")
      .replace(new RegExp("^#" + pid + "\\.?\\s*", "i"), "")
      .trim();
    if (t && !/^QOJ(?:\.ac)?$/i.test(t)) {
      return t;
    }
  }

  return formatProblemId(pid);
}

function extractArticleHtml(html) {
  const m = String(html || "").match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  return m ? m[1] : "";
}

function htmlToMarkdown(html) {
  let s = String(html || "");
  if (!s.trim()) return "";

  // Remove scripts/styles/iframes
  s = s
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "");

  // Code blocks
  s = s.replace(/<pre[^>]*>\s*(?:<code[^>]*>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi, (_, code) => {
    const decoded = decodeHtmlEntities(code.replace(/<[^>]+>/g, "")).replace(/^\n+|\n+$/g, "");
    return "\n\n```\n" + decoded + "\n```\n\n";
  });

  // Headings
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
    const hashes = "#".repeat(Math.min(6, Math.max(2, parseInt(level, 10))));
    return "\n\n" + hashes + " " + stripTags(inner) + "\n\n";
  });

  // Inline code
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    return "`" + decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")) + "`";
  });

  // Bold / Italic
  s = s.replace(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, "**$1**");
  s = s.replace(/<(?:em|i)[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, "*$1*");

  // List items & paragraphs
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/p>/gi, "\n\n");
  s = s.replace(/<\/(?:ul|ol|div|blockquote)>/gi, "\n\n");

  // Strip remaining tags
  s = decodeHtmlEntities(s.replace(/<[^>]+>/g, ""));
  s = s
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return s;
}

function extractSamplesFromArticleHtml(articleHtml) {
  const s = String(articleHtml || "");
  if (!s.trim()) return [];

  const samples = [];
  const blockRe =
    /<h[2-5][^>]*>[\s\S]*?(?:Sample\s+Input|样例输入)[\s\S]*?<\/h[2-5]>\s*(?:<p[^>]*>[\s\S]*?<\/p>\s*)*<pre[^>]*>([\s\S]*?)<\/pre>[\s\S]*?<h[2-5][^>]*>[\s\S]*?(?:Sample\s+Output|样例输出)[\s\S]*?<\/h[2-5]>\s*(?:<p[^>]*>[\s\S]*?<\/p>\s*)*<pre[^>]*>([\s\S]*?)<\/pre>/gi;

  let m;
  while ((m = blockRe.exec(s)) !== null) {
    const input = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, "")).replace(/^\n+|\n+$/g, "");
    const output = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, "")).replace(/^\n+|\n+$/g, "");
    samples.push({ input, output });
  }
  return samples;
}

function fetchProblemMetaCached(pid) {
  const cacheKey = "qoj_prob:" + pid;
  const cached = kvGetJson(cacheKey);
  if (cached && typeof cached === "object" && "d" in cached) {
    return { hit: true, difficulty: cached.d, title: cached.t || null };
  }

  try {
    const res = httpGet(QOJ_ORIGIN + "/problem/" + encodeURIComponent(pid), null);
    if (!res || res.status < 200 || res.status >= 300) {
      return { hit: false, difficulty: null, title: null };
    }
    const body = String(res.body || "");
    if (isCloudflareChallenge(res.status, body)) {
      return { hit: false, difficulty: null, title: null };
    }
    const difficulty = parseDifficultyFromProblemHtml(body);
    const title = parseTitleFromProblemHtml(body, pid);
    kvSetJson(cacheKey, { d: difficulty, t: title });
    return { hit: false, difficulty, title };
  } catch (_) {
    return { hit: false, difficulty: null, title: null };
  }
}

function verify(ctx) {
  const parsed = normalizeHandle(ctx && ctx.handle);
  if (!parsed.ok) {
    return { ok: false, message: parsed.message };
  }
  const handle = parsed.handle;
  const cookie = getCookie();

  if (!cookie && !hasWebSession()) {
    return {
      ok: true,
      handle,
      message: "已保存用户名（未登录，将仅同步比赛日历与题面；网页登录或配置 Cookie 后可同步提交记录）",
    };
  }

  const url = QOJ_ORIGIN + "/user/profile/" + encodeURIComponent(handle);
  const res = httpGet(url, cookie);
  const body = String((res && res.body) || "");

  if (isCloudflareChallenge(res.status, body) || res.status === 401 || isLoginPageHtml(body)) {
    return { ok: false, message: COOKIE_AUTH_ERROR };
  }
  if (
    res.status === 404 ||
    /No such user|不存在该用户|用户不存在/i.test(body)
  ) {
    return { ok: false, message: "未找到 QOJ 用户：" + handle };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, message: "QOJ 个人主页请求失败（HTTP " + res.status + "）" };
  }

  // Try extracting canonical username casing from profile heading/title
  let canonical = handle;
  const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const t = stripTags(titleMatch[1]);
    const nameMatch = t.match(/^([A-Za-z0-9_.\-]+)\s*-\s*(?:User|用户)/i);
    if (nameMatch && nameMatch[1].toLowerCase() === handle.toLowerCase()) {
      canonical = nameMatch[1];
    }
  }

  return { ok: true, handle: canonical };
}

function parseProfileSummary(html, handle) {
  const s = String(html || "");
  const solvedSet = new Set();

  // Accepted problems block on UOJ/QOJ profile pages
  const acSectionMatch = s.match(
    /(?:Accepted\s+problems|AC\s*题目|已通过的题目)[\s\S]*?(?:<\/div>\s*<\/div>|<\/section>|$)/i
  );
  const scope = acSectionMatch ? acSectionMatch[0] : s;
  const probLinkRe = /href=["'](?:https?:\/\/qoj\.ac)?\/(?:contest\/\d+\/)?problem\/(\d+)["']/gi;
  let m;
  while ((m = probLinkRe.exec(scope)) !== null) {
    solvedSet.add(m[1]);
  }

  let solvedCount = solvedSet.size;
  const countMatch = s.match(
    /(?:Accepted\s+problems|AC\s*题目|已通过的题目)[^0-9]{0,20}(\d+)/i
  );
  if (countMatch) {
    const declared = parseInt(countMatch[1], 10);
    if (Number.isFinite(declared) && declared > solvedCount) {
      solvedCount = declared;
    }
  }

  let submissionCount = null;
  const subCountMatch = s.match(/(?:Submissions|提交数|提交次数)[^0-9]{0,20}(\d+)/i);
  if (subCountMatch) {
    const parsed = parseInt(subCountMatch[1], 10);
    if (Number.isFinite(parsed)) {
      submissionCount = parsed;
    }
  }

  const solvedProblemKeys = Array.from(solvedSet).map((pid) => formatProblemId(pid));

  return {
    handle,
    solved_count: solvedCount,
    submission_count: submissionCount,
    solved_problem_keys: solvedProblemKeys,
  };
}

function syncSummary(ctx) {
  const parsed = normalizeHandle(ctx && ctx.handle);
  if (!parsed.ok) {
    throw new Error(parsed.message);
  }
  const cookie = getCookie();
  if (!cookie && !hasWebSession()) {
    return {
      handle: parsed.handle,
      solved_count: 0,
      submission_count: null,
      solved_problem_keys: [],
    };
  }

  const url = QOJ_ORIGIN + "/user/profile/" + encodeURIComponent(parsed.handle);
  const res = httpGet(url, cookie);
  const body = String((res && res.body) || "");

  if (isCloudflareChallenge(res.status, body) || res.status === 401 || isLoginPageHtml(body)) {
    throw new Error(COOKIE_AUTH_ERROR);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error("QOJ 个人主页请求失败（HTTP " + res.status + "）");
  }

  return parseProfileSummary(body, parsed.handle);
}

function normalizeVerdict(cellText, cellHtml) {
  const t = String(cellText || "").trim();
  const h = String(cellHtml || "");

  if (/\bAccepted\b|\bAC\b/i.test(t)) return "AC";
  if (/Wrong\s*Answer|\bWA\b/i.test(t)) return "WA";
  if (/Time\s*Limit|\bTLE\b/i.test(t)) return "TLE";
  if (/Memory\s*Limit|\bMLE\b/i.test(t)) return "MLE";
  if (/Runtime\s*Error|\bRE\b/i.test(t)) return "RE";
  if (/Compile\s*Error|\bCE\b/i.test(t)) return "CE";
  if (/Output\s*Limit|\bOLE\b/i.test(t)) return "OLE";

  // UOJ score badge: exact 100 means AC
  if (/uoj-score/i.test(h)) {
    const scoreMatch = t.match(/^(\d+(?:\.\d+)?)$/);
    if (scoreMatch && parseFloat(scoreMatch[1]) >= 100) {
      return "AC";
    }
  }

  return "OTHER";
}

function detectLanguage(cells, problemCellIdx) {
  const langPatterns = [
    /\bC\+\+(?:23|20|17|14|11|98)?(?:\s*\([^)]*\))?/i,
    /\bG\+\+(?:\d+)?\b/i,
    /\bPyPy\s*3?\b/i,
    /\bPython\s*3?\b/i,
    /\bJava(?:\s*\d+)?\b/i,
    /\bRust\b/i,
    /\bPascal\b/i,
    /\bGo\b/,
    /\bC\d{2}\b/,
    /^C$/,
  ];

  for (let i = 0; i < cells.length; i++) {
    if (i === problemCellIdx) continue;
    const text = cells[i].text;
    if (!text || text.length > 40) continue;
    for (const re of langPatterns) {
      const m = text.match(re);
      if (m) return m[0].trim();
    }
  }
  return null;
}

function parseSubmissionsPage(html, handle) {
  const s = String(html || "");
  const rows = [];
  const tbodyMatch = s.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
  const scope = tbodyMatch ? tbodyMatch[1] : s;

  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;
  while ((trMatch = trRe.exec(scope)) !== null) {
    const rowHtml = trMatch[1];
    const subMatch = rowHtml.match(/href=["'](?:https?:\/\/(?:www\.)?qoj\.ac)?\/submission\/(\d+)["']/i);
    const probMatch = rowHtml.match(
      /href=["']((?:https?:\/\/(?:www\.)?qoj\.ac)?\/(?:contest\/\d+\/)?problem\/(\d+))["'][^>]*>([\s\S]*?)<\/a>/i
    );
    if (!subMatch || !probMatch) continue;

    // Verify submitter cell matches target handle so unfiltered/mismatched rows are never attributed to the user.
    let rowSubmitter = null;
    const submitterLinkMatch = rowHtml.match(
      /href=["'](?:https?:\/\/(?:www\.)?qoj\.ac)?\/user\/profile\/([^"'/?#]+)["']/i
    );
    if (submitterLinkMatch) {
      try {
        rowSubmitter = decodeURIComponent(submitterLinkMatch[1]).trim();
      } catch (_) {
        rowSubmitter = submitterLinkMatch[1].trim();
      }
    } else {
      const submitterSpanMatch = rowHtml.match(
        /<span[^>]*class=["'][^"']*\buoj-username\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i
      );
      if (submitterSpanMatch) {
        rowSubmitter = stripTags(submitterSpanMatch[1]);
      }
    }
    if (
      rowSubmitter &&
      handle &&
      rowSubmitter.toLowerCase() !== String(handle).trim().toLowerCase()
    ) {
      continue;
    }

    const submissionId = subMatch[1];
    const problemHref = probMatch[1];
    const numPid = probMatch[2];
    const rawProbText = stripTags(probMatch[3]);
    const cleanedTitle = rawProbText
      .replace(new RegExp("^#" + numPid + "\\.?\\s*", "i"), "")
      .trim();

    const tdList = [];
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch;
    let problemCellIdx = -1;
    while ((tdMatch = tdRe.exec(rowHtml)) !== null) {
      const cellHtml = tdMatch[1];
      const cellText = stripTags(cellHtml);
      if (cellHtml.includes(problemHref)) {
        problemCellIdx = tdList.length;
      }
      tdList.push({ html: cellHtml, text: cellText });
    }

    // Verdict: prefer cell linking to /submission/{id} with uoj-score or verdict keywords
    let verdict = "OTHER";
    for (let i = 0; i < tdList.length; i++) {
      if (i === problemCellIdx) continue;
      const cell = tdList[i];
      if (
        /uoj-score/i.test(cell.html) ||
        /\b(?:Accepted|Wrong Answer|Time Limit|Memory Limit|Runtime Error|Compile Error|Output Limit)\b/i.test(
          cell.text
        )
      ) {
        verdict = normalizeVerdict(cell.text, cell.html);
        break;
      }
    }

    // Submitted timestamp: prefer <time datetime="...">, fallback YYYY-MM-DD HH:MM:SS
    let submittedAt = 0;
    const timeAttr = rowHtml.match(/<time[^>]*datetime=["']([^"']+)["']/i);
    if (timeAttr) {
      const parsed = parseDateTimeToUnix(timeAttr[1]);
      if (parsed != null) submittedAt = parsed;
    }
    if (!submittedAt) {
      const dateText = rowHtml.match(/\b(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\b/);
      if (dateText) {
        const parsed = parseDateTimeToUnix(dateText[1]);
        if (parsed != null) submittedAt = parsed;
      }
    }

    const language = detectLanguage(tdList, problemCellIdx);
    const problemKey = formatProblemId(numPid);

    rows.push({
      submission_id: submissionId,
      handle,
      problem_key: problemKey,
      _num_pid: numPid,
      problem_title: cleanedTitle || problemKey,
      problem_url: QOJ_ORIGIN + "/problem/" + numPid,
      verdict,
      language,
      submitted_at: submittedAt,
      raw_rating: null,
      normalized_rating: null,
      tags: [],
    });
  }

  return rows;
}

function enrichSubmissionDifficulty(submissions, maxFetch) {
  if (!Array.isArray(submissions) || submissions.length === 0) {
    return;
  }
  const limit = typeof maxFetch === "number" && maxFetch >= 0 ? maxFetch : QOJ_MAX_ENRICH_PER_SYNC;

  // Deduplicate problem IDs, prioritizing AC problems first
  const acPids = [];
  const otherPids = [];
  const seen = new Set();

  for (const sub of submissions) {
    const pid = sub._num_pid;
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    if (sub.verdict === "AC") {
      acPids.push(pid);
    } else {
      otherPids.push(pid);
    }
  }

  const ordered = acPids.concat(otherPids);
  const metaMap = Object.create(null);
  let networkCount = 0;

  for (const pid of ordered) {
    const cached = kvGetJson("qoj_prob:" + pid);
    if (cached && typeof cached === "object" && "d" in cached) {
      metaMap[pid] = { difficulty: cached.d, title: cached.t || null };
      continue;
    }
    if (networkCount >= limit) {
      continue;
    }
    networkCount += 1;
    const fetched = fetchProblemMetaCached(pid);
    metaMap[pid] = { difficulty: fetched.difficulty, title: fetched.title };
  }

  for (const sub of submissions) {
    const info = metaMap[sub._num_pid];
    if (info) {
      if (info.difficulty != null) {
        sub.raw_rating = info.difficulty;
      }
      if (
        info.title &&
        (!sub.problem_title || sub.problem_title === sub.problem_key)
      ) {
        sub.problem_title = info.title;
      }
    }
    delete sub._num_pid;
  }
}

function parseSinceCursor(cursor) {
  if (typeof cursor === "number" && Number.isFinite(cursor) && cursor > 0) {
    return { sinceTs: Math.floor(cursor), stopSubId: null };
  }
  if (typeof cursor === "string" && cursor.trim()) {
    const s = cursor.trim();
    if (s.startsWith("sub:")) {
      return { sinceTs: 0, stopSubId: s.slice(4) };
    }
    const n = Number(s);
    if (Number.isFinite(n) && n > 1000000000) {
      return { sinceTs: Math.floor(n), stopSubId: null };
    }
    if (/^\d+$/.test(s)) {
      return { sinceTs: 0, stopSubId: s };
    }
  }
  return { sinceTs: 0, stopSubId: null };
}

function syncSubmissions(ctx, cursor) {
  const parsed = normalizeHandle(ctx && ctx.handle);
  if (!parsed.ok) {
    throw new Error(parsed.message);
  }
  const cookie = getCookie();
  if (!cookie && !hasWebSession()) {
    return { submissions: [], next_cursor: null };
  }

  const { sinceTs, stopSubId } = parseSinceCursor(cursor);
  const collected = [];
  const seenIds = new Set();

  for (let page = 1; page <= QOJ_MAX_PAGES; page++) {
    const url =
      QOJ_ORIGIN +
      "/submissions?submitter=" +
      encodeURIComponent(parsed.handle) +
      "&page=" +
      page;

    const res = httpGet(url, cookie);
    const body = String((res && res.body) || "");

    if (isCloudflareChallenge(res.status, body) || res.status === 401 || isLoginPageHtml(body)) {
      if (page === 1) {
        throw new Error(COOKIE_AUTH_ERROR);
      }
      break;
    }
    if (res.status < 200 || res.status >= 300) {
      if (page === 1) {
        throw new Error("QOJ 提交记录请求失败（HTTP " + res.status + "）");
      }
      break;
    }

    const pageRows = parseSubmissionsPage(body, parsed.handle);
    if (pageRows.length === 0) {
      break;
    }

    let hitOld = false;
    let addedOnPage = 0;

    for (const row of pageRows) {
      if (stopSubId && row.submission_id === stopSubId) {
        hitOld = true;
        break;
      }
      if (sinceTs > 0 && row.submitted_at > 0 && row.submitted_at <= sinceTs) {
        hitOld = true;
        continue;
      }
      if (seenIds.has(row.submission_id)) {
        continue;
      }
      seenIds.add(row.submission_id);
      collected.push(row);
      addedOnPage += 1;
    }

    if (hitOld || addedOnPage === 0) {
      break;
    }
  }

  enrichSubmissionDifficulty(collected, QOJ_MAX_ENRICH_PER_SYNC);

  let nextCursor = typeof cursor === "string" && cursor.trim() ? cursor.trim() : null;
  if (collected.length > 0) {
    let maxTs = 0;
    for (const sub of collected) {
      if (sub.submitted_at > maxTs) maxTs = sub.submitted_at;
    }
    nextCursor = maxTs > 0 ? String(maxTs) : "sub:" + collected[0].submission_id;
  }

  return {
    submissions: collected,
    next_cursor: nextCursor,
  };
}

function detectContestKind(name) {
  const s = String(name || "");
  if (/\b(?:IOI|NOI|NOIP|CSP-[JS]|OI)\b/i.test(s)) {
    return "OI";
  }
  return "ICPC";
}

function parseUpcomingContests(html) {
  const s = String(html || "");
  if (!s) return [];

  // Only inspect the "Current or upcoming contests" section before "Ended contests"
  let scope = s;
  const endedIdx = s.search(/<h[2-4][^>]*>\s*(?:Ended\s+contests|已结束的比赛)/i);
  if (endedIdx > 0) {
    scope = s.slice(0, endedIdx);
  }

  const tableMatch = scope.match(/<table[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) {
    return [];
  }

  const tbodyMatch = tableMatch[1].match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
  const rowsHtml = tbodyMatch ? tbodyMatch[1] : tableMatch[1];

  const contests = [];
  const seen = new Set();
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;

  while ((trMatch = trRe.exec(rowsHtml)) !== null) {
    const rowHtml = trMatch[1];
    const cells = [];
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch;
    while ((tdMatch = tdRe.exec(rowHtml)) !== null) {
      cells.push(tdMatch[1]);
    }
    if (cells.length < 3) continue;

    // Contest link & name in cell 0 (exclude /register link inside <sup>)
    const linkMatch = cells[0].match(
      /<a[^>]*href=["']\/contest\/(\d+)["'][^>]*>([\s\S]*?)<\/a>/i
    );
    if (!linkMatch) continue;

    const cid = linkMatch[1];
    if (seen.has(cid)) continue;
    const name = stripTags(linkMatch[2]);
    if (!name) continue;

    // Start time in cell 1
    let startTime = null;
    const timeAttr = cells[1].match(/<time[^>]*datetime=["']([^"']+)["']/i);
    if (timeAttr) {
      startTime = parseDateTimeToUnix(timeAttr[1]);
    }
    if (startTime == null) {
      startTime = parseDateTimeToUnix(stripTags(cells[1]));
    }
    if (startTime == null) continue;

    // Duration in cell 2
    const durationSeconds = parseDurationSeconds(stripTags(cells[2]));

    seen.add(cid);
    contests.push({
      contest_id: "qoj-" + cid,
      name,
      start_time: startTime,
      duration_sec: durationSeconds,
      url: QOJ_ORIGIN + "/contest/" + cid,
      format: detectContestKind(name),
    });
  }

  contests.sort((a, b) => a.start_time - b.start_time);
  return contests;
}

function fetchContests() {
  const res = httpGet(QOJ_ORIGIN + "/contests", null);
  const body = String((res && res.body) || "");
  if (isCloudflareChallenge(res.status, body)) {
    throw new Error("QOJ 比赛列表触发安全校验，请稍后重试");
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error("QOJ 比赛列表请求失败（HTTP " + res.status + "）");
  }
  return parseUpcomingContests(body);
}

function fetchProblem(_ctx, id) {
  const pid = extractNumericProblemId(id);
  if (!pid) {
    return null;
  }

  const url = QOJ_ORIGIN + "/problem/" + encodeURIComponent(pid);
  const res = httpGet(url, null);
  if (!res || res.status === 404) {
    return null;
  }
  const body = String(res.body || "");
  if (isCloudflareChallenge(res.status, body)) {
    throw new Error("QOJ 题目页面触发安全校验，请稍后重试");
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error("QOJ 题目页面请求失败（HTTP " + res.status + "）");
  }
  if (/No such problem|题目不存在/i.test(body)) {
    return null;
  }

  const title = parseTitleFromProblemHtml(body, pid);
  const rawRating = parseDifficultyFromProblemHtml(body);
  const articleHtml = extractArticleHtml(body);
  const statementMd = htmlToMarkdown(articleHtml);
  const hasStatement = statementMd.length > 0;
  const samples = hasStatement ? extractSamplesFromArticleHtml(articleHtml) : [];

  kvSetJson("qoj_prob:" + pid, { d: rawRating, t: title });

  return {
    problem_id: formatProblemId(pid),
    title,
    url: QOJ_ORIGIN + "/problem/" + pid,
    raw_rating: rawRating,
    normalized_rating: null,
    tags: [],
    statement_md: hasStatement ? statementMd : null,
    samples,
  };
}

module.exports = {
  verify,
  syncSummary,
  syncSubmissions,
  fetchContests,
  parseProblemUrl,
  fetchProblem,
};
