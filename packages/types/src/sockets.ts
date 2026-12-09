/** Whether an output of type `output` may connect to an input that takes `inputs` */
export function areSocketsCompatible(
  output: string | undefined,
  inputs: string | (string | undefined)[] | undefined
) {
  if (output === '*') return true;
  if (Array.isArray(inputs) && output) {
    return inputs.includes('*') || inputs.includes(output);
  }
  return inputs === output;
}

/**
 * Whether an output of type `output` may connect to `input`, its type or one it `accepts`. A float
 * input takes an integer too: `round` and `random_int` give an expression that `ctx.float` reads.
 */
export function inputAccepts(
  input: { type: string; accepts?: string[] } | undefined,
  output: string | undefined
) {
  if (input?.type === 'float' && output === 'integer') return true;
  return areSocketsCompatible(output, [input?.type, ...(input?.accepts ?? [])]);
}
