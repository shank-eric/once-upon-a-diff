import { createHash } from 'node:crypto';
import typescript from 'typescript';

export interface Shape {
  /** the function's own name, or its variable's/method's; `(anonymous)` when it has none */
  name: string;
  line: number;
  /** character span, so a copy nested in another can be told from a top one */
  start: number;
  end: number;
  /** AST nodes in the body: the size a copy is judged by */
  nodes: number;
  hash: string;
}

type Fn =
  | typescript.FunctionDeclaration
  | typescript.FunctionExpression
  | typescript.ArrowFunction
  | typescript.MethodDeclaration
  | typescript.GetAccessorDeclaration
  | typescript.SetAccessorDeclaration;

const isFunction = (node: typescript.Node): node is Fn =>
  typescript.isFunctionDeclaration(node) ||
  typescript.isFunctionExpression(node) ||
  typescript.isArrowFunction(node) ||
  typescript.isMethodDeclaration(node) ||
  typescript.isGetAccessorDeclaration(node) ||
  typescript.isSetAccessorDeclaration(node);

/** The name a function goes by: its own, the variable or property it is assigned to, else none. */
function nameOf(func: Fn): string {
  if (func.name) {
    return func.name.getText();
  }
  const owner = func.parent;
  if (typescript.isVariableDeclaration(owner) || typescript.isPropertyAssignment(owner)) {
    return owner.name.getText();
  }
  return '(anonymous)';
}

/** Every name a function declares inside itself (parameters, variables, nested functions, catch): these are the ones renamed. */
function declaredNames(func: Fn): Set<string> {
  const names = new Set<string>();
  const addBinding = (name: typescript.BindingName): void => {
    if (typescript.isIdentifier(name)) {
      names.add(name.text);
      return;
    }
    for (const element of name.elements) {
      if (!typescript.isOmittedExpression(element)) {
        addBinding(element.name);
      }
    }
  };
  const visit = (node: typescript.Node): void => {
    if (typescript.isParameter(node) || typescript.isVariableDeclaration(node)) {
      addBinding(node.name);
    } else if (typescript.isFunctionDeclaration(node) && node.name) {
      names.add(node.name.text);
    }
    typescript.forEachChild(node, visit);
  };
  visit(func);
  return names;
}

const isShorthandName = (node: typescript.Identifier): boolean =>
  typescript.isShorthandPropertyAssignment(node.parent) ||
  (typescript.isBindingElement(node.parent) && !node.parent.propertyName);

const isPropertyKey = (node: typescript.Identifier): boolean => {
  const parent = node.parent;
  return (
    ((typescript.isPropertyAccessExpression(parent) || typescript.isPropertyAssignment(parent)) &&
      parent.name === node) ||
    (typescript.isBindingElement(parent) && parent.propertyName === node)
  );
};

/** An identifier as text: a name the function declares becomes the order it first appears, any other name (a property, a call) stays. */
function nameLabel(
  node: typescript.Identifier,
  declared: Set<string>,
  order: Map<string, number>,
): string {
  if (isPropertyKey(node) || !declared.has(node.text)) {
    return `(id:${node.text}`;
  }
  if (!order.has(node.text)) {
    order.set(node.text, order.size);
  }
  // a destructured `{ kind }` also names the property it reads, and a shorthand `{ kind }` the property it writes
  const reads = isShorthandName(node) ? `:${node.text}` : '';
  return `(v${order.get(node.text)}${reads}`;
}

const isLiteralText = (node: typescript.Node): boolean =>
  typescript.isStringLiteralLike(node) ||
  typescript.isNumericLiteral(node) ||
  typescript.isTemplateHead(node) ||
  typescript.isTemplateMiddle(node) ||
  typescript.isTemplateTail(node) ||
  typescript.isRegularExpressionLiteral(node) ||
  typescript.isBigIntLiteral(node);

