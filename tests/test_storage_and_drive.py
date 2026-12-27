"""Google Drive storage rename approval flow & modal/UI symbol integrity tests."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import unittest
from collections import Counter

from tests.helpers import ROOT, read_frontend_css, read_frontend_js


class TestStorageAndDrive(unittest.TestCase):
    def test_gdrive_tanuki_rename_approval_flow(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "storage.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{
  DRIVE_FOLDER_NAME,
  DRIVE_DATA_FILENAME,
  LEGACY_DRIVE_FOLDER_NAME,
  LEGACY_DRIVE_DATA_FILENAME,
  GoogleDriveStore,
}} from {json.dumps(mod_uri)};

assert.equal(DRIVE_FOLDER_NAME, "Tanuki");
assert.equal(DRIVE_DATA_FILENAME, "tanuki-wardrobe.json");
assert.equal(LEGACY_DRIVE_FOLDER_NAME, "Atelier Wardrobe");
assert.equal(LEGACY_DRIVE_DATA_FILENAME, "atelier-wardrobe.json");

function makeMockFetch(filesState) {{
  const calls = [];
  const fn = async (url, init = {{}}) => {{
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(url);
    calls.push({{ method, pathname: u.pathname, search: u.search, body: init.body || "" }});

    if (method === "GET" && u.pathname === "/drive/v3/files") {{
      const q = decodeURIComponent(u.searchParams.get("q") || "");
      const nameMatch = q.match(/name='([^']+)'/);
      const parentMatch = q.match(/'([^']+)' in parents/);
      const targetName = nameMatch ? nameMatch[1] : "";
      const parentId = parentMatch ? parentMatch[1] : null;
      const isFolder = q.includes("application/vnd.google-apps.folder");
      const matches = filesState.filter((f) => {{
        if (f.name !== targetName) return false;
        if (isFolder) return f.mimeType === "application/vnd.google-apps.folder";
        if (f.mimeType === "application/vnd.google-apps.folder") return false;
        return parentId ? f.parentId === parentId : true;
      }});
      return new Response(JSON.stringify({{ files: matches }}), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "POST" && u.pathname === "/drive/v3/files") {{
      const meta = JSON.parse(init.body);
      const created = {{ id: "new-folder-1", name: meta.name, mimeType: meta.mimeType }};
      filesState.push(created);
      return new Response(JSON.stringify(created), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "POST" && u.pathname === "/upload/drive/v3/files") {{
      const m = String(init.body).match(/"name":"([^"]+)"/);
      const pm = String(init.body).match(/"parents":\\["([^"]+)"\\]/);
      const created = {{ id: "new-file-1", name: m ? m[1] : "", mimeType: "application/json", parentId: pm ? pm[1] : null }};
      filesState.push(created);
      return new Response(JSON.stringify(created), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "PATCH" && u.pathname.startsWith("/upload/drive/v3/files/")) {{
      const id = u.pathname.split("/").pop();
      const m = String(init.body).match(/"name":"([^"]+)"/);
      const hit = filesState.find((f) => f.id === id);
      assert.ok(hit, `Missing file id ${{id}}`);
      if (m) hit.name = m[1];
      return new Response(JSON.stringify(hit), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    if (method === "PATCH" && u.pathname.startsWith("/drive/v3/files/")) {{
      const id = u.pathname.split("/").pop();
      const meta = JSON.parse(init.body);
      const hit = filesState.find((f) => f.id === id);
      assert.ok(hit, `Missing id ${{id}}`);
      hit.name = meta.name;
      return new Response(JSON.stringify(hit), {{ status: 200, headers: {{ "Content-Type": "application/json" }} }});
    }}

    throw new Error(`Unexpected fetch: ${{method}} ${{url}}`);
  }};
  return {{ fn, calls }};
}}

const realFetch = globalThis.fetch;
try {{
  // 1. Brand-new Drive user -> Tanuki/tanuki-wardrobe.json immediately
  const newState = [];
  const m1 = makeMockFetch(newState);
  globalThis.fetch = m1.fn;
  const sNew = new GoogleDriveStore("client-id");
  sNew.accessToken = "tok";
  await sNew._ensureFolderAndFile();
  assert.equal(sNew.hasLegacyNames, false);
  assert.equal(sNew.getStorageDisplayPath(), "Tanuki/tanuki-wardrobe.json");
  assert.equal(newState[0].name, "Tanuki");
  await sNew.saveAll({{ items: [], outfits: [], calendar_logs: [], settings: null }});
  assert.equal(newState[1].name, "tanuki-wardrobe.json");

  // 2. Legacy Atelier Wardrobe/atelier-wardrobe.json -> no silent rename; approved rename updates both
  const legacyState = [
    {{ id: "old-folder", name: "Atelier Wardrobe", mimeType: "application/vnd.google-apps.folder" }},
    {{ id: "old-file", name: "atelier-wardrobe.json", mimeType: "application/json", parentId: "old-folder" }},
  ];
  const m2 = makeMockFetch(legacyState);
  globalThis.fetch = m2.fn;
  const sLegacy = new GoogleDriveStore("client-id");
  sLegacy.accessToken = "tok";
  await sLegacy._ensureFolderAndFile();
  assert.equal(m2.calls.filter((c) => c.method === "PATCH").length, 0);
  assert.equal(sLegacy.hasLegacyNames, true);
  assert.equal(sLegacy.getStorageDisplayPath(), "Atelier Wardrobe/atelier-wardrobe.json");
  await sLegacy.saveAll({{ items: [], outfits: [], calendar_logs: [], settings: null }});
  assert.equal(legacyState[0].name, "Atelier Wardrobe");
  assert.equal(legacyState[1].name, "atelier-wardrobe.json");
  m2.calls.length = 0;
  const rBoth = await sLegacy.renameLegacyToTanuki();
  assert.deepEqual(rBoth, {{ folderName: "Tanuki", fileName: "tanuki-wardrobe.json", renamedFolder: true, renamedFile: true }});
  assert.equal(m2.calls.filter((c) => c.method === "PATCH" && c.pathname.startsWith("/drive/v3/files/")).length, 2);
  assert.equal(sLegacy.hasLegacyNames, false);

  // 3. Mixed: Tanuki folder + legacy atelier-wardrobe.json -> 1 PATCH renames JSON only
  const mix1 = [
    {{ id: "t-folder", name: "Tanuki", mimeType: "application/vnd.google-apps.folder" }},
    {{ id: "old-json", name: "atelier-wardrobe.json", mimeType: "application/json", parentId: "t-folder" }},
  ];
  const m3 = makeMockFetch(mix1);
  globalThis.fetch = m3.fn;
  const sMix1 = new GoogleDriveStore("client-id");
  sMix1.accessToken = "tok";
  await sMix1._ensureFolderAndFile();
  assert.equal(sMix1.hasLegacyNames, true);
  assert.equal(sMix1.getStorageDisplayPath(), "Tanuki/atelier-wardrobe.json");
  const rJson = await sMix1.renameLegacyToTanuki();
  assert.deepEqual(rJson, {{ folderName: "Tanuki", fileName: "tanuki-wardrobe.json", renamedFolder: false, renamedFile: true }});
  assert.equal(m3.calls.filter((c) => c.method === "PATCH").length, 1);
  assert.equal(sMix1.hasLegacyNames, false);

  // 4. Mixed: Atelier Wardrobe folder + tanuki-wardrobe.json -> 1 PATCH renames folder only
  const mix2 = [
    {{ id: "old-f", name: "Atelier Wardrobe", mimeType: "application/vnd.google-apps.folder" }},
    {{ id: "new-json", name: "tanuki-wardrobe.json", mimeType: "application/json", parentId: "old-f" }},
  ];
  const m4 = makeMockFetch(mix2);
  globalThis.fetch = m4.fn;
  const sMix2 = new GoogleDriveStore("client-id");
  sMix2.accessToken = "tok";
  await sMix2._ensureFolderAndFile();
  assert.equal(sMix2.hasLegacyNames, true);
  assert.equal(sMix2.getStorageDisplayPath(), "Atelier Wardrobe/tanuki-wardrobe.json");
  const rDir = await sMix2.renameLegacyToTanuki();
  assert.deepEqual(rDir, {{ folderName: "Tanuki", fileName: "tanuki-wardrobe.json", renamedFolder: true, renamedFile: false }});
  assert.equal(m4.calls.filter((c) => c.method === "PATCH").length, 1);
  assert.equal(sMix2.hasLegacyNames, false);

  // 5. Empty Tanuki folder + populated Atelier Wardrobe -> selects populated legacy folder (never hides data)
  const emptyAndLegacy = [
    {{ id: "empty-t", name: "Tanuki", mimeType: "application/vnd.google-apps.folder" }},
    {{ id: "full-old", name: "Atelier Wardrobe", mimeType: "application/vnd.google-apps.folder" }},
    {{ id: "old-data", name: "atelier-wardrobe.json", mimeType: "application/json", parentId: "full-old" }},
  ];
  const m5 = makeMockFetch(emptyAndLegacy);
  globalThis.fetch = m5.fn;
  const sEmp = new GoogleDriveStore("client-id");
  sEmp.accessToken = "tok";
  await sEmp._ensureFolderAndFile();
  assert.equal(sEmp.folderId, "full-old");
  assert.equal(sEmp.fileId, "old-data");
  assert.equal(sEmp.hasLegacyNames, true);

  // 6. Already migrated Tanuki/tanuki-wardrobe.json -> hasLegacyNames stays false (button hidden)
  const migrated = [
    {{ id: "done-f", name: "Tanuki", mimeType: "application/vnd.google-apps.folder" }},
    {{ id: "done-j", name: "tanuki-wardrobe.json", mimeType: "application/json", parentId: "done-f" }},
  ];
  const m6 = makeMockFetch(migrated);
  globalThis.fetch = m6.fn;
  const sDone = new GoogleDriveStore("client-id");
  sDone.accessToken = "tok";
  await sDone._ensureFolderAndFile();
  assert.equal(sDone.hasLegacyNames, false);
  assert.equal(sDone.getStorageDisplayPath(), "Tanuki/tanuki-wardrobe.json");
}} finally {{
  globalThis.fetch = realFetch;
}}

console.log("GDRIVE_TANUKI_RENAME_ALL_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            msg=f"gdrive rename approval test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}",
        )
        self.assertIn("GDRIVE_TANUKI_RENAME_ALL_OK", proc.stdout)

        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        for required_attr in (
            'id="drive-rename-modal"',
            'id="drive-rename-current-path"',
            'id="drive-rename-target-path"',
            'id="drive-rename-confirm-btn"',
            'id="drive-rename-keep-btn"',
            'id="rename-gdrive-to-tanuki-btn"',
        ):
            self.assertIn(required_attr, html)

    def test_modal_and_ui_symbol_integrity(self) -> None:
        app_js = read_frontend_js()
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")

        self.assertIn("function openModal(", app_js)
        self.assertIn("function closeModal(", app_js)

        # Ensure every *Modal* function invoked in modular frontend JS is defined
        modal_defs = set(
            re.findall(r"(?:function|const|let|var)\s+([a-zA-Z0-9_$]*[Mm]odal[a-zA-Z0-9_$]*)\b", app_js)
        )
        modal_calls = set(re.findall(r"\b([a-zA-Z0-9_$]*[Mm]odal[a-zA-Z0-9_$]*)\s*\(", app_js))
        missing = sorted(modal_calls - modal_defs)
        self.assertEqual(missing, [], msg=f"Undefined modal helper calls in frontend JS: {missing}")

        # Strip comments/scripts/styles before checking HTML IDs
        stripped_html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
        stripped_html = re.sub(r"<script\b[^>]*>.*?</script>", "", stripped_html, flags=re.S | re.I)
        stripped_html = re.sub(r"<style\b[^>]*>.*?</style>", "", stripped_html, flags=re.S | re.I)
        html_ids = re.findall(r'\bid="([^"]+)"', stripped_html)
        dupes = [k for k, v in Counter(html_ids).items() if v > 1]
        self.assertEqual(dupes, [], msg=f"Duplicate HTML IDs in static/index.html: {dupes}")

        id_set = set(html_ids)
        for modal_id in re.findall(r'(?:openModal|closeModal)\("([^"]+)"\)', app_js):
            self.assertIn(modal_id, id_set, msg=f"Modal ID referenced in frontend JS missing from index.html: {modal_id}")

        # Ensure global uncaught runtime / promise error handlers surface error toasts
        self.assertIn('window.addEventListener("error"', app_js)
        self.assertIn('window.addEventListener("unhandledrejection"', app_js)
        self.assertIn("showGlobalErrorToast(", app_js)

    def test_admin_system_health_and_error_log_hooks(self) -> None:
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        app_js = read_frontend_js()
        for attr in (
            'id="settings-tab-system"',
            'id="settings-panel-system"',
            'id="system-health-grid"',
            'id="system-health-refresh-btn"',
            'id="system-error-log-list"',
            'id="system-errors-filter"',
            'id="system-errors-copy-btn"',
            'id="system-errors-test-btn"',
            'id="system-errors-clear-btn"',
        ):
            self.assertIn(attr, html)
        # Tab and panel must start hidden (admin-only until isAdminOrDeveloper() confirms access)
        self.assertIn('id="settings-tab-system" class="settings-subtab hidden"', html)
        self.assertIn('id="settings-panel-system" class="settings-panel hidden"', html)
        # Verify JS gating & ring buffer wiring
        self.assertIn("MAX_SESSION_ERRORS = 50", app_js)
        self.assertIn("function recordSessionError(", app_js)
        self.assertIn("function runSystemHealthCheck(", app_js)
        self.assertIn('$("#settings-tab-system")?.classList.toggle("hidden", !isDev);', app_js)
        self.assertIn('const allowSystem = isAdminOrDeveloper();', app_js)

    def test_gdrive_transient_retry_serialization_and_delete_sync(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "storage.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ GoogleDriveStore }} from {json.dumps(mod_uri)};

function makeStore() {{
  const store = new GoogleDriveStore("client-id", {{ retryDelays: [1, 1, 1] }});
  store.accessToken = "tok";
  store.folderId = "folder-1";
  store.fileId = "file-1";
  store.fileName = "tanuki-wardrobe.json";
  store.folderName = "Tanuki";
  return store;
}}

function extractPayload(body) {{
  const parts = String(body || "").split("\\r\\n\\r\\n");
  assert.ok(parts.length >= 3, `Expected multipart body with >= 3 sections, got ${{parts.length}}`);
  return JSON.parse(parts[2].split("\\r\\n--")[0]);
}}

const realFetch = globalThis.fetch;
try {{
  // Case A: 503 twice then 200 on attempt 3
  {{
    let attempts = 0;
    globalThis.fetch = async () => {{
      attempts += 1;
      if (attempts <= 2) {{
        return new Response(JSON.stringify({{ error: {{ message: "Transient failure." }} }}), {{
          status: 503,
          headers: {{ "Content-Type": "application/json" }},
        }});
      }}
      return new Response(JSON.stringify({{ id: "file-1", name: "tanuki-wardrobe.json" }}), {{
        status: 200,
        headers: {{ "Content-Type": "application/json" }},
      }});
    }};
    const storeA = makeStore();
    await storeA.saveAll({{ items: [{{ id: "a" }}], outfits: [], calendar_logs: [], settings: null }});
    assert.equal(attempts, 3);
  }}

  // Case B: 429 once then 200 on attempt 2
  {{
    let attempts = 0;
    globalThis.fetch = async () => {{
      attempts += 1;
      if (attempts === 1) {{
        return new Response(JSON.stringify({{ error: {{ message: "Rate Limit Exceeded" }} }}), {{
          status: 429,
          headers: {{ "Content-Type": "application/json" }},
        }});
      }}
      return new Response(JSON.stringify({{ id: "file-1", name: "tanuki-wardrobe.json" }}), {{
        status: 200,
        headers: {{ "Content-Type": "application/json" }},
      }});
    }};
    const storeB = makeStore();
    await storeB.saveAll({{ items: [{{ id: "b" }}], outfits: [], calendar_logs: [], settings: null }});
    assert.equal(attempts, 2);
  }}

  // Case C: 401 rejects immediately without retry and clears accessToken
  {{
    let attempts = 0;
    globalThis.fetch = async () => {{
      attempts += 1;
      return new Response(JSON.stringify({{ error: {{ message: "Invalid Credentials" }} }}), {{
        status: 401,
        headers: {{ "Content-Type": "application/json" }},
      }});
    }};
    const storeC = makeStore();
    await assert.rejects(() =>
      storeC.saveAll({{ items: [{{ id: "c" }}], outfits: [], calendar_logs: [], settings: null }})
    );
    assert.equal(attempts, 1);
    assert.equal(storeC.accessToken, null);
  }}

  // Case D: Concurrent serialization & delete sync
  {{
    let inFlight = 0;
    let maxInFlight = 0;
    let callIndex = 0;
    let lastSavedItems = null;
    globalThis.fetch = async (_url, init = {{}}) => {{
      callIndex += 1;
      const thisCall = callIndex;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {{
        if (thisCall === 1) {{
          await new Promise((resolve) => setTimeout(resolve, 25));
        }}
        const payload = extractPayload(init.body);
        lastSavedItems = payload.items;
        return new Response(JSON.stringify({{ id: "file-1", name: "tanuki-wardrobe.json" }}), {{
          status: 200,
          headers: {{ "Content-Type": "application/json" }},
        }});
      }} finally {{
        inFlight -= 1;
      }}
    }};
    const storeD = makeStore();
    await Promise.all([
      storeD.saveAll({{ items: [{{ id: "1" }}, {{ id: "2" }}], outfits: [], calendar_logs: [], settings: null }}),
      storeD.saveAll({{ items: [{{ id: "2" }}], outfits: [], calendar_logs: [], settings: null }}),
    ]);
    assert.equal(maxInFlight, 1);
    assert.deepEqual(lastSavedItems.map((i) => i.id), ["2"]);
  }}
}} finally {{
  globalThis.fetch = realFetch;
}}

console.log("GDRIVE_RETRY_SERIAL_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            msg=f"gdrive retry/serialization test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}",
        )
        self.assertIn("GDRIVE_RETRY_SERIAL_OK", proc.stdout)

    def test_blocking_save_overlay_and_wardrobe_color_filter_hooks(self) -> None:
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        app_js = read_frontend_js()
        wardrobe_js = (ROOT / "static" / "js" / "wardrobe_view.js").read_text(encoding="utf-8")

        for required_html in (
            'id="blocking-save-overlay"',
            'id="blocking-save-title"',
            'id="blocking-save-status"',
            'id="blocking-save-bar-fill"',
            'id="wardrobe-color-filters"',
            'id="clear-color-filters-btn"',
            'Confirm &amp; Add All to Wardrobe',
            'id="scan-queue-footer"',
            'id="save-all-queue-bottom-btn"',
            'id="clear-queue-bottom-btn"',
        ):
            self.assertIn(required_html, html)

        for required_js in (
            "async function saveAllQueueItems(",
            "async function persistItemsBatch(",
            "function showBlockingSaveOverlay(",
            "function hideBlockingSaveOverlay(",
            "function refreshColorFilterChips(",
            "isSavingQueue:",
            "colorFilters:",
            "if (state.blockingSaveActive) return;",
            "#save-all-queue-bottom-btn",
            "#clear-queue-bottom-btn",
        ):
            self.assertIn(required_js, app_js)

        start_idx = wardrobe_js.find("function renderWardrobe()")
        self.assertNotEqual(start_idx, -1, msg="function renderWardrobe() not found in static/js/wardrobe_view.js")
        end_idx = wardrobe_js.find("const top20RankCount", start_idx)
        self.assertNotEqual(end_idx, -1, msg="const top20RankCount not found after renderWardrobe() in wardrobe_view.js")
        render_slice = wardrobe_js[start_idx:end_idx]
        self.assertNotIn("Palette:", render_slice)
        self.assertNotIn("palette-dots", render_slice)

    def test_mobile_pdp_padding_and_responsive_layout_guards(self) -> None:
        css = read_frontend_css()

        # Prevent regression of the (0,2,0) specificity wipeout that zeroed out #item-modal horizontal padding
        self.assertIsNone(
            re.search(r"\.pdp-modal-sheet\s+\.modal-body\s*\{\s*padding:\s*0\s*;?\s*\}", css),
            msg=".pdp-modal-sheet .modal-body must not reset padding to 0 and override .edit-item-layout",
        )
        self.assertIn(".pdp-modal-sheet .modal-body.edit-item-layout", css)
        self.assertIn("grid-template-columns: minmax(0, 1fr);", css)
        self.assertIn("safe-area-inset-left", css)
        self.assertIn("safe-area-inset-right", css)
        self.assertIn("safe-area-inset-bottom", css)
        self.assertIn("100dvh", css)
        self.assertIn("92dvh", css)
        self.assertIn("font-size: max(16px, 1rem);", css)
        for css_file in sorted((ROOT / "static" / "css").glob("*.css")):
            text = css_file.read_text(encoding="utf-8")
            self.assertEqual(
                text.count("{"),
                text.count("}"),
                msg=f"Unbalanced braces in {css_file.relative_to(ROOT)}",
            )
            non_none = [
                m.group(0).strip()
                for m in re.finditer(r"box-shadow\s*:[^;}\n]+", text)
                if "none" not in m.group(0).lower()
            ]
            self.assertEqual(
                non_none,
                [],
                msg=f"Unexpected non-none box-shadow rules in {css_file.relative_to(ROOT)}: {non_none}",
            )

    def test_gdrive_upload_progress_and_blocking_pct_hooks(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        mod_uri = (ROOT / "static" / "storage.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{ GoogleDriveStore }} from {json.dumps(mod_uri)};

const realXHR = globalThis.XMLHttpRequest;
let callCount = 0;

class MockXHR {{
  constructor() {{
    this.headers = {{}};
    this.listeners = {{}};
    this.uploadListeners = {{}};
    this.upload = {{
      addEventListener: (ev, cb) => {{
        (this.uploadListeners[ev] ||= []).push(cb);
      }},
    }};
    this.status = 0;
    this.responseText = "";
  }}
  open(method, url) {{
    this.method = method;
    this.url = url;
  }}
  setRequestHeader(k, v) {{
    this.headers[k] = v;
  }}
  addEventListener(ev, cb) {{
    (this.listeners[ev] ||= []).push(cb);
  }}
  emitUpload(ev, data) {{
    for (const cb of this.uploadListeners[ev] || []) cb(data);
  }}
  emit(ev) {{
    for (const cb of this.listeners[ev] || []) cb();
  }}
  send(body) {{
    callCount += 1;
    const attempt = callCount;
    setTimeout(() => {{
      const total = body.length;
      this.emitUpload("progress", {{ lengthComputable: true, loaded: Math.round(total * 0.25), total }});
      this.emitUpload("progress", {{ lengthComputable: true, loaded: Math.round(total * 0.6), total }});
      this.emitUpload("progress", {{ lengthComputable: true, loaded: total, total }});
      this.emitUpload("load");
      if (attempt === 1) {{
        this.status = 503;
        this.responseText = JSON.stringify({{ error: {{ message: "Transient failure." }} }});
      }} else {{
        this.status = 200;
        this.responseText = JSON.stringify({{ id: "file-1", name: "tanuki-wardrobe.json" }});
      }}
      this.emit("load");
    }}, 5);
  }}
}}

globalThis.XMLHttpRequest = MockXHR;
try {{
  const events = [];
  const store = new GoogleDriveStore("client-id", {{ retryDelays: [1, 1] }});
  store.accessToken = "tok";
  store.folderId = "folder-1";
  store.fileId = "file-1";
  store.fileName = "tanuki-wardrobe.json";
  store.folderName = "Tanuki";
  await store.saveAll(
    {{ items: [{{ id: "p1" }}, {{ id: "p2" }}], outfits: [], calendar_logs: [], settings: null }},
    {{ onProgress: (ev) => events.push(ev) }}
  );
  assert.equal(callCount, 2);
  assert.ok(events.some((e) => e.phase === "uploading" && e.percent === 25));
  assert.ok(events.some((e) => e.phase === "uploading" && e.percent === 60));
  assert.ok(events.some((e) => e.phase === "retrying" && e.attempt === 1));
  assert.ok(events.some((e) => e.phase === "confirming" && e.percent === 100));
  console.log("GDRIVE_XHR_PROGRESS_OK");
}} finally {{
  globalThis.XMLHttpRequest = realXHR;
}}
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=f"STDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("GDRIVE_XHR_PROGRESS_OK", proc.stdout)

        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="blocking-save-pct"', html)

        app_js = read_frontend_js()
        for token in (
            "function createDriveProgressReporter(",
            "onUploadProgress:",
            "onLocalProgress:",
            "confirming: true",
        ):
            self.assertIn(token, app_js)
        self.assertNotIn("progress: 78,", app_js)

    def test_stats_single_page_layout_and_style_lean_color_parity(self) -> None:
        stats_js = (ROOT / "static" / "js" / "stats_view.js").read_text(encoding="utf-8")
        css = read_frontend_css()

        start_idx = stats_js.find("function renderStats()")
        self.assertNotEqual(start_idx, -1, msg="function renderStats() not found in static/js/stats_view.js")
        end_idx = stats_js.find("function renderStatsHabitsHtml(", start_idx)
        self.assertNotEqual(end_idx, -1, msg="function renderStatsHabitsHtml() not found after renderStats()")
        stats_slice = stats_js[start_idx:end_idx]

        # Zero minimized/collapsible sections inside Stats
        self.assertNotIn("<details", stats_slice)
        self.assertNotIn("stats-more-details", stats_slice)

        # New clean single-page structure & matched legend/bar hooks
        for token in (
            "stats-activity-strip",
            "stats-lean-dot",
            "activeLeanSegments",
            "stats-capsule-legend",
            "stats-brand-list",
            "audit-badge",
            "data-stat-jump-cat",
            "data-stat-jump-subcat",
            "data-stat-jump-season",
            "data-stat-jump-brand",
            "data-stat-open-item",
            "data-stat-log-favorite-key",
        ):
            self.assertIn(token, stats_slice)

        # Unified Style Lean tokens across both Light & Dark themes
        for token in (
            "--lean-casual:",
            "--lean-semi:",
            "--lean-formal:",
        ):
            self.assertIn(token, css)

        self.assertIn(
            ".stats-lean-seg.is-casual,\n.stats-lean-dot.is-casual {\n  background: var(--lean-casual);\n}",
            css.replace("\r\n", "\n"),
        )
        self.assertIsNone(
            re.search(r"\.stats-lean-seg\.is-casual\s*\{\s*background:\s*var\(--ink\)", css),
            msg=".stats-lean-seg.is-casual must not use black var(--ink) while legend dot is green",
        )
        self.assertNotIn(".stats-more-details", css)

    def test_admin_no_quotas_card_rendering_guard(self) -> None:
        quota_js = (ROOT / "static" / "js" / "api_and_quota.js").read_text(encoding="utf-8")
        start_idx = quota_js.find("if (unlimited) {")
        self.assertNotEqual(start_idx, -1, msg="if (unlimited) block not found in static/js/api_and_quota.js")
        end_idx = quota_js.find("} else if (effectiveTier === 2)", start_idx)
        self.assertNotEqual(end_idx, -1, msg="effectiveTier === 2 branch not found after unlimited block")
        admin_slice = quota_js[start_idx:end_idx]

        self.assertIn("Admin Account — No Quotas", admin_slice)
        self.assertIn("No weekly limits", admin_slice)
        self.assertNotIn("Weekly AI Scans", admin_slice)
        self.assertNotIn("resetText", admin_slice)

    def test_modular_architecture_and_function_documentation(self) -> None:
        import ast

        # 1. Entry points and compatibility facades stay slim
        slim_limits = {
            ROOT / "static" / "app.js": 200,
            ROOT / "static" / "styles.css": 40,
            ROOT / "app" / "ai_stylist.py": 220,
            ROOT / "server.py": 220,
            ROOT / "functions" / "_lib" / "ai_stylist.js": 120,
            ROOT / "functions" / "api" / "[[path]].js": 120,
        }
        for path, max_lines in slim_limits.items():
            line_count = len(path.read_text(encoding="utf-8").splitlines())
            self.assertLessEqual(
                line_count,
                max_lines,
                msg=f"{path.relative_to(ROOT)} has {line_count} lines (expected <= {max_lines})",
            )

        # 2. index.html loads all ordered CSS modules 01..10 in exact cascade order
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        css_files = sorted((ROOT / "static" / "css").glob("*.css"))
        self.assertEqual(len(css_files), 10)
        linked = re.findall(r'<link\s+rel="stylesheet"\s+href="css/([^"]+)"\s*/?>', html)
        self.assertEqual(linked, [p.name for p in css_files])

        # 3. Every JS module under static/ and functions/ has valid syntax, JSDoc, and zero Node builtins in functions/
        node_bin = shutil.which("node")
        js_modules = [
            ROOT / "static" / "app.js",
            *sorted((ROOT / "static" / "js").glob("*.js")),
            ROOT / "functions" / "_lib" / "ai_stylist.js",
            ROOT / "functions" / "api" / "[[path]].js",
            *sorted((ROOT / "functions" / "_lib" / "stylist").glob("*.js")),
            ROOT / "functions" / "_lib" / "api_helpers.js",
            ROOT / "functions" / "_lib" / "api_get_routes.js",
            ROOT / "functions" / "_lib" / "api_post_routes.js",
        ]
        for js_path in js_modules:
            text = js_path.read_text(encoding="utf-8")
            self.assertIn("/**", text, msg=f"Missing JSDoc comments in {js_path.relative_to(ROOT)}")
            if node_bin:
                proc = subprocess.run([node_bin, "--check", str(js_path)], capture_output=True, text=True, check=False)
                self.assertEqual(proc.returncode, 0, msg=f"node --check failed for {js_path}: {proc.stderr}")

        for cf_path in sorted((ROOT / "functions").rglob("*.js")):
            text = cf_path.read_text(encoding="utf-8")
            self.assertIsNone(
                re.search(r'from\s+["\']node:|require\s*\(|process\.env|\bBuffer\.', text),
                msg=f"Node.js builtin detected in Cloudflare function {cf_path.relative_to(ROOT)}",
            )

        # 4. Verify zero missing cross-module imports (including spread calls `...fn()` and `...CONST`)
        for js_dir, sibling_root in (
            (ROOT / "static" / "js", ROOT / "static"),
            (ROOT / "functions" / "_lib" / "stylist", ROOT / "functions" / "_lib"),
        ):
            exported_map: dict[str, list[str]] = {}
            file_exports: dict[str, set[str]] = {}
            dir_files = sorted(js_dir.glob("*.js"))
            for p in dir_files:
                txt = p.read_text(encoding="utf-8")
                ex = set(re.findall(r"^\s*export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)", txt, re.M))
                for m in re.finditer(r"^\s*export\s*\{([^}]+)\}", txt, re.M):
                    for part in m.group(1).split(","):
                        part = part.strip()
                        if part:
                            ex.add(part.split(" as ")[-1].strip())
                file_exports[p.name] = ex
                for name in ex:
                    exported_map.setdefault(name, []).append(p.name)
            for p in sorted(sibling_root.glob("*.js")):
                if p.name in ("app.js", "ai_stylist.js"):
                    continue
                txt = p.read_text(encoding="utf-8")
                for name in re.findall(r"^\s*export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)", txt, re.M):
                    exported_map.setdefault(name, []).append(p.name)
            missing_imports: list[str] = []
            for p in dir_files:
                txt = p.read_text(encoding="utf-8")
                imported: set[str] = set()
                for m in re.finditer(r"import\s*\{([^}]+)\}\s*from\s*[\"'][^\"']+[\"']", txt, re.S):
                    for part in m.group(1).split(","):
                        part = part.strip()
                        if part:
                            imported.add(part.split(" as ")[-1].strip())
                for m in re.finditer(r"import\s+([A-Za-z0-9_$]+)\s+from\s*[\"'][^\"']+[\"']", txt):
                    imported.add(m.group(1))
                local_defs = set(file_exports[p.name])
                local_defs.update(re.findall(r"\b(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)", txt))
                clean = re.sub(r"/\*[\s\S]*?\*/", " ", txt)
                clean = re.sub(r"//[^\n]*", " ", clean)
                clean = re.sub(r'"(?:\\.|[^"\\])*"', '""', clean)
                clean = re.sub(r"'(?:\\.|[^'\\])*'", "''", clean)
                for m in re.finditer(r"(?:(?<!\.)|(?<=\.\.\.))(?<![\w$])([A-Za-z_$][A-Za-z0-9_$]*)\s*\(", clean):
                    fn = m.group(1)
                    if fn in exported_map and fn not in imported and fn not in local_defs:
                        before = clean[max(0, m.start() - 12) : m.start()]
                        if not re.search(r"function\s*\*?\s*$", before):
                            missing_imports.append(f"{p.relative_to(ROOT)}: {fn}()")
                for m in re.finditer(r"\.\.\.([A-Za-z_$][A-Za-z0-9_$]*)\b", clean):
                    sym = m.group(1)
                    if sym in exported_map and sym not in imported and sym not in local_defs:
                        missing_imports.append(f"{p.relative_to(ROOT)}: ...{sym}")
                for m in re.finditer(r"(?:(?<!\.)|(?<=\.\.\.))(?<![\w$])([A-Z][A-Z0-9_]{2,})\b(?!\s*:)", clean):
                    sym = m.group(1)
                    if sym in exported_map and sym not in imported and sym not in local_defs:
                        missing_imports.append(f"{p.relative_to(ROOT)}: {sym}")
            self.assertEqual(sorted(set(missing_imports)), [], msg=f"Missing JS module imports: {sorted(set(missing_imports))}")

        # 5. Every modular Python file has module + function docstrings
        py_modules = [
            *sorted((ROOT / "app" / "stylist").glob("*.py")),
            ROOT / "app" / "server_helpers.py",
            ROOT / "app" / "server_routes_get.py",
            ROOT / "app" / "server_routes_post.py",
            ROOT / "app" / "ai_stylist.py",
            ROOT / "server.py",
        ]
        for py_path in py_modules:
            tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
            self.assertIsNotNone(ast.get_docstring(tree), msg=f"Missing module docstring in {py_path.relative_to(ROOT)}")
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    self.assertIsNotNone(
                        ast.get_docstring(node),
                        msg=f"Missing docstring on {node.name} in {py_path.relative_to(ROOT)}",
                    )

    def test_account_storage_memory_stats_and_sticky_settings_save_bar(self) -> None:
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("node is not installed")
        utils_uri = (ROOT / "static" / "wardrobe_utils.js").as_uri()
        script = f"""
