/**
 * Tests that ESLint's `max-lines` rule counts only lines of code toward the cap of 300 lines. A source file may hold
 * at most 300 lines of code. Comment lines do not count, so a file that grows only by comments still passes the
 * lint. A blank line outside a comment counts.
 */

import { join } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
// `warnIgnored: false` makes ESLint return no result for an ignored path, so the probe below cannot pass unlinted.
const eslint = new ESLint({ cwd: ROOT, warnIgnored: false });
const TOO_LONG = "File has too many lines (301). Maximum allowed is 300.";

/** Returns `count` lines of code, each a distinct exported constant. */
function code(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `export const value${i} = ${i};`);
}

/**
 * Returns the `max-lines` messages that ESLint reports for `lines` as a source file under `src/`.
 * Error cases:
 * - ESLint returns no result for the probe file, which happens only when the configuration ignores the probe's path
 */
async function lineCapMessages(lines: string[]): Promise<string[]> {
  const [result] = await eslint.lintText(`${lines.join("\n")}\n`, { filePath: join(ROOT, "src/line-cap-probe.ts") });
  if (!result) throw new Error("ESLint returned no result for the probe file");
  return result.messages.filter((message) => message.ruleId === "max-lines").map((message) => message.message);
}

describe("the file-length cap", () => {
  it("accepts a file of exactly 300 lines of code", async () => {
    expect(await lineCapMessages(code(300))).toEqual([]);
  });

  it("rejects a file of 301 lines of code", async () => {
    expect(await lineCapMessages(code(301))).toEqual([TOO_LONG]);
  });

  it("does not count line comments, TSDoc or block comments", async () => {
    const comments = Array.from({ length: 100 }, () => ["// A line comment.", "/**", " * A TSDoc comment.", " */", "/* A block comment. */"]).flat();
    expect(await lineCapMessages([...comments, ...code(300)])).toEqual([]);
  });

  it("counts a blank line outside a comment", async () => {
    expect(await lineCapMessages([...code(299), "", "export const last = 0;"])).toEqual([TOO_LONG]);
  });
});
