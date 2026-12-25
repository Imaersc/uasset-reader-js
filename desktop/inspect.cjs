const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { parentPort, workerData } = require("node:worker_threads");
const { decodeFString, PropertyReader } = require("./properties.cjs");
const { summarizeStaticMesh } = require("./static-mesh.cjs");

const headerLimit = 32 * 1024 * 1024;
const propertyLimit = 2 * 1024 * 1024;
const detailPageSize = 100;
const sectionReadLimit = 500000;
const fortniteMainVersion = "601D1886AC644F84AA16D3DE0DEAC7D6";
const devNotesVersion = 260;
const versionFields = [
    "SavedByEngineVersion", "CompatibleWithEngineVersion", "EngineChangelist", "LegacyFileVersion",
    "LegacyUE3Version", "FileVersionUE4", "FileVersionUE5", "FileVersionLicenseeUE4"
];
const sectionsToRead = [
    ["names", "NameOffset", "NameCount", "readNames", 4],
    ["imports", "ImportOffset", "ImportCount", "readImports", 28],
    ["exports", "ExportOffset", "ExportCount", "readExportTable", 32],
    ["soft-paths", "SoftObjectPathsOffset", "SoftObjectPathsCount", "readSoftObjectPaths", 8],
    ["text", "GatherableTextDataOffset", "GatherableTextDataCount", "readLocalizedText", 8],
    ["dependencies", "DependsOffset", null, "readDepends", 4],
    ["soft-packages", "SoftPackageReferencesOffset", "SoftPackageReferencesCount", "readSoftPackageReferences", 4],
    ["searchable-names", "SearchableNamesOffset", null, "readSearchableNames", 4],
    ["thumbnails", "ThumbnailTableOffset", null, "readThumbnailIndex", 4],
    ["registry", "AssetRegistryDataOffset", null, "readRegistry", 4],
    ["type-hierarchies", "ImportTypeHierarchiesOffset", "ImportTypeHierarchiesCount", "readImportTypeHierarchies", 8],
    ["preload", "PreloadDependencyOffset", "PreloadDependencyCount", "readPreloadDependency", 4]
];
let inspector;

function readBytes(file, offset, count) {
    const buffer = Buffer.alloc(count);
    const handle = fs.openSync(file, "r");
    try {
        let size = 0;
        while (size < count) {
            const read = fs.readSync(handle, buffer, size, count - size, offset + size);
            if (!read) {
                break;
            }
            size += read;
        }
        return buffer.subarray(0, size);
    } finally {
        fs.closeSync(handle);
    }
}

function getCompanions(file) {
    const files = {};
    const base = file.slice(0, file.length - path.extname(file).length);
    for (const extension of [".uexp", ".ubulk", ".uptnl", ".m.ubulk", ".upayload"]) {
        const target = base + extension;
        const stat = fs.statSync(target, { throwIfNoEntry: false });
        if (stat?.isFile()) {
            files[extension.slice(1)] = { path: target, name: path.basename(target), size: stat.size };
        }
    }
    return files;
}

function engineVersion(value) {
    return typeof value === "string" && /^[1-9]\d*\.\d+\.\d+/.test(value) ? value.replace(/\+$/, "") : null;
}

function primaryExportIndex(reader, file) {
    const name = path.basename(file, path.extname(file));
    const exports = reader.uasset.exports;
    const exact = exports.findIndex(function match(item) { return item.bIsAsset && item.objectName === name; });
    const main = exact >= 0 ? exact : exports.findIndex(function isAsset(item) { return item.bIsAsset; });
    return main >= 0 ? main : exports.findIndex(function sameName(item) { return item.objectName === name && item.outerIndex === 0; });
}

function registeredAsset(reader, index) {
    const name = reader.uasset.exports[index]?.objectName;
    const registry = reader.uasset.assetRegistryData.data ?? [];
    return registry.find(function match(item) {
        return name && (item.ObjectPath === name || item.ObjectPath.endsWith("." + name));
    }) ?? (registry.length === 1 ? registry[0] : undefined);
}

function mainClass(reader, primaryIndex, registered) {
    const assetClass = registered?.ObjectClassName;
    if (assetClass) {
        return { name: assetClass.split(/[./]/).at(-1), source: "registry" };
    }
    const object = reader.uasset.exports[primaryIndex];
    const type = object && reader.resolveObjectClass(object);
    return type ? { name: type, source: "exports" } : null;
}

