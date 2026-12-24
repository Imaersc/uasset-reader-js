const { PropertyReader } = require("./properties.cjs");

const maxLods = 64;
const maxMaterials = 4096;
const maxSections = 4096;
const missing = { state: "missing" };
const unparsed = { state: "unparsed" };

function decoded(value) {
    return { state: "decoded", value };
}

function metric(value) {
    return Number.isSafeInteger(value) && value >= 0 && value < 0xffffffff ? decoded(value) : missing;
}

function registryInteger(value) {
    return typeof value === "string" && /^\d+$/.test(value) ? Number(value) : undefined;
}

function findTag(tags, name) {
    return tags.find(function match(tag) { return tag.name === name; });
}

function struct(shape, name) {
    return shape?.name === "StructProperty" && shape.params[0]?.name === name;
}

function count(reader, limit, minEntrySize) {
    const size = reader.int32();
    if (size < 0 || size > limit || size * minEntrySize > reader.bytes.length - reader.offset) {
        throw new Error("Invalid mesh entry count.");
    }
    return size;
}

function insistEnd(reader) {
    if (reader.offset !== reader.bytes.length) {
        throw new Error("Static mesh data has an unexpected serialized size.");
    }
}

function meshReader(context, bytes) {
    return new PropertyReader(bytes, context.reader, context.object);
}

function readField(context, name, parse) {
    const properties = context.properties;
    if (properties?.mode !== "properties") {
        return unparsed;
    }
    const tag = findTag(properties.items, name);
    if (!tag) {
        return properties.error ? unparsed : missing;
    }
    try {
        if (tag.flags & 0x24) {
            throw new Error("Unsupported mesh property serialization flags.");
        }
        const reader = meshReader(context, context.read(tag));
        const value = parse(reader, tag);
        insistEnd(reader);
        return decoded(value);
    } catch (error) {
        return { state: "unparsed", error: error.message };
    }
}

function readMinLod(reader, tag) {
    if (!struct(tag.shape, "PerPlatformInt") && tag.structName !== "PerPlatformInt") {
        throw new Error("Unsupported MinLOD property type.");
    }
    const flags = reader.uint32();
    if (flags > 1) {
        throw new Error("Invalid per-platform integer flags.");
    }
    const value = reader.int32();
    const platforms = [];
    if (!flags) {
        const size = count(reader, 256, 12);
        for (let index = 0; index < size; index += 1) {
            platforms.push({ platform: reader.name(), value: reader.int32() });
        }
    }
    return { value, platforms, platformOnly: flags === 1, source: "property" };
}

function registryMinLod(text) {
    if (typeof text !== "string") {
        return undefined;
    }
    const [first, ...overrides] = text.split(",");
    const value = Number(first.trim());
    if (!/^-?\d+$/.test(first.trim()) || !Number.isSafeInteger(value)) {
        return undefined;
    }
    const platforms = [];
    for (const entry of overrides) {
        const match = /^([^=]+)=\s*(-?\d+)$/.exec(entry.trim());
        if (!match || !Number.isSafeInteger(Number(match[2]))) {
            return undefined;
        }
        platforms.push({ platform: match[1].trim(), value: Number(match[2]) });
    }
    return { value, platforms, platformOnly: false, source: "registry" };
}

function readStructArray(reader, tag, name, limit) {
    if (tag.shape?.name !== "ArrayProperty" || !struct(tag.shape.params[0], name)) {
        throw new Error("Unsupported " + tag.name + " property type.");
    }
    const size = count(reader, limit, 8);
    const entries = [];
    for (let index = 0; index < size; index += 1) {
        entries.push(reader.readStruct());
    }
    return entries;
}

function readSourceModels(reader, tag) {
    return readStructArray(reader, tag, "StaticMeshSourceModel", maxLods).map(function stats(tags) {
        return {
            vertices: metric(findTag(tags, "CacheMeshDescriptionVerticesCount")?.value),
            triangles: metric(findTag(tags, "CacheMeshDescriptionTrianglesCount")?.value)
        };
    });
}

function readSectionMap(reader, tag) {
    if (!struct(tag.shape, "MeshSectionInfoMap")) {
        throw new Error("Unsupported SectionInfoMap property type.");
    }
    const bag = findTag(reader.readStruct(), "Map");
    if (!bag) {
        return new Map();
    }
    if (bag.shape.name !== "MapProperty" || bag.shape.params[0]?.name !== "UInt32Property" ||
        !struct(bag.shape.params[1], "MeshSectionInfo") || bag.flags & 0x24) {
        throw new Error("Unsupported SectionInfoMap entries.");
    }
    const map = new PropertyReader(reader.bytes.subarray(bag.valueOffset, bag.endOffset), reader.reader, reader.resolveObject);
    const removed = count(map, maxSections, 4);
    map.take(removed * 4);
    const entries = count(map, maxSections, 12);
    const lods = new Map();
    for (let index = 0; index < entries; index += 1) {
        const key = map.uint32();
        const lod = key >>> 16;
        const section = key & 0xffff;
        if (lod >= maxLods) {
            throw new Error("Section map contains an unsupported LOD index.");
        }
        const entry = map.readStruct();
        const slot = findTag(entry, "MaterialIndex");
        const rows = lods.get(lod) ?? new Map();
        rows.set(section, { index: section, slot: metric(slot?.value) });
        lods.set(lod, rows);
    }
    insistEnd(map);
    return lods;
}

