// @vitest-environment node
// docs/features/web-ui-and-tokens.md
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseAst, transformWithEsbuild } from "vite";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "..");
const PACKAGES = path.resolve(__dirname, "../../../../packages");

const EDITOR_STACK = /^(@tiptap\/|prosemirror|lowlight|highlight\.js|@rumik\/markdown$)/;

type Module = {
  imports: { spec: string; names: string[] }[];
  reexports: { spec: string; names: Map<string, string> | null }[];
  local: Set<string>;
};

const parsed = new Map<string, Module>();

const asFile = (base: string): string | null =>
  [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(
    (file) => existsSync(file) && statSync(file).isFile(),
  ) ?? null;

function resolve(spec: string, from: string): string | null {
  if (spec.startsWith(".")) return asFile(path.resolve(path.dirname(from), spec));
  if (spec.startsWith("@/")) return asFile(path.join(SRC, spec.slice(2)));
  const workspace = /^@rumik\/([^/]+)(\/.*)?$/.exec(spec);
  if (workspace === null) return null;
  const dir = path.join(PACKAGES, workspace[1]!);
  if (!existsSync(dir)) return null;
  const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as {
    exports?: Record<string, string | { development?: string; import?: string }>;
  };
  const entry = manifest.exports?.[workspace[2] === undefined ? "." : `.${workspace[2]}`];
  const target = typeof entry === "string" ? entry : (entry?.development ?? entry?.import);
  if (target === undefined || target.includes("dist/")) {
    return asFile(path.join(dir, "src", workspace[2] ?? "index"));
  }
  return asFile(path.join(dir, target));
}

const nameOf = (node: { type: string; name?: string; value?: unknown }): string =>
  node.type === "Identifier" ? node.name! : String(node.value);

async function parse(file: string): Promise<Module> {
  const known = parsed.get(file);
  if (known !== undefined) return known;
  const { code } = await transformWithEsbuild(readFileSync(file, "utf8"), file, {
    jsx: "automatic",
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: false } },
  });
  const module: Module = { imports: [], reexports: [], local: new Set() };
  for (const node of parseAst(code).body) {
    if (node.type === "ImportDeclaration") {
      const names = node.specifiers.map((specifier) => {
        if (specifier.type === "ImportDefaultSpecifier") return "default";
        if (specifier.type === "ImportNamespaceSpecifier") return "*";
        return nameOf(specifier.imported);
      });
      module.imports.push({
        spec: String(node.source.value),
        names: names.length === 0 ? ["*"] : names,
      });
    } else if (node.type === "ExportAllDeclaration") {
      module.reexports.push({ spec: String(node.source.value), names: null });
    } else if (node.type === "ExportNamedDeclaration") {
      if (node.source) {
        module.reexports.push({
          spec: String(node.source.value),
          names: new Map(
            node.specifiers.map((item) => [nameOf(item.exported), nameOf(item.local)]),
          ),
        });
      } else {
        for (const item of node.specifiers) module.local.add(nameOf(item.exported));
        const declaration = node.declaration;
        if (declaration?.type === "VariableDeclaration") {
          for (const item of declaration.declarations) {
            if (item.id.type === "Identifier") module.local.add(item.id.name);
          }
        } else if (declaration?.id) {
          module.local.add(declaration.id.name);
        }
      }
    } else if (node.type === "ExportDefaultDeclaration") {
      module.local.add("default");
    }
  }
  parsed.set(file, module);
  return module;
}

async function originOf(file: string, name: string, seen: Set<string>): Promise<string | null> {
  if (seen.has(`${file}#${name}`)) return null;
  seen.add(`${file}#${name}`);
  const module = await parse(file);
  if (module.local.has(name)) return file;
  for (const reexport of module.reexports) {
    const target = resolve(reexport.spec, file);
    if (target === null) continue;
    if (reexport.names === null) {
      const found = await originOf(target, name, seen);
      if (found !== null) return found;
    } else {
      const inner = reexport.names.get(name);
      if (inner !== undefined) return (await originOf(target, inner, seen)) ?? target;
    }
  }
  return null;
}

async function staticGraphOf(
  entry: string,
): Promise<{ modules: string[]; editorImports: string[] }> {
  const parent = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  const editorImports: string[] = [];
  const short = (file: string) => path.relative(path.resolve(PACKAGES, ".."), file);
  const chainTo = (file: string): string => {
    const from = parent.get(file);
    return from === null || from === undefined ? short(file) : `${chainTo(from)} > ${short(file)}`;
  };
  while (queue.length > 0) {
    const file = queue.shift()!;
    const { imports, reexports } = await parse(file);
    const barrel = reexports
      .filter((item) => item.names === null)
      .map((item) => ({ spec: item.spec, names: ["*"] }));
    for (const { spec, names } of [...imports, ...barrel]) {
      if (EDITOR_STACK.test(spec)) {
        editorImports.push(`${spec} <- ${chainTo(file)}`);
        continue;
      }
      const target = resolve(spec, file);
      if (target === null || !/\.tsx?$/.test(target)) continue;
      const targets = names.includes("*")
        ? [target]
        : await Promise.all(
            names.map(async (name) => (await originOf(target, name, new Set())) ?? target),
          );
      for (const next of targets) {
        if (parent.has(next)) continue;
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return { modules: [...parent.keys()].map(short), editorImports };
}

describe("the static import graph of the web routes", () => {
  it("finds the editor stack behind a screen that edits documents", async () => {
    const graph = await staticGraphOf(path.join(SRC, "routes/_authenticated/w/$slug/docs.tsx"));

    expect(graph.editorImports).not.toEqual([]);
  });

  it("keeps the editor stack out of the workspace shell", async () => {
    const graph = await staticGraphOf(path.join(SRC, "routes/_authenticated/w/$slug.tsx"));

    expect(graph.modules).toContain(
      "apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx",
    );
    expect(graph.editorImports).toEqual([]);
  });

  it("keeps the editor stack out of Home", async () => {
    const graph = await staticGraphOf(path.join(SRC, "routes/_authenticated/w/$slug/index.tsx"));

    expect(graph.modules).toContain(
      "apps/fullstack-fn-and-convex/src/components/home/home-screen.tsx",
    );
    expect(graph.editorImports).toEqual([]);
  });

  it.each(["sync-react", "markdown"])(
    "keeps @rumik/%s free of side effects, so a barrel import stays small",
    (name) => {
      const manifest = readFileSync(path.join(PACKAGES, name, "package.json"), "utf8");
      expect(JSON.parse(manifest)).toMatchObject({ sideEffects: false });
    },
  );
});