function fieldRows(fields, annotations) {
    return Object.entries(fields).map(function row([key, value]) {
        const found = annotations.find(function match(entry) { return entry.key === key || entry.key.startsWith(key + " "); });
        return { key, value, start: found?.start };
    });
}

function readReaderClass(file) {
    const window = {};
    const source = fs.readFileSync(file, "utf8");
    const symbols = { window, Error };
    vm.runInNewContext(source, symbols, { filename: file });
    return window.blueprintUE.uasset.ReaderUasset;
}

function desktopReader(Reader) {
    return class DesktopReader extends Reader {
        prepare(bytes) {
            this.bytes = bytes;
            this.limit = bytes.length;
            this.operations = 0;
            this.saveHexView = true;
            this.useLittleEndian = true;
            this.uasset.imports.Imports = [];
        }

        take(count) {
            if (++this.operations > sectionReadLimit) {
                throw new Error("The table exceeds the structured read limit.");
            }
            const start = this.currentIdx;
            const stop = start + count;
            if (!Number.isSafeInteger(count) || start < 0 || count < 0 || stop > this.limit) {
                throw new Error("Read outside the available section at byte " + start + ".");
            }
            this.currentIdx = stop;
            return this.bytes.subarray(start, stop);
        }

        readCountBytes(count) {
            return Array.from(this.take(count));
        }

        fstring(key) {
            const length = this.int32(key + " (fstring length)");
            if (!length) {
                return "";
            }
            const start = this.currentIdx;
            const bytes = this.take(length < 0 ? -2 * length : length);
            const value = decodeFString(bytes, length, this.useLittleEndian);
            this.addHexView(key, "fstring", value, start, this.currentIdx - 1);
            return value;
        }

        addHexView(...args) {
            if (this.uasset.hexView.length < 160000) {
                super.addHexView(...args);
            }
        }

        resolveObjectClass(exp) {
            const visited = new Set();
            let index = exp.classIndex;
            while (index > 0 && !visited.has(index)) {
                visited.add(index);
                index = this.uasset.exports[index - 1]?.classIndex;
            }
            const item = this.uasset.imports.Imports[-index - 1];
            return item?.objectName ?? "";
        }

        readRegistry() {
            const header = this.uasset.header;
            const hasDependencies = header.FileVersionUE4 >= 521 && !(header.PackageFlags & 0x00000200);
            const registry = this.uasset.assetRegistryData;
            this.currentIdx = header.AssetRegistryDataOffset;
            registry.DependencyDataOffset = hasDependencies ? this.int64("DependencyDataOffset") : 0;
            registry.data = [];
            const count = this.int32("AssetRegistryData Count");
            if (count < 0 || count > (this.limit - this.currentIdx) / 12) {
                throw new Error("Invalid asset registry object count.");
            }
            for (let index = 0; index < count; index += 1) {
                const item = { ObjectPath: this.fstring("ObjectPath"), ObjectClassName: this.fstring("ObjectClassName"), Tags: [] };
                const tags = this.int32("AssetRegistryData Tag Count");
                if (tags < 0 || tags > (this.limit - this.currentIdx) / 8) {
                    throw new Error("Invalid asset registry tag count.");
                }
                for (let tag = 0; tag < tags; tag += 1) {
                    item.Tags.push({ Key: this.fstring("key"), Value: this.fstring("value") });
                }
                registry.data.push(item);
            }
        }

        readCount(key, rowSize) {
            const count = this.int32(key);
            if (count < 0 || count > (this.limit - this.currentIdx) / rowSize) {
                throw new Error("Invalid entry count for " + key + ".");
            }
            return count;
        }

        readLocValue(key, depth) {
            if (depth > 12) {
                throw new Error("Localization metadata nesting exceeds the decoder limit.");
            }
            const type = this.int32(key + " type");
            switch (type) {
                case 0: return null;
                case 1: return Boolean(this.uint32(key));
                case 2: return this.fstring(key);
                case 3: {
                    const count = this.readCount(key + " count", 4);
                    const items = [];
                    for (let index = 0; index < count; index += 1) {
                        items.push(this.readLocValue(key + " #" + (index + 1), depth + 1));
                    }
                    return items;
                }
                case 4: return this.readLocMetadata(key, depth + 1);
                default: throw new Error("Unsupported localization metadata type " + type + ".");
            }
        }

        readLocMetadata(key, depth = 0) {
            const count = this.readCount(key + " count", 8);
            const entries = [];
            for (let index = 0; index < count; index += 1) {
                const name = this.fstring(key + " key");
                entries.push({ name, value: this.readLocValue(key + " value", depth) });
            }
            return entries;
        }

        readLocalizedText() {
            const h = this.uasset.header;
            const version = h.CustomVersions.find(function matches(item) { return item.key === fortniteMainVersion; });
            const hasDevNotes = version?.version >= devNotesVersion && !(h.PackageFlags & 0x80000000);
            this.currentIdx = h.GatherableTextDataOffset;
            for (let index = 0; index < h.GatherableTextDataCount; index += 1) {
                const key = "Text #" + (index + 1);
                const item = {
                    NamespaceName: this.fstring(key + " namespace"),
                    SourceData: {
                        SourceString: this.fstring(key + " source"),
                        SourceStringMetaData: this.readLocMetadata(key + " source metadata")
                    },
                    SourceSiteContexts: []
                };
                const count = this.readCount(key + " source sites", 24);
                for (let site = 0; site < count; site += 1) {
                    const context = {
                        KeyName: this.fstring(key + " site key"),
                        SiteDescription: this.fstring(key + " site description"),
                        IsEditorOnly: Boolean(this.uint32(key + " editor only")),
                        IsOptional: Boolean(this.uint32(key + " optional"))
                    };
                    if (hasDevNotes) {
                        context.DevNotes = this.fstring(key + " developer notes");
                    }
                    context.InfoMetaData = this.readLocMetadata(key + " site metadata");
                    context.KeyMetaData = this.readLocMetadata(key + " key metadata");
                    item.SourceSiteContexts.push(context);
                }
                this.uasset.gatherableTextData.push(item);
            }
        }

        readThumbnailIndex() {
            this.currentIdx = this.uasset.header.ThumbnailTableOffset;
            const count = this.int32("Thumbnails Count");
            if (count < 0 || count > (this.limit - this.currentIdx) / 12) {
                throw new Error("Invalid thumbnail count.");
            }
            for (let index = 0; index < count; index += 1) {
                this.uasset.thumbnails.Index.push({
                    AssetClassName: this.fstring("Thumbnail class"),
                    ObjectPathWithoutPackageName: this.fstring("Thumbnail object path"),
                    FileOffset: this.int32("Thumbnail image offset")
                });
            }
        }
    };
}

