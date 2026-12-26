// red-proof: inject unexposed Object.GetSprinklerTiles and stale exclusion in temp fixtures; asserts geometry_method_unexposed and stale_geometry_exclusion
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { evaluateGeometryCoverage } from "./check-stardew-geometry-coverage.mjs";

function withTempFixture(files, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "gb-geom-"));
  try {
    for (const [rel, body] of Object.entries(files)) {
      writeFileSync(path.join(dir, rel), body, "utf8");
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("missing decompiled directory reports not_measured rather than passing", () => {
  const res = evaluateGeometryCoverage({
    decompiledDir: path.join(os.tmpdir(), "does-not-exist-gb-decomp-xyz"),
    contentQueryPath: path.join(os.tmpdir(), "does-not-exist-query.cs"),
  });
  assert.equal(res.status, "not_measured");
  assert.equal(res.examined, 0);
});

test("unexposed spatial geometry method fails naming Type.Method", () => {
  withTempFixture(
    {
      "Object.cs":
        "public class Object {\n  public virtual List<Vector2> GetSprinklerTiles() => new();\n  public virtual int GetRadiusForScarecrow() => 8;\n}\n",
      "ContentDataQuery.cs": "class ContentDataQuery { int x = obj.GetRadiusForScarecrow(); }\n",
    },
    (dir) => {
      const res = evaluateGeometryCoverage({
        decompiledDir: dir,
        contentQueryPath: path.join(dir, "ContentDataQuery.cs"),
        exclusions: {},
      });
      assert.equal(res.status, "failed");
      assert.equal(res.examined, 2);
      assert.deepEqual(res.exposed, ["Object.GetRadiusForScarecrow"]);
      assert.equal(res.findings.length, 1);
      assert.match(res.findings[0], /^geometry_method_unexposed:Object\.GetSprinklerTiles /);
    },
  );
});

test("all exposed or validly excluded methods pass, and stale exclusions fail", () => {
  withTempFixture(
    {
      "Object.cs": "public class Object {\n  public virtual List<Vector2> GetSprinklerTiles() => new();\n}\n",
      "ContentDataQuery.cs": "class ContentDataQuery { var t = obj.GetSprinklerTiles(); }\n",
    },
    (dir) => {
      const clean = evaluateGeometryCoverage({
        decompiledDir: dir,
        contentQueryPath: path.join(dir, "ContentDataQuery.cs"),
        exclusions: {},
      });
      assert.equal(clean.status, "passed");
      assert.equal(clean.examined, 1);

      const stale = evaluateGeometryCoverage({
        decompiledDir: dir,
        contentQueryPath: path.join(dir, "ContentDataQuery.cs"),
        exclusions: {
          "Object.GetOldRadius": {
            kind: "not_an_object_property",
            reason: "legacy method that no longer exists in the decompiled source tree",
          },
        },
      });
      assert.equal(stale.status, "failed");
      assert.deepEqual(stale.findings, ["stale_geometry_exclusion:Object.GetOldRadius"]);
    },
  );
});
