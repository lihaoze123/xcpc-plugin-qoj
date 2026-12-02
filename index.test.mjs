import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginSource = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");
const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function loadPlugin({ cookie = null, kv = {}, handler } = {}) {
  const kvStore = new Map(Object.entries(kv));
  const requests = [];

  const host = Object.freeze({
    credentials: Object.freeze({
      get(key) {
        if (key === "cookie") return cookie;
        return null;
      },
    }),
    kv: Object.freeze({
      get(key) {
        return kvStore.has(key) ? kvStore.get(key) : null;
      },
      set(key, val) {
        kvStore.set(key, String(val));
      },
    }),
    http: Object.freeze({
      fetch(req) {
        requests.push(req);
        if (typeof handler === "function") {
          return handler(req.url, req);
        }
        return { status: 404, body: "" };
      },
    }),
  });

  const module = { exports: {} };
  const context = vm.createContext({
    host,
    module,
    exports: module.exports,
    console,
  });
  vm.runInContext(pluginSource, context, { filename: "qoj/index.js" });

  return {
    plugin: module.exports,
    requests,
    kvStore,
  };
}

test("manifest.toml declares qoj oj_source with 11 native 0-10 difficulty tiers and no rating section", () => {
  const raw = fs.readFileSync(path.join(__dirname, "manifest.toml"), "utf8");
  assert.match(raw, /^id\s*=\s*"qoj"/m);
  assert.match(raw, /capabilities\s*=\s*\["oj_source"\]/);
  assert.match(raw, /domains\s*=\s*\["qoj\.ac"\]/);
  assert.match(raw, /slug_prefix\s*=\s*"qoj"/);
  assert.match(raw, /\[difficulty\][\s\S]*?kind\s*=\s*"tiers"/);
  assert.doesNotMatch(raw, /^\[rating\]/m);

  const tierMatches = [...raw.matchAll(/\[\[difficulty\.tiers\]\]\s*\nvalue\s*=\s*(\d+)/g)];
  assert.equal(tierMatches.length, 11);
  assert.deepEqual(
    tierMatches.map((m) => Number(m[1])),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );

  const { plugin } = loadPlugin();
  assert.equal(typeof plugin.verify, "function");
  assert.equal(typeof plugin.syncSummary, "function");
  assert.equal(typeof plugin.syncSubmissions, "function");
  assert.equal(typeof plugin.fetchContests, "function");
  assert.equal(typeof plugin.parseProblemUrl, "function");
  assert.equal(typeof plugin.fetchProblem, "function");
  assert.equal(plugin.syncAccount, undefined);
});

test("verify normalizes handle/profile URL and gracefully passes without Cookie", () => {
  const { plugin, requests } = loadPlugin({ cookie: null });
  assert.equal(plugin.verify({ handle: "" }).ok, false);
  assert.equal(plugin.verify({ handle: "https://codeforces.com/profile/foo" }).ok, false);

  const r1 = plugin.verify({ handle: "https://qoj.ac/user/profile/Qingyu/" });
  assert.equal(r1.ok, true);
  assert.equal(r1.handle, "Qingyu");
  assert.equal(requests.length, 0);
});

test("verify validates against /user/profile when Cookie is set and reports Cloudflare 403 clearly", () => {
  const envOk = loadPlugin({
    cookie: "UOJSESSID=abc",
    handler() {
      return {
        status: 200,
        body: "<html><head><title>Qingyu - User - QOJ.ac</title></head><body>Profile</body></html>",
      };
    },
  });
  const resOk = envOk.plugin.verify({ handle: "qingyu" });
  assert.equal(resOk.ok, true);
  assert.equal(resOk.handle, "Qingyu");
  assert.equal(envOk.requests.length, 1);

  const envCf = loadPlugin({
    cookie: "UOJSESSID=expired",
    handler() {
      return {
        status: 403,
        body: "<html><head><title>Just a moment...</title></head><body></body></html>",
      };
    },
  });
  const resCf = envCf.plugin.verify({ handle: "Qingyu" });
  assert.equal(resCf.ok, false);
  assert.match(resCf.message, /Cookie/);
});

