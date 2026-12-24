const ui = Object.fromEntries(Array.from(document.querySelectorAll("[id]"), function map(element) {
    return [element.id, element];
}));
const api = window.reader;
const hexPageSize = 512;
const formatter = new Intl.NumberFormat("zh-CN");
const historyDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false });
let strings = {};
const state = {
    config: null, category: "all", catalog: null, root: "", asset: null, activePath: "",
    page: "library", source: "scan", history: [], scanning: false,
    lists: { scan: { page: 0, query: "" }, history: { page: 0, query: "" } },
    scanId: 0, searchId: 0, assetId: 0, detailId: 0, hexId: 0,
    detail: "", detailQuery: "", detailBody: null,
    section: null, hexStart: 0, highlight: null, meshLod: null, scanSummary: ""
};

function t(key, values = {}) {
    return (strings[key] ?? key).replace(/\{(\w+)\}/g, function substitute(match, name) { return values[name] ?? match; });
}

function label(group, id) {
    return strings[group]?.[id] ?? id;
}

function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) {
        element.className = className;
    }
    if (text !== undefined) {
        element.textContent = text;
    }
    return element;
}

function button(text, className, onClick) {
    const element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", onClick);
    return element;
}

function serial(value) {
    if (typeof value === "string") {
        return value;
    }
    if (value === null || value === undefined) {
        return t("unknownVersion");
    }
    return JSON.stringify(value, function bigint(key, item) { return typeof item === "bigint" ? item.toString() : item; }, 2);
}

function readableOffset(value) {
    return "0x" + value.toString(16).toUpperCase().padStart(8, "0");
}

function sizeLabel(size) {
    return size < 1024 ? formatter.format(size) + " B" : size < 1048576 ?
        (size / 1024).toFixed(1) + " KiB" : (size / 1048576).toFixed(1) + " MiB";
}

function versionNumber(value) {
    return value?.split("-")[0] ?? t("unknownVersion");
}

function fillTranslations() {
    for (const element of document.querySelectorAll("[data-i18n]")) {
        element.textContent = t(element.dataset.i18n);
    }
    for (const element of document.querySelectorAll("[data-placeholder]")) {
        const value = t(element.dataset.placeholder);
        element.placeholder = value;
        element.setAttribute("aria-label", value);
    }
    for (const element of document.querySelectorAll("[data-label]")) {
        element.setAttribute("aria-label", t(element.dataset.label));
        element.title = t(element.dataset.label);
    }
    ui["jump-offset"].setAttribute("aria-label", t("offset"));
}

function notice(key, message) {
    ui.notice.hidden = !key;
    ui.notice.textContent = key ? t(key) + (message ? " · " + message : "") : "";
}

function status(text) {
    ui.status.textContent = text;
}

function setStatusEngine(build) {
    ui["status-engine"].textContent = build?.version ? t("projectEngine") + " · UE " + build.version : "";
    ui["status-engine"].title = build?.file ?? "";
}

function errorMessage(error) {
    return error.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
}

function showPage(page) {
    state.page = page;
    for (const name of ["library", "inspection"]) {
        const selected = page === name;
        const tab = ui[name + "-tab"];
        tab.setAttribute("aria-selected", selected);
        tab.tabIndex = selected ? 0 : -1;
        ui[name + "-page"].hidden = !selected;
    }
    refreshEngine();
}

function refreshEngine() {
    const build = state.page === "inspection" ? state.asset?.versions.project : state.catalog?.engine;
    setStatusEngine(build);
}

function renderCategories() {
    const show = state.source === "scan" && state.catalog !== null;
    ui["asset-categories"].hidden = !show;
    ui.categories.replaceChildren(...(show ? state.categories : []).map(function item(id) {
        const row = button(label("categories", id), "nav-item", function select() { selectCategory(id); });
        row.dataset.category = id;
        row.setAttribute("aria-current", id === state.category);
        row.append(node("span", "nav-count", formatter.format(state.catalog.counts[id])));
        return row;
    }));
}

function renderDetailsNavigation() {
    const primary = [];
    const technical = [];
    for (const id of state.config.visibleDetails) {
        const row = button(label("details", id), "nav-item", function select() { openDetail(id); });
        row.dataset.detail = id;
        row.disabled = !state.asset;
        row.setAttribute("aria-current", id === state.detail);
        (id === "overview" || id === "version" ? primary : technical).push(row);
    }
    ui.details.replaceChildren(...primary);
    ui["technical-nav"].replaceChildren(...technical);
    ui["show-binary"].disabled = !state.asset;
    if (technical.some(function current(row) { return row.dataset.detail === state.detail; })) {
        ui["technical-details"].open = true;
    }
}

function setBinaryVisible(visible) {
    ui["binary-panel"].hidden = !visible;
    ui["inspection-page"].classList.toggle("summary-layout", !visible);
}