class Inspector {
    constructor(asset, parserPath) {
        const stat = fs.statSync(asset.path);
        if (!stat.isFile()) {
            throw new Error("The selected path is not a file.");
        }
        this.asset = asset;
        this.files = { file: { path: asset.path, name: path.basename(asset.path), size: stat.size }, ...getCompanions(asset.path) };
        this.sections = [];
        this.annotations = [];
        this.diagnostics = [];
        this.tableRows = {};
        this.indexedRanges = {};
        const Reader = desktopReader(readReaderClass(parserPath));
        this.reader = new Reader();
        this.data = this.reader.uasset;
    }

    open() {
        const main = this.files.file;
        const initial = readBytes(main.path, 0, Math.min(main.size, 65536));
        this.reader.prepare(initial);
        try {
            const error = this.reader.readHeader();
            if (error) {
                throw error;
            }
            const headerSize = this.data.header.TotalHeaderSize;
            if (headerSize < this.reader.currentIdx || headerSize > main.size) {
                throw new Error("The package header size is outside the file.");
            }
            this.addSection("summary", 0, this.reader.currentIdx);
            this.collectAnnotations("summary");
            const size = Math.min(headerSize, headerLimit);
            this.reader.prepare(size <= initial.length ? initial.subarray(0, size) : readBytes(main.path, 0, size));
            this.parseTables();
            this.addRawSections();
        } catch (error) {
            this.diagnostics.push({ section: "summary", message: error.message });
            this.addSection("summary", 0, Math.min(main.size, Math.max(this.reader.currentIdx, 24)));
            this.collectAnnotations("summary");
        }
        for (const [id, file] of Object.entries(this.files)) {
            this.addSection(id, 0, file.size, id);
        }

        const h = this.data.header;
        const versions = {
            saved: engineVersion(h.SavedByEngineVersion),
            compatible: engineVersion(h.CompatibleWithEngineVersion),
            family: h.FileVersionUE5 > 0 || h.LegacyFileVersion === -8 || h.LegacyFileVersion === -9 ? "UE5" :
                h.FileVersionUE4 > 0 ? "UE4" : null,
            project: this.asset.engine
        };
        this.primaryIndex = primaryExportIndex(this.reader, main.path);
        this.registered = registeredAsset(this.reader, this.primaryIndex);
        this.assetClass = mainClass(this.reader, this.primaryIndex, this.registered);
        const counts = {
            names: this.data.names.length,
            imports: this.data.imports.Imports.length,
            exports: this.data.exports.length,
            registry: this.data.assetRegistryData.data?.length ?? 0,
            text: this.data.gatherableTextData.length,
            thumbnails: this.data.thumbnails.Index.length
        };
        const totalSize = Object.values(this.files).reduce(function sum(bytes, file) { return bytes + file.size; }, 0);
        return {
            file: main, files: this.files, totalSize, category: this.asset.category, versions, assetClass: this.assetClass, counts,
            sections: this.sections, diagnostics: this.diagnostics
        };
    }

