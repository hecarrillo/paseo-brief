import assert from "node:assert/strict";
import { z } from "zod";
import { createBriefTools } from "../server/tools";

const FORBIDDEN_KEYWORDS = ['"oneOf"', '"anyOf"', '"allOf"', '"const"', '"not"', '"$ref"'];
const MAX_SCHEMA_BYTES = 20_000;

const toolSet = createBriefTools({} as never);
assert.equal(toolSet.allTools.length, 6, "Expected 6 brief_* MCP tools");

for (const tool of toolSet.allTools) {
  const jsonSchema = z.toJSONSchema(tool.input as z.ZodType);
  const serialized = JSON.stringify(jsonSchema);
  for (const kw of FORBIDDEN_KEYWORDS) {
    assert.equal(
      serialized.includes(kw),
      false,
      `Tool "${tool.name}" emits forbidden JSON Schema keyword ${kw} (breaks Gemini / Antigravity MCP tool conversion)`,
    );
  }
  assert.ok(
    serialized.length <= MAX_SCHEMA_BYTES,
    `Tool "${tool.name}" schema is ${serialized.length} bytes (max ${MAX_SCHEMA_BYTES})`,
  );
  console.log(`  [OK] ${tool.name.padEnd(28)} ${serialized.length} bytes (0 forbidden keywords)`);
}

console.log("ALL_MCP_TOOL_SCHEMAS_COMPATIBLE");
