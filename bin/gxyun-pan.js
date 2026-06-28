#!/usr/bin/env node

const { mkdir, readFile, stat, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const process = require("node:process");

const API_ROOT =
  "https://www.guanxingyun.com/addons?_plugin=gxyun_pan&_controller=index&_action=";
const CONFIG_DIR_NAME = "gxyun-pan-cli";
const CONFIG_FILE_NAME = "config.json";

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
  gxyun-pan upload <filePath> [--folder <folderId>]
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

async function request(action, { apiKey, authMode = "header", json, formData } = {}) {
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

  if (formData) {
    init.body = formData;
  } else {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(json ?? {});
  }

  if (authMode === "header") {
    headers["X-API-KEY"] = apiKey;
  }

  const url = new URL(`${API_ROOT}${encodeURIComponent(action)}`);
  if (authMode === "query") {
    url.searchParams.set("api_key", apiKey);
  }

  const response = await fetch(url, init);
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === "object" && payload !== null
        ? payload.message || JSON.stringify(payload)
        : String(payload);

    throw new Error(`HTTP ${response.status}: ${message}`);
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
        fail("Usage: gxyun-pan upload <filePath> [--folder <folderId>]");
      }

      const absolutePath = path.resolve(filePath);
      await stat(absolutePath);
      const formData = new FormData();
      const file = new File([await readFile(absolutePath)], path.basename(absolutePath));
      formData.set("file", file);
      if (options.folder) {
        formData.set("folder_id", String(Number(options.folder)));
      }

      return request("uploadUserFile", { apiKey, authMode, formData });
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
  normalizeIds,
  parseArgs,
  request,
  requireAnyIds,
  resolveAuthMode,
  resolveApiKey,
  saveConfig,
};
