import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import ts from 'typescript';

it('uses public SDK exports for all body routes, even lazy imports and type imports', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const bad: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    const source = ts.createSourceFile(file, readFileSync(join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const inspect = (node: ts.Node) => {
      if (ts.isStringLiteral(node) && /(?:^|\/)agent-mc-world(?:\/|$)/.test(node.text)
        && !/^agent-mc-world\/(?:client|contracts)$/.test(node.text)) {
        const p = node.parent;
        if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p)
          || (ts.isCallExpression(p) && (p.expression.kind === ts.SyntaxKind.ImportKeyword || p.expression.getText() === 'require'))) {
          bad.push(file + ' imports ' + node.text);
        }
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
  }
  expect(bad).toEqual([]);
});