    parseTables() {
        const header = this.data.header;
        const offsets = Object.entries(header).filter(function offset([key, value]) {
            return key.endsWith("Offset") && Number(value) > 0 && Number(value) <= header.TotalHeaderSize;
        }).map(function numeric(entry) { return Number(entry[1]); });

        const available = this.reader.bytes.length;
        if (available < header.TotalHeaderSize) {
            this.diagnostics.push({ section: "summary", message: "Structured read is limited to the first 32 MiB of the package header." });
        }
        for (const [id, offsetKey, countKey, method, rowSize] of sectionsToRead) {
            const start = header[offsetKey];
            const count = countKey ? header[countKey] : 1;
            if (!(start > 0) || !(count > 0)) {
                continue;
            }
            const end = offsets.reduce(function next(boundary, offset) {
                return offset > start && offset < boundary ? offset : boundary;
            }, header.TotalHeaderSize);
            this.reader.limit = Math.min(end, available);
            this.reader.operations = 0;
            try {
                if (start > this.reader.limit || count > (this.reader.limit - start) / rowSize) {
                    throw new Error("The table size exceeds its available section.");
                }
                const error = this.reader[method]();
                if (error) {
                    throw error;
                }
                this.addSection(id, start, this.reader.currentIdx);
            } catch (error) {
                this.diagnostics.push({ section: id, message: error.message });
                this.addSection(id, start, end);
            }
            this.collectAnnotations(id);
        }
    }

    addRawSections() {
        const h = this.data.header;
        const ranges = [
            ["metadata", h.MetadataOffset], ["world-tile", h.WorldTileInfoDataOffset],
            ["data-resources", h.DataResourceOffset], ["registry-dependencies", this.data.assetRegistryData.DependencyDataOffset],
            ["export-data", h.TotalHeaderSize], ["bulk", h.BulkDataStartOffset], ["payload", h.PayloadTocOffset]
        ];
        const mainSize = this.files.file.size;
        const edges = [...ranges.map(function start(range) { return Number(range[1]); }),
            ...this.sections.map(function start(section) { return section.start; }), mainSize];
        for (const [id, rawStart] of ranges) {
            const start = Number(rawStart);
            if (!Number.isSafeInteger(start) || start <= 0 || start >= mainSize) {
                continue;
            }
            const end = edges.reduce(function next(boundary, offset) {
                return offset > start && offset < boundary ? offset : boundary;
            }, mainSize);
            this.addSection(id, start, end);
        }
    }