function updateLibraryControls() {
    const scan = state.source === "scan";
    ui["scan-source"].setAttribute("aria-current", scan);
    ui["history-source"].setAttribute("aria-current", !scan);
    ui["scan-total"].textContent = state.catalog ? formatter.format(state.catalog.counts.all) : "";
    ui["history-total"].textContent = state.history.length ? formatter.format(state.history.length) : "";
    ui["scan-tools"].hidden = !scan;
    ui.rescan.disabled = !state.root || state.scanning;
    ui.root.textContent = state.root || t("unscanned");
    ui.root.title = state.root;
    ui["catalog-heading"].textContent = t(scan ? "scanResults" : "history");
    ui["path-column"].textContent = t(scan ? "relativePath" : "absolutePath");
    ui["scan-state"].textContent = scan ? state.scanSummary : "";
    ui["catalog-heading"].closest(".catalog").classList.toggle("is-history", !scan);
    ui.search.placeholder = t(scan ? "search" : "searchHistory");
    ui.search.setAttribute("aria-label", ui.search.placeholder);
    ui.search.disabled = scan ? !state.catalog : !state.history.length;
    renderCategories();
}

function selectSource(source) {
    state.source = source;
    ui.search.value = state.lists[source].query;
    refreshLibrary(state.lists[source].page);
}

function updateHistory(snapshot) {
    state.history = snapshot.entries;
    if (snapshot.error) {
        notice("historyFailed", snapshot.error);
    }
}

function pathsEqual(left, right) {
    return Boolean(left && right && left.replaceAll("/", "\\").toLowerCase() === right.replaceAll("/", "\\").toLowerCase());
}

function renderSelectedFile() {
    for (const row of ui["asset-list"].querySelectorAll(".asset-row")) {
        row.setAttribute("aria-current", pathsEqual(row.dataset.path, state.activePath));
    }
}

function renderCatalog(result) {
    const scan = state.source === "scan";
    const hasEntries = scan ? Boolean(state.catalog?.counts.all) : Boolean(state.history.length);
    state.lists[state.source].page = result.page;
    ui["catalog-count"].textContent = hasEntries ? t("fileTotal", { count: formatter.format(result.total) }) : "";
    ui["catalog-columns"].hidden = !hasEntries;
    ui["catalog-footer"].hidden = !(scan && state.scanSummary) && result.pageCount <= 1;
    ui["catalog-pages"].hidden = result.pageCount <= 1;
    ui["asset-page"].textContent = result.page + 1 + " / " + result.pageCount;
    ui["assets-prev"].disabled = result.page <= 0;
    ui["assets-next"].disabled = result.page + 1 >= result.pageCount;
    ui["asset-list"].replaceChildren(...result.items.map(function item(entry) {
        const file = scan ? entry.file : entry.path;
        const title = scan ? entry.name : file.split(/[\\/]/).at(-1);
        const absolute = scan ? state.root.replace(/[\\/]$/, "") + "\\" + file : file;
        const parent = scan ? file.split("\\").slice(0, -1).join("\\") || "." : absolute;
        const row = button(undefined, "asset-row", function select() {
            openAsset(file, function request() { return api.open(file, scan); });
        });
        row.dataset.file = file;
        row.dataset.path = absolute;
        row.title = absolute;
        row.append(node("span", "", title), node("span", "", parent));
        if (!scan) {
            const date = new Date(entry.openedAt);
            row.append(node("span", "", historyDate.format(date)));
        }
        return row;
    }));
    renderSelectedFile();
    ui["asset-list"].scrollTop = 0;
    ui["asset-list"].inert = false;
    if (!result.items.length) {
        const key = scan ? scanEmptyKey() : state.history.length ? "noneFound" : "noHistory";
        ui["asset-list"].append(node("p", "empty", t(key)));
    }
}

function scanEmptyKey() {
    if (state.catalog) {
        return state.catalog.counts.all ? "noneFound" : "emptyFolder";
    }
    if (state.scanning) {
        return "scanStarting";
    }
    return state.root ? "scanFailed" : "noCatalog";
}

function historySearch(query, page) {
    const words = query.toLowerCase().replaceAll("/", "\\").trim().split(/\s+/).filter(Boolean);
    const matches = state.history.filter(function match(entry) {
        const text = entry.path.toLowerCase();
        return words.every(function contains(word) { return text.includes(word); });
    });
    const pageSize = 50;
    const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
    const current = Math.max(0, Math.min(page, pageCount - 1));
    return { items: matches.slice(current * pageSize, (current + 1) * pageSize), page: current, pageCount, total: matches.length };
}

async function refreshLibrary(page) {
    const id = ++state.searchId;
    updateLibraryControls();
    const query = state.lists[state.source].query;
    if (state.source === "history") {
        renderCatalog(historySearch(query, page));
        return;
    }
    if (!state.catalog) {
        renderCatalog({ items: [], total: 0, page: 0, pageCount: 1 });
        return;
    }
    ui["asset-list"].inert = true;
    try {
        const result = await api.search(query, state.category, page);
        if (id === state.searchId) {
            renderCatalog(result);
        }
    } catch (error) {
        if (id === state.searchId) {
            ui["asset-list"].inert = false;
            notice("scanFailed", errorMessage(error));
        }
    }
}