import assert from "node:assert/strict";
import {{
  computeAccountStorageStats,
  formatStorageBytes,
  inferTopLayerRole,
  isTopBaseLayer,
  canActAsBaseLayer,
}} from {json.dumps(utils_uri)};

assert.equal(formatStorageBytes(0), "0 B");
assert.equal(formatStorageBytes(512), "512 B");
assert.equal(formatStorageBytes(1536), "1.5 KB");
assert.equal(formatStorageBytes(2 * 1024 * 1024), "2.00 MB");

const bigImg = "data:image/jpeg;base64," + "A".repeat(4000);
const mockLocalEntries = [["tanuki_theme", "light"]];
const mockLocalStorage = {{
  length: mockLocalEntries.length,
  key: (i) => mockLocalEntries[i]?.[0] ?? null,
  getItem: (k) => mockLocalEntries.find(([ek]) => ek === k)?.[1] ?? null,
}};
const stats = computeAccountStorageStats({{
  wardrobe: [
    {{ id: "p1", name: "Heavy Jacket", category: "outerwear", image_data: bigImg, back_image_data: bigImg }},
    {{ id: "p2", name: "Light Tee", category: "tops", image_data: "data:image/jpeg;base64," + "B".repeat(400) }},
  ],
  outfits: [{{ id: "o1", name: "Look 1", item_ids: ["p1", "p2"] }}],
  calendarLogs: [],
  settings: {{ default_city: "Seattle", explore_model_photo: "data:image/jpeg;base64," + "C".repeat(600) }},
  localStorageRef: mockLocalStorage,
}});
assert.ok(stats.totalBytes > 8000, `Expected > 8000 bytes, got ${{stats.totalBytes}}`);
assert.ok(stats.garmentPhotosBytes > 8000);
assert.ok(stats.otherMediaBytes >= 600);
assert.ok(stats.userDataBytes > 0);
assert.ok(stats.localPrefsBytes > 0);
assert.equal(stats.totalPhotoBlobs, 3);
assert.equal(stats.frontPhotos, 2);
assert.equal(stats.backPhotos, 1);
assert.equal(stats.heaviestPiece?.id, "p1");

