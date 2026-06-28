#!/usr/bin/env node

const { createReadStream } = require("node:fs");
const { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } = require("node:fs/promises");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const process = require("node:process");
const { execFile } = require("node:child_process");
const { Readable } = require("node:stream");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const API_ROOT =
  "https://www.guanxingyun.com/addons?_plugin=gxyun_pan&_controller=index&_action=";
const CONFIG_DIR_NAME = "gxyun-pan-cli";
const CONFIG_FILE_NAME = "config.json";
const DEFAULT_SPLIT_SIZE_MB = 500;

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(unitIndex === 0 ? 0 : 2)} ${units[unitIndex]}`;
}

function logInfo(message) {
  console.error(`[gxyun-pan] ${message}`);
}

function getConfigDir() {
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, CONFIG_DIR_NAME);
  }

  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      CONFIG_DIR_NAME,
    );
  }

  return path.join(os.homedir(), ".config", CONFIG_DIR_NAME);
}

function getConfigPath() {
  return path.join(getConfigDir(), CONFIG_FILE_NAME);
}

async function loadConfig() {
  try {
    const raw = await readFile(getConfigPath(), "utf8");
    return JSON.parse(raw);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return {};
    }

    throw new Error(`Failed to read config: ${error.message}`);
  }
}

async function saveConfig(config) {
  const dir = getConfigDir();
  await mkdir(dir, { recursive: true });
  await writeFile(getConfigPath(), JSON.stringify(config, null, 2) + "\n", {
    mode: 0o600,
  });
}

function printHelp() {
  console.log(`gxyun-pan - 观星云云盘 CLI

Usage:
  gxyun-pan <command> [options]

Config:
  gxyun-pan config set-api-key <apiKey>
  gxyun-pan config set-auth-mode <header|query>
  gxyun-pan config show

Core commands:
  gxyun-pan init-root [--folder-prefix <prefix>]
  gxyun-pan check-subscription
  gxyun-pan ls [folderId]
  gxyun-pan mkdir <folderName> [--parent <folderId>]
  gxyun-pan upload <filePath> [--folder <folderId>] [--split-size-mb <mb>] [--keep-parts]
  gxyun-pan delete [--file <id>]... [--folder <id>]...
  gxyun-pan trash
  gxyun-pan recover [--file <id>]... [--folder <id>]...
  gxyun-pan purge [--file <id>]... [--folder <id>]...
  gxyun-pan share <fileId> [--password <pwd>] [--expire-days <days>]
  gxyun-pan raw <action> [--data <json>]

Auth:
  --api-key <key>        Override config/env API key
  --auth-mode <mode>     header or query
  GXYUN_API_KEY          Environment variable fallback
  GXYUN_AUTH_MODE        Environment variable fallback
`);
}

function fail(message, details) {
  console.error(`Error: ${message}`);

  if (details) {
    console.error(details);
  }

  process.exit(1);
}

function toCamelCaseFlag(flag) {
  return flag.replace(/^-+/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function parseArgs(argv) {
  const positionals = [];
  const options = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];

    if (!token.startsWith("-")) {
      positionals.push(token);
      continue;
    }

    const key = toCamelCaseFlag(token);
    const next = argv[i + 1];

    if (next && !next.startsWith("-")) {
      if (options[key] === undefined) {
        options[key] = next;
      } else if (Array.isArray(options[key])) {
        options[key].push(next);
      } else {
        options[key] = [options[key], next];
      }
      i += 1;
      continue;
    }

    options[key] = true;
  }

  return { positionals, options };
}

function normalizeIds(value) {
  if (value === undefined) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

function requireAnyIds(options, usage) {
  const fileIds = normalizeIds(options.file);
  const folderIds = normalizeIds(options.folder);

  if (fileIds.length === 0 && folderIds.length === 0) {
    fail(usage);
  }

  return {
    file_ids: fileIds,
    folder_ids: folderIds,
  };
}

async function resolveApiKey(cliOptions) {
  if (cliOptions.apiKey) {
    return cliOptions.apiKey;
  }

  if (process.env.GXYUN_API_KEY) {
    return process.env.GXYUN_API_KEY;
  }

  const config = await loadConfig();
  return config.apiKey;
}

async function resolveAuthMode(cliOptions) {
  if (cliOptions.authMode) {
    return cliOptions.authMode;
  }

  if (process.env.GXYUN_AUTH_MODE) {
    return process.env.GXYUN_AUTH_MODE;
  }

  const config = await loadConfig();
  return config.authMode || "header";
}

function encodeMultipartField(boundary, name, value) {
  return Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
}

function encodeMultipartFileHeader(boundary, fieldName, fileName) {
  return Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\n` +
      "Content-Type: application/octet-stream\r\n\r\n",
  );
}

