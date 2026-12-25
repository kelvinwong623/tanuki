"""Google Drive storage rename approval flow & modal/UI symbol integrity tests."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import unittest
from collections import Counter

from tests.helpers import ROOT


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
        app_js = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")

        self.assertIn("function openModal(", app_js)
        self.assertIn("function closeModal(", app_js)

        # Ensure every *Modal* function invoked in app.js is defined in app.js
        modal_defs = set(
            re.findall(r"(?:function|const|let|var)\s+([a-zA-Z0-9_$]*[Mm]odal[a-zA-Z0-9_$]*)\b", app_js)
        )
        modal_calls = set(re.findall(r"\b([a-zA-Z0-9_$]*[Mm]odal[a-zA-Z0-9_$]*)\s*\(", app_js))
        missing = sorted(modal_calls - modal_defs)
        self.assertEqual(missing, [], msg=f"Undefined modal helper calls in static/app.js: {missing}")

        # Strip comments/scripts/styles before checking HTML IDs
        stripped_html = re.sub(r"<!--.*?-->", "", html, flags=re.S)
        stripped_html = re.sub(r"<script\b[^>]*>.*?</script>", "", stripped_html, flags=re.S | re.I)
        stripped_html = re.sub(r"<style\b[^>]*>.*?</style>", "", stripped_html, flags=re.S | re.I)
        html_ids = re.findall(r'\bid="([^"]+)"', stripped_html)
        dupes = [k for k, v in Counter(html_ids).items() if v > 1]
        self.assertEqual(dupes, [], msg=f"Duplicate HTML IDs in static/index.html: {dupes}")

        id_set = set(html_ids)
        for modal_id in re.findall(r'(?:openModal|closeModal)\("([^"]+)"\)', app_js):
            self.assertIn(modal_id, id_set, msg=f"Modal ID referenced in app.js missing from index.html: {modal_id}")

        # Ensure global uncaught runtime / promise error handlers surface error toasts
        self.assertIn('window.addEventListener("error"', app_js)
        self.assertIn('window.addEventListener("unhandledrejection"', app_js)
        self.assertIn("showGlobalErrorToast(", app_js)

    def test_admin_system_health_and_error_log_hooks(self) -> None:
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        app_js = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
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


if __name__ == "__main__":
    unittest.main()
