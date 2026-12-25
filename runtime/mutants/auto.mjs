/**
 * Generated mutants: small changes at every place in the hot files where one
 * makes sense, of which a fixed sample is taken. Many are equivalent (a limit
 * that is one higher, a log line, a policy detail), so nobody should expect
 * all of them to die. They show what nobody thought of.
 */
import ts from "typescript";

const FILES = ["leader.ts", "copy.ts", "escrow.ts", "keys.ts", "journal.ts", "fields.ts", "schema.ts", "directory.ts"];
const SWAP = { "<": "<=", "<=": "<", ">": ">=", ">=": ">", "===": "!==", "!==": "===", "&&": "||", "||": "&&", "+": "-", "-": "+" };

function sites(file, text) {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const out = [];
  const add = (node, to, what) => {
    const at = node.getStart(tree);
    out.push({ file, at, end: node.getEnd(), to, what, line: tree.getLineAndCharacterOfPosition(at).line + 1 });
  };
  const visit = (n) => {
    if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isImportDeclaration(n)) return;
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText(tree);
      const text = n.left.kind === ts.SyntaxKind.StringLiteral || n.right.kind === ts.SyntaxKind.StringLiteral;
      if (SWAP[op] && !(text && (op === "+" || op === "-"))) add(n.operatorToken, SWAP[op], `${op} becomes ${SWAP[op]}`);
    }
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) add(n, `(${n.operand.getText(tree)})`, "a `!` is gone");
    if (n.kind === ts.SyntaxKind.TrueKeyword && !ts.isLiteralTypeNode(n.parent)) add(n, "false", "true becomes false");
    if (n.kind === ts.SyntaxKind.FalseKeyword && !ts.isLiteralTypeNode(n.parent)) add(n, "true", "false becomes true");
    if (ts.isExpressionStatement(n)) add(n, ";", `without \`${n.getText(tree).split("\n")[0].slice(0, 70)}\``);
    if (ts.isIfStatement(n) && ts.isReturnStatement(n.thenStatement) && !n.elseStatement) add(n, ";", `without \`${n.getText(tree).split("\n")[0].slice(0, 70)}\``);
    ts.forEachChild(n, visit);
  };
  visit(tree);
  return out;
}

export function automatic(source, count, seed = 1) {
  const every = FILES.flatMap((f) => sites(f, source(f)));
  let x = seed;
  const rand = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0), x / 2 ** 32);
  const picked = new Set();
  while (picked.size < Math.min(count, every.length)) picked.add(Math.floor(rand() * every.length));
  return [...picked].map((i) => {
    const s = every[i];
    const text = source(s.file);
    // The whole file is one edit, so that it is unique.
    return { id: `auto-${s.file.replace(".ts", "")}-${s.line}-${i}`, inv: "auto", what: `${s.file}:${s.line} ${s.what}`, edits: [[s.file, text, text.slice(0, s.at) + s.to + text.slice(s.end)]] };
  });
}
