const { TextDecoder } = require("node:util");

const typeNames = /^[A-Za-z][A-Za-z0-9_]*Property$/;
const ansi = new TextDecoder("windows-1252");
const utf8 = new TextDecoder("utf-8", { fatal: true });

function decodeAnsi(bytes) {
    try {
        return utf8.decode(bytes);
    } catch {
        return ansi.decode(bytes);
    }
}

function decodeFString(bytes, length, littleEndian) {
    if (length < 0) {
        const wide = bytes.subarray(0, Math.max(0, bytes.length - 2));
        return littleEndian ? wide.toString("utf16le") : Buffer.from(wide).swap16().toString("utf16le");
    }
    return decodeAnsi(bytes.subarray(0, Math.max(0, bytes.length - 1)));
}

class PropertyReader {
    constructor(bytes, reader, resolveObject) {
        this.reader = reader;
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        this.littleEndian = reader.useLittleEndian;
        this.resolveObject = resolveObject;
        this.offset = 0;
    }

    insist(length) {
        if (length < 0 || this.offset + length > this.bytes.length) {
            throw new Error("Property data ends at byte " + this.offset + " of the serialized property range.");
        }
    }

    take(length) {
        this.insist(length);
        const start = this.offset;
        this.offset += length;
        return this.bytes.subarray(start, this.offset);
    }

    int32() {
        this.insist(4);
        const value = this.view.getInt32(this.offset, this.littleEndian);
        this.offset += 4;
        return value;
    }

    uint32() {
        this.insist(4);
        const value = this.view.getUint32(this.offset, this.littleEndian);
        this.offset += 4;
        return value;
    }

    uint8() {
        this.insist(1);
        const value = this.view.getUint8(this.offset);
        this.offset += 1;
        return value;
    }

    name() {
        const index = this.int32();
        const number = this.int32();
        const item = this.reader.uasset.names[index];
        if (!item || number < 0) {
            throw new Error("Invalid property name index " + index + ".");
        }
        return number ? item.Name + "_" + (number - 1) : item.Name;
    }

    type(depth = 0) {
        if (depth >= 12) {
            throw new Error("Property type nesting exceeds the decoder limit.");
        }
        const name = this.name();
        const count = this.int32();
        if (count < 0 || count > 32) {
            throw new Error("Invalid number of property type parameters.");
        }
        const params = [];
        for (let index = 0; index < count; index += 1) {
            params.push(this.type(depth + 1));
        }
        return { name, params };
    }

    label(type) {
        return type.params.length ? type.name + "(" + type.params.map(this.label.bind(this)).join(", ") + ")" : type.name;
    }

    value(type, size, flags) {
        const data = this.view;
        const offset = this.offset;
        if (flags & 0x20) {
            return undefined;
        }
        if (type === "BoolProperty") {
            return Boolean(flags & 0x10);
        }
        if (size === 4) {
            switch (type) {
                case "IntProperty": return data.getInt32(offset, this.littleEndian);
                case "UInt32Property": return data.getUint32(offset, this.littleEndian);
                case "FloatProperty": return data.getFloat32(offset, this.littleEndian);
                case "ObjectProperty":
                case "ClassProperty":
                case "InterfaceProperty":
                    return this.resolveObject(data.getInt32(offset, this.littleEndian));
            }
        }
        if (size === 8) {
            switch (type) {
                case "DoubleProperty": return data.getFloat64(offset, this.littleEndian);
                case "Int64Property": return data.getBigInt64(offset, this.littleEndian).toString();
                case "UInt64Property": return data.getBigUint64(offset, this.littleEndian).toString();
                case "EnumProperty":
                case "NameProperty": return this.name();
            }
        }
        if (size === 1 && type === "ByteProperty") {
            return data.getUint8(offset);
        }
        if (type === "StrProperty" && size >= 4) {
            const length = this.int32();
            const count = length < 0 ? -2 * length : length;
            if (count <= size - 4) {
                return decodeFString(this.take(count), length, this.littleEndian);
            }
        }
        return undefined;
    }

    read() {
        return this.readTagged(true);
    }

    readStruct() {
        const result = this.readTagged(false);
        if (result.error) {
            throw new Error(result.error);
        }
        return result.items;
    }

    readTagged(object) {
        const items = [];
        try {
            if (object) {
                this.readObjectExtension();
            }
            for (let index = 0; index < 10000; index += 1) {
                const tag = this.readTag();
                if (!tag) {
                    return { items };
                }
                items.push(tag);
            }
            throw new Error("The property stream exceeds the read limit.");
        } catch (error) {
            return { items, error: error.message };
        }
    }

    readObjectExtension() {
        const extension = this.uint8();
        if (extension & ~0x02) {
            throw new Error("Unsupported object serialization extension " + extension + ".");
        }
        if (extension & 0x02) {
            this.take(1);
        }
    }

    readTag() {
        const startOffset = this.offset;
        const name = this.name();
        if (name === "None") {
            return null;
        }
        const shape = this.type();
        if (!typeNames.test(shape.name)) {
            throw new Error("Unrecognized property type " + shape.name + ".");
        }
        const size = this.int32();
        const flags = this.uint8();
        if (flags & ~0x3f) {
            throw new Error("Unsupported property tag flags " + flags + ".");
        }
        const arrayIndex = flags & 0x01 ? this.int32() : 0;
        if (flags & 0x02) {
            this.take(16);
        }
        if (flags & 0x04) {
            const extension = this.uint8();
            if (extension & ~0x02) {
                throw new Error("Unsupported property tag extension " + extension + ".");
            }
            if (extension & 0x02) {
                this.take(5);
            }
        }
        this.insist(size);
        const valueOffset = this.offset;
        const value = this.value(shape.name, size, flags);
        this.offset = valueOffset + size;
        return { name, type: this.label(shape), shape, flags, value, arrayIndex, size, startOffset, valueOffset, endOffset: this.offset };
    }
}

module.exports = { decodeFString, PropertyReader };
