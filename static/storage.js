/* Client-owned storage layer: Browser IndexedDB + Personal Google Drive (Zero Server Storage) */

// Kept for backward compatibility so existing users never lose local browser IndexedDB data.
const DB_NAME = "atelier_wardrobe_v2";
const DB_VERSION = 2;
export const DRIVE_FOLDER_NAME = "Tanuki";
export const DRIVE_DATA_FILENAME = "tanuki-wardrobe.json";
export const LEGACY_DRIVE_FOLDER_NAME = "Atelier Wardrobe";
export const LEGACY_DRIVE_DATA_FILENAME = "atelier-wardrobe.json";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const CURRENT_SCHEMA_VERSION = 4;

function compareStringsDesc(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (sb > sa) return 1;
  if (sb < sa) return -1;
  return 0;
}

function sortCalendarLogs(logs) {
  return logs.sort((a, b) => {
    const dateDiff = compareStringsDesc(a?.date, b?.date);
    return dateDiff !== 0 ? dateDiff : compareStringsDesc(a?.created_at, b?.created_at);
  });
}

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("items")) {
        db.createObjectStore("items", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("outfits")) {
        db.createObjectStore("outfits", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("calendar")) {
        db.createObjectStore("calendar", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
}

function idbReq(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const LocalBrowserStore = {
  async loadAll() {
    const db = await openIdb();
    const tx = db.transaction(["items", "outfits", "calendar", "meta"], "readonly");
    const [items, outfits, calendarLogs, settingsRow] = await Promise.all([
      idbReq(tx.objectStore("items").getAll()),
      idbReq(tx.objectStore("outfits").getAll()),
      idbReq(tx.objectStore("calendar").getAll()),
      idbReq(tx.objectStore("meta").get("settings")),
    ]);
    items.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
    outfits.sort((a, b) => {
      const favDiff = (b.is_favorite ? 1 : 0) - (a.is_favorite ? 1 : 0);
      return favDiff !== 0 ? favDiff : (b.created_at || "").localeCompare(a.created_at || "");
    });
    sortCalendarLogs(calendarLogs);
    return {
      items,
      outfits,
      calendar_logs: calendarLogs,
      settings: settingsRow?.value || null,
    };
  },

  async saveItem(item) {
    const db = await openIdb();
    const tx = db.transaction("items", "readwrite");
    await idbReq(tx.objectStore("items").put(item));
  },

  async deleteItem(itemId) {
    const db = await openIdb();
    const tx = db.transaction("items", "readwrite");
    await idbReq(tx.objectStore("items").delete(itemId));
  },

  async saveOutfit(outfit) {
    const db = await openIdb();
    const tx = db.transaction("outfits", "readwrite");
    await idbReq(tx.objectStore("outfits").put(outfit));
  },

  async deleteOutfit(outfitId) {
    const db = await openIdb();
    const tx = db.transaction("outfits", "readwrite");
    await idbReq(tx.objectStore("outfits").delete(outfitId));
  },

  async saveCalendarLog(entry) {
    const db = await openIdb();
    const tx = db.transaction("calendar", "readwrite");
    await idbReq(tx.objectStore("calendar").put(entry));
  },

  async deleteCalendarLog(entryId) {
    const db = await openIdb();
    const tx = db.transaction("calendar", "readwrite");
    await idbReq(tx.objectStore("calendar").delete(entryId));
  },

  async saveSettings(settings) {
    const db = await openIdb();
    const tx = db.transaction("meta", "readwrite");
    await idbReq(tx.objectStore("meta").put({ key: "settings", value: settings }));
  },

  async replaceAll({ items = [], outfits = [], calendar_logs = [], settings = null }) {
    const db = await openIdb();
    const tx = db.transaction(["items", "outfits", "calendar", "meta"], "readwrite");
    const itemStore = tx.objectStore("items");
    const outfitStore = tx.objectStore("outfits");
    const calendarStore = tx.objectStore("calendar");
    const metaStore = tx.objectStore("meta");
    itemStore.clear();
    outfitStore.clear();
    calendarStore.clear();
    items.forEach((i) => itemStore.put(i));
    outfits.forEach((o) => outfitStore.put(o));
    (Array.isArray(calendar_logs) ? calendar_logs : []).forEach((c) => calendarStore.put(c));
    if (settings) {
      metaStore.put({ key: "settings", value: settings });
    }
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async clearAll() {
    const db = await openIdb();
    const tx = db.transaction(["items", "outfits", "calendar", "meta"], "readwrite");
    tx.objectStore("items").clear();
    tx.objectStore("outfits").clear();
    tx.objectStore("calendar").clear();
    tx.objectStore("meta").clear();
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};

/* ---------- GOOGLE DRIVE CLOUD STORAGE ADAPTER ---------- */

let gisScriptPromise = null;

function loadGoogleIdentityScript() {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisScriptPromise) return gisScriptPromise;
  gisScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load Google Identity Services script."));
    document.head.appendChild(script);
  });
  return gisScriptPromise;
}

export class GoogleDriveStore {
  constructor(clientId, options = {}) {
    this.clientId = (clientId || "").trim();
    this.accessToken = null;
    this.userProfile = null;
    this.folderId = null;
    this.folderName = DRIVE_FOLDER_NAME;
    this.fileId = null;
    this.fileName = DRIVE_DATA_FILENAME;
    this.hasLegacyNames = false;
    this.lastSyncedAt = null;
    this.retryDelays = Array.isArray(options.retryDelays)
      ? options.retryDelays
      : [800, 1800, 3500];
    this._saveQueue = Promise.resolve();
  }

  getStorageDisplayPath() {
    return `${this.folderName}/${this.fileName}`;
  }

  async connect(promptMode = "consent") {
    if (!this.clientId) {
      throw new Error("A Google OAuth Client ID is required to connect Google Drive.");
    }
    await loadGoogleIdentityScript();
    const token = await new Promise((resolve, reject) => {
      const tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: this.clientId,
        scope: DRIVE_SCOPE,
        callback: (resp) => {
          if (resp.error) {
            reject(new Error(resp.error_description || resp.error));
          } else {
            resolve(resp.access_token);
          }
        },
      });
      tokenClient.requestAccessToken({ prompt: promptMode });
    });

    this.accessToken = token;
    await this._fetchDriveUser();
    await this._ensureFolderAndFile();
    return this.userProfile;
  }

  disconnect() {
    if (this.accessToken && window.google?.accounts?.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(this.accessToken, () => {});
      } catch {
        // Ignore revoke errors on sign-out
      }
    }
    this.accessToken = null;
    this.userProfile = null;
    this.folderId = null;
    this.folderName = DRIVE_FOLDER_NAME;
    this.fileId = null;
    this.fileName = DRIVE_DATA_FILENAME;
    this.hasLegacyNames = false;
  }

  _isTransientDriveError(status, errBody) {
    if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
      return true;
    }
    const msg = String(errBody?.error?.message || "");
    const reasons = Array.isArray(errBody?.error?.errors)
      ? errBody.error.errors.map((e) => String(e?.reason || "")).join(" ")
      : "";
    if (
      status === 403 &&
      /rateLimitExceeded|userRateLimitExceeded|sharingRateLimitExceeded/i.test(`${reasons} ${msg}`)
    ) {
      return true;
    }
    return /transient|backendError|internalError|rateLimitExceeded|userRateLimitExceeded/i.test(
      `${reasons} ${msg}`
    );
  }

  async _driveFetch(url, options = {}) {
    if (!this.accessToken) {
      throw new Error("Google Drive is not connected.");
    }
    const delays = Array.isArray(this.retryDelays) ? this.retryDelays : [800, 1800, 3500];
    const maxAttempts = delays.length + 1;
    let lastError = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let res;
      try {
        res = await fetch(url, {
          ...options,
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            ...(options.headers || {}),
          },
        });
      } catch (err) {
        lastError = err;
        if (attempt < delays.length) {
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
          continue;
        }
        throw err;
      }
      if (res.status === 401) {
        this.accessToken = null;
        throw new Error("Google Drive session expired. Please reconnect Google Drive.");
      }
      if (res.ok) {
        return res;
      }
      const errBody = await res.json().catch(() => ({}));
      const error = new Error(errBody.error?.message || `Google Drive error (${res.status})`);
      if (attempt < delays.length && this._isTransientDriveError(res.status, errBody)) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
        continue;
      }
      throw error;
    }
    throw lastError || new Error("Google Drive request failed.");
  }

  async _fetchDriveUser() {
    const res = await this._driveFetch(
      "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink)"
    );
    const data = await res.json();
    this.userProfile = {
      name: data.user?.displayName || "Google Drive User",
      email: data.user?.emailAddress || "",
      photo: data.user?.photoLink || "",
    };
  }

  async _findDriveFolderByName(name) {
    const escaped = String(name).replace(/'/g, "\\'");
    const folderQuery = encodeURIComponent(
      `name='${escaped}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
    );
    const fRes = await this._driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${folderQuery}&fields=files(id,name)`
    );
    const fData = await fRes.json();
    return fData.files?.[0] || null;
  }

  async _findDriveFileByName(name, folderId) {
    const escaped = String(name).replace(/'/g, "\\'");
    const fileQuery = encodeURIComponent(
      `name='${escaped}' and '${folderId}' in parents and trashed=false`
    );
    const dataRes = await this._driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${fileQuery}&fields=files(id,name,modifiedTime,size)`
    );
    const dataFiles = await dataRes.json();
    return dataFiles.files?.[0] || null;
  }

  async _ensureFolderAndFile() {
    // 1. Prefer "Tanuki"; avoid letting an empty "Tanuki" folder hide a populated legacy "Atelier Wardrobe" folder.
    const tanukiFolder = await this._findDriveFolderByName(DRIVE_FOLDER_NAME);
    const findDataInFolder = async (folderId) => {
      const tanukiFile = await this._findDriveFileByName(DRIVE_DATA_FILENAME, folderId);
      if (tanukiFile) return { file: tanukiFile, name: DRIVE_DATA_FILENAME };
      const legacyFile = await this._findDriveFileByName(LEGACY_DRIVE_DATA_FILENAME, folderId);
      if (legacyFile) return { file: legacyFile, name: LEGACY_DRIVE_DATA_FILENAME };
      return null;
    };

    let selectedFile = null;
    if (tanukiFolder) {
      const tanukiData = await findDataInFolder(tanukiFolder.id);
      if (tanukiData) {
        this.folderId = tanukiFolder.id;
        this.folderName = DRIVE_FOLDER_NAME;
        selectedFile = tanukiData;
      } else {
        const legacyFolder = await this._findDriveFolderByName(LEGACY_DRIVE_FOLDER_NAME);
        const legacyData = legacyFolder ? await findDataInFolder(legacyFolder.id) : null;
        if (legacyFolder && legacyData) {
          this.folderId = legacyFolder.id;
          this.folderName = LEGACY_DRIVE_FOLDER_NAME;
          selectedFile = legacyData;
        } else {
          this.folderId = tanukiFolder.id;
          this.folderName = DRIVE_FOLDER_NAME;
        }
      }
    } else {
      const legacyFolder = await this._findDriveFolderByName(LEGACY_DRIVE_FOLDER_NAME);
      if (legacyFolder) {
        this.folderId = legacyFolder.id;
        this.folderName = LEGACY_DRIVE_FOLDER_NAME;
        selectedFile = await findDataInFolder(legacyFolder.id);
      } else {
        const createRes = await this._driveFetch("https://www.googleapis.com/drive/v3/files", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: DRIVE_FOLDER_NAME,
            mimeType: "application/vnd.google-apps.folder",
          }),
        });
        const created = await createRes.json();
        this.folderId = created.id;
        this.folderName = DRIVE_FOLDER_NAME;
      }
    }

    if (selectedFile) {
      this.fileId = selectedFile.file.id;
      this.fileName = selectedFile.name;
    } else {
      this.fileId = null;
      this.fileName = DRIVE_DATA_FILENAME;
    }

    this.hasLegacyNames =
      this.folderName !== DRIVE_FOLDER_NAME ||
      Boolean(this.fileId && this.fileName !== DRIVE_DATA_FILENAME);
  }

  async renameLegacyToTanuki() {
    let renamedFolder = false;
    let renamedFile = false;

    if (this.folderId && this.folderName !== DRIVE_FOLDER_NAME) {
      const res = await this._driveFetch(`https://www.googleapis.com/drive/v3/files/${this.folderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: DRIVE_FOLDER_NAME }),
      });
      const updated = await res.json().catch(() => ({}));
      this.folderName = updated.name || DRIVE_FOLDER_NAME;
      renamedFolder = this.folderName === DRIVE_FOLDER_NAME;
    }

    if (this.fileId && this.fileName !== DRIVE_DATA_FILENAME) {
      const res = await this._driveFetch(`https://www.googleapis.com/drive/v3/files/${this.fileId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: DRIVE_DATA_FILENAME }),
      });
      const updated = await res.json().catch(() => ({}));
      this.fileName = updated.name || DRIVE_DATA_FILENAME;
      renamedFile = this.fileName === DRIVE_DATA_FILENAME;
    }

    this.hasLegacyNames =
      this.folderName !== DRIVE_FOLDER_NAME ||
      Boolean(this.fileId && this.fileName !== DRIVE_DATA_FILENAME);
    return {
      folderName: this.folderName,
      fileName: this.fileName,
      renamedFolder,
      renamedFile,
    };
  }

  async loadAll() {
    if (!this.fileId) {
      return {
        version: CURRENT_SCHEMA_VERSION,
        items: [],
        outfits: [],
        calendar_logs: [],
        settings: null,
      };
    }
    const res = await this._driveFetch(
      `https://www.googleapis.com/drive/v3/files/${this.fileId}?alt=media`
    );
    const payload = await res.json();
    this.lastSyncedAt = new Date().toISOString();
    return {
      version: Number(payload.version || 1),
      items: Array.isArray(payload.items) ? payload.items : [],
      outfits: Array.isArray(payload.outfits) ? payload.outfits : [],
      calendar_logs: sortCalendarLogs(
        Array.isArray(payload.calendar_logs) ? [...payload.calendar_logs] : []
      ),
      settings: payload.settings || null,
    };
  }

  _driveUploadWithProgress(url, { method = "PATCH", headers = {}, body = "", onProgress = null } = {}) {
    if (typeof XMLHttpRequest === "undefined" || typeof onProgress !== "function") {
      return this._driveFetch(url, { method, headers, body });
    }
    if (!this.accessToken) {
      return Promise.reject(new Error("Google Drive is not connected."));
    }
    const delays = Array.isArray(this.retryDelays) ? this.retryDelays : [800, 1800, 3500];
    const maxAttempts = delays.length + 1;

    const sendOnce = () =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.setRequestHeader("Authorization", `Bearer ${this.accessToken}`);
        Object.entries(headers || {}).forEach(([k, v]) => {
          xhr.setRequestHeader(k, v);
        });
        const totalHint =
          typeof body === "string" ? body.length : Number(body?.size || 0);
        if (xhr.upload) {
          xhr.upload.addEventListener("progress", (evt) => {
            const total = evt.lengthComputable && evt.total > 0 ? evt.total : totalHint;
            const loaded = Number(evt.loaded || 0);
            const percent =
              total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
            onProgress({ phase: "uploading", loaded, total, percent });
          });
          xhr.upload.addEventListener("load", () => {
            onProgress({
              phase: "confirming",
              loaded: totalHint,
              total: totalHint,
              percent: 100,
            });
          });
        }
        xhr.addEventListener("load", () => {
          const text = xhr.responseText || "";
          let parsed = {};
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            parsed = {};
          }
          resolve({
            ok: xhr.status >= 200 && xhr.status < 300,
            status: xhr.status,
            json: async () => parsed,
            _body: parsed,
          });
        });
        xhr.addEventListener("error", () => {
          reject(new Error("Network error contacting Google Drive."));
        });
        xhr.addEventListener("abort", () => {
          reject(new Error("Google Drive upload was canceled."));
        });
        xhr.send(body);
      });

    return (async () => {
      let lastError = null;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        let res;
        try {
          res = await sendOnce();
        } catch (err) {
          lastError = err;
          if (attempt < delays.length) {
            await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
            continue;
          }
          throw err;
        }
        if (res.status === 401) {
          this.accessToken = null;
          throw new Error("Google Drive session expired. Please reconnect Google Drive.");
        }
        if (res.ok) {
          return res;
        }
        const errBody = res._body || {};
        const error = new Error(errBody.error?.message || `Google Drive error (${res.status})`);
        if (attempt < delays.length && this._isTransientDriveError(res.status, errBody)) {
          lastError = error;
          onProgress({ phase: "retrying", loaded: 0, total: 0, percent: 0, attempt: attempt + 1 });
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
          continue;
        }
        throw error;
      }
      throw lastError || new Error("Google Drive request failed.");
    })();
  }

  async saveAll(payload = {}, options = {}) {
    const run = async () => this._saveAllNow(payload, options);
    const queued = this._saveQueue.then(run, run);
    this._saveQueue = queued.catch(() => {});
    return queued;
  }

  async _saveAllNow({ items = [], outfits = [], calendar_logs = [], settings = null }, options = {}) {
    const content = JSON.stringify({
      version: CURRENT_SCHEMA_VERSION,
      updated_at: new Date().toISOString(),
      settings,
      items,
      outfits,
      calendar_logs: Array.isArray(calendar_logs) ? calendar_logs : [],
    });

    const boundary = `tanuki_sync_${Math.random().toString(36).slice(2)}`;
    const metadata = this.fileId
      ? { name: this.fileName, mimeType: "application/json" }
      : { name: DRIVE_DATA_FILENAME, mimeType: "application/json", parents: [this.folderId] };

    const multipartBody =
      `--${boundary}\r\n` +
      "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
      JSON.stringify(metadata) +
      `\r\n--${boundary}\r\n` +
      "Content-Type: application/json\r\n\r\n" +
      content +
      `\r\n--${boundary}--`;

    const url = this.fileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${this.fileId}?uploadType=multipart`
      : "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart";

    const res = await this._driveUploadWithProgress(url, {
      method: this.fileId ? "PATCH" : "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: multipartBody,
      onProgress: typeof options?.onProgress === "function" ? options.onProgress : null,
    });
    const saved = await res.json();
    this.fileId = saved.id;
    if (!metadata.parents) {
      this.hasLegacyNames =
        this.folderName !== DRIVE_FOLDER_NAME ||
        Boolean(this.fileId && this.fileName !== DRIVE_DATA_FILENAME);
    } else {
      this.fileName = DRIVE_DATA_FILENAME;
      this.hasLegacyNames = this.folderName !== DRIVE_FOLDER_NAME;
    }
    this.lastSyncedAt = new Date().toISOString();
  }
}
