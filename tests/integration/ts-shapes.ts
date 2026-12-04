import path from 'node:path';
import ts from 'typescript';

/** Required (non-optional) property names of exported interfaces in apps/web/src/types/*.ts. */
export function requiredKeys(): Map<string, string[]> {
  const dir = path.resolve(import.meta.dirname, '../../apps/web/src/types');
  const files = ['domain.ts', 'coupons.ts', 'imports.ts', 'upi.ts', 'whatsapp.ts', 'public-site.ts'].map((f) => path.join(dir, f));
  const program = ts.createProgram(files, { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022 });
  const checker = program.getTypeChecker();
  const out = new Map<string, string[]>();
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) continue;
    ts.forEachChild(source, (node) => {
      if (!ts.isInterfaceDeclaration(node)) return;
      const type = checker.getTypeAtLocation(node.name);
      const keys = checker.getPropertiesOfType(type)
        .filter((symbol) => (symbol.flags & ts.SymbolFlags.Optional) === 0)
        .filter((symbol) => {
          const t = checker.getTypeOfSymbol(symbol);
          return t.getCallSignatures().length === 0; // skip methods (Api interfaces)
        })
        .map((symbol) => symbol.getName());
      out.set(node.name.text, keys);
    });
  }
  return out;
}
