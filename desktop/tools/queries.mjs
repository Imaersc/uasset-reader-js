import path from "node:path";
import { z } from "zod";
import catalogModule from "../catalog.cjs";
import inspectModule from "../inspect.cjs";
import defaults from "../default-config.json" with { type: "json" };

const { Catalog, categories, resolveAsset } = catalogModule;
const { Inspector } = inspectModule;
const parserFilename = "uasset-reader.js";
const parserDirectory = process.versions.electron ? process.resourcesPath : path.resolve(import.meta.dirname, "../../dist");
const parser = path.join(parserDirectory, parserFilename);
const filePath = z.string().min(1).describe("Path to a .uasset or .umap file.");
const pageNumber = z.number().int().nonnegative().describe("Zero-based page number.");

const inspectInput = z.object({
    file: filePath,
    section: z.enum(defaults.visibleDetails).default("overview"),
    page: pageNumber.optional(),
    index: z.number().int().nonnegative().optional().describe("Zero-based table index."),
    query: z.string().default(""),
    includeImage: z.boolean().default(false).describe("Include embedded PNG or JPEG data when available.")
});
const hexInput = z.object({
    file: filePath,
    source: z.string().min(1).default("file").describe("File key from inspect_asset, such as file or uexp."),
    offset: z.number().int().nonnegative().default(0).describe("Byte offset in the selected file."),
    length: z.number().int().nonnegative().default(256).describe("Number of bytes to read, up to 2048.")
});
const scanInput = z.object({
    directory: z.string().min(1).describe("Directory to scan for Unreal packages."),
    category: z.enum(categories).default("all"),
    query: z.string().default(""),
    page: pageNumber.default(0)
});

function inspect({ file, section, page, index, query, includeImage }) {
    if (section === "overview" && (page !== undefined || index !== undefined || query)) {
        throw new Error("Select a table section to use page, index or query.");
    }
    const inspector = new Inspector(resolveAsset(path.resolve(file)), parser);
    const asset = inspector.open();
    if (section === "overview") {
        const overview = inspector.overview();
        if (!includeImage) {
            delete overview.preview.image;
        }
        return { asset, overview };
    }
    const detail = inspector.detail(section, page ?? null, index ?? null, query);
    if (!includeImage && detail.selection?.thumbnail) {
        delete detail.selection.thumbnail.image;
    }
    return { asset, section, detail };
}

function hex({ file, source, offset, length }) {
    const inspector = new Inspector(resolveAsset(path.resolve(file)), parser);
    inspector.open();
    return inspector.hex(source, offset, length);
}

function scan({ directory, category, query, page }) {
    const catalog = new Catalog();
    const summary = catalog.scan(path.resolve(directory));
    return { catalog: summary, results: catalog.search(query, category, page) };
}

const queries = {
    inspect: {
        tool: "inspect_asset",
        description: "Read an Unreal package summary or a detail section. The overview includes static mesh metrics when available.",
        input: inspectInput,
        run: inspect
    },
    hex: {
        tool: "read_asset_hex",
        description: "Read a page of raw bytes and known field offsets from an Unreal package or its companion files.",
        input: hexInput,
        run: hex
    },
    scan: {
        tool: "scan_assets",
        description: "Scan a directory for Unreal packages and filter the results by category or search text.",
        input: scanInput,
        run: scan
    }
};

export { queries };