assert.equal(inferTopLayerRole({{ category: "tops", name: "Flannel", layer_role: "both", is_base_layer: false }}), "both");
assert.equal(inferTopLayerRole({{ category: "tops", name: "Solo", layer_role: "solo", is_base_layer: true }}), "solo");
assert.equal(isTopBaseLayer({{ category: "tops", name: "Tee", layer_role: "base" }}), true);
assert.equal(isTopBaseLayer({{ category: "tops", name: "Flannel", layer_role: "both", is_base_layer: true }}), false);
assert.equal(canActAsBaseLayer({{ category: "tops", name: "Flannel", layer_role: "both" }}), true);
assert.equal(canActAsBaseLayer({{ category: "tops", name: "Jacket", subcategory: "Jacket" }}), false);
assert.equal(canActAsBaseLayer({{ category: "bottoms", name: "Jeans" }}), false);
console.log("STORAGE_AND_TOP_UTILS_OK");
"""
        proc = subprocess.run(
            [node_bin, "--input-type=module"],
            input=script,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            msg=f"storage/top utils test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}",
        )
        self.assertIn("STORAGE_AND_TOP_UTILS_OK", proc.stdout)

        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        js = read_frontend_js()
        css = read_frontend_css()
        for attr in (
            'id="settings-save-bar"',
            'id="settings-discard-btn"',
            'id="settings-save-btn"',
            'id="settings-metadata-guide"',
            'id="wardrobe-base-tops-banner"',
            'id="wardrobe-update-modal"',
            'id="wardrobe-update-confirm-check"',
            'id="lightbox-zoom-in-btn"',
            'id="lightbox-zoom-out-btn"',
            'id="lightbox-zoom-reset-btn"',
            'id="lightbox-zoom-pct"',
            'id="edit-layer-role"',
            'id="stylist-formality-slider"',
            'id="stylist-refine-bar"',
            'class="meta-info-btn"',
        ):
            self.assertIn(attr, html)
        self.assertNotIn('id="edit-is-base-layer"', html)
        for js_hook in (
            "stats-storage-section",
            "hydrateBrowserStorageEstimate",
            "refreshSettingsDirtyState",
            "flashAutoSavedSetting",
            "openWardrobeUpdateModal",
            "toggleMetadataInfoCard",
            "ensureStylistWeatherLoaded",
            "stepLightboxZoom",
        ):
            self.assertIn(js_hook, js)
        for css_hook in (
            ".settings-save-bar",
            ".stats-storage-section",
            ".meta-info-btn",
            ".meta-info-card",
            ".stylist-formality-row",
            ".stylist-refine-bar",
            ".lightbox-zoom-group",
        ):
            self.assertIn(css_hook, css)

    def test_item_modal_save_and_rescan_lock_navigation_and_guard_state(self) -> None:
        """Verify non-blocking 5s coalescing Drive sync for item saves and locked re-scans."""
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        storage_sync_js = (ROOT / "static" / "js" / "storage_sync.js").read_text(encoding="utf-8")
        item_modal_js = (ROOT / "static" / "js" / "item_modal.js").read_text(encoding="utf-8")
        wardrobe_js = (ROOT / "static" / "js" / "wardrobe_view.js").read_text(encoding="utf-8")
        events_js = (ROOT / "static" / "js" / "events_core_and_wardrobe.js").read_text(encoding="utf-8")
        stylist_events_js = (ROOT / "static" / "js" / "events_stylist_and_features.js").read_text(encoding="utf-8")
        css_text = (ROOT / "static" / "css" / "08-views-pdp-calendar-stats.css").read_text(encoding="utf-8")

        for pill_id in ('id="bg-sync-pill"', 'id="mobile-bg-sync-pill"', 'id="pdp-sync-pill"', 'id="pdp-autosave-note"'):
            self.assertIn(pill_id, html)
        self.assertIn("Syncs to Google Drive 5s after your last change.", html)
        self.assertIn("Apply Re-scan", html)
        self.assertIn('<textarea id="edit-name"', html)
        self.assertIn("export function syncEditNameTextareaHeight()", item_modal_js)
        self.assertIn("white-space: normal;", css_text)
        self.assertIn("overflow-wrap: anywhere;", css_text)
        for css_sel in (".bg-sync-pill", ".bg-sync-pill.is-pending", ".bg-sync-pill.is-syncing", ".bg-sync-pill.is-synced", ".bg-sync-pill.is-error"):
            self.assertIn(css_sel, css_text)

        for tok in (
            "export const BG_DRIVE_SYNC_DEBOUNCE_MS = 5000;",
            "export function renderBackgroundSyncStatus()",
            "export function hasPendingBackgroundDriveSync()",
            "export function resetBackgroundDriveSync()",
            "export function scheduleBackgroundDriveSync(",
            "export async function flushBackgroundDriveSync()",
        ):
            self.assertIn(tok, storage_sync_js)

        for fn_name in ("export function closeModal(", "export function stepItemModal(", "export function openItemModal("):
            start = item_modal_js.index(fn_name)
            snippet = item_modal_js[start : start + 180]
            self.assertIn("if (state.blockingSaveActive) return;", snippet, msg=f"Missing save lock in {fn_name}")
        self.assertIn("state.itemModalEditRev", item_modal_js)
        self.assertIn("actions.flushInlineItemAutosave?.()", item_modal_js)
        self.assertIn('state.itemModalDirtyReason === "rescan"', item_modal_js)

        sw_start = wardrobe_js.index("export function switchView(")
        self.assertIn("if (state.blockingSaveActive) return;", wardrobe_js[sw_start : sw_start + 160])

        commit_start = events_js.index("async function commitInlineItemEdits(")
        commit_end = events_js.index("function scheduleInlineItemAutosave(", commit_start)
        commit_body = events_js[commit_start:commit_end]
        for token in (
            "if (state.blockingSaveActive) return;",
            "const saveRev = state.itemModalEditRev;",
            "await persistItem(updated, { background: true });",
            "if (forceApplyRescan && state.editingItemId === id && state.itemModalEditRev === saveRev)",
            "setItemModalDirty(false)",
        ):
            self.assertIn(token, commit_body)
        self.assertNotIn("showBlockingSaveOverlay(", commit_body)
        self.assertIn("scheduleInlineItemAutosave({ immediate: e.type === \"change\" })", events_js)
        self.assertIn("hasPendingBackgroundDriveSync()", events_js)
        self.assertIn('window.addEventListener("beforeunload"', events_js)
        self.assertIn("await flushBackgroundDriveSync()", stylist_events_js)
        self.assertIn("resetBackgroundDriveSync()", stylist_events_js)

        rescan_start = events_js.index("async function rescanOpenEditItem(")
        rescan_end = events_js.index('$("#rescan-item-btn")?.addEventListener', rescan_start)
        rescan_body = events_js[rescan_start:rescan_end]
        for token in (
            "if (state.blockingSaveActive || rescanBtn?.disabled) return;",
            "showBlockingSaveOverlay(",
            "if (state.editingItemId !== id) return;",
            "await persistItem(updatedQualityItem, { background: true });",
            "hideBlockingSaveOverlay()",
        ):
            self.assertIn(token, rescan_body)

        # Behavioral check: verify rapid edits coalesce and mid-upload edits queue cleanly without interrupting upload #1
        node_bin = shutil.which("node")
        if node_bin:
            script = """