function selectCategory(category) {
    state.category = category;
    refreshLibrary(0);
}

async function scan(directory) {
    const id = ++state.scanId;
    state.catalog = null;
    state.root = directory;
    state.scanning = Boolean(directory);
    state.scanSummary = directory ? t("scanStarting") : "";
    state.lists.scan.page = 0;
    refreshEngine();
    if (directory) {
        selectSource("scan");
        status(t("scanStarting"));
    } else {
        selectSource(state.history.length ? "history" : "scan");
    }
    try {
        const result = await api.scan(directory);
        if (id !== state.scanId) {
            return;
        }
        if (result) {
            state.catalog = result;
            state.root = result.root;
            state.scanSummary = result.problems ? t("scanSkipped", { count: formatter.format(result.problems) }) : "";
            status(t("scanComplete", { count: formatter.format(result.counts.all) }));
        }
    } catch (error) {
        if (id === state.scanId) {
            state.scanSummary = t("scanFailed");
            status(state.scanSummary);
            notice("scanFailed", errorMessage(error));
        }
    } finally {
        if (id === state.scanId) {
            state.scanning = false;
            refreshEngine();
            if (state.source === "scan") {
                refreshLibrary(0);
            } else {
                updateLibraryControls();
            }
        }
    }
}

function selectDefaultDetail() {
    const assetClass = state.asset.assetClass?.name;
    const byClass = state.config.defaultDetailByAssetClass;
    const wanted = assetClass && Object.hasOwn(byClass, assetClass) ? byClass[assetClass] : state.config.defaultDetail;
    const visible = state.config.visibleDetails;
    return visible.includes(wanted) ? wanted : visible.includes(state.config.defaultDetail) ? state.config.defaultDetail : visible[0];
}

function clearBinary() {
    ++state.hexId;
    state.section = null;
    state.highlight = null;
    ui["binary-section"].replaceChildren();
    ui["binary-section"].disabled = true;
    ui["jump-button"].disabled = true;
    ui["binary-range"].textContent = "";
    ui["hex-position"].textContent = "";
    ui["hex-prev"].disabled = true;
    ui["hex-next"].disabled = true;
    ui["hex-view"].replaceChildren(node("p", "empty", t("noHex")));
}

async function openAsset(file, request, revealHistory = false) {
    const id = ++state.assetId;
    ++state.detailId;
    state.activePath = "";
    state.asset = null;
    state.detail = "";
    state.meshLod = null;
    ui["technical-details"].open = false;
    setBinaryVisible(false);
    state.detailBody = null;
    renderSelectedFile();
    ui["active-title"].textContent = t("information");
    ui["active-path"].textContent = file;
    ui["active-type"].hidden = true;
    ui["inspection-content"].replaceChildren(node("p", "empty", t("loadingAsset")));
    status(t("loadingAsset"));
    clearBinary();
    renderDetailsNavigation();
    showPage("inspection");
    try {
        const { asset, history } = await request();
        if (id !== state.assetId) {
            return;
        }
        state.asset = asset;
        state.activePath = asset.file.path;
        updateHistory(history);
        if (revealHistory) {
            state.lists.history = { page: 0, query: "" };
            selectSource("history");
        } else if (state.source === "history") {
            refreshLibrary(state.lists.history.page);
        } else {
            ui["history-total"].textContent = formatter.format(state.history.length);
            renderSelectedFile();
        }
        ui["active-title"].textContent = asset.file.name;
        ui["active-title"].title = asset.file.name;
        ui["active-path"].textContent = asset.file.path;
        ui["active-path"].title = asset.file.path;
        ui["active-type"].hidden = !asset.assetClass;
        ui["active-type"].textContent = asset.assetClass?.name ?? "";
        ui["active-type"].title = t(asset.assetClass?.source === "registry" ? "assetClassRegistry" : "assetClassExports");
        fillBinarySections();
        status(t("assetReady", { name: asset.file.name }));
        refreshEngine();
        openDetail(selectDefaultDetail(), null, false);
    } catch (error) {
        if (id === state.assetId) {
            ui["inspection-content"].replaceChildren(node("p", "warning", t("openFailed") + " · " + errorMessage(error)));
            status(t("openFailed"));
        }
    }
}

function makeFieldList(fields, navigate = false) {
    const wrapper = node("div", "field-list");
    for (const field of fields) {
        if (field.key === "data" || field.key === "range") {
            continue;
        }
        const row = node("div", "field-row");
        const key = node("div");
        const value = node("pre", "", serial(field.value));
        const name = label("fields", field.key);
        if (navigate && field.start !== undefined) {
            key.append(button(name, "", function jump() { activateSection("summary", field.start); }));
        } else {
            key.textContent = name;
        }
        key.title = field.key;
        row.append(key, value);
        wrapper.append(row);
    }
    return wrapper;
}

function card(title, value, tooltip) {
    const element = node("div", "card");
    element.append(node("div", "secondary", title), node("strong", "", value));
    element.title = tooltip ?? "";
    return element;
}

