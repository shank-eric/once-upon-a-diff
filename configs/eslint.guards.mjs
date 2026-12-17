/*
 * Long guard chains (a readability measure, an error like the sonarjs ones in eslint.config.mjs): an `if` whose test chains
 * more than `max` operands with `||` / `&&` (an early exit like `if (!a || !b || !c || !d || !e) continue;`) hides what the
 * guard asks. Name the positive check (`const eligible = ...`, or a predicate function) and exit on `!eligible`.
 * Mixed chains count every leaf operand, parenthesized groups included. Operands that are not a `!x` or `!==` count as plain.
 */

const operandsOf = (node) =>
  node.type === 'LogicalExpression'
    ? [...operandsOf(node.left), ...operandsOf(node.right)]
    : [node];

const startsOwnLine = (sourceCode, comment) =>
  sourceCode.lines[comment.loc.start.line - 1].slice(0, comment.loc.start.column).trim() === '';

const followsOnNextLine = (sourceCode, last, comment) =>
  startsOwnLine(sourceCode, last) &&
  startsOwnLine(sourceCode, comment) &&
  comment.loc.start.line === last.loc.end.line + 1;

// own-line comments on consecutive lines are one comment, whatever their kind (a trailing comment after code stands alone)
const commentRuns = (sourceCode) => {
  const runs = [];
  for (const comment of sourceCode.getAllComments()) {
    if (comment.type === 'Shebang') {
      continue;
    }
    const last = runs.at(-1)?.at(-1);
    if (last && followsOnNextLine(sourceCode, last, comment)) {
      runs.at(-1).push(comment);
    } else {
      runs.push([comment]);
    }
  }
  return runs;
};

export const guards = {
  rules: {
    'long-comment': {
      meta: {
        type: 'suggestion',
        schema: [
          { type: 'object', properties: { max: { type: 'integer' } }, additionalProperties: false },
        ],
        messages: {
          long: 'This comment is {{count}} lines (max {{max}}): keep one short line for what the code cannot show.',
        },
      },
      create(context) {
        const max = context.options[0]?.max ?? 3;
        return {
          Program() {
            for (const run of commentRuns(context.sourceCode)) {
              const start = run[0].loc.start;
              const end = run.at(-1).loc.end;
              const count = end.line - start.line + 1;
              if (count > max) {
                context.report({ loc: { start, end }, messageId: 'long', data: { count, max } });
              }
            }
          },
        };
      },
    },
    'long-guard': {
      meta: {
        type: 'suggestion',
        schema: [
          { type: 'object', properties: { max: { type: 'integer' } }, additionalProperties: false },
        ],
        messages: {
          long: 'This guard chains {{count}} operands (max {{max}}): name the positive check and exit on its negation.',
        },
      },
      create(context) {
        const max = context.options[0]?.max ?? 4;
        return {
          IfStatement(node) {
            if (node.test.type !== 'LogicalExpression') {
              return;
            }
            const count = operandsOf(node.test).length;
            if (count > max) {
              context.report({ node: node.test, messageId: 'long', data: { count, max } });
            }
          },
        };
      },
    },
  },
};
