import assert from "node:assert/strict";
import test from "node:test";
import { csharpMethods, csharpReturnStatements } from "./csharp-parser.mjs";

const methodNames = (source) => csharpMethods(source).map((method) => method.name);

test("a nullable list-returning method is a method, and every overload keeps its own body", () => {
  const source = [
    "internal static class WaterTargetDiscovery",
    "{",
    "    internal static IReadOnlyList<BridgeWaterTarget>? Resolve(Farmer player) => Discover(player);",
    "",
    "    internal static IReadOnlyList<BridgeWaterTarget> Discover(Farmer player)",
    "    {",
    "        List<BridgeWaterTarget> result = new();",
    "        return result.Take(32).ToArray();",
    "    }",
    "}",
  ].join("\n");
  const [resolve, discover] = csharpMethods(source);
  assert.equal(resolve.returnType, "IReadOnlyList<BridgeWaterTarget>?", "a `?` is the same producer, not another one");
  assert.equal(resolve.text.includes("Discover(player)"), true, "an expression body is the whole body");
  assert.equal(discover.returnType, "IReadOnlyList<BridgeWaterTarget>");
  assert.equal(discover.text.includes("return result.Take(32).ToArray();"), true);
});

test("a brace inside a string or character literal does not end the body", () => {
  const body = [
    "    internal static IReadOnlyList<BridgeTarget> Discover(Farmer player)",
    "    {",
    "        List<BridgeTarget> result = new();",
    '        string closing = @"}";',
    '        string interpolated = $"scanned {(player.Items.Count > 0 ? "}" : "{")}";',
    "        char brace = '{';",
    "        return result.Take(16).ToArray();",
    "    }",
  ].join("\n");
  const [discover] = csharpMethods(`internal static class Holder\n{\n${body}\n}`);
  assert.equal(discover.text.includes("return result.Take(16).ToArray();"), true, "the ceiling sits below the strings");
  assert.equal(discover.text.endsWith("}"), true, "and the body still ends at the method's own closing brace");
});

test("a body never runs past its own closing brace into the sibling method below it", () => {
  const source = [
    "internal static class Holder",
    "{",
    "    internal static IReadOnlyList<BridgeTarget> Discover(Farmer player)",
    "    {",
    "        List<BridgeTarget> result = new();",
    '        string opening = @"{";',
    "        foreach (Building building in location.buildings) result.Add(one);",
    "        return result;",
    "    }",
    "",
    "    internal static IReadOnlyList<BridgeOther> Sibling(Farmer player)",
    "    {",
    "        List<BridgeOther> other = new();",
    "        return other.Take(4).ToArray();",
    "    }",
    "}",
  ].join("\n");
  const [discover, sibling] = csharpMethods(source);
  assert.deepEqual(methodNames(source), ["Discover", "Sibling"]);
  assert.equal(
    discover.text.includes("Sibling"),
    false,
    "a truncated body would read the sibling's ceiling as its own",
  );
  assert.equal(discover.text.includes("Take(4)"), false);
  assert.equal(sibling.text.includes("Take(4)"), true);
});

test("an expression-bodied method keeps its body and its terminating semicolon", () => {
  const [literal] = csharpMethods(
    "internal static class Holder\n{\n    private static IReadOnlyList<BridgeWarp> Literal() => new BridgeWarp[] { a, b };\n}",
  );
  assert.equal(literal.text, "private static IReadOnlyList<BridgeWarp> Literal() => new BridgeWarp[] { a, b };");
});

test("parameters keep their own type text, a default value and a params array", () => {
  const [publish] = csharpMethods(
    [
      "internal static class Holder",
      "{",
      "    private static void Publish(List<BridgeBush> published, int cap = 8, params string[] rest)",
      "    {",
      "        published.Add(one);",
      "    }",
      "}",
    ].join("\n"),
  );
  assert.deepEqual(publish.parameters, [
    { type: "List<BridgeBush>", name: "published" },
    { type: "int", name: "cap" },
    { type: "string[]", name: "rest" },
  ]);
});

test("a declaration with no body is absent rather than an empty method", () => {
  const source = [
    "internal interface ILedger",
    "{",
    "    IReadOnlyList<BridgeWarp> Warps();",
    "    void Remember(LocalExecutionReceipt receipt);",
    "}",
    "",
    "internal abstract class Base",
    "{",
    "    internal abstract IReadOnlyList<BridgeWarp> Warps();",
    "}",
  ].join("\n");
  assert.deepEqual(methodNames(source), []);
});

test("a return statement reports the expression it returns, and a bare `return;` reports none", () => {
  assert.deepEqual(csharpReturnStatements("if (published.Count >= 64) return;\nreturn result;"), [
    { expression: null, initializerElements: null },
    { expression: "result", initializerElements: null },
  ]);
});

test("a returned collection literal reports its element count in every spelling", () => {
  const cases = new Map([
    ["return new[] { target };", 1],
    ["return new[] { };", 0],
    ["return new X[] { a, b };", 2],
    ["return new List<X> { a, b, c };", 3],
    ["return new X { A = 1, B = 2 };", 2],
    ["return new() { a };", 1],
    ["return result.Take(4).ToArray();", null],
  ]);
  for (const [statement, elements] of cases) {
    const [entry] = csharpReturnStatements(statement);
    assert.equal(entry.initializerElements, elements, statement);
  }
});