function diagnostics() {
    const list = state.asset.diagnostics;
    if (!list.length) {
        return null;
    }
    const block = node("details", "warning");
    block.append(node("summary", "", t("partial", { count: list.length })));
    for (const entry of list) {
        block.append(node("p", "", label("sections", entry.section) + " · " + entry.message));
    }
    return block;
}

function metricText(metric) {
    if (metric?.state === "decoded") {
        return typeof metric.value === "number" ? formatter.format(metric.value) : metric.value;
    }
    return t(metric?.state === "missing" ? "metricMissing" : "metricUnparsed");
}

function summaryPreview(preview) {
    const frame = node("div", "summary-preview");
    if (preview.state === "decoded") {
        const image = node("img");
        image.src = preview.image;
        image.alt = t("packagePreview");
        frame.append(image);
    } else {
        frame.append(node("span", "secondary", t("packagePreview")), node("span", "", metricText(preview)));
        if (preview.error) {
            frame.title = preview.error;
        }
    }
    return frame;
}

function minLodCard(data) {
    const result = data.value;
    const title = t(result?.platformOnly ? "minLodStored" : "minLod");
    const element = card(title, result ? formatter.format(result.value) : metricText(data),
        result?.source === "registry" ? t("assetClassRegistry") : data.error);
    if (result?.platforms.length) {
        const badges = node("div", "min-lod-platforms");
        const platforms = [...result.platforms].sort(function byName(a, b) { return a.platform.localeCompare(b.platform); });
        for (const item of platforms) {
            const badge = node("span", "platform-badge");
            badge.append(node("span", "", item.platform), node("b", "mono", formatter.format(item.value)));
            badges.append(badge);
        }
        element.append(badges);
    }
    return element;
}

function meshTable(headers, className) {
    const table = node("table", "mesh-table " + className);
    const head = node("thead");
    const headings = node("tr");
    for (const text of headers) {
        const th = node("th", "", text);
        th.scope = "col";
        headings.append(th);
    }
    head.append(headings);
    const body = node("tbody");
    table.append(head, body);
    return { table, body };
}

function renderMeshSections(container, lod) {
    const title = node("h3", "", t("lodSections", { lod: lod.index }));
    container.replaceChildren(title);
    const data = lod.sections;
    if (data.state !== "decoded") {
        container.append(node("p", "empty", metricText(data)));
        return;
    }
    const { table, body } = meshTable([t("sectionIndex"), t("materialSlot"), t("materialPath")], "mesh-section-table");
    for (const entry of data.value) {
        const row = node("tr");
        const slot = entry.slot.state === "decoded" && entry.name.state === "decoded" ?
            entry.slot.value + " · " + entry.name.value : metricText(entry.slot);
        const material = node("td", "mono material-path", metricText(entry.path));
        if (entry.path.state === "decoded") {
            material.title = entry.path.value;
        }
        row.append(node("td", "mono", String(entry.index)), node("td", "", slot), material);
        body.append(row);
    }
    container.append(table);
}

function renderMeshLods(mesh) {
    const section = node("section", "mesh-stats");
    const heading = node("div", "mesh-heading");
    const lods = mesh.lods;
    heading.append(node("h3", "", t("lodStatistics")));
    if (lods.state === "decoded") {
        heading.append(node("span", "secondary", t("lodCount", { count: formatter.format(lods.value.length) })));
    }
    section.append(heading);
    if (lods.state !== "decoded") {
        section.append(node("p", "empty", metricText(lods)));
        return section;
    }
    const { table, body } = meshTable(["LOD", t("sourceVertices"), t("sourceTriangles"), t("sectionCount")], "mesh-lod-table");
    const sectionList = node("section", "mesh-sections");
    const buttons = new Map();
    function select(lod) {
        state.meshLod = lod.index;
        for (const [index, control] of buttons) {
            const selected = index === lod.index;
            control.setAttribute("aria-pressed", selected);
            control.closest("tr").classList.toggle("selected-lod", selected);
        }
        renderMeshSections(sectionList, lod);
    }

    for (const lod of lods.value) {
        const row = node("tr");
        const name = node("td");
        const control = button("LOD" + lod.index, "lod-index mono", function choose() { select(lod); });
        control.setAttribute("aria-pressed", "false");
        name.append(control);
        buttons.set(lod.index, control);
        const sectionCount = lod.sections.state === "decoded" ? formatter.format(lod.sections.value.length) : metricText(lod.sections);
        row.append(name, node("td", "mono", metricText(lod.vertices)), node("td", "mono", metricText(lod.triangles)),
            node("td", "mono", sectionCount));
        body.append(row);
    }
    select(lods.value.find(function selected(lod) { return lod.index === state.meshLod; }) ?? lods.value[0]);
    section.append(table);
    if (mesh.renderLod0) {
        section.append(node("p", "secondary render-metrics", t("renderLod0", {
            vertices: metricText(mesh.renderLod0.vertices), triangles: metricText(mesh.renderLod0.triangles)
        })));
    }
    section.append(sectionList);
    return section;
}

