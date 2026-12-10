import assert from "node:assert/strict";
import { z } from "zod";
import { createBriefTools } from "../server/tools";

const FORBIDDEN_KEYWORDS = ['"oneOf"', '"anyOf"', '"allOf"', '"const"', '"not"', '"$ref"', '"minItems"'];
// Empirically verified against Antigravity/Gemini MCP converter:
// both per-tool size and total combined Paseo MCP tool schema budget are capped.
const MAX_TOTAL_TOOL_BYTES = 2_400;
const MAX_COMBINED_BRIEF_TOOLS_BYTES = 8_000;

const toolSet = createBriefTools({} as never);
assert.equal(toolSet.allTools.length, 6, "Expected 6 brief_* MCP tools");

let combinedBytes = 0;
for (const tool of toolSet.allTools) {
  const jsonSchema = z.toJSONSchema(tool.input as z.ZodType);
  const serialized = JSON.stringify(jsonSchema);
  const totalWrapperBytes = JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: jsonSchema,
  }).length;
  combinedBytes += totalWrapperBytes;
  for (const kw of FORBIDDEN_KEYWORDS) {
    assert.equal(
      serialized.includes(kw),
      false,
      `Tool "${tool.name}" emits forbidden JSON Schema keyword ${kw} (breaks Gemini / Antigravity MCP tool conversion)`,
    );
  }
  assert.ok(
    totalWrapperBytes <= MAX_TOTAL_TOOL_BYTES,
    `Tool "${tool.name}" total MCP declaration is ${totalWrapperBytes} bytes (max ${MAX_TOTAL_TOOL_BYTES}; Antigravity drops larger MCP tools)`,
  );
  console.log(
    `  [OK] ${tool.name.padEnd(28)} ${totalWrapperBytes} bytes total (${serialized.length} schema bytes, 0 forbidden keywords)`,
  );
}

assert.ok(
  combinedBytes <= MAX_COMBINED_BRIEF_TOOLS_BYTES,
  `Combined brief_* MCP declarations are ${combinedBytes} bytes (max ${MAX_COMBINED_BRIEF_TOOLS_BYTES}; Antigravity evicts tools past server schema budget)`,
);
console.log(`  [OK] combined brief_* total      ${combinedBytes} bytes (max ${MAX_COMBINED_BRIEF_TOOLS_BYTES})`);

console.log("ALL_MCP_TOOL_SCHEMAS_COMPATIBLE");