test("syncSummary degrades to 0 without Cookie and counts unique accepted problems with Cookie", () => {
  const envNoCookie = loadPlugin({ cookie: null });
  assert.deepEqual(plain(envNoCookie.plugin.syncSummary({ handle: "Qingyu" })), {
    handle: "Qingyu",
    solved_count: 0,
    submission_count: null,
    solved_problem_keys: [],
  });
  assert.equal(envNoCookie.requests.length, 0);

  const envCookie = loadPlugin({
    cookie: "UOJSESSID=abc",
    handler() {
      return {
        status: 200,
        body: `
          <div>
            <h4>Accepted problems: 3</h4>
            <a href="/problem/1">1</a>
            <a href="/problem/9568">9568</a>
            <a href="/problem/9569">9569</a>
            <a href="/problem/9568">9568</a>
          </div>
        `,
      };
    },
  });
  const summary = envCookie.plugin.syncSummary({ handle: "Qingyu" });
  assert.equal(summary.handle, "Qingyu");
  assert.equal(summary.solved_count, 3);
  assert.deepEqual(plain(summary.solved_problem_keys), ["QOJ1", "QOJ9568", "QOJ9569"]);
});

test("syncSubmissions parses UOJ table, honors since, and enriches difficulty via host.kv cache", () => {
  const envNoCookie = loadPlugin({ cookie: null });
  assert.deepEqual(plain(envNoCookie.plugin.syncSubmissions({ handle: "Qingyu" }, null)), {
    submissions: [],
    next_cursor: null,
  });
  assert.equal(envNoCookie.requests.length, 0);

  const subPage1 = `
    <table><tbody>
      <tr>
        <td><a href="/submission/5002">#5002</a></td>
        <td><a href="/problem/9569">#9569. Another Problem</a></td>
        <td><a href="/user/profile/Qingyu">Qingyu</a></td>
        <td><a href="/submission/5002" class="uoj-score">100</a></td>
        <td>120ms</td>
        <td>64mb</td>
        <td><a href="/submission/5002">C++20</a></td>
        <td>1.2kb</td>
        <td><time datetime="2026-11-29T20:00:00+08:00">2026-11-29 20:00:00</time></td>
      </tr>
      <tr>
        <td><a href="/submission/5001">#5001</a></td>
        <td><a href="/problem/9568">#9568. Left Shifting 3</a></td>
        <td><a href="/user/profile/Qingyu">Qingyu</a></td>
        <td><a href="/submission/5001">Wrong Answer</a></td>
        <td>80ms</td>
        <td>32mb</td>
        <td><a href="/submission/5001">C++17</a></td>
        <td>0.8kb</td>
        <td><time datetime="2026-11-28T10:00:00+08:00">2026-11-28 10:00:00</time></td>
      </tr>
      <tr>
        <td><a href="/submission/5000">#5000</a></td>
        <td><a href="/problem/2">#2. Old Problem</a></td>
        <td><a href="/user/profile/Qingyu">Qingyu</a></td>
        <td><a href="/submission/5000">Accepted</a></td>
        <td>10ms</td>
        <td>4mb</td>
        <td><a href="/submission/5000">Python3</a></td>
        <td>0.3kb</td>
        <td><time datetime="2025-01-01T00:00:00+08:00">2025-01-01 00:00:00</time></td>
      </tr>
    </tbody></table>
  `;

  const prob9569Html = `
    <html><head><title>Another Problem - Problem - QOJ.ac</title></head><body>
      <h1>#9569. Another Problem</h1>
      <span id="difficulty-badge">Difficulty: <span id="difficulty-show">[show]</span>
        <div id="difficulty-progress"><div class="progress-bar bg-primary" aria-valuenow="5">5</div></div>
      </span>
    </body></html>
  `;

  const env = loadPlugin({
    cookie: "UOJSESSID=abc",
    kv: {
      "qoj_prob:9568": JSON.stringify({ d: 0, t: "Left Shifting 3" }),
    },
    handler(url) {
      if (url.includes("/submissions?submitter=Qingyu&page=1")) {
        return { status: 200, body: subPage1 };
      }
      if (url.endsWith("/problem/9569")) {
        return { status: 200, body: prob9569Html };
      }
      return { status: 200, body: "<table><tbody></tbody></table>" };
    },
  });

  const since = String(Math.floor(Date.parse("2026-01-01T00:00:00+08:00") / 1000));
  const batch = env.plugin.syncSubmissions({ handle: "Qingyu" }, since);
  const list = batch.submissions;
  assert.equal(list.length, 2);
  assert.ok(typeof batch.next_cursor === "string" && batch.next_cursor.length > 0);

  assert.equal(list[0].submission_id, "5002");
  assert.equal(list[0].handle, "Qingyu");
  assert.equal(list[0].problem_key, "QOJ9569");
  assert.equal(list[0].problem_title, "Another Problem");
  assert.equal(list[0].verdict, "AC");
  assert.equal(list[0].language, "C++20");
  assert.equal(list[0].raw_rating, 5);

  assert.equal(list[1].submission_id, "5001");
  assert.equal(list[1].handle, "Qingyu");
  assert.equal(list[1].problem_key, "QOJ9568");
  assert.equal(list[1].verdict, "WA");
  assert.equal(list[1].language, "C++17");
  assert.equal(list[1].raw_rating, 0);

  // 9568 was cached in host.kv, so only /submissions page 1 + /problem/9569 should be fetched
  assert.equal(env.requests.length, 2);
  assert.equal(JSON.parse(env.kvStore.get("qoj_prob:9569")).d, 5);
});

