const fs = require("node:fs/promises");
const path = require("node:path");

const limit = 100;
const packagePattern = /\.(uasset|umap)$/i;

function key(file) {
    const normalized = path.normalize(file);
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function valid(entry) {
    return entry && typeof entry.path === "string" && path.isAbsolute(entry.path) &&
        packagePattern.test(entry.path) && typeof entry.openedAt === "string" &&
        Number.isFinite(Date.parse(entry.openedAt));
}

class OpenHistory {
    constructor(directory) {
        this.directory = directory;
        this.file = path.join(directory, "history.json");
        this.entries = [];
        this.pending = Promise.resolve();
        this.loaded = false;
    }

    async load() {
        if (!this.loaded) {
            try {
                const text = await fs.readFile(this.file, "utf8");
                const entries = JSON.parse(text.replace(/^\uFEFF/, ""));
                if (!Array.isArray(entries)) {
                    throw new Error("The history file must contain a JSON array.");
                }
                const recent = new Map();
                for (const entry of entries.filter(valid)) {
                    const id = key(entry.path);
                    if (!recent.has(id)) {
                        recent.set(id, { path: entry.path, openedAt: entry.openedAt });
                    }
                }
                this.entries = [...recent.values()].slice(0, limit);
            } catch (error) {
                if (error.code !== "ENOENT") {
                    this.loadError = error.message;
                }
            }
            this.loaded = true;
        }
        return { entries: this.entries, error: this.loadError };
    }

    read() {
        return this.enqueue(this.load.bind(this));
    }

    record(file) {
        return this.enqueue(this.save.bind(this, file));
    }

    enqueue(action) {
        const operation = this.pending.then(action);
        this.pending = operation.catch(function continueQueue() {});
        return operation;
    }

    async save(file) {
        await this.load();
        const id = key(file);
        const retained = this.entries.filter(function other(entry) { return key(entry.path) !== id; });
        this.entries = [{ path: file, openedAt: new Date().toISOString() }, ...retained].slice(0, limit);
        if (this.loadError) {
            return { entries: this.entries, error: this.loadError };
        }
        const temp = this.file + "." + process.pid + ".tmp";
        try {
            await fs.mkdir(this.directory, { recursive: true });
            await fs.writeFile(temp, JSON.stringify(this.entries, null, 2) + "\n", "utf8");
            await fs.rename(temp, this.file);
            return { entries: this.entries };
        } catch (error) {
            return { entries: this.entries, error: error.message };
        }
    }
}

module.exports = { OpenHistory, packagePattern };
