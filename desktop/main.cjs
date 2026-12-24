const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { categories, findEngine } = require("./catalog.cjs");
const { OpenHistory, packagePattern } = require("./history.cjs");
const defaults = require("./default-config.json");
const strings = require("./ui/zh-CN.json");

const appData = (process.platform === "win32" && process.env.APPDATA) || app.getPath("appData");
const userDirectory = path.join(appData, "uasset-reader-js");
const configPath = path.join(userDirectory, "config.json");
const parserPath = app.isPackaged ? path.join(process.resourcesPath, "uasset-reader.js") :
    path.join(__dirname, "..", "dist", "uasset-reader.js");
const history = new OpenHistory(userDirectory);
let catalog;
let inspector;
let selectionRequest = 0;

class WorkerClient {
    constructor(file, data, onProgress) {
        this.pending = new Map();
        this.counter = 0;
        this.worker = new Worker(path.join(__dirname, file), { workerData: data });
        this.worker.on("message", this.receive.bind(this, onProgress));
        this.worker.on("error", this.rejectPending.bind(this));
        this.worker.on("exit", this.closed.bind(this));
    }

    receive(onProgress, message) {
        if (message.progress !== undefined) {
            onProgress?.(message.progress);
            return;
        }
        const pending = this.pending.get(message.id);
        if (!pending) {
            return;
        }
        this.pending.delete(message.id);
        if (message.error) {
            pending.reject(new Error(message.error));
        } else {
            pending.resolve(message.result);
        }
    }

    call(method, ...args) {
        if (this.failure) {
            return Promise.reject(this.failure);
        }
        this.counter += 1;
        const id = this.counter;
        return new Promise(function send(resolve, reject) {
            this.worker.postMessage({ id, method, args });
            this.pending.set(id, { resolve, reject });
        }.bind(this));
    }

    rejectPending(error) {
        this.failure = error;
        for (const { reject } of this.pending.values()) {
            reject(error);
        }
        this.pending.clear();
    }

    closed(code) {
        this.rejectPending(new Error("The worker stopped (" + code + ")."));
    }

    stop() {
        this.worker.terminate();
    }
}

async function readConfiguration() {
    try {
        await fs.mkdir(userDirectory, { recursive: true });
        try {
            await fs.copyFile(path.join(__dirname, "default-config.json"), configPath, require("node:fs").constants.COPYFILE_EXCL);
        } catch (error) {
            if (error.code !== "EEXIST") {
                throw error;
            }
        }

        const contents = (await fs.readFile(configPath, "utf8")).replace(/^\uFEFF/, "");
        const user = JSON.parse(contents);
        if (!user || typeof user !== "object" || Array.isArray(user)) {
            throw new Error("The configuration must be a JSON object.");
        }
        const config = { ...defaults };
        const issues = [];
        for (const [key, value] of Object.entries(user)) {
            if (key === "rootDirectory" && typeof value === "string" && (value === "" || path.isAbsolute(value))) {
                config[key] = value;
            } else if (key === "defaultAssetCategory" && categories.includes(value)) {
                config[key] = value;
            } else if (key === "defaultDetail" && defaults.visibleDetails.includes(value)) {
                config[key] = value;
            } else if (key === "visibleDetails" && Array.isArray(value) && value.length &&
                value.every(function isDetail(id) { return defaults.visibleDetails.includes(id); })) {
                config[key] = [...new Set(value)];
            } else if (key === "defaultDetailByAssetClass" && value && typeof value === "object" && !Array.isArray(value) &&
                Object.values(value).every(function isDetail(id) { return defaults.visibleDetails.includes(id); })) {
                config[key] = value;
            } else if (key === "defaultBinarySection" && typeof value === "string" && /^[a-z][a-z0-9.-]*$/.test(value)) {
                config[key] = value;
            } else {
                issues.push(key);
            }
        }
        return { config, path: configPath, categories, strings, issues };
    } catch (error) {
        return { config: defaults, path: configPath, categories, strings, error: error.message, issues: [] };
    }
}