function renderOverview(data) {
    const asset = state.asset;
    const summary = node("div", "asset-summary");
    const hero = node("div", "summary-hero");
    const facts = node("div", "summary-facts");
    const cards = node("div", "cards");
    cards.append(card(t("assetClass"), asset.assetClass?.name ?? t("unknown")));
    cards.append(card(t("packageSize"), sizeLabel(asset.file.size), formatter.format(asset.file.size) + " B"));
    const others = Object.values(asset.files).length - 1;
    if (others > 0) {
        const total = Object.values(asset.files).reduce(function sum(bytes, file) { return bytes + file.size; }, 0);
        cards.append(card(t("packageTotalSize"), sizeLabel(total), formatter.format(total) + " B"));
    }
    const mesh = data.staticMesh;
    if (mesh) {
        cards.append(minLodCard(mesh.minLod));
    } else {
        cards.append(card(t("savedBy"), versionNumber(asset.versions.saved), asset.versions.saved));
    }
    facts.append(cards);
    if (mesh) {
        const nanite = node("div", "nanite-row");
        const statusKey = mesh.nanite.enabled === true ? "naniteEnabled" : mesh.nanite.enabled === false ? "naniteDisabled" : null;
        const title = node("strong", "", "Nanite");
        if (statusKey) {
            title.append(node("span", "secondary", t(statusKey)));
        }
        nanite.append(title,
            node("span", "", t("naniteVertices", { value: metricText(mesh.nanite.vertices) })),
            node("span", "", t("naniteTriangles", { value: metricText(mesh.nanite.triangles) })));
        facts.append(nanite);
    }
    hero.append(summaryPreview(data.preview), facts);
    summary.append(hero);
    if (mesh) {
        summary.append(renderMeshLods(mesh));
        if (mesh.errors.length) {
            const details = node("details", "warning");
            details.append(node("summary", "", t("meshDecodeDetails")));
            for (const item of mesh.errors) {
                details.append(node("p", "", item.field + " · " + item.message));
            }
            summary.append(details);
        }
    }
    const errors = diagnostics();
    if (errors) {
        summary.append(errors);
    }
    state.detailBody.replaceChildren(summary);
}

function renderFields(data) {
    const cards = node("div", "cards");
    const version = state.asset.versions;
    cards.append(card(t("savedBy"), versionNumber(version.saved), version.saved));
    cards.append(card(t("compatible"), versionNumber(version.compatible), version.compatible));
    if (version.project) {
        cards.append(card(t("projectEngine"), version.project.version ? "UE " + version.project.version : t("unknown"), version.project.file));
    }
    const h = Object.fromEntries(data.fields.map(function item(field) { return [field.key, field.value]; }));
    cards.append(card(t("packageVersions"), "UE4 " + (h.FileVersionUE4 ?? "–") + " / UE5 " + (h.FileVersionUE5 ?? "–")));
    state.detailBody.replaceChildren(cards);
    if (data.fields.length) {
        state.detailBody.append(makeFieldList(data.fields, true));
    }
    if (data.headerFields.length) {
        const raw = node("details", "header-fields");
        raw.append(node("summary", "", t("headerFields")), makeFieldList(data.headerFields, true));
        state.detailBody.append(raw);
    }
}

function makeEntryActions(selection, detail) {
    const actions = node("div", "entry-actions");
    const selected = selection.item;
    if (selection.range) {
        actions.append(button(t("showSection"), "", function jump() {
            activateSection(selection.binaryId, selection.range.start, selection.range);
        }));
    } else if (selected.group) {
        actions.append(button(t("showSection"), "", function jump() { activateSection(selected.group); }));
    }
    const range = selection.thumbnail?.range ?? selection.properties?.range ?? selected.range;
    if (range) {
        actions.append(button(t("showPayload"), "", function jump() { selectRange(range); }));
    }
    if (detail === "exports" && state.config.visibleDetails.includes("properties")) {
        actions.append(button(t("showProperties"), "", function show() { openDetail("properties", selection.index); }));
    }
    return actions;
}

function renderProperties(result, content) {
    const reasons = {
        unavailable: "propertyUnavailable", unversioned: "propertyUnversioned",
        "no-script": "propertyNoScript", large: "propertyLarge"
    };
    if (result.error) {
        content.append(node("p", "warning", t("propertyDamage") + " · " + result.error));
    }
    const items = result.items ?? [];
    if (!items.length) {
        content.append(node("p", "empty", t(reasons[result.reason] ?? "propertyEmpty")));
        return;
    }
    const table = node("table", "properties");
    const headings = node("tr");
    for (const key of ["propertyName", "propertyType", "propertyValue"]) {
        headings.append(node("th", "", t(key)));
    }
    const header = node("thead");
    header.append(headings);
    const body = node("tbody");
    for (const tag of items) {
        const line = node("tr");
        const range = { source: result.range.source, start: tag.startOffset, end: tag.endOffset };
        const name = node("td");
        name.append(button(tag.name, "", function show() { selectRange(range); }));
        const value = tag.value === undefined ? t("propertyRaw", { size: tag.size }) : serial(tag.value);
        line.append(name, node("td", "mono", tag.type), node("td", "mono", value));
        body.append(line);
    }
    table.append(header, body);
    content.append(table);
}