import assert from "node:assert/strict";

const makeMemStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
globalThis.localStorage = makeMemStore();
globalThis.sessionStorage = makeMemStore();
globalThis.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
  body: { setAttribute: () => {}, removeAttribute: () => {} },
};
globalThis.window = {
  location: { hostname: "localhost" },
  addEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener: () => {} }),
};

const { BG_DRIVE_SYNC_DEBOUNCE_MS, scheduleBackgroundDriveSync, flushBackgroundDriveSync, hasPendingBackgroundDriveSync, resetBackgroundDriveSync } = await import("./static/js/storage_sync.js");
const { state } = await import("./static/js/state.js");

assert.equal(BG_DRIVE_SYNC_DEBOUNCE_MS, 5000);
const savedSnapshots = [];
let releaseFirst = null;
const firstGate = new Promise((r) => { releaseFirst = r; });
state.storageMode = "gdrive";
state.wardrobe = [{ id: "item-1", name: "V1" }];
state.outfits = [];
state.calendarLogs = [];
state.settings = {};
state.gdrive = {
  async saveAll(payload) {
    const snap = payload.items[0].name;
    savedSnapshots.push(snap);
    if (savedSnapshots.length === 1) await firstGate;
  },
};

// Two rapid edits with short test delay coalesce into ONE upload (#1)
scheduleBackgroundDriveSync(25);
state.wardrobe = [{ id: "item-1", name: "V2" }];
scheduleBackgroundDriveSync(25);
assert.equal(hasPendingBackgroundDriveSync(), true);
await new Promise((r) => setTimeout(r, 60));
assert.deepEqual(savedSnapshots, ["V2"]);

// Third edit arrives while upload #1 is in flight -> buffered without disrupting #1
state.wardrobe = [{ id: "item-1", name: "V3" }];
scheduleBackgroundDriveSync(25);
assert.deepEqual(savedSnapshots, ["V2"]);

// Releasing upload #1 + flushing delivers V3 in follow-up upload #2
releaseFirst();
const ok = await flushBackgroundDriveSync();
assert.equal(ok, true);
assert.deepEqual(savedSnapshots, ["V2", "V3"]);
assert.equal(hasPendingBackgroundDriveSync(), false);
resetBackgroundDriveSync();
console.log("BG_SYNC_COALESCE_QUEUE_OK");
"""
            proc = subprocess.run(
                [node_bin, "--input-type=module"],
                input=script,
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(
                proc.returncode,
                0,
                msg=f"Background sync queue test failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}",
            )
            self.assertIn("BG_SYNC_COALESCE_QUEUE_OK", proc.stdout)


if __name__ == "__main__":
    unittest.main()