function readMaterials(reader, tag, context) {
    return readStructArray(reader, tag, "StaticMaterial", maxMaterials).map(function material(tags) {
        const slotName = findTag(tags, "MaterialSlotName")?.value;
        const reference = findTag(tags, "MaterialInterface")?.value;
        const name = slotName && slotName !== "None" ? decoded(slotName) : missing;
        const path = reference?.index ? context.objectPath(reference.index) : null;
        return { name, path: path ? decoded(path) : reference?.index ? unparsed : missing };
    });
}

function registryMaterials(text) {
    if (typeof text !== "string" || !text) {
        return undefined;
    }
    const parts = text.split(">");
    if (parts.at(-1) === "") {
        parts.pop();
    }
    if (parts.length > maxMaterials) {
        return undefined;
    }
    const materials = [];
    for (const part of parts) {
        const match = /^([^,]+),'([^']*)'$/.exec(part);
        if (!match) {
            return undefined;
        }
        const [, name, path] = match;
        materials.push({
            name: name === "None" ? missing : decoded(name),
            path: path === "" || path === "None" ? missing : decoded(path)
        });
    }
    return materials;
}

function fallback(primary, registered) {
    return primary.state === "decoded" || registered === undefined ? primary : decoded(registered);
}

function sectionsForLod(sections, materials, lod) {
    if (sections.state !== "decoded") {
        return sections;
    }
    const rows = sections.value.get(lod);
    if (!rows) {
        return missing;
    }
    return decoded([...rows.values()].sort(function byIndex(a, b) { return a.index - b.index; }).map(function material(row) {
        const slot = row.slot.value;
        const info = materials.value?.[slot];
        const absent = row.slot.state !== "decoded" ? row.slot : materials.state === "decoded" ? unparsed : materials;
        return { index: row.index, slot: row.slot, name: info?.name ?? absent, path: info?.path ?? absent };
    }));
}

function meshLods(source, sections, materials, registeredCount) {
    const sourceCount = source.value?.length ?? 0;
    const lastMapped = sections.value?.size ? Math.max(...sections.value.keys()) + 1 : 0;
    const lodCount = Math.max(sourceCount, lastMapped, registeredCount ?? 0);
    if (!lodCount) {
        return source.state === "unparsed" || sections.state === "unparsed" ? unparsed : missing;
    }
    const sourceFallback = source.state === "decoded" ? missing : source;
    const entries = [];
    for (let index = 0; index < lodCount; index += 1) {
        const stats = source.value?.[index];
        entries.push({
            index,
            vertices: stats?.vertices ?? sourceFallback,
            triangles: stats?.triangles ?? sourceFallback,
            sections: sectionsForLod(sections, materials, index)
        });
    }
    return decoded(entries);
}

function summarizeStaticMesh(context) {
    const registry = new Map((context.registry ?? []).map(function pair(tag) { return [tag.Key, tag.Value]; }));
    const minLod = fallback(readField(context, "MinLOD", readMinLod), registryMinLod(registry.get("MinLOD")));
    const source = readField(context, "SourceModels", readSourceModels);
    const sections = readField(context, "SectionInfoMap", readSectionMap);
    const materials = fallback(readField(context, "StaticMaterials", function read(reader, tag) {
        return readMaterials(reader, tag, context);
    }), registryMaterials(registry.get("StaticMaterials")));
    const count = registryInteger(registry.get("LODs"));
    const registeredCount = Number.isInteger(count) && count > 0 && count <= maxLods ? count : null;
    const lods = meshLods(source, sections, materials, registeredCount);
    const enabled = registry.get("NaniteEnabled");
    const errors = [
        ["MinLOD", minLod], ["SourceModels", source], ["SectionInfoMap", sections], ["StaticMaterials", materials]
    ].filter(function failed(entry) { return entry[1].error; }).map(function describe(entry) {
        return { field: entry[0], message: entry[1].error };
    });

    return {
        minLod,
        lods,
        renderLod0: registeredCount ? {
            vertices: metric(registryInteger(registry.get("Vertices"))),
            triangles: metric(registryInteger(registry.get("Triangles")))
        } : null,
        nanite: {
            enabled: enabled === "True" ? true : enabled === "False" ? false : null,
            vertices: metric(registryInteger(registry.get("NaniteVertices"))),
            triangles: metric(registryInteger(registry.get("NaniteTriangles")))
        },
        errors
    };
}

module.exports = { summarizeStaticMesh };
