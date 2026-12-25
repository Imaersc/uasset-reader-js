const fs = require("node:fs");
const path = require("node:path");
const { parentPort } = require("node:worker_threads");

const categoryRules = [
    ["maps", /\.umap$/i, null],
    ["materials", /\\(?:materials?|mat|materialtemp)\\/, /^(?:m_|mi_|mid_|mf_|mpc_|mtl_|ssp_)/],
    ["textures", /\\(?:textures?|combitextures)\\/, /^(?:t_|tex_|rt_|vt_|vat_|tc_)/],
    ["meshes", /\\(?:meshes|models)\\/, /^(?:sm_|sk_|skm_|mesh_|geo_)/],
    ["animation", /\\(?:animations?|anims?)\\/, /^(?:abp_|a_|an_|anim_|am_|bs_|ik_|skel_|pa_|seqanim_)/],
    ["cinematics", /\\(?:cinematics|camerapath|sequences?)\\/, /^(?:ls_|cine_|camerapath_)/],
    ["effects", /\\(?:niagara|fx|vfx|effects|particles)\\/, /^(?:ns_|ne_|fx_|ps_|vfx_)/],
    ["audio", /\\(?:wwise[^\\]*|audio|sounds?)\\/, /^(?:ak_|sfx_|snd_|audio_)/],
    ["blueprints", /\\(?:blueprints?|widgets)\\/, /^(?:bp_|bpi_|wbp_|bpc_|uw_|ui_)/],
    ["data", /\\(?:datatables?|dataassets?)\\/, /^(?:dt_|da_|pda_|curve_|va_)/]
];
const categories = ["all", ...categoryRules.map(function category(rule) { return rule[0]; }), "other"];
const packagePattern = /\.(uasset|umap)$/i;
const buildCandidates = [
    ["UE", "Engine", "Build", "Build.version"],
    ["Engine", "Build", "Build.version"]
];
const pageSize = 70;

function findEngine(root) {
    let directory = root;
    while (true) {
        for (const parts of buildCandidates) {
            const file = path.join(directory, ...parts);
            if (!fs.existsSync(file)) {
                continue;
            }
            try {
                const data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
                const numbers = [data.MajorVersion, data.MinorVersion, data.PatchVersion];
                if (numbers.every(Number.isInteger)) {
                    return { version: numbers.join("."), file };
                }
            } catch (error) {
                return { file, error: error.message };
            }
        }
        const parent = path.dirname(directory);
        if (parent === directory) {
            return null;
        }
        directory = parent;
    }
}

function resolveAsset(file, category) {
    if (typeof file !== "string" || !path.isAbsolute(file) || !packagePattern.test(file)) {
        throw new Error("Select a .uasset or .umap file.");
    }
    return { path: file, category, engine: findEngine(path.dirname(file)) };
}

function classify(relative, name) {
    if (/\.umap$/i.test(name)) {
        return "maps";
    }
    for (const [id, , prefix] of categoryRules) {
        if (prefix?.test(name)) {
            return id;
        }
    }
    const directory = "\\" + path.dirname(relative) + "\\";
    for (const [id, folder] of categoryRules) {
        if (folder.test(directory)) {
            return id;
        }
    }
    return "other";
}

class Catalog {
    constructor() {
        this.catalog = { root: "", entries: [] };
        this.lastSearch = undefined;
    }

    scan(directory, progress) {
        const root = fs.realpathSync(directory);
        const engine = findEngine(root);
        const entries = [];
        const counts = Object.fromEntries(categories.map(function item(id) { return [id, 0]; }));
        const pending = [""];
        let problems = 0;
        let lastUpdate = Date.now();

        while (pending.length) {
            const relative = pending.pop();
            let children;
            try {
                children = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
            } catch (error) {
                if (!relative) {
                    throw error;
                }
                problems += 1;
                continue;
            }
            for (const child of children) {
                const file = path.join(relative, child.name);
                if (child.isDirectory()) {
                    pending.push(file);
                } else if (child.isFile() && packagePattern.test(child.name)) {
                    const key = file.toLowerCase();
                    const category = classify(key, child.name.toLowerCase());
                    entries.push({ file, key, name: child.name, category });
                    counts[category] += 1;
                }
            }
            if (Date.now() - lastUpdate > 300) {
                progress?.(entries.length);
                lastUpdate = Date.now();
            }
        }
        entries.sort(function byPath(a, b) { return a.key < b.key ? -1 : Number(a.key > b.key); });
        counts.all = entries.length;
        this.catalog = { root, entries };
        this.lastSearch = undefined;
        return { root, counts, engine, problems };
    }

    search(query, category, page) {
        const phrase = query.trim().toLowerCase().replaceAll("/", "\\");
        if (this.lastSearch?.phrase !== phrase || this.lastSearch.category !== category) {
            const words = phrase.split(/\s+/).filter(Boolean);
            const matches = !words.length && category === "all" ? this.catalog.entries : this.catalog.entries.filter(function matchesQuery(entry) {
                return (category === "all" || category === entry.category) && words.every(function contains(word) {
                    return entry.key.includes(word);
                });
            });
            this.lastSearch = { phrase, category, matches };
        }
        const matches = this.lastSearch.matches;
        const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
        const current = Math.max(0, Math.min(Math.trunc(page) || 0, pageCount - 1));
        const items = matches.slice(current * pageSize, (current + 1) * pageSize).map(function toItem(entry) {
            return { file: entry.file, name: entry.name, category: entry.category };
        });
        return { items, page: current, pageCount, total: matches.length };
    }

    locate(file) {
        const key = file.toLowerCase();
        let start = 0;
        let end = this.catalog.entries.length;
        while (start < end) {
            const mid = Math.floor((start + end) / 2);
            if (this.catalog.entries[mid].key < key) {
                start = mid + 1;
            } else {
                end = mid;
            }
        }
        const entry = this.catalog.entries[start];
        if (entry?.key !== key) {
            throw new Error("The asset is absent from the current scan.");
        }
        return resolveAsset(path.join(this.catalog.root, entry.file), entry.category);
    }
}

function onRequest(catalog, message) {
    const { id, method, args } = message;
    try {
        let result;
        if (method === "scan") {
            result = catalog.scan(args[0], function report(count) { parentPort.postMessage({ progress: count }); });
        } else if (method === "search") {
            result = catalog.search(...args);
        } else if (method === "locate") {
            result = catalog.locate(...args);
        } else {
            throw new Error("Unknown catalog request.");
        }
        parentPort.postMessage({ id, result });
    } catch (error) {
        parentPort.postMessage({ id, error: error.message });
    }
}

if (parentPort && require.main === module) {
    parentPort.on("message", onRequest.bind(null, new Catalog()));
}
module.exports = { Catalog, categories, packagePattern, resolveAsset };