function renderEntryContent(selection) {
    const content = node("div", "entry-content");
    if (!selection) {
        content.append(node("p", "empty", t("pickEntry")));
        return content;
    }
    const actions = makeEntryActions(selection, state.detail);
    if (actions.children.length) {
        content.append(actions);
    }
    if (selection.properties) {
        renderProperties(selection.properties, content);
        return content;
    }
    if (selection.thumbnail?.image) {
        const image = node("img", "thumbnail");
        image.alt = selection.item.ObjectPathWithoutPackageName;
        image.src = selection.thumbnail.image;
        content.append(image);
    }
    if (state.detail === "blueprint") {
        const graph = selection.item;
        const tree = node("div", "entry-content");
        for (const item of [{ name: graph.name, index: graph.index }, ...graph.nodes]) {
            const line = node("div", "entry-actions");
            const propertiesVisible = state.config.visibleDetails.includes("properties");
            if (propertiesVisible) {
                line.append(button(item.name, "", function open() { openDetail("properties", item.index); }));
            } else {
                line.append(node("span", "", item.name));
            }
            if (item.type) {
                line.append(node("span", "mono secondary", item.type));
            }
            tree.append(line);
        }
        content.append(tree);
        return content;
    }
    const fields = Object.entries(selection.item).map(function pair([key, value]) { return { key, value }; });
    if (selection.thumbnail) {
        const { width, height, size } = selection.thumbnail;
        fields.push({ key: "Image", value: width + " × " + height + " · " + sizeLabel(size) });
    }
    content.append(makeFieldList(fields));
    return content;
}

function renderEntries(data, linkSelection) {
    const count = state.detailBody.parentElement.querySelector(".detail-count");
    count.textContent = t("rowTotal", { count: formatter.format(data.count) });
    if (!data.count && !data.selection) {
        state.detailBody.replaceChildren(node("p", "empty", t("emptyDetail")));
        return;
    }
    const layout = node("div", "entries");
    const list = node("div", "entry-list");
    const rows = node("div", "scroll");
    const previousScroll = state.detailBody.querySelector(".entry-list .scroll")?.scrollTop ?? 0;
    for (const item of data.items) {
        const row = button(undefined, "entry", function select() { loadDetail(data.page, item.index, true); });
        row.setAttribute("aria-current", item.index === data.selection?.index);
        row.title = item.label + (item.type ? " · " + item.type : "");
        row.append(node("span", "index mono", String(item.index + 1)), node("span", "", item.label));
        rows.append(row);
    }
    const controls = node("div", "pagination page-controls");
    const prev = button("‹", "", function previous() { loadDetail(data.page - 1, null, true); });
    const next = button("›", "", function following() { loadDetail(data.page + 1, null, true); });
    prev.disabled = data.page <= 0;
    next.disabled = data.page + 1 >= data.pages;
    prev.setAttribute("aria-label", t("previousPage"));
    next.setAttribute("aria-label", t("nextPage"));
    controls.append(prev, node("span", "mono", data.page + 1 + " / " + data.pages), next);
    list.append(rows, controls);
    layout.append(list, renderEntryContent(data.selection));
    state.detailBody.replaceChildren(layout);
    rows.scrollTop = previousScroll;
    if (linkSelection && data.selection) {
        const selected = data.selection;
        const payload = selected.properties?.range ?? selected.thumbnail?.range;
        if (payload) {
            selectRange(payload);
        } else if (selected.range) {
            activateSection(selected.binaryId, selected.range.start, selected.range);
        } else if (selected.item.group) {
            activateSection(selected.item.group);
        }
    }
}

async function loadDetail(page, index, linkSelection) {
    const id = ++state.detailId;
    try {
        const result = await api.detail(state.detail, page, index, state.detailQuery);
        if (id !== state.detailId) {
            return;
        }
        if (result.overview) {
            renderOverview(result.overview);
        } else if (result.fields) {
            renderFields(result);
            if (linkSelection) {
                activateSection("summary");
            }
        } else {
            renderEntries(result, linkSelection);
        }
    } catch (error) {
        if (id === state.detailId) {
            state.detailBody.replaceChildren(node("p", "warning", t("detailFailed") + " · " + errorMessage(error)));
        }
    }
}

function openDetail(id, index = null, linkSelection = true) {
    if (!state.asset) {
        return;
    }
    state.detail = id;
    state.detailQuery = "";
    setBinaryVisible(id !== "overview");
    renderDetailsNavigation();
    const title = node("div", "detail-header");
    title.append(node("h3", "", label("details", id)));
    if (id !== "overview" && id !== "version") {
        title.append(node("span", "secondary detail-count"));
        const filter = node("input");
        filter.type = "search";
        filter.placeholder = t("filterDetail");
        filter.setAttribute("aria-label", t("filterDetail"));
        filter.addEventListener("input", function query() {
            state.detailQuery = filter.value;
            loadDetail(0, null, false);
        });
        title.append(filter);
    }
    state.detailBody = node("div");
    ui["inspection-content"].replaceChildren(title, state.detailBody);
    ui["inspection-content"].scrollTop = 0;
    loadDetail(null, index, linkSelection);
}