function buildUploadStream(filePath, fileName, folderId) {
  const boundary = `----gxyunpan${Date.now().toString(16)}${Math.random()
    .toString(16)
    .slice(2)}`;
  const parts = [];

  if (folderId !== undefined) {
    parts.push(encodeMultipartField(boundary, "folder_id", String(folderId)));
  }

  parts.push(encodeMultipartFileHeader(boundary, "file", fileName));

  const closing = Buffer.from(`\r\n--${boundary}--\r\n`);

  return {
    boundary,
    headerBuffers: parts,
    filePath,
    closingBuffer: closing,
  };
}

async function* iterateUploadBody(upload) {
  for (const buffer of upload.headerBuffers) {
    yield buffer;
  }

  for await (const chunk of createReadStream(upload.filePath)) {
    yield chunk;
  }

  yield upload.closingBuffer;
}

async function ensureZipAvailable() {
  try {
    await execFileAsync("zip", ["-v"]);
  } catch (error) {
    throw new Error("`zip` command is required for automatic split uploads.");
  }
}

async function createSplitArchive(sourcePath, splitSizeMb) {
  await ensureZipAvailable();

  const absoluteSourcePath = path.resolve(sourcePath);
  const sourceName = path.basename(absoluteSourcePath);
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "gxyun-pan-split-"));
  const archiveBase = `${sourceName}.zip`;
  const archivePath = path.join(tempDir, archiveBase);

  try {
    logInfo(
      `Creating split zip for ${sourceName} with ${splitSizeMb} MB parts...`,
    );
    await execFileAsync(
      "zip",
      ["-r", "-s", `${splitSizeMb}m`, archivePath, sourceName],
      {
        cwd: path.dirname(absoluteSourcePath),
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const entries = await readdir(tempDir);
    const parts = entries
      .filter((entry) => entry === archiveBase || /\.z\d\d$/i.test(entry))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
      .map((entry) => path.join(tempDir, entry));

    if (parts.length === 0) {
      throw new Error("Split archive creation produced no parts.");
    }

    logInfo(
      `Created ${parts.length} archive part(s): ${parts
        .map((part) => path.basename(part))
        .join(", ")}`,
    );

    return {
      tempDir,
      archivePath,
      parts,
    };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw new Error(`Failed to create split zip: ${error.message}`);
  }
}

async function sendRequest(url, { method, headers, body }) {
  const client = url.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        method,
        headers,
      },
      (res) => {
        const chunks = [];

        res.on("data", (chunk) => {
          chunks.push(chunk);
        });

        res.on("end", () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );

    req.on("error", (error) => {
      reject(error);
    });

    if (body === undefined) {
      req.end();
      return;
    }

    if (typeof body === "string" || Buffer.isBuffer(body)) {
      req.end(body);
      return;
    }

    body.on("error", (error) => {
      req.destroy(error);
    });
    body.pipe(req);
  });
}

async function request(action, { apiKey, authMode = "header", json, body, bodyHeaders } = {}) {
  if (!apiKey) {
    throw new Error(
      "Missing API key. Use --api-key, GXYUN_API_KEY, or `gxyun-pan config set-api-key`.",
    );
  }

  if (!["header", "query"].includes(authMode)) {
    throw new Error("Invalid auth mode. Expected `header` or `query`.");
  }

  const headers = {};

  const init = {
    method: "POST",
    headers,
  };

  if (body !== undefined) {
    if (bodyHeaders) {
      Object.assign(headers, bodyHeaders);
    }
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json ?? {});
    headers["Content-Length"] = String(Buffer.byteLength(body));
  }

  if (authMode === "header") {
    headers["X-API-KEY"] = apiKey;
  }

  const url = new URL(`${API_ROOT}${encodeURIComponent(action)}`);
  if (authMode === "query") {
    url.searchParams.set("api_key", apiKey);
  }

  let response;
  try {
    response = await sendRequest(url, {
      method: "POST",
      headers,
      body,
    });
  } catch (error) {
    throw new Error(`Network error: ${error.message}`);
  }

  const contentType = response.headers["content-type"] || "";
  const rawBody = response.body.toString("utf8");
  let payload = rawBody;

  if (contentType.includes("application/json")) {
    try {
      payload = JSON.parse(rawBody);
    } catch (error) {
      throw new Error(`Invalid JSON response: ${error.message}`);
    }
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    const message =
      typeof payload === "object" && payload !== null
        ? payload.message || JSON.stringify(payload)
        : String(payload);

    throw new Error(`HTTP ${response.statusCode}: ${message}`);
  }

  if (typeof payload === "object" && payload !== null && payload.code !== 0) {
    const error = new Error(`API ${payload.code}: ${payload.message || "Unknown error"}`);
    error.apiPayload = payload;
    error.apiCode = payload.code;
    error.apiMessage = payload.message || "Unknown error";
    throw error;
  }

  return payload;
}

