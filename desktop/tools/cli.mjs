import { parseArgs } from "node:util";
import inspectModule from "../inspect.cjs";
import desktop from "../package.json" with { type: "json" };
import { queries } from "./queries.mjs";

const { json } = inspectModule;
const help = [
    "UAsset Reader",
    "",
    "Usage:",
    "  inspect <file> [--section <id>] [--page <n>] [--index <n>] [--query <text>] [--include-image]",
    "  hex <file> [--source <id>] [--offset <n>] [--length <n>]",
    "  scan <directory> [--category <id>] [--query <text>] [--page <n>]",
    "  mcp",
    "",
    "Results are JSON. Pages and indexes start at zero. Hex offsets accept decimal or 0x notation.",
    "Use --help for usage or --version for the tool version."
].join("\n");
const queryOptions = {
    inspect: { file: "file", strings: ["section", "query"], integers: ["page", "index"], flag: "include-image" },
    hex: { file: "file", strings: ["source"], integers: ["offset", "length"] },
    scan: { file: "directory", strings: ["category", "query"], integers: ["page"] }
};

function integer(value, option) {
    if (!/^(?:[0-9]+|0x[0-9a-f]+)$/i.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error("--" + option + " requires a non-negative integer.");
    }
    return Number(value);
}

function commandArgs(command, args) {
    const definition = queryOptions[command];
    const options = Object.fromEntries([...definition.strings, ...definition.integers].map(function option(name) {
        return [name, { type: "string" }];
    }));
    if (definition.flag) {
        options[definition.flag] = { type: "boolean" };
    }
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
    if (positionals.length !== 1) {
        throw new Error(command + " requires one " + definition.file + " path.");
    }
    const input = { [definition.file]: positionals[0], ...values };
    for (const name of definition.integers) {
        if (values[name] !== undefined) {
            input[name] = integer(values[name], name);
        }
    }
    if (definition.flag) {
        input.includeImage = values[definition.flag];
        delete input[definition.flag];
    }
    return input;
}

async function main([command, ...args]) {
    if (!command || command === "--help" || command === "-h" || (args.length === 1 && args[0] === "--help")) {
        process.stdout.write(help + "\n");
    } else if (command === "--version" && !args.length) {
        process.stdout.write(desktop.version + "\n");
    } else if (command === "mcp" && !args.length) {
        const { serveMcp } = await import("./mcp.mjs");
        await serveMcp();
    } else if (Object.hasOwn(queries, command)) {
        const { input, run } = queries[command];
        process.stdout.write(json(run(input.parse(commandArgs(command, args)))) + "\n");
    } else {
        throw new Error("Unknown command or arguments. Run with --help.");
    }
}

main(process.argv.slice(2)).catch(function failed(error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
});