test("fetchContests parses only Current or upcoming contests table and skips Ended contests", () => {
  const html = `
    <h4>Current or upcoming contests</h4>
    <table><tbody>
      <tr>
        <td><a href="/contest/4933">QOJ Beta Easy Round #2</a><sup><a href="/contest/4933/register">register</a></sup></td>
        <td><time datetime="2026-12-04T19:00:00+08:00">2026-12-04 19:00:00</time></td>
        <td>2 hours 30 minutes</td>
        <td>?</td>
      </tr>
      <tr>
        <td><a href="/contest/4932">QOJ Beta Round #6</a><sup><a href="/contest/4932/register">register</a></sup></td>
        <td><time datetime="2026-12-02T18:00:00+08:00">2026-12-02 18:00:00</time></td>
        <td>4 hours</td>
        <td>?</td>
      </tr>
    </tbody></table>
    <h4>Ended contests</h4>
    <table><tbody>
      <tr>
        <td><a href="/contest/100">The 2019 ICPC Asia Shenyang Regional Contest</a></td>
        <td>-</td>
        <td>5 hours</td>
        <td>?</td>
      </tr>
    </tbody></table>
  `;

  const { plugin } = loadPlugin({
    handler() {
      return { status: 200, body: html };
    },
  });
  const contests = plugin.fetchContests();
  assert.equal(contests.length, 2);
  assert.equal(contests[0].contest_id, "qoj-4932");
  assert.equal(contests[0].name, "QOJ Beta Round #6");
  assert.equal(contests[0].duration_sec, 14400);
  assert.equal(contests[0].format, "ICPC");

  assert.equal(contests[1].contest_id, "qoj-4933");
  assert.equal(contests[1].name, "QOJ Beta Easy Round #2");
  assert.equal(contests[1].duration_sec, 9000);
});