    addSection(id, start, end, source = "file") {
        if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start &&
            end <= this.files[source].size) {
            this.sections.push({ id, source, start, end });
        }
    }

    collectAnnotations(section) {
        for (const field of this.data.hexView) {
            this.annotations.push({ ...field, section });
        }
        if (["names", "imports", "exports"].includes(section)) {
            const ranges = [];
            for (const field of this.data.hexView) {
                const match = /^(?:Name|Import|Export) #(\d+):/.exec(field.key);
                if (match) {
                    const index = Number(match[1]) - 1;
                    ranges[index] ??= { start: field.start, end: field.stop + 1 };
                    ranges[index].end = field.stop + 1;
                }
            }
            this.indexedRanges[section] = ranges;
        }
        this.data.hexView.length = 0;
    }

    object(index) {
        const item = index < 0 ? this.data.imports.Imports[-index - 1] : this.data.exports[index - 1];
        return { index, name: item?.objectName, type: item?.className ?? (item && this.reader.resolveObjectClass(item)) };
    }

    objectPath(index) {
        const original = index;
        const names = [];
        const visited = new Set();
        let packageName;
        while (index && !visited.has(index)) {
            visited.add(index);
            const item = index < 0 ? this.data.imports.Imports[-index - 1] : this.data.exports[index - 1];
            if (!item?.objectName) {
                return null;
            }
            if (index < 0 && !item.outerIndex && item.className === "Package") {
                packageName = item.objectName;
            } else {
                names.unshift(item.objectName);
            }
            index = item.outerIndex;
        }
        if (index) {
            return null;
        }
        if (!packageName && original > 0) {
            packageName = this.data.header.FolderName;
        }
        if (!packageName?.startsWith("/") || !names.length) {
            return null;
        }
        const subobjects = names.length > 1 ? ":" + names.slice(1).join(".") : "";
        return packageName + "." + names[0] + subobjects;
    }

    exportRange(item) {
        const start = Number(item?.serialOffset);
        const size = Number(item?.serialSize);
        const end = start + size;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || !(size > 0)) {
            return null;
        }
        if (end <= this.files.file.size) {
            return { source: "file", start, end };
        }
        const header = this.data.header.TotalHeaderSize;
        if (this.files.uexp && start >= header && end - header <= this.files.uexp.size) {
            return { source: "uexp", start: start - header, end: end - header };
        }
        return null;
    }

    properties(index) {
        const item = this.data.exports[index];
        const range = this.exportRange(item);
        if (!range) {
            return { mode: "raw", reason: "unavailable" };
        }
        const h = this.data.header;
        if (h.PackageFlags & 0x00002000) {
            return { mode: "raw", reason: "unversioned", range };
        }
        const start = Number(item.scriptSerializationStartOffset);
        const stop = Number(item.scriptSerializationStopOffset);
        const modern = h.FileVersionUE5 >= 1012;
        if (modern && start === 0 && stop === 0) {
            return { mode: "raw", reason: "no-script", range };
        }
        const propertyStart = range.start + start;
        const propertySize = stop > start ? stop - start : range.end - propertyStart;
        if (propertySize <= 0 || propertyStart < range.start || propertyStart + propertySize > range.end) {
            return { mode: "raw", reason: "unavailable", range };
        }
        if (propertySize > propertyLimit) {
            return { mode: "raw", reason: "large", range };
        }
        const bytes = readBytes(this.files[range.source].path, propertyStart, propertySize);
        let decoded;
        if (modern) {
            const reader = new PropertyReader(bytes, this.reader, this.object.bind(this));
            decoded = reader.read();
        } else {
            const previous = this.reader.bytes;
            try {
                this.reader.bytes = bytes;
                decoded = { items: this.reader.decodePropertyRange(0, bytes.length) };
            } finally {
                this.reader.bytes = previous;
            }
        }
        return {
            mode: "properties", range, error: decoded.error,
            items: decoded.items.filter(function valid(tag) { return Number.isSafeInteger(tag.endOffset); })
                .map(function place(tag) {
                    return {
                        ...tag, startOffset: tag.startOffset + propertyStart,
                        valueOffset: tag.valueOffset + propertyStart, endOffset: tag.endOffset + propertyStart
                    };
                })
        };
    }

    thumbnail(index) {
        const item = this.data.thumbnails.Index[index];
        const main = this.files.file;
        const offset = item?.FileOffset;
        if (!(offset > 0) || offset + 12 > main.size) {
            return null;
        }
        const header = readBytes(main.path, offset, 12);
        const readInt32 = this.reader.useLittleEndian ? header.readInt32LE.bind(header) : header.readInt32BE.bind(header);
        const width = readInt32(0);
        const signedHeight = readInt32(4);
        const size = readInt32(8);
        const end = offset + 12 + size;
        if (size <= 0 || end > main.size || width <= 0 || width > 4096 || !signedHeight || Math.abs(signedHeight) > 4096) {
            return null;
        }
        const result = { width, height: Math.abs(signedHeight), size, range: { source: "file", start: offset, end } };
        if (size <= propertyLimit) {
            const data = readBytes(main.path, offset + 12, size);
            const png = data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
            const jpeg = data.subarray(0, 2).toString("hex") === "ffd8";
            if (png || jpeg) {
                result.image = "data:image/" + (png ? "png" : "jpeg") + ";base64," + data.toString("base64");
            }
        }
        return result;
    }

    overview() {
        if (!this.overviewData) {
            this.overviewData = {
                preview: this.assetPreview(),
                staticMesh: this.assetClass?.name === "StaticMesh" ? this.staticMeshOverview() : null
            };
        }
        return this.overviewData;
    }

    assetPreview() {
        const name = this.data.exports[this.primaryIndex]?.objectName ?? this.files.file.name.slice(0, -path.extname(this.files.file.name).length);
        const index = this.data.thumbnails.Index.findIndex(function match(item) {
            return item.ObjectPathWithoutPackageName === name;
        });
        if (index < 0 || !this.data.thumbnails.Index[index].FileOffset) {
            return { state: this.diagnostics.some(function failed(item) { return item.section === "thumbnails"; }) ? "unparsed" : "missing" };
        }
        try {
            const thumbnail = this.thumbnail(index);
            return thumbnail?.image ? { state: "decoded", ...thumbnail } : { state: "unparsed" };
        } catch (error) {
            return { state: "unparsed", error: error.message };
        }
    }

    staticMeshOverview() {
        const item = this.data.exports[this.primaryIndex];
        const properties = item && this.reader.resolveObjectClass(item) === "StaticMesh" ? this.properties(this.primaryIndex) : null;
        return summarizeStaticMesh({
            properties,
            registry: this.registered?.Tags,
            reader: this.reader,
            object: this.object.bind(this),
            objectPath: this.objectPath.bind(this),
            read: function payload(tag) {
                const data = readBytes(this.files[properties.range.source].path, tag.valueOffset, tag.size);
                if (data.length !== tag.size) {
                    throw new Error("The mesh property ends outside the available file.");
                }
                return data;
            }.bind(this)
        });
    }

    referenceRows() {
        const data = this.data;
        const rows = [];
        for (const entry of data.softObjectPaths ?? []) {
            rows.push({ group: "soft-paths", value: entry });
        }
        for (const entry of Array.isArray(data.softPackageReferences) ? data.softPackageReferences : []) {
            rows.push({ group: "soft-packages", value: entry });
        }
        for (const entry of data.depends.Depends ?? []) {
            rows.push({ group: "dependencies", value: this.object(entry.FPackageIndex) });
        }
        for (const entry of data.preloadDependency.data ?? []) {
            rows.push({ group: "preload", value: this.object(entry) });
        }
        for (const entry of data.searchableNames ?? []) {
            rows.push({ group: "searchable-names", value: entry });
        }
        for (const entry of data.importTypeHierarchies ?? []) {
            rows.push({ group: "type-hierarchies", value: entry });
        }
        return rows;
    }

    blueprint() {
        const exports = this.data.exports;
        const graphs = new Map();
        for (const [index, item] of exports.entries()) {
            if (this.reader.resolveObjectClass(item) === "EdGraph") {
                graphs.set(index + 1, { name: item.objectName, index, nodes: [] });
            }
        }
        for (const [index, item] of exports.entries()) {
            const graph = graphs.get(item.outerIndex);
            if (graph) {
                graph.nodes.push({ name: item.objectName, type: this.reader.resolveObjectClass(item), index });
            }
        }
        return [...graphs.values()];
    }

    rows(id) {
        const data = this.data;
        switch (id) {
            case "names": return data.names;
            case "imports": return data.imports.Imports;
            case "exports":
            case "properties":
                this.tableRows.exports ??= data.exports.map(function describe(item) {
                    return { ...item, type: this.reader.resolveObjectClass(item), range: this.exportRange(item) };
                }.bind(this));
                return this.tableRows.exports;
            case "references": return (this.tableRows.references ??= this.referenceRows());
            case "registry": return data.assetRegistryData.data ?? [];
            case "text": return data.gatherableTextData;
            case "thumbnails": return data.thumbnails.Index;
            case "blueprint": return (this.tableRows.blueprint ??= this.blueprint());
            default: return [];
        }
    }

    detail(id, page = 0, index, query = "") {
        if (id === "overview") {
            return { overview: this.overview() };
        }
        if (id === "version") {
            const fields = Object.fromEntries(versionFields.filter(function available(key) {
                return Object.hasOwn(this.data.header, key);
            }.bind(this)).map(function item(key) {
                const value = this.data.header[key];
                const display = key.endsWith("EngineVersion") ? engineVersion(value) : value;
                return [key, display];
            }.bind(this)));
            return {
                fields: fieldRows(fields, this.annotations),
                headerFields: fieldRows(this.data.header, this.annotations)
            };
        }
        const rows = this.rows(id);
        const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
        const matches = [];
        for (let row = 0; row < rows.length; row += 1) {
            if (!needle || json(rows[row]).toLowerCase().includes(needle)) {
                matches.push(row);
            }
        }
        const pages = Math.max(1, Math.ceil(matches.length / detailPageSize));
        if (index === null && page === null && id === "properties" && !needle && this.primaryIndex >= 0) {
            index = this.primaryIndex;
        }
        const requestedPage = page ?? Math.floor(matches.indexOf(index) / detailPageSize);
        const current = Math.max(0, Math.min(Math.trunc(requestedPage) || 0, pages - 1));
        const position = index === null || index === undefined ? matches[current * detailPageSize] : index;
        const item = rows[position];
        const binaryId = id === "properties" ? "exports" : id;
        const selection = item ? {
            item, index: position, range: this.indexedRanges[binaryId]?.[position], binaryId
        } : null;
        if (selection && id === "properties") {
            selection.properties = this.properties(position);
        } else if (selection && id === "thumbnails") {
            selection.thumbnail = this.thumbnail(position);
        }
        return {
            page: current, pages, count: matches.length, selection,
            items: matches.slice(current * detailPageSize, (current + 1) * detailPageSize).map(function row(itemIndex) {
                const item = rows[itemIndex];
                return { index: itemIndex, label: this.rowLabel(id, item, itemIndex), type: item.type ?? item.className ?? item.group };
            }.bind(this))
        };
    }

    rowLabel(id, item, index) {
        if (id === "references") {
            const value = item.value;
            return typeof value === "string" ? value : value.name ?? value.AssetPathName ?? value.assetPathName ?? value.PackageName ?? "#" + (index + 1);
        }
        return item.objectName ?? item.Name ?? item.name ?? item.ObjectPath ?? item.SourceData?.SourceString ??
            item.ObjectPathWithoutPackageName ?? "#" + (index + 1);
    }

    hex(source, start, length) {
        const file = Object.hasOwn(this.files, source) ? this.files[source] : null;
        if (!file || !Number.isSafeInteger(start) || start < 0 || start > file.size || !Number.isInteger(length) || length < 0 || length > 2048) {
            throw new Error("Invalid hexadecimal page.");
        }
        const bytes = readBytes(file.path, start, Math.min(length, file.size - start));
        const fields = source === "file" ? this.annotations.filter(function inPage(entry) {
            return entry.stop >= start && entry.start < start + bytes.length;
        }) : [];
        return { bytes: bytes.toString("hex"), fields, start };
    }
}

function json(value) {
    return JSON.stringify(value, function convert(key, item) { return typeof item === "bigint" ? item.toString() : item; });
}

function onRequest(message) {
    const { id, method, args } = message;
    try {
        let result;
        if (method === "open") {
            inspector = new Inspector(args[0], workerData.parserPath);
            result = inspector.open();
        } else if (method === "detail") {
            result = inspector.detail(...args);
        } else if (method === "hex") {
            result = inspector.hex(...args);
        } else {
            throw new Error("Unknown asset request.");
        }
        parentPort.postMessage({ id, result });
    } catch (error) {
        parentPort.postMessage({ id, error: error.message });
    }
}

if (parentPort && require.main === module) {
    parentPort.on("message", onRequest);
}
module.exports = { Inspector, json };