/** A node that is not an identifier as text: its kind, with the literal, operator or `let`/`const` that sets it apart. */
function plainLabel(node: typescript.Node): string {
  const kind = typescript.SyntaxKind[node.kind];
  if (isLiteralText(node)) {
    return `(${kind}:${JSON.stringify((node as typescript.LiteralLikeNode).text)}`;
  }
  if (typescript.isPrivateIdentifier(node)) {
    return `(${kind}:${node.text}`; // `#a` is a property name, which is kept
  }
  if (typescript.isPrefixUnaryExpression(node) || typescript.isPostfixUnaryExpression(node)) {
    return `(${kind}${node.operator}`;
  }
  if (typescript.isVariableDeclarationList(node)) {
    return `(${kind}${node.flags & typescript.NodeFlags.BlockScoped}`;
  }
  return `(${kind}`;
}

/** Casts, `!` and parens change no behaviour: only what they wrap is read. */
const isTransparentWrapper = (
  node: typescript.Node,
): node is
  | typescript.AsExpression
  | typescript.SatisfiesExpression
  | typescript.NonNullExpression
  | typescript.TypeAssertion
  | typescript.ParenthesizedExpression =>
  typescript.isAsExpression(node) ||
  typescript.isSatisfiesExpression(node) ||
  typescript.isNonNullExpression(node) ||
  typescript.isTypeAssertionExpression(node) ||
  typescript.isParenthesizedExpression(node);

/** `export`, `declare` and access modifiers are dropped; `async` changes what a nested function returns, so it stays. */
const isDroppedModifier = (node: typescript.Node): boolean =>
  typescript.isModifier(node) && node.kind !== typescript.SyntaxKind.AsyncKeyword;

/**
 * The shape of one function as text: node kinds, literals and operators kept; declared names replaced by the order they first appear
 * (so `a`/`b` and `run`/`agent` read the same); property names and free names (what it calls or imports) kept; types, casts,
 * `!` assertions, parens and modifiers other than `async` dropped.
 */
function shapeText(func: Fn): { text: string; nodes: number } {
  const declared = declaredNames(func);
  const order = new Map<string, number>();
  const parts: string[] = [];
  let nodes = 0;
  const visit = (node: typescript.Node): void => {
    if (typescript.isTypeNode(node) || typescript.isTypeParameterDeclaration(node)) {
      return; // types are not part of the shape
    }
    if (isTransparentWrapper(node)) {
      visit(node.expression);
      return;
    }
    nodes += 1;
    parts.push(label(node));
    typescript.forEachChild(node, (child) => {
      if (!isDroppedModifier(child)) {
        visit(child);
      }
    });
    parts.push(')');
  };
  const label = (node: typescript.Node): string =>
    typescript.isIdentifier(node) ? nameLabel(node, declared, order) : plainLabel(node);
  const async =
    func.modifiers?.some((mod) => mod.kind === typescript.SyntaxKind.AsyncKeyword) ?? false;
  const generator = 'asteriskToken' in func && func.asteriskToken !== undefined;
  parts.push(`func${async ? ' async' : ''}${generator ? ' *' : ''}`);
  for (const parameter of func.parameters) {
    visit(parameter);
  }
  parts.push('=>');
  nodes = 0; // parameters are not counted: the body is the size
  if (func.body) {
    visit(func.body);
  }
  return { text: parts.join(' '), nodes };
}

/** Every function in a file that has a body of at least `minNodes` nodes, with its shape hash. */
export function shapesOf(file: string, text: string, minNodes: number): Shape[] {
  const source = typescript.createSourceFile(file, text, typescript.ScriptTarget.Latest, true);
  const out: Shape[] = [];
  const visit = (node: typescript.Node): void => {
    if (isFunction(node) && node.body) {
      const { text: shape, nodes } = shapeText(node);
      if (nodes >= minNodes) {
        out.push({
          name: nameOf(node),
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
          start: node.getStart(source),
          end: node.getEnd(),
          nodes,
          hash: createHash('sha1').update(shape).digest('hex'),
        });
      }
    }
    typescript.forEachChild(node, visit);
  };
  visit(source);
  return out;
}