function fillBinarySections() {
    const select = ui["binary-section"];
    select.replaceChildren(...state.asset.sections.map(function option(section) {
        const entry = node("option", "", label("sections", section.id));
        entry.value = section.id;
        return entry;
    }));
    select.disabled = !select.options.length;
    const first = state.asset.sections.find(function preferred(section) { return section.id === state.config.defaultBinarySection; }) ??
        state.asset.sections.find(function wholeFile(section) { return section.id === "file"; }) ?? state.asset.sections[0];
    if (first) {
        activateSection(first.id);
    }
}

function activateSection(id, offset, highlight = null) {
    const section = state.asset?.sections.find(function match(entry) { return entry.id === id; });
    if (!section) {
        return false;
    }
    state.section = section;
    state.highlight = highlight;
    ui["binary-section"].value = id;
    ui["jump-button"].disabled = false;
    ui["binary-range"].textContent = readableOffset(section.start) + " – " + readableOffset(section.end - 1) + " · " + sizeLabel(section.end - section.start);
    readHex(offset ?? section.start);
    return true;
}

function selectRange(range) {
    const section = state.asset.sections.find(function contains(entry) {
        return entry.id === "export-data" && entry.source === range.source && entry.start <= range.start && entry.end >= range.end;
    });
    activateSection(section?.id ?? range.source, range.start, range);
}

function renderHex(data) {
    const grid = node("div", "hex-grid");
    const head = node("div", "hex-line hex-head");
    head.append(node("span", "", t("offset")));
    for (let index = 0; index < 16; index += 1) {
        head.append(node("span", "", index.toString(16).toUpperCase().padStart(2, "0")));
    }
    head.append(node("span", "", t("hexText")));
    grid.append(head);
    const { bytes, start, fields } = data;
    const types = new Map();
    for (const field of fields) {
        const lo = Math.max(start, field.start);
        const hi = Math.min(start + bytes.length / 2 - 1, field.stop);
        for (let offset = lo; offset <= hi; offset += 1) {
            types.set(offset, field);
        }
    }
    for (let index = 0; index * 2 < bytes.length; index += 16) {
        const row = node("div", "hex-line");
        let ascii = "";
        row.append(node("span", "", readableOffset(start + index).slice(2)));
        for (let column = 0; column < 16; column += 1) {
            const position = index + column;
            const hex = bytes.slice(position * 2, (position + 1) * 2);
            const byte = parseInt(hex, 16);
            const field = types.get(start + position);
            const cell = node("span", "hex-byte", hex.toUpperCase());
            if (hex) {
                ascii += byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : "·";
                if (!byte) {
                    cell.classList.add("zero");
                }
                if (field) {
                    cell.classList.add(field.type === "fstring" ? "string" : /int/.test(field.type) ? "numeric" : "data");
                    cell.title = field.key + " · " + field.type + " · " + serial(field.value).slice(0, 150);
                }
                if (state.highlight && start + position >= state.highlight.start && start + position < state.highlight.end) {
                    cell.classList.add("selected");
                }
            }
            row.append(cell);
        }
        row.append(node("span", "", ascii));
        grid.append(row);
    }
    ui["hex-view"].replaceChildren(grid);
    ui["hex-view"].scrollTop = 0;
}

async function readHex(start) {
    const section = state.section;
    if (!section) {
        return;
    }
    const id = ++state.hexId;
    state.hexStart = start;
    const count = Math.min(hexPageSize, section.end - start);
    ui["jump-offset"].setCustomValidity("");
    ui["jump-offset"].value = readableOffset(start);
    ui["hex-position"].textContent = readableOffset(start) + " · " + sizeLabel(count);
    ui["hex-prev"].disabled = start <= section.start;
    ui["hex-next"].disabled = start + count >= section.end;
    try {
        const result = await api.hex(section.source, start, count);
        if (id === state.hexId) {
            renderHex(result);
        }
    } catch (error) {
        if (id === state.hexId) {
            ui["hex-view"].replaceChildren(node("p", "warning", t("hexFailed") + " · " + errorMessage(error)));
        }
    }
}