async function uploadFile(apiKey, authMode, filePath, folderId) {
  const absolutePath = path.resolve(filePath);
  const fileStat = await stat(absolutePath);
  logInfo(`Uploading ${path.basename(absolutePath)} (${formatBytes(fileStat.size)})...`);
  const upload = buildUploadStream(
    absolutePath,
    path.basename(absolutePath),
    folderId,
  );
  const headerLength = upload.headerBuffers.reduce(
    (total, buffer) => total + buffer.length,
    0,
  );
  const contentLength = headerLength + fileStat.size + upload.closingBuffer.length;
  const body = Readable.from(iterateUploadBody(upload));

  return request("uploadUserFile", {
    apiKey,
    authMode,
    body,
    bodyHeaders: {
      "Content-Type": `multipart/form-data; boundary=${upload.boundary}`,
      "Content-Length": String(contentLength),
    },
  });
}

async function uploadWithAutoSplit(apiKey, authMode, sourcePath, options = {}) {
  const absolutePath = path.resolve(sourcePath);
  const sourceStat = await stat(absolutePath);
  logInfo(`Preparing upload for ${path.basename(absolutePath)} (${formatBytes(sourceStat.size)})`);
  const folderId = options.folder !== undefined ? Number(options.folder) : undefined;
  const splitSizeMb =
    options.splitSizeMb !== undefined ? Number(options.splitSizeMb) : DEFAULT_SPLIT_SIZE_MB;
  const splitThresholdBytes = splitSizeMb * 1024 * 1024;

  if (!Number.isFinite(splitSizeMb) || splitSizeMb <= 0) {
    fail("`--split-size-mb` must be a positive number.");
  }

  if (sourceStat.isFile() && sourceStat.size <= splitThresholdBytes) {
    logInfo("File is within single-upload size threshold, uploading directly.");
    return uploadFile(apiKey, authMode, absolutePath, folderId);
  }

  const archive = await createSplitArchive(absolutePath, splitSizeMb);

  try {
    const uploads = [];
    logInfo(`Starting multipart upload of ${archive.parts.length} part(s).`);

    for (const [index, partPath] of archive.parts.entries()) {
      logInfo(
        `Uploading part ${index + 1}/${archive.parts.length}: ${path.basename(partPath)}`,
      );
      const response = await uploadFile(apiKey, authMode, partPath, folderId);
      uploads.push({
        file: path.basename(partPath),
        response,
      });
    }

    logInfo("All parts uploaded successfully.");

    return {
      code: 0,
      message: "split upload success",
      data: {
        splitSizeMb,
        source: path.basename(absolutePath),
        parts: uploads,
      },
    };
  } finally {
    if (!options.keepParts) {
      logInfo("Cleaning up temporary split archive files.");
      await rm(archive.tempDir, { recursive: true, force: true });
    } else {
      logInfo(`Keeping split archive files at ${archive.tempDir}`);
    }
  }
}

async function handleConfig(positionals) {
  const subcommand = positionals[1];

  if (subcommand === "set-api-key") {
    const apiKey = positionals[2];
    if (!apiKey) {
      fail("Usage: gxyun-pan config set-api-key <apiKey>");
    }

    await saveConfig({ ...(await loadConfig()), apiKey });
    console.log(`Saved API key to ${getConfigPath()}`);
    return;
  }

  if (subcommand === "set-auth-mode") {
    const authMode = positionals[2];
    if (!["header", "query"].includes(authMode)) {
      fail("Usage: gxyun-pan config set-auth-mode <header|query>");
    }

    await saveConfig({ ...(await loadConfig()), authMode });
    console.log(`Saved auth mode to ${getConfigPath()}`);
    return;
  }

  if (subcommand === "show") {
    const config = await loadConfig();
    const masked = config.apiKey
      ? `${config.apiKey.slice(0, 4)}***${config.apiKey.slice(-4)}`
      : null;
    console.log(
      JSON.stringify(
        {
          configPath: getConfigPath(),
          hasApiKey: Boolean(config.apiKey),
          apiKeyPreview: masked,
          authMode: config.authMode || "header",
        },
        null,
        2,
      ),
    );
    return;
  }

  fail(
    "Unknown config command. Use `config set-api-key`, `config set-auth-mode`, or `config show`.",
  );
}