test("parseProblemUrl handles problem, contest problem URLs, and QOJ prefix", () => {
  const { plugin } = loadPlugin();
  assert.deepEqual(plain(plugin.parseProblemUrl("https://qoj.ac/problem/9568")), {
    platform: "qoj",
    problem_id: "QOJ9568",
    url: "https://qoj.ac/problem/9568",
  });
  assert.deepEqual(plain(plugin.parseProblemUrl("https://qoj.ac/contest/1817/problem/9568")), {
    platform: "qoj",
    problem_id: "QOJ9568",
    url: "https://qoj.ac/problem/9568",
  });
  assert.deepEqual(plain(plugin.parseProblemUrl("qoj9568")), {
    platform: "qoj",
    problem_id: "QOJ9568",
    url: "https://qoj.ac/problem/9568",
  });
  assert.equal(plugin.parseProblemUrl("https://codeforces.com/problemset/problem/1/A"), null);
  assert.equal(plugin.parseProblemUrl("9568"), null);
});

test("fetchProblem distinguishes D0 vs unlabeled null and handles PDF vs HTML statements", () => {
  const pdfProblemHtml = `
    <html><head><title>Left Shifting 3 - Problem - QOJ.ac</title></head><body>
      <h1>#9568. Left Shifting 3</h1>
      <span id="difficulty-badge">
        Difficulty: <span id="difficulty-show">[show]</span>
        <div id="difficulty-progress"><div class="progress-bar bg-success" aria-valuenow="0">0</div></div>
      </span>
      <article>   </article>
    </body></html>
  `;

  const unlabeledHtmlProblem = `
    <html><head><title>A + B - Problem - QOJ.ac</title></head><body>
      <h1>#2. A + B</h1>
      <span id="difficulty-badge">
        Difficulty: <span id="difficulty-show">[show]</span>
      </span>
      <article>
        <p>Given $a$ and $b$, output $a + b$.</p>
        <h3>Sample Input</h3>
        <pre>1 2</pre>
        <h3>Sample Output</h3>
        <pre>3</pre>
      </article>
    </body></html>
  `;

  const { plugin } = loadPlugin({
    handler(url) {
      if (url.endsWith("/problem/9568")) return { status: 200, body: pdfProblemHtml };
      if (url.endsWith("/problem/2")) return { status: 200, body: unlabeledHtmlProblem };
      return { status: 404, body: "Not Found" };
    },
  });

  const pPdf = plugin.fetchProblem({}, "QOJ9568");
  assert.equal(pPdf.problem_id, "QOJ9568");
  assert.equal(pPdf.title, "Left Shifting 3");
  assert.equal(pPdf.raw_rating, 0);
  assert.equal(pPdf.statement_md, null);
  assert.deepEqual(plain(pPdf.samples), []);

  const pHtml = plugin.fetchProblem({}, "2");
  assert.equal(pHtml.problem_id, "QOJ2");
  assert.equal(pHtml.title, "A + B");
  assert.equal(pHtml.raw_rating, null);
  assert.match(pHtml.statement_md, /Given \$a\$ and \$b\$/);
  assert.deepEqual(plain(pHtml.samples), [{ input: "1 2", output: "3" }]);

  assert.equal(plugin.fetchProblem({}, "99999999"), null);
});