async function configure(initial = false) {
    const [reply, recent] = await Promise.all([api.configuration(), initial ? api.history() : null]);
    const previous = state.config;
    strings = reply.strings;
    state.config = reply.config;
    state.categories = reply.categories;
    state.category = reply.config.defaultAssetCategory;
    ui["config-path"].textContent = reply.path;
    if (initial) {
        fillTranslations();
        ui["page-tabs"].setAttribute("aria-label", t("pageNavigation"));
        ui["library-sources"].setAttribute("aria-label", t("libraryNavigation"));
        ui.categories.setAttribute("aria-label", t("assetCategories"));
        ui.details.setAttribute("aria-label", t("dataCategories"));
        clearBinary();
        ui["inspection-content"].append(node("p", "empty", t("pleaseSelect")));
        showPage("library");
    }
    if (reply.error) {
        notice("configFailed", reply.error);
    } else if (reply.issues.length) {
        notice("configIgnored", reply.issues.join(", "));
    } else {
        notice("");
    }
    if (recent) {
        updateHistory(recent);
    }
    if (!initial) {
        status(t("configLoaded"));
    }
    renderDetailsNavigation();
    if (state.asset) {
        openDetail(selectDefaultDetail(), null, false);
        fillBinarySections();
    }
    const directory = reply.config.rootDirectory;
    if (directory !== (previous?.rootDirectory ?? "") && (directory || state.root)) {
        scan(directory);
    } else if (initial && state.history.length) {
        selectSource("history");
    } else {
        refreshLibrary(0);
    }
}

function runAction(callback) {
    return async function run() {
        try {
            await callback();
        } catch (error) {
            notice("actionFailed", errorMessage(error));
        }
    };
}

function bindControls() {
    ui["library-tab"].addEventListener("click", function library() { showPage("library"); });
    ui["inspection-tab"].addEventListener("click", function inspection() { showPage("inspection"); });
    ui["page-tabs"].addEventListener("keydown", function switchTab(event) {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
            return;
        }
        event.preventDefault();
        const page = event.key === "Home" ? "library" : event.key === "End" ? "inspection" :
            state.page === "library" ? "inspection" : "library";
        showPage(page);
        ui[page + "-tab"].focus();
    });
    ui["scan-source"].addEventListener("click", function scans() { selectSource("scan"); });
    ui["history-source"].addEventListener("click", function history() { selectSource("history"); });
    ui["choose-directory"].addEventListener("click", runAction(async function choose() {
        const directory = await api.chooseDirectory();
        if (directory) {
            scan(directory);
        }
    }));
    ui["choose-file"].addEventListener("click", runAction(async function choose() {
        const file = await api.choosePackage();
        if (file) {
            await openAsset(file, function request() { return api.open(file, false); }, true);
        }
    }));
    ui.rescan.addEventListener("click", function rescan() { scan(state.root); });

    ui["edit-config"].addEventListener("click", runAction(async function edit() {
        ui["edit-config"].closest("details").open = false;
        await api.editConfiguration();
    }));
    ui["reload-config"].addEventListener("click", runAction(async function reload() {
        ui["reload-config"].closest("details").open = false;
        await configure();
    }));
    ui.search.addEventListener("input", function search() {
        state.lists[state.source].query = ui.search.value;
        refreshLibrary(0);
    });
    ui.search.addEventListener("keydown", function selectFirst(event) {
        if (event.key === "Enter" && !ui["asset-list"].inert) {
            ui["asset-list"].querySelector("button")?.click();
        }
    });
    ui["assets-prev"].addEventListener("click", function previous() { refreshLibrary(state.lists[state.source].page - 1); });
    ui["assets-next"].addEventListener("click", function next() { refreshLibrary(state.lists[state.source].page + 1); });
    ui["show-binary"].addEventListener("click", function show() { setBinaryVisible(true); });
    ui["binary-section"].addEventListener("change", function section() { activateSection(ui["binary-section"].value); });
    ui["hex-prev"].addEventListener("click", function previous() { readHex(Math.max(state.section.start, state.hexStart - hexPageSize)); });
    ui["hex-next"].addEventListener("click", function next() { readHex(state.hexStart + hexPageSize); });
    ui["jump-form"].addEventListener("submit", function jump(event) {
        event.preventDefault();
        const text = ui["jump-offset"].value.trim();
        const offset = /^(?:0x)?[0-9a-f]+$/i.test(text) ? parseInt(text, 16) : NaN;
        if (!Number.isSafeInteger(offset) || !state.section || offset < state.section.start || offset >= state.section.end) {
            ui["jump-offset"].setCustomValidity(t("invalidOffset"));
            ui["jump-offset"].reportValidity();
        } else {
            readHex(offset);
        }
    });
    ui["jump-offset"].addEventListener("input", function reset() { ui["jump-offset"].setCustomValidity(""); });
    document.addEventListener("dragover", function hover(event) {
        if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            document.body.classList.add("dragging");
        }
    });
    document.addEventListener("dragleave", function leave(event) {
        if (!event.relatedTarget) {
            document.body.classList.remove("dragging");
        }
    });
    document.addEventListener("drop", function drop(event) {
        event.preventDefault();
        document.body.classList.remove("dragging");
        const file = event.dataTransfer.files[0];
        if (file) {
            openAsset(file.name, function request() { return api.openDropped(file); }, true);
        }
    });
    api.onProgress(function progress(count) {
        if (state.scanning) {
            state.scanSummary = t("scanProgress", { count: formatter.format(count) });
            if (state.source === "scan") {
                ui["scan-state"].textContent = state.scanSummary;
            }
        }
    });
}

configure(true).then(bindControls).catch(function bootError(error) { notice("actionFailed", errorMessage(error)); });