async function openConfiguration() {
    await readConfiguration();
    await fs.access(configPath);
    if (process.platform === "win32") {
        const child = spawn(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "notepad.exe"),
            [configPath], { detached: true, stdio: "ignore" });
        await new Promise(function checkLaunch(resolve, reject) {
            child.once("error", reject);
            child.once("spawn", resolve);
        });
        child.unref();
    } else {
        const result = await shell.openPath(configPath);
        if (result) {
            throw new Error(result);
        }
    }
}

async function chooseDirectory(event) {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
        properties: ["openDirectory"]
    });
    return result.filePaths[0];
}

async function choosePackage(event) {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
        properties: ["openFile"],
        filters: [{ name: "Unreal packages", extensions: ["uasset", "umap"] }]
    });
    return result.filePaths[0];
}

async function scanDirectory(event, directory) {
    catalog?.stop();
    catalog = null;
    if (!directory) {
        return null;
    }
    const worker = new WorkerClient("catalog.cjs", null, function report(count) {
        if (catalog === worker && !event.sender.isDestroyed()) {
            event.sender.send("scan-progress", count);
        }
    });
    catalog = worker;
    return worker.call("scan", directory);
}

async function inspectPackage(event, target, indexed) {
    const request = ++selectionRequest;
    if (indexed && !catalog) {
        throw new Error("The scan is no longer available.");
    }
    const asset = indexed ? await catalog.call("locate", target) : { path: target };
    if (request !== selectionRequest) {
        throw new Error("A newer asset was selected.");
    }
    if (!path.isAbsolute(asset.path) || !packagePattern.test(asset.path)) {
        throw new Error("Select a .uasset or .umap file.");
    }
    if (!indexed) {
        asset.engine = findEngine(path.dirname(asset.path));
    }
    inspector?.stop();
    inspector = new WorkerClient("inspect.cjs", { parserPath });
    const report = await inspector.call("open", asset);
    if (request !== selectionRequest) {
        throw new Error("A newer asset was selected.");
    }
    return { asset: report, history: await history.record(report.file.path) };
}

function askCatalog(event, ...args) {
    return catalog?.call("search", ...args) ?? { items: [], page: 0, pageCount: 1, total: 0 };
}

function readDetail(event, ...args) {
    return inspector.call("detail", ...args);
}

function readHex(event, ...args) {
    return inspector.call("hex", ...args);
}

function createWindow() {
    const window = new BrowserWindow({
        title: "UAsset Reader",
        width: 1500,
        height: 950,
        minWidth: 1060,
        minHeight: 680,
        backgroundColor: "#101419",
        icon: path.join(__dirname, "ui", "app.png"),
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, "preload.cjs"),
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    window.setMenu(null);
    window.webContents.setWindowOpenHandler(function deny() { return { action: "deny" }; });
    window.webContents.on("will-navigate", function blockNavigation(event) { event.preventDefault(); });
    window.loadFile(path.join(__dirname, "ui", "index.html")).catch(function loadFailed(error) {
        dialog.showErrorBox("UAsset Reader", error.message);
    });
}

function start() {
    ipcMain.handle("config-read", readConfiguration);
    ipcMain.handle("config-edit", openConfiguration);
    ipcMain.handle("history-read", history.read.bind(history));
    ipcMain.handle("directory-choose", chooseDirectory);
    ipcMain.handle("package-choose", choosePackage);
    ipcMain.handle("directory-scan", scanDirectory);
    ipcMain.handle("catalog-search", askCatalog);
    ipcMain.handle("package-open", inspectPackage);
    ipcMain.handle("package-detail", readDetail);
    ipcMain.handle("package-hex", readHex);
    createWindow();
}

function focusWindow() {
    const window = BrowserWindow.getAllWindows()[0];
    if (window) {
        if (window.isMinimized()) {
            window.restore();
        }
        window.focus();
    }
}

if (app.requestSingleInstanceLock()) {
    app.on("second-instance", focusWindow);
    app.on("window-all-closed", function quit() { app.quit(); });
    app.whenReady().then(start).catch(function startupError(error) {
        dialog.showErrorBox("UAsset Reader", error.message);
        app.quit();
    });
} else {
    app.quit();
}