async function handleCommand(command, positionals, options) {
  const apiKey = await resolveApiKey(options);
  const authMode = await resolveAuthMode(options);

  switch (command) {
    case "init-root":
      try {
        return await request("createUserDirectory", {
          apiKey,
          authMode,
          json: options.folderPrefix ? { folder_prefix: options.folderPrefix } : {},
        });
      } catch (error) {
        if (
          error.apiCode === 500 &&
          typeof error.apiMessage === "string" &&
          error.apiMessage.includes("已经有同名文件夹")
        ) {
          return {
            code: 0,
            message: "根目录已存在",
            data: {
              already_exists: true,
            },
          };
        }

        throw error;
      }
    case "check-subscription":
      return request("checkSubscription", { apiKey, authMode, json: {} });
    case "ls":
      return request("getFileList", {
        apiKey,
        authMode,
        json: positionals[1] ? { folder_id: Number(positionals[1]) } : {},
      });
    case "mkdir":
      if (!positionals[1]) {
        fail("Usage: gxyun-pan mkdir <folderName> [--parent <folderId>]");
      }
      return request("createFolder", {
        apiKey,
        authMode,
        json: {
          folder_name: positionals[1],
          parent_folder_id:
            options.parent !== undefined ? Number(options.parent) : 0,
        },
      });
    case "upload": {
      const filePath = positionals[1];
      if (!filePath) {
        fail(
          "Usage: gxyun-pan upload <filePath> [--folder <folderId>] [--split-size-mb <mb>] [--keep-parts]",
        );
      }
      return uploadWithAutoSplit(apiKey, authMode, filePath, options);
    }
    case "delete":
      return request("deleteFile", {
        apiKey,
        authMode,
        json: requireAnyIds(
          options,
          "Usage: gxyun-pan delete [--file <id>]... [--folder <id>]...",
        ),
      });
    case "trash":
      return request("getRecycleFiles", { apiKey, authMode, json: {} });
    case "recover":
      return request("recoverFile", {
        apiKey,
        authMode,
        json: requireAnyIds(
          options,
          "Usage: gxyun-pan recover [--file <id>]... [--folder <id>]...",
        ),
      });
    case "purge":
      return request("permanentDelete", {
        apiKey,
        authMode,
        json: requireAnyIds(
          options,
          "Usage: gxyun-pan purge [--file <id>]... [--folder <id>]...",
        ),
      });
    case "share":
      if (!positionals[1]) {
        fail(
          "Usage: gxyun-pan share <fileId> [--password <pwd>] [--expire-days <days>]",
        );
      }
      return request("createShareLink", {
        apiKey,
        authMode,
        json: {
          file_id: positionals[1],
          ...(options.password ? { password: options.password } : {}),
          expire_days:
            options.expireDays !== undefined ? Number(options.expireDays) : -1,
        },
      });
    case "raw":
      if (!positionals[1]) {
        fail("Usage: gxyun-pan raw <action> [--data <json>]");
      }
      let rawData = {};
      if (options.data) {
        try {
          rawData = JSON.parse(options.data);
        } catch (error) {
          fail(`Invalid JSON for --data: ${error.message}`);
        }
      }
      return request(positionals[1], {
        apiKey,
        authMode,
        json: rawData,
      });
    default:
      fail(`Unknown command: ${command}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);

  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    return;
  }

  const { positionals, options } = parseArgs(argv);
  const command = positionals[0];

  if (!command) {
    printHelp();
    return;
  }

  if (command === "config") {
    await handleConfig(positionals);
    return;
  }

  const result = await handleCommand(command, positionals, options);
  console.log(JSON.stringify(result, null, 2));
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
const modulePath = __filename;

if (entryPath === modulePath) {
  main().catch((error) => {
    fail(error.message);
  });
}

module.exports = {
  getConfigDir,
  getConfigPath,
  loadConfig,
  logInfo,
  normalizeIds,
  parseArgs,
  request,
  buildUploadStream,
  iterateUploadBody,
  createSplitArchive,
  requireAnyIds,
  resolveAuthMode,
  resolveApiKey,
  saveConfig,
  uploadFile,
  uploadWithAutoSplit,
};
