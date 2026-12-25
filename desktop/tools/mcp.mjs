import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import inspectModule from "../inspect.cjs";
import desktop from "../package.json" with { type: "json" };
import { queries } from "./queries.mjs";

const { json } = inspectModule;

async function serveMcp() {
    const server = new McpServer({ name: "uasset-reader", version: desktop.version });
    for (const { tool, description, input, run } of Object.values(queries)) {
        server.registerTool(tool, {
            description,
            inputSchema: input,
            annotations: { readOnlyHint: true, openWorldHint: false }
        }, function runQuery(args) {
            const text = json(run(args));
            return { content: [{ type: "text", text }], structuredContent: JSON.parse(text) };
        });
    }
    await server.connect(new StdioServerTransport());
}

export { serveMcp };