test("manifest.toml web_login checks /logout and extracts handle only from navbar dropdown", () => {
  const raw = fs.readFileSync(path.join(__dirname, "manifest.toml"), "utf8");
  const checkMatch = raw.match(/^check_js\s*=\s*"((?:[^"\\]|\\.)*)"/m);
  const extractMatch = raw.match(/^extract_handle_js\s*=\s*"((?:[^"\\]|\\.)*)"/m);
  assert.ok(checkMatch, "check_js must be declared");
  assert.ok(extractMatch, "extract_handle_js must be declared");

  const checkJs = JSON.parse(`"${checkMatch[1]}"`);
  const extractJs = JSON.parse(`"${extractMatch[1]}"`);
  assert.match(checkJs, /\/logout/);
  assert.match(extractJs, /\.dropdown-menu/);

  // Simulate QOJ homepage where navbar dropdown has full URL https://qoj.ac/user/profile/Yuina2008
  // while body announcements have relative /user/profile/Qingyu.
  const makeEnv = ({ loggedIn, navHref, navText }) => ({
    location: { pathname: "/" },
    document: {
      querySelector(sel) {
        if (sel.includes("/logout")) {
          return loggedIn ? { getAttribute: () => "https://qoj.ac/logout?_token=xyz" } : null;
        }
        if (sel.includes(".dropdown-menu") && navHref) {
          return { getAttribute: () => navHref };
        }
        if (sel.includes(".uoj-username") && navText) {
          return { textContent: navText };
        }
        return null;
      },
    },
  });

  // Logged out on homepage (even if body has user links) -> check_js must be false
  assert.equal(
    vm.runInNewContext(checkJs, makeEnv({ loggedIn: false, navHref: null, navText: null })),
    false
  );

  // Logged in with absolute URL in navbar dropdown -> extracts Yuina2008, not body links
  const loggedInEnv = makeEnv({
    loggedIn: true,
    navHref: "https://qoj.ac/user/profile/Yuina2008",
    navText: "Yuina2008",
  });
  assert.equal(vm.runInNewContext(checkJs, loggedInEnv), true);
  assert.equal(vm.runInNewContext(extractJs, loggedInEnv), "Yuina2008");

  // Fallback to .nav-item.dropdown .uoj-username when href is absent
  const fallbackEnv = makeEnv({
    loggedIn: true,
    navHref: null,
    navText: "Yuina2008",
  });
  assert.equal(vm.runInNewContext(extractJs, fallbackEnv), "Yuina2008");
});

test("syncSubmissions skips rows whose submitter does not match requested handle", () => {
  const mixedPage = `
    <table><tbody>
      <tr>
        <td><a href="/submission/9003">#9003</a></td>
        <td><a href="/problem/7060">#7060. Paper Grading</a></td>
        <td><a href="https://qoj.ac/user/profile/Qingyu">Qingyu</a></td>
        <td><a href="/submission/9003" class="uoj-score">100</a></td>
        <td>10ms</td><td>4mb</td><td>C++20</td><td>1kb</td>
        <td><time datetime="2026-12-02T05:46:00+08:00">2026-12-02 05:46:00</time></td>
      </tr>
      <tr>
        <td><a href="/submission/9002">#9002</a></td>
        <td><a href="/problem/16921">#16921. Railway Construction</a></td>
        <td><span class="uoj-username">AnotherUser</span></td>
        <td><a href="/submission/9002" class="uoj-score">100</a></td>
        <td>10ms</td><td>4mb</td><td>C++20</td><td>1kb</td>
        <td><time datetime="2026-12-02T05:29:00+08:00">2026-12-02 05:29:00</time></td>
      </tr>
      <tr>
        <td><a href="/submission/9001">#9001</a></td>
        <td><a href="/problem/1">#1. A + B</a></td>
        <td><a href="/user/profile/yuina2008">yuina2008</a></td>
        <td><a href="/submission/9001" class="uoj-score">100</a></td>
        <td>10ms</td><td>4mb</td><td>C++20</td><td>1kb</td>
        <td><time datetime="2026-12-02T06:00:00+08:00">2026-12-02 06:00:00</time></td>
      </tr>
    </tbody></table>
  `;

  const env = loadPlugin({
    cookie: "UOJSESSID=abc",
    kv: { "qoj_prob:1": JSON.stringify({ d: 0, t: "A + B" }) },
    handler(url) {
      if (url.includes("/submissions?submitter=Yuina2008&page=1")) {
        return { status: 200, body: mixedPage };
      }
      return { status: 200, body: "<table><tbody></tbody></table>" };
    },
  });

  const batch = env.plugin.syncSubmissions({ handle: "Yuina2008" }, null);
  assert.equal(batch.submissions.length, 1);
  assert.equal(batch.submissions[0].submission_id, "9001");
  assert.equal(batch.submissions[0].problem_key, "QOJ1");
});
